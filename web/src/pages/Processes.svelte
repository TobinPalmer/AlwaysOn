<!--
  Processes: what's running on the PC, live (3 s poll while visible).
  - Rows hold still while you touch or scroll the list (until 2 s after idle), while a row is swiped
    open, and while a sheet or menu is up; for 2 s after that a row only moves when it clearly beats
    its neighbour, then one strict re-sort (with FLIP) runs and every later sample re-sorts strictly,
    so the list at rest is always sorted (idle rows last). Values roll in place.
  - Header pull-down (…): sort by CPU / Memory / GPU / Disk / Name, group by app, show system processes.
  - Header pull-down also links Startup apps (processes/startup).
  - Top consumers card: the 3 busiest apps as a stacked bar, then a verdict against each app's own
    baseline ("Chrome is using 4× its usual CPU…" with Ask why / End, or "Everything looks normal").
  - Rows: one-line short product name ("VS Code") over the publisher (or exe), real app icon when the
    agent has one; groups show "N processes"; PIDs only in the detail sheet. Swipe left and hold to
    end (first visit peeks the action once), long-press for a menu (details, what is this, suspend,
    efficiency mode, change priority, open file location, end → confirmation sheet), app groups
    expand in place, amber "Unusual" when an app runs above its own baseline, leaf = efficiency mode.
  - Detail sheet (processes?pid=… / ?name=… / &ai=1): sparklines, actions, AI explanation, details.
  Data: GET /processes, /processes/baselines, /processes/{pid}, /processes/{pid}/history,
  POST /processes/{pid}/kill|priority|suspend|resume|restart|efficiency, /processes/kill-by-name,
  POST /ai/process-insight. Endpoints the agent lacks (404/501) hide their UI.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { flip } from 'svelte/animate';
  import { cubicOut } from 'svelte/easing';
  import { fade } from 'svelte/transition';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import type { MenuItem } from '$lib/ui/ContextMenu.svelte';
  import ProcRow, { type ValueCol } from './monitor/ProcRow.svelte';
  import PullDownMenu, { type MenuSection } from './monitor/processes/PullDownMenu.svelte';
  import ActionSheet, { type SheetChoice } from './monitor/processes/ActionSheet.svelte';
  import TopBar from './monitor/processes/TopBar.svelte';
  import DetailSheet, { type Caps } from './monitor/processes/DetailSheet.svelte';
  import {
    anomalyOf,
    groupRows,
    keyName,
    MENU_PRIORITIES,
    memShort,
    PRIORITY_LABEL,
    procLabel,
    reorder,
    SORT_LABEL,
    SORTS,
    times,
    toRow,
    type Anomaly,
    type Baseline,
    type Priority,
    type EfficiencyResult,
    type PriorityResult,
    type ProcListX,
    type Row,
    type SortKey,
  } from './monitor/processes/model';
  import { copyText, poll, pref } from './monitor/util';
  import { on, topic } from '$lib/core/live.svelte.js';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import type { KillByNameResult, KillResult, SystemSample, SystemStatic } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const sys = topic<SystemSample>('system');

  const sortPref = pref<SortKey>('processes.sort', 'cpu');
  const groupPref = pref<boolean>('processes.group', true);
  const systemPref = pref<boolean>('processes.system', false);
  const peekPref = pref<boolean>('processes.peeked', false);

  const linkedSort = SORTS.find((s) => s === params?.sort);
  let sort = $state<SortKey>(linkedSort ?? sortPref.get());
  let grouped = $state<boolean>(groupPref.get());
  let showSystem = $state<boolean>(systemPref.get());
  let query = $state('');

  // mirrors ao-system's PROTECTED list (the agent refuses these anyway; this just explains it up front)
  const PROTECTED = new Set(['system', 'system idle process', 'registry', 'memory compression', 'secure system', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'lsaiso', 'fontdrvhost', 'dwm', 'svchost']);
  let agentPid = $state<number | null>(null);
  const protectedWhy = (pid: number, name: string): string | null =>
    pid <= 4 ? 'System process' : pid === agentPid ? 'This is the AlwaysOn agent itself' : PROTECTED.has(procLabel(name).toLowerCase()) ? 'Critical Windows process' : null;

  // what the connected agent can do (endpoints that answer 404/501 hide their buttons)
  let caps = $state<Caps>({ suspend: true, restart: true, priority: true, efficiency: true });

  // ------------------------------------------------------------------ data
  /** every process as a per-PID row (grouping happens client-side so groups can expand in place) */
  let procs = $state.raw<Row[]>([]);
  let total = $state(0);
  let loaded = $state(false);
  let error = $state<string | null>(null);
  let gonePids = $state.raw<Set<number>>(new Set());
  let busyKeys = $state.raw<Set<string>>(new Set());
  let inflight = false;

  /** optimistic overrides until the agent's list catches up */
  type Over = { priority?: Priority; suspended?: boolean; eco?: boolean; until: number };
  const overrides = new Map<number, Over>();
  function applyOver(r: Row): Row {
    const o = overrides.get(r.pids[0]);
    if (!o) return r;
    if (Date.now() > o.until) {
      overrides.delete(r.pids[0]);
      return r;
    }
    return {
      ...r,
      priority: o.priority ?? r.priority,
      suspended: o.suspended ?? r.suspended,
      // a suspend / resume from here is the user's, whatever Windows had done before
      winSuspended: o.suspended != null ? false : r.winSuspended,
      eco: o.eco ?? r.eco,
      cpu: o.suspended ? 0 : r.cpu,
    };
  }

  let baselines = $state.raw<Record<string, Baseline>>({});
  const baselinesReady = api
    .get<{ baselines?: Record<string, Baseline> }>('/processes/baselines')
    .then((r) => (baselines = r?.baselines ?? {}))
    .catch(() => {});

  /** when the live `processes` topic last delivered / when the full list was last fetched */
  let topicAt = 0;
  let fullAt = 0;

  async function fetchList() {
    if (inflight) return;
    inflight = true;
    fullAt = Date.now();
    try {
      const [r] = await Promise.all([api.get<ProcListX>('/processes', { query: { sort: 'cpu', order: 'desc', limit: 500 } }), baselinesReady]);
      const list = Array.isArray(r.processes) ? r.processes : [];
      total = r.total ?? list.length;
      procs = list.map((p) => applyOver(toRow(p, protectedWhy(p.pid, p.name))));
      updateAnomalies(groupRows(procs));
      error = null;
    } catch (e) {
      error = e instanceof ApiError && e.offline ? "Couldn't reach your PC." : ((e as Error)?.message ?? 'Something went wrong.');
    } finally {
      loaded = true;
      inflight = false;
    }
  }
  function refresh() {
    inflight = false;
    return fetchList();
  }

  $effect(() => {
    api
      .get<SystemStatic>('/system/static')
      .then((s) => (agentPid = s.agent_pid))
      .catch(() => {});
  });
  /** The `processes` topic streams the top 150 by CPU with each system sample: merge it in place so
   *  the busy rows tick live; quieter processes keep their last values until the next full fetch. */
  function mergeLive(d: Pick<ProcListX, 'total' | 'processes'>) {
    if (!loaded || inflight || !Array.isArray(d?.processes)) return;
    topicAt = Date.now();
    const fresh = new Map(d.processes.map((p) => [p.pid, p]));
    const row = (p: (typeof d.processes)[number]) => applyOver(toRow(p, protectedWhy(p.pid, p.name)));
    const known = new Set<number>();
    const next = procs.map((r) => {
      known.add(r.pids[0]);
      const p = fresh.get(r.pids[0]);
      return p ? row(p) : r;
    });
    for (const p of d.processes) if (!known.has(p.pid)) next.push(row(p));
    procs = next;
    if (typeof d.total === 'number') total = d.total;
    updateAnomalies(groupRows(procs));
    error = null;
  }

  $effect(() => {
    fetchList();
    const off = on<Pick<ProcListX, 'total' | 'processes'>>('processes', (d) => mergeLive(d));
    // full list every 3 s without the topic (older agents); every 15 s with it to pick up
    // exits and processes outside the streamed top 150
    const stop = poll(() => {
      const now = Date.now();
      if (now - topicAt > 6000 || now - fullAt > 15000) fetchList();
    }, 3000);
    return () => {
      off();
      stop();
    };
  });

  // ------------------------------------------------------------------ anomalies (with hysteresis)
  const streak = new Map<string, number>();
  let anomalies = $state.raw<Map<string, Anomaly>>(new Map());
  function updateAnomalies(apps: Row[]) {
    const next = new Map(anomalies);
    const seen = new Set<string>();
    for (const a of apps) {
      const k = keyName(a.name);
      seen.add(k);
      const an = anomalyOf(a, baselines[k]);
      const s = streak.get(k);
      if (an) {
        const n = s && s > 0 ? s + 1 : 1;
        streak.set(k, n);
        // first sighting shows straight away; flipping back on needs two polls in a row
        if (s === undefined || n >= 2 || next.has(k)) next.set(k, an);
      } else {
        const n = s && s < 0 ? s - 1 : -1;
        streak.set(k, n);
        if (n <= -2) next.delete(k);
      }
    }
    for (const k of next.keys()) if (!seen.has(k)) next.delete(k);
    anomalies = next;
  }
  const anomalyFor = (r: Row) => anomalies.get(keyName(r.name)) ?? null;

  // ------------------------------------------------------------------ rows
  const q = $derived(query.trim().toLowerCase());
  const matches = (r: Row) => r.title.toLowerCase().includes(q) || r.name.toLowerCase().includes(q) || (r.exe ?? '').toLowerCase().includes(q) || r.pids.some((p) => String(p) === q);
  const live = $derived(procs.filter((p) => !gonePids.has(p.pids[0])));
  /** search also finds system processes even when they're hidden */
  const base = $derived(live.filter((p) => showSystem || !p.system || (q && matches(p))));
  const hiddenSystem = $derived(showSystem ? 0 : live.filter((p) => p.system).length);
  const allApps = $derived(groupRows(live));
  const topRows = $derived(grouped ? groupRows(base) : base);
  const shown = $derived(q ? topRows.filter(matches) : topRows);
  const rowMap = $derived(new Map(shown.map((r) => [r.key, r])));

  const gpuKnown = $derived(live.some((p) => p.gpu != null));
  const diskKnown = $derived(live.some((p) => p.disk != null));
  const cols = $derived.by<ValueCol[]>(() => {
    const c: ValueCol[] = ['cpu', 'mem'];
    if (sort === 'disk' && diskKnown) c.push('disk');
    else if (gpuKnown) c.push('gpu');
    else if (diskKnown) c.push('disk');
    return c;
  });

  // ------------------------------------------------------------------ ordering (frozen while you interact)
  let current = $state.raw<string[]>([]);
  const order = $derived(current);
  let lastCfg = '';
  let touching = false;
  let idleUntil = 0;
  let thawTimer: ReturnType<typeof setTimeout> | undefined;
  let thaw = $state(0);
  let openKey = $state<string | null>(null);
  let detailOpen = $state(false);
  let sheetOpen = $state(false);
  let menuOpen = $state(false);

  function frozen() {
    return touching || Date.now() < idleUntil || openKey != null || detailOpen || sheetOpen || menuOpen || !!document.querySelector('.cm-layer');
  }
  function idle(ms = 2000) {
    idleUntil = Date.now() + ms;
    clearTimeout(thawTimer);
    thawTimer = setTimeout(() => thaw++, ms + 30);
  }
  $effect(() => {
    const onScroll = () => idle();
    const onUp = () => {
      if (!touching) return;
      touching = false;
      idle();
    };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    return () => {
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      clearTimeout(thawTimer);
    };
  });
  // overlays closing: re-sort a beat later (not under the finger)
  $effect(() => {
    if (!openKey && !detailOpen && !sheetOpen && !menuOpen) idle(700);
  });

  // Rows hold still while you interact (frozen). For SETTLE_MS after that, hysteresis damps the
  // reshuffle (a row only moves when it clearly beats its neighbour); after that one strict re-sort
  // runs, and from then on every new sample re-sorts strictly, so the list at rest is always truly
  // sorted. `animate:flip` on the rows makes each re-sort glide.
  const SETTLE_MS = 2000;
  /** the last moment the list was held (touch, scroll, sheet, menu) */
  let activeAt = 0;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  const sameOrder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k, i) => k === b[i]);
  $effect(() => () => clearTimeout(settleTimer));

  $effect(() => {
    const m = rowMap;
    void thaw;
    const cfg = `${sort}|${grouped}|${showSystem}|${q}`;
    const order = untrack(() => current);
    const strict = reorder([], m, sort, false);
    if (cfg !== lastCfg) {
      // the user changed what's listed: plain sort, no hysteresis, no freeze
      lastCfg = cfg;
      current = strict;
      return;
    }
    const now = Date.now();
    if (frozen()) {
      // hold every row where it is; drop the ones that exited, append newcomers
      activeAt = Math.max(now, idleUntil);
      const keep = order.filter((k) => m.has(k));
      const seen = new Set(keep);
      const fresh = reorder([], new Map([...m].filter(([k]) => !seen.has(k))), sort, false);
      if (fresh.length || keep.length !== order.length) current = [...keep, ...fresh];
      return;
    }
    const settleAt = Math.max(activeAt, idleUntil) + SETTLE_MS;
    if (now < settleAt) {
      // just let go: damped moves only, then the strict pass when SETTLE_MS is up (even with no new sample)
      const next = reorder(order, m, sort, true);
      if (!sameOrder(next, order)) current = next;
      clearTimeout(settleTimer);
      if (!sameOrder(next, strict)) settleTimer = setTimeout(() => thaw++, settleAt - now + 30);
      return;
    }
    // at rest: strictly sorted, every time
    if (!sameOrder(order, strict)) current = strict;
  });

  let showAll = $state(false);
  const LIMIT = 60;
  let expanded = $state.raw<Set<string>>(new Set());
  const display = $derived.by(() => {
    const keys = showAll || q ? order : order.slice(0, LIMIT);
    const out: Row[] = [];
    for (const k of keys) {
      const r = rowMap.get(k);
      if (!r) continue;
      out.push(r);
      if (r.children && expanded.has(k)) out.push(...r.children);
    }
    return out;
  });
  function toggleExpand(r: Row) {
    const s = new Set(expanded);
    if (s.has(r.key)) s.delete(r.key);
    else s.add(r.key);
    expanded = s;
  }

  // ------------------------------------------------------------------ view options
  let optsBtn = $state<HTMLElement>();
  function setSort(v: SortKey) {
    sort = v;
    sortPref.set(v);
    openKey = null;
  }
  function setGrouped(v: boolean) {
    grouped = v;
    groupPref.set(v);
    openKey = null;
    expanded = new Set();
  }
  function setSystem(v: boolean) {
    showSystem = v;
    systemPref.set(v);
    openKey = null;
  }
  const sortItems = $derived<MenuItem[]>(
    (['cpu', 'mem', 'gpu', 'disk', 'name'] as SortKey[])
      .filter((s) => (s === 'gpu' ? gpuKnown : s === 'disk' ? diskKnown : true))
      .map((s) => ({
        label: SORT_LABEL[s],
        icon: s === 'cpu' ? 'cpu' : s === 'mem' ? 'memory' : s === 'gpu' ? 'gpu' : s === 'disk' ? 'disk' : 'text',
        checked: sort === s,
        run: () => setSort(s),
      })),
  );
  const menuSections = $derived<MenuSection[]>([
    { title: 'Sort by', items: sortItems },
    {
      items: [
        { label: 'Group by app', icon: 'apps', checked: grouped, run: () => setGrouped(!grouped) },
        { label: 'Show system processes', icon: 'settings', checked: showSystem, run: () => setSystem(!showSystem) },
      ],
    },
    { items: [{ label: 'Startup apps', icon: 'power', run: () => nav.push('processes/startup') }] },
  ]);

  // ------------------------------------------------------------------ action sheet (confirmations, priority)
  let sheet = $state.raw<{ title?: string; message?: string; choices: SheetChoice[] }>({ choices: [] });
  function ask(s: typeof sheet) {
    sheet = s;
    sheetOpen = true;
  }

  function askEnd(r: Row) {
    if (r.prot) {
      toast.warning(`${r.title} can't be ended — ${r.prot.toLowerCase()}.`);
      return;
    }
    haptic('warning');
    const group = r.count > 1;
    ask({
      title: group ? `End ${r.title}?` : r.depth === 1 ? `End this ${r.title} process?` : `End ${r.title}?`,
      message: group ? `This closes all ${r.count} of its processes. Unsaved work will be lost.` : 'Unsaved work in it will be lost.',
      choices: group
        ? [
            { label: `End all ${r.count} processes`, destructive: true, run: () => kill(r, true) },
            { label: 'End main process only', destructive: true, run: () => kill(r, false) },
          ]
        : [{ label: 'End process', destructive: true, run: () => kill(r, false) }],
    });
  }

  function askPriority(r: Row) {
    ask({
      title: `${r.title} priority`,
      message: 'Lower priority lets everything else go first when the CPU is busy. Nothing is closed.',
      choices: MENU_PRIORITIES.map((p) => ({ label: PRIORITY_LABEL[p], checked: r.priority === p, run: () => setPriority(r, p) })),
    });
  }

  function askRestart(r: Row) {
    ask({
      title: `Restart ${r.title}?`,
      message: `${r.title} will close and open again${r.count > 1 ? ` (all ${r.count} processes)` : ''}. Unsaved work may be lost.`,
      choices: [{ label: 'Restart', icon: 'restart', run: () => restart(r) }],
    });
  }

  // ------------------------------------------------------------------ mutations
  const routeMissing = (e: unknown) => e instanceof ApiError && (e.unsupported || e.status === 404 || e.status === 405);
  const setBusy = (k: string, on: boolean) => {
    const s = new Set(busyKeys);
    if (on) s.add(k);
    else s.delete(k);
    busyKeys = s;
  };

  async function kill(r: Row, all: boolean) {
    if (r.prot) return;
    setBusy(r.key, true);
    try {
      let n = 0;
      if (all && r.count > 1) {
        const res = await api.post<KillByNameResult>('/processes/kill-by-name', { name: r.name });
        n = res.killed;
        if (!n) throw new Error(res.results.find((x) => x.error)?.error ?? `Couldn't end ${r.title}`);
        gonePids = new Set([...gonePids, ...r.pids]);
      } else {
        const res = await api.post<KillResult>(`/processes/${r.pids[0]}/kill`, {});
        if (!res.killed) throw new Error(res.error ?? `Couldn't end ${r.title}`);
        n = 1;
        gonePids = new Set([...gonePids, r.pids[0]]);
      }
      openKey = null;
      haptic('success');
      toast.show(n > 1 ? `Ended ${n} ${r.title} processes` : `Ended ${r.title}`, { icon: 'check-circle' });
      if (detailOpen && detail && (detail.key === r.key || r.pids.includes(detail.pids[0]))) detailOpen = false;
      setTimeout(async () => {
        await refresh();
        gonePids = new Set();
      }, 1200);
    } catch (e) {
      haptic('error');
      toast.error(e instanceof ApiError ? e.message : ((e as Error)?.message ?? `Couldn't end ${r.title}`));
    } finally {
      setBusy(r.key, false);
    }
  }

  function patch(pids: number[], o: Omit<Over, 'until'>) {
    for (const pid of pids) overrides.set(pid, { ...overrides.get(pid), ...o, until: Date.now() + 9000 });
    procs = procs.map(applyOver);
  }
  function unpatch(pids: number[], prev: Row[]) {
    for (const pid of pids) overrides.delete(pid);
    const m = new Map(prev.map((p) => [p.pids[0], p]));
    procs = procs.map((p) => m.get(p.pids[0]) ?? p);
  }

  async function setPriority(r: Row, p: Priority) {
    if (r.priority === p) return;
    const pids = r.pids;
    const prev = procs.filter((x) => pids.includes(x.pids[0]));
    patch(pids, { priority: p });
    haptic('select');
    const res = await Promise.allSettled(pids.map((pid) => api.post<PriorityResult>(`/processes/${pid}/priority`, { priority: p })));
    const ok = res.filter((x) => x.status === 'fulfilled').length;
    if (!ok) {
      unpatch(pids, prev);
      const err = (res[0] as PromiseRejectedResult).reason;
      haptic('error');
      if (err instanceof ApiError && err.unsupported) {
        caps.priority = false;
        toast.warning("This PC's agent can't change priority yet.");
      } else toast.error(err);
      return;
    }
    haptic('success');
    toast.show(`${r.title} set to ${PRIORITY_LABEL[p]} priority${ok < pids.length ? ` (${ok} of ${pids.length})` : ''}`, { icon: 'sliders' });
  }

  async function suspend(r: Row, on: boolean) {
    const pids = r.pids;
    const prev = procs.filter((x) => pids.includes(x.pids[0]));
    patch(pids, { suspended: on });
    haptic(on ? 'medium' : 'light');
    const res = await Promise.allSettled(pids.map((pid) => api.post(`/processes/${pid}/${on ? 'suspend' : 'resume'}`, {})));
    const ok = res.filter((x) => x.status === 'fulfilled').length;
    if (!ok) {
      unpatch(pids, prev);
      const err = (res[0] as PromiseRejectedResult).reason;
      haptic('error');
      if (routeMissing(err)) {
        caps.suspend = false;
        toast.warning("This PC's agent can't suspend processes yet.");
      } else toast.error(err);
      return;
    }
    if (on) toast.undo(`Suspended ${r.title}`, () => suspend({ ...r, suspended: true }, false), { icon: 'pause' });
    else toast.show(`Resumed ${r.title}`, { icon: 'play' });
  }

  /** Windows efficiency mode (EcoQoS): optimistic; hidden for good if the agent lacks the endpoint */
  async function setEfficiency(r: Row, on: boolean) {
    if (r.prot) return;
    const pids = r.pids;
    const prev = procs.filter((x) => pids.includes(x.pids[0]));
    patch(pids, { eco: on });
    haptic(on ? 'select' : 'light');
    const res = await Promise.allSettled(pids.map((pid) => api.post<EfficiencyResult>(`/processes/${pid}/efficiency`, { on })));
    const ok = res.filter((x) => x.status === 'fulfilled').length;
    if (!ok) {
      unpatch(pids, prev);
      const err = (res[0] as PromiseRejectedResult).reason;
      haptic('error');
      if (routeMissing(err) || (err instanceof ApiError && err.status === 501)) {
        caps.efficiency = false;
        toast.warning("This PC's agent can't use efficiency mode yet.");
      } else toast.error(err);
      return;
    }
    haptic('success');
    const part = ok < pids.length ? ` (${ok} of ${pids.length})` : '';
    if (on) toast.undo(`Efficiency mode on for ${r.title}${part}`, () => setEfficiency({ ...r, eco: true }, false), { icon: 'leaf' });
    else toast.show(`Efficiency mode off for ${r.title}${part}`, { icon: 'leaf' });
  }

  async function restart(r: Row) {
    setBusy(r.key, true);
    try {
      const res = await api.post<{ pid: number; name: string; restarted: boolean; previous_pid: number }>(`/processes/${r.pids[0]}/restart`, {});
      haptic('success');
      toast.success(`Restarted ${r.title}`);
      if (detailKey === `p:${r.pids[0]}` && res?.pid) detailKey = `p:${res.pid}`;
      gonePids = new Set([...gonePids, ...r.pids]);
      setTimeout(async () => {
        await refresh();
        gonePids = new Set();
      }, 1500);
    } catch (e) {
      haptic('error');
      if (routeMissing(e)) {
        caps.restart = false;
        toast.warning("This PC's agent can't restart apps yet.");
      } else toast.error(e);
    } finally {
      setBusy(r.key, false);
    }
  }

  function reveal(r: Row) {
    if (!r.exe) return;
    const dir = r.exe.replace(/[\\/][^\\/]*$/, '');
    haptic('tick');
    detailOpen = false;
    nav.push('files', { path: dir });
  }

  async function copy(v: string, what: string) {
    if (await copyText(v)) {
      haptic('success');
      toast.show(`${what} copied`, { icon: 'copy', duration: 1400 });
    }
  }

  function menuFor(r: Row): MenuItem[] {
    const items: MenuItem[] = [
      { label: 'Details', icon: 'info', run: () => openDetail(r) },
      { label: 'What is this?', icon: 'sparkle', run: () => openDetail(r, true) },
    ];
    // Windows parks Store apps (Start, Search…) itself: no Suspend / Resume for those
    if (!r.prot && caps.suspend && !r.winSuspended) items.push(r.suspended ? { label: 'Resume', icon: 'play', run: () => suspend(r, false) } : { label: 'Suspend', icon: 'pause', run: () => suspend(r, true) });
    if (!r.prot && caps.efficiency) items.push({ label: r.eco ? 'Turn off efficiency mode' : 'Efficiency mode', icon: 'leaf', checked: !!r.eco, run: () => setEfficiency(r, !r.eco) });
    if (!r.prot && caps.priority) items.push({ label: 'Change priority…', icon: 'sliders', run: () => askPriority(r) });
    if (r.exe) items.push({ label: 'Open file location', icon: 'folder', run: () => reveal(r) });
    items.push({ label: 'Copy name', icon: 'copy', run: () => copy(r.name, 'Name') });
    if (!r.prot) items.push({ label: r.count > 1 ? `End all ${r.count}…` : 'End process…', icon: 'trash', destructive: true, run: () => askEnd(r) });
    return items;
  }

  // ------------------------------------------------------------------ detail sheet
  let detailKey = $state<string | null>(null);
  let forceAi = $state(false);
  let lastDetail = $state.raw<Row | null>(null);
  function findRow(key: string): Row | null {
    if (key.startsWith('g:')) return allApps.find((r) => r.key === key) ?? null;
    return live.find((r) => r.key === key) ?? null;
  }
  const detail = $derived(detailKey ? (findRow(detailKey) ?? (lastDetail?.key === detailKey ? lastDetail : null)) : null);
  $effect(() => {
    if (detail) lastDetail = detail;
  });

  function openDetail(r: Row, ai = false) {
    openKey = null;
    detailKey = r.key;
    lastDetail = r;
    forceAi = ai;
    detailOpen = true;
  }
  function openPid(pid: number) {
    const r = live.find((x) => x.pids[0] === pid) ?? procs.find((x) => x.pids[0] === pid);
    if (!r) {
      toast.show('That process is no longer running', { icon: 'info' });
      return;
    }
    haptic('tick');
    detailKey = r.key;
    lastDetail = r;
    forceAi = false;
  }

  // deep links: #/processes?pid=1234 · ?name=chrome.exe · &ai=1
  let linked = false;
  $effect(() => {
    if (linked || !loaded || !procs.length) return;
    linked = true;
    const pid = Number(params?.pid);
    const name = params?.name ? String(params.name).toLowerCase().replace(/\.exe$/, '') : null;
    let hit: Row | null = null;
    if (pid) {
      const p = procs.find((x) => x.pids[0] === pid) ?? null;
      const app = p && grouped ? allApps.find((a) => a.children && a.pids[0] === pid) : null;
      hit = app ?? p;
    } else if (name) hit = allApps.find((a) => a.label.toLowerCase() === name || a.title.toLowerCase() === name) ?? null;
    if (hit) openDetail(hit, params?.ai === '1');
    else if (pid || name) toast.show('That process is no longer running', { icon: 'info' });
  });

  // ------------------------------------------------------------------ first-visit swipe hint
  let peekKey = $state<string | null>(null);
  const peekReady = $derived(loaded && display.length > 0);
  $effect(() => {
    if (!peekReady || peekPref.get() || settings.reducedMotion) return;
    const t1 = setTimeout(() => {
      const first = display.find((r) => !r.prot && r.depth === 0);
      if (!first || frozen()) return;
      peekKey = first.key;
      peekPref.set(true);
      setTimeout(() => (peekKey = null), 1500);
    }, 2600);
    return () => clearTimeout(t1);
  });

  // ------------------------------------------------------------------ summary card
  const s = $derived(sys.value);
  const metric = $derived(sort === 'name' ? 'cpu' : sort);
  const used = $derived(
    !s ? null : metric === 'cpu' ? s.cpu.usage : metric === 'mem' ? s.mem.used : metric === 'gpu' ? (s.gpu?.[0]?.usage ?? null) : null,
  );
  const scale = $derived(metric === 'cpu' || metric === 'gpu' ? 100 : metric === 'mem' ? (s?.mem.total ?? null) : null);
  const baselined = $derived(Object.keys(baselines).length > 0);
  /** apps above their own baseline, most unusual first (for the card's verdict) */
  const unusual = $derived(
    [...anomalies]
      .map(([k, anomaly]) => ({ row: allApps.find((r) => keyName(r.name) === k), anomaly }))
      .filter((x): x is { row: Row; anomaly: Anomaly } => !!x.row)
      .sort((a, b) => b.anomaly.ratio - a.anomaly.ratio),
  );

  const aiData = $derived({
    total,
    cpu: s ? Math.round(s.cpu.usage) : null,
    mem_pct: s ? Math.round(s.mem.percent) : null,
    top_cpu: allApps.slice().sort((a, b) => b.cpu - a.cpu).slice(0, 5).map((r) => `${r.title} (${r.name}) ${r.cpu.toFixed(1)}%`),
    top_mem: allApps.slice().sort((a, b) => b.mem - a.mem).slice(0, 5).map((r) => `${r.title} ${memShort(r.mem)}`),
    top_gpu: gpuKnown ? allApps.filter((r) => (r.gpu ?? 0) > 1).sort((a, b) => (b.gpu ?? 0) - (a.gpu ?? 0)).slice(0, 3).map((r) => `${r.title} ${Math.round(r.gpu ?? 0)}%`) : undefined,
    unusual: unusual.map(({ row, anomaly }) => `${row.title} (${row.name}): ${times(anomaly.ratio)} its usual ${anomaly.kind === 'mem' ? 'memory' : 'CPU'}, ${anomaly.usual}`),
  });

  function filterTo(r: Row) {
    query = r.title;
    openKey = null;
  }

  const anim = $derived(settings.reducedMotion ? 0 : 1);
  const COLNAME: Record<ValueCol, string> = { cpu: 'CPU', mem: 'Mem', gpu: 'GPU', disk: 'Disk' };
</script>

<Page title="Processes" subtitle={loaded && !error ? `${total} running` : undefined} onrefresh={refresh}>
  {#snippet actions()}
    <span bind:this={optsBtn} class="optsbtn">
      <Button
        variant="plain"
        round
        icon="ellipsis"
        label="View options"
        onclick={() => {
          haptic('tick');
          menuOpen = !menuOpen;
        }}
      />
    </span>
  {/snippet}
  {#snippet header()}
    <div class="hdr">
      <SearchField bind:value={query} placeholder="Search app, .exe or PID" />
    </div>
  {/snippet}

  <div class="stack">
    {#if !q && loaded && procs.length}
      <TopBar
        apps={allApps}
        {sort}
        {used}
        {scale}
        stale={sys.stale || !!error}
        ai={{ topic: 'processes', title: 'Processes', data: aiData }}
        {unusual}
        {baselined}
        onpick={filterTo}
        onwhy={(r) => openDetail(r, true)}
        onend={askEnd}
      />
    {/if}

    {#if !loaded}
      <ListGroup>
        {#each Array(8) as _, i (i)}
          <div class="skrow"><Skeleton w="34px" h="34px" r="9px" /><div class="sklines"><Skeleton w="{40 + ((i * 17) % 40)}%" h="14px" /><Skeleton w="30%" h="11px" /></div></div>
        {/each}
      </ListGroup>
    {:else if error && !procs.length}
      <EmptyState icon={error.startsWith("Couldn't reach") ? 'wifi-off' : 'warning'} tone="warn" title="Couldn't load processes" body={error}>
        {#snippet action()}<Button variant="tinted" icon="refresh" onclick={refresh}>Try again</Button>{/snippet}
      </EmptyState>
    {:else if !display.length}
      <EmptyState icon="search" title={q ? `No results for “${query.trim()}”` : 'Nothing running'} body={q ? 'Try part of the name, the .exe, or a PID.' : undefined} compact>
        {#snippet action()}{#if q}<Button variant="tinted" onclick={() => (query = '')}>Clear search</Button>{/if}{/snippet}
      </EmptyState>
    {:else}
      {#if error}
        <p class="stalenote" transition:fade={{ duration: 160 * anim }}><Icon name="wifi-off" size={14} stroke={2.2} /> Couldn't refresh — showing the last list.</p>
      {/if}
      <ListGroup header={q ? `${shown.length} match${shown.length === 1 ? '' : 'es'}` : grouped ? 'Apps' : 'All processes'}>
        <div class="colhead" role="table" aria-label="Sort by column"><div class="chrow" role="row">
          <span class="ch-name" role="columnheader" aria-sort={sort === 'name' ? 'ascending' : 'none'}>
            <button class:on={sort === 'name'} onclick={() => { haptic('select'); setSort('name'); }} aria-label="Name{sort === 'name' ? ', sorted A to Z' : '. Sort by name'}">Name{#if sort === 'name'}<Icon name="chevron-down" size={11} stroke={2.8} />{/if}</button>
          </span>
          {#each cols as c (c)}
            <span class="ch c-{c}" role="columnheader" aria-sort={sort === c ? 'descending' : 'none'}>
              <button class:on={sort === c} onclick={() => { haptic('select'); setSort(c); }} aria-label="{SORT_LABEL[c]}{sort === c ? ', sorted highest first' : `. Sort by ${SORT_LABEL[c]}`}">
                {COLNAME[c]}{#if sort === c}<Icon name="chevron-down" size={11} stroke={2.8} />{/if}
              </button>
            </span>
          {/each}
        </div></div>
        <div class="rows" role="list" onpointerdowncapture={() => (touching = true)}>
          {#each display as r (r.key)}
            <div class="pitem" role="listitem" animate:flip={{ duration: 280 * anim, easing: cubicOut }}>
              <ProcRow
                row={r}
                {cols}
                {sort}
                open={openKey === r.key}
                busy={busyKeys.has(r.key)}
                peek={peekKey === r.key}
                anomaly={r.depth === 0 ? anomalyFor(r) : null}
                expanded={expanded.has(r.key)}
                menu={menuFor(r)}
                onopenchange={(o) => (openKey = o ? r.key : null)}
                onselect={() => openDetail(r)}
                onkill={() => kill(r, r.count > 1)}
                onaskend={() => askEnd(r)}
                onexpand={() => toggleExpand(r)}
                onanomaly={() => openDetail(r, true)}
              />
            </div>
          {/each}
        </div>
      </ListGroup>
      {#if !showAll && !q && order.length > LIMIT}
        <div class="more">
          <Button variant="tinted" full onclick={() => (showAll = true)}>Show all {order.length}</Button>
        </div>
      {/if}
      {#if hiddenSystem && !q}
        <button class="sysnote" onclick={() => { haptic('tick'); setSystem(true); }}>
          {hiddenSystem} system processes hidden · <span>Show</span>
        </button>
      {/if}
      {#if !q}
        <ListGroup>
          <ListRow icon="power" iconTint="warn" title="Startup Apps" subtitle="Choose what opens when you sign in" to="processes/startup" />
        </ListGroup>
      {/if}
    {/if}
  </div>
</Page>

<PullDownMenu bind:open={menuOpen} anchor={optsBtn} sections={menuSections} label="View options" />

<ActionSheet bind:open={sheetOpen} title={sheet.title} message={sheet.message} choices={sheet.choices} />

<DetailSheet
  bind:open={detailOpen}
  row={detail}
  anomaly={detail ? anomalyFor(detail) : null}
  baseline={detail ? baselines[keyName(detail.name)] : undefined}
  {forceAi}
  busy={detail ? busyKeys.has(detail.key) : false}
  {caps}
  onkill={kill}
  onsuspend={suspend}
  onrestart={askRestart}
  onreveal={reveal}
  onpriority={askPriority}
  onefficiency={setEfficiency}
  onsetpriority={setPriority}
  onopenpid={openPid}
  onexecuted={() => {
    detailOpen = false;
    refresh();
  }}
/>

<style>
  .hdr {
    padding-bottom: var(--sp-2);
  }
  .optsbtn {
    display: inline-flex;
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
  }
  .stack > :global(.group) {
    margin-bottom: 0;
    margin-top: var(--sp-2);
  }
  .rows {
    position: relative;
  }
  .pitem {
    position: relative;
    background: var(--surface);
  }
  /* a 44 px strip: every header is a full-height tap target */
  .colhead {
    display: flex;
    align-items: stretch;
    gap: 6px;
    height: 44px;
    padding: 0 var(--sp-4);
    border-bottom: 0.5px solid var(--separator);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .chrow {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 12px;
  }
  .chrow > span {
    display: flex;
  }
  .colhead button {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    width: 100%;
    height: 100%;
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
    text-transform: inherit;
    -webkit-tap-highlight-color: transparent;
  }
  .colhead button:active {
    opacity: 0.55;
  }
  .colhead button.on {
    color: var(--accent);
  }
  .ch-name {
    flex: 1;
    min-width: 0;
    padding-left: calc(34px + var(--sp-3));
  }
  .ch {
    flex-shrink: 0;
  }
  .ch button {
    justify-content: flex-end;
  }
  /* keep in sync with the cell widths in ProcRow.svelte */
  .c-cpu,
  .c-gpu {
    width: 38px;
  }
  .c-mem {
    width: 52px;
  }
  .c-disk {
    width: 54px;
  }
  .colhead :global(svg) {
    margin-right: -3px;
  }
  .skrow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 14px var(--sp-4);
  }
  .sklines {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .more {
    padding: 0 var(--sp-2);
  }
  .stalenote {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--warn);
  }
  .sysnote {
    align-self: center;
    min-height: 44px;
    padding: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    -webkit-tap-highlight-color: transparent;
  }
  .sysnote span {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
</style>
