<script lang="ts">
  import { untrack } from 'svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { PackageJob, UpgradeAllResponse, JobResponse } from '$lib/types/packages';
  import type { PowerState } from '$lib/types/system';
  import type { MinerStatus } from '$lib/types/miner';
  import type { AskContext, ProposedAction } from '$lib/core/ai';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import { took } from './everyday/cal';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import AiChips from './everyday/AiChips.svelte';
  import AiAnswer from './everyday/AiAnswer.svelte';
  import JobLog from './everyday/JobLog.svelte';
  import AppIcon from './everyday/packages/AppIcon.svelte';
  import PkgRow from './everyday/packages/PkgRow.svelte';
  import PkgSheet from './everyday/packages/PkgSheet.svelte';
  import PlanSheet from './everyday/packages/PlanSheet.svelte';
  import TonightSheet from './everyday/packages/TonightSheet.svelte';
  import RestartBanner from './everyday/packages/RestartBanner.svelte';
  import RunningCard from './everyday/packages/RunningCard.svelte';
  import { approx, bucketsOf, clock, hourLabel, impactOf, isLastNight, isSecurity, KIND_LABEL, lastRunLine, needsRestart, notesUrl, overnightItems, overnightParts, requestsFor, SCOPE_LABEL, secondsUntil, sizeLabel, verDiff, type Ignored, type Maintenance, type MgrX, type PkgX, type PlanItem, type TopicX } from './everyday/packages/model';

  let { params }: PageProps = $props();

  const pk = topic<TopicX>('packages');
  const pw = topic<PowerState>('power');
  const mn = topic<MinerStatus>('miner');
  const d = $derived(pk.value);
  const enabled = $derived(!caps.known || caps.has('packages'));
  const canPower = $derived(!caps.known || caps.has('power'));
  const aiOk = $derived(!caps.known || caps.has('ai'));
  const mining = $derived(mn.value?.state === 'mining');

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(id);
  });

  // ---------------------------------------------------------------- derived
  const managers = $derived((d?.managers ?? []).filter((m) => m.available));
  const winHost = $derived(managers.some((m) => m.id === 'winget' || m.id === 'winupdate'));
  const total = $derived(d?.total_updates ?? 0);
  const runningJobs = $derived(d?.jobs.filter((j) => j.status === 'running') ?? []);
  const allQueued = $derived(managers.filter((m) => m.updates.length && m.id !== 'winupdate'));
  const allCount = $derived(allQueued.reduce((n, m) => n + m.updates.filter((u) => !u.explicit).length, 0));
  const winUpd = $derived(managers.find((m) => m.id === 'winupdate' && m.updates.length));
  // one bucket split feeds every count on the page: hero breakdown, Update All, "Only the safe ones", the overnight row
  const bk = $derived(bucketsOf(managers));
  const plan = $derived(bk.plan);
  const nameOf = (id: string) => d?.managers.find((m) => m.id === id)?.name ?? id;
  const sideLabel = (m: MgrX) => (m.side === 'linux' ? (winHost ? 'WSL' : 'Linux') : null);
  /** "19 safe · 3 best tonight · 6 held back" (adds up to the badge) */
  const bucketParts = $derived(
    [
      { n: bk.safe.length, label: 'safe', tone: 'good' },
      { n: bk.tonight.length, label: 'best tonight', tone: 'cool' },
      { n: bk.held.length, label: 'held back', tone: 'warn' },
    ].filter((p) => p.n),
  );
  // iOS-style group footer under the hero: why Update All's number is smaller than the badge, in full sentences
  const heroNote = $derived.by(() => {
    if (allCount >= total) return '';
    const left = [winUpd ? `Windows Update (${bk.winupdate}) installs from its own section below` : '', bk.pinned ? `pinned apps (${bk.pinned}) wait until you update them yourself` : ''].filter(Boolean);
    const tail = left.length ? `: ${left.join('; ')}.` : '.';
    return `Update All installs ${allCount} of the ${total}${tail.replace(/^: ./, (s) => s.toUpperCase())}`;
  });
  // what Update All means for the PC, shown before the hold completes
  const allItems = $derived(allQueued.flatMap((m) => m.updates.filter((u) => !u.explicit).map((u) => ({ m, u }))));
  const impact = $derived(impactOf(allItems));
  const restartN = $derived(impact.restart.length);
  const minerPaused = $derived(
    runningJobs.some((j) => {
      const m = managers.find((x) => x.id === j.manager);
      return !!m?.updates.some((u) => u.stops_miner && (j.ids.length ? j.ids.includes(u.id) : !u.explicit));
    }),
  );
  const hasMiner = $derived(!!mn.value || managers.some((m) => m.kind === 'miner'));

  function rowState(m: MgrX, u: PkgX): 'idle' | 'current' | 'waiting' {
    const j = runningJobs.find((x) => x.manager === m.id);
    if (!j || !(j.ids.length ? j.ids.includes(u.id) : !u.explicit)) return 'idle';
    return j.current === u.name || j.current === u.id ? 'current' : 'waiting';
  }

  // ---------------------------------------------------------------- just updated (kept for a few minutes)
  // An installed update disappears from the topic; keep it in its group as "Updated to …" so the change is visible.
  const RECENT_MS = 4 * 60_000;
  let recent = $state<Record<string, { u: PkgX; ts: number }[]>>({});
  const prev = new Map<string, PkgX[]>();
  $effect(() => {
    if (!d) return;
    const ok = new Map<string, Set<string>>();
    for (const j of d.jobs) for (const r of j.results) if (r.ok) for (const p of r.pkgs) ok.set(j.manager, (ok.get(j.manager) ?? new Set()).add(p));
    const mgrs = d.managers;
    untrack(() => {
      let next: typeof recent | null = null;
      for (const m of mgrs) {
        for (const x of prev.get(m.id) ?? []) {
          if (m.updates.some((y) => y.id === x.id) || !ok.get(m.id)?.has(x.id)) continue;
          next ??= { ...recent };
          next[m.id] = [...(next[m.id] ?? []).filter((r) => r.u.id !== x.id), { u: x, ts: Date.now() }];
        }
        prev.set(m.id, m.updates);
      }
      if (next) recent = next;
    });
  });
  $effect(() => {
    const t = now;
    untrack(() => {
      if (!Object.values(recent).some((l) => l.some((r) => t - r.ts > RECENT_MS))) return;
      recent = Object.fromEntries(Object.entries(recent).map(([k, l]) => [k, l.filter((r) => t - r.ts <= RECENT_MS)]));
    });
  });
  const doneOf = (m: MgrX) => recent[m.id] ?? [];
  const groups = $derived(managers.filter((m) => m.updates.length || doneOf(m).length));
  const withUpd = $derived(managers.filter((m) => m.updates.length).length);
  const upToDate = $derived(managers.filter((m) => !m.updates.length && !doneOf(m).length));

  // ---------------------------------------------------------------- history
  let history = $state<PackageJob[] | null>(null);
  async function loadHistory() {
    try {
      history = await api.get<PackageJob[]>('/packages/history', { query: { limit: 8 } });
    } catch {
      history ??= [];
    }
  }
  let lastStatus: string | undefined;
  $effect(() => {
    const s = d?.job ? `${d.job.id}:${d.job.status}` : '';
    if (!d || s === lastStatus) return;
    lastStatus = s;
    void loadHistory();
  });

  // ---------------------------------------------------------------- actions
  let busy = $state<Record<string, boolean>>({});
  // a check you started: the result (or which source failed) comes back once `checking` clears
  let userCheck = false;
  async function check(manager?: string) {
    try {
      await api.post('/packages/check', manager ? { manager } : {});
      userCheck = true;
      haptic('tick');
    } catch (e) {
      haptic('error');
      toast.error(e, { action: { label: 'Retry', run: () => void check(manager) } });
    }
  }
  let wasChecking = false;
  $effect(() => {
    const c = !!d?.checking;
    if (wasChecking && !c && userCheck) {
      userCheck = false;
      untrack(() => {
        const bad = managers.filter((m) => m.error);
        if (bad.length) {
          haptic('warning');
          toast.warning(bad.length === 1 ? `Couldn’t check ${bad[0].name}` : `Couldn’t check ${bad.length} sources`, {
            detail: bad.length === 1 ? (bad[0].error ?? undefined) : bad.map((m) => m.name).join(', '),
            duration: 6000,
            action: { label: 'Retry', run: () => void check(bad.length === 1 ? bad[0].id : undefined) },
          });
        } else haptic('success');
      });
    }
    wasChecking = c;
  });
  async function copyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      haptic('light');
      toast.show('Copied', { icon: 'copy', detail: id, duration: 2000 });
    } catch {
      haptic('error');
      toast.warning('Couldn’t copy the ID', { detail: id });
    }
  }
  async function upgrade(m: MgrX, ids?: string[]) {
    const key = m.id + (ids?.join(',') ?? '*');
    busy[key] = true;
    try {
      await api.post<JobResponse>('/packages/upgrade', ids ? { manager: m.id, ids } : { manager: m.id });
      haptic('success');
      if (!ids) toast.show(`Updating ${m.name}…`, { icon: 'download' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy[key] = false;
    }
  }
  async function upgradeAll() {
    try {
      const r = await api.post<UpgradeAllResponse>('/packages/upgrade_all');
      haptic('success');
      const after = [restartN ? `${restartN} ${restartN === 1 ? 'needs' : 'need'} a restart after` : '', hasMiner && impact.pauseS ? `mining pauses ${approx(impact.pauseS)}` : ''].filter(Boolean).join(' · ');
      toast.show(`Updating ${r.managers.length} package manager${r.managers.length === 1 ? '' : 's'}…`, { icon: 'download', detail: after ? after.replace(/^./, (c) => c.toUpperCase()) : undefined });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  /** install the plan's safe updates: one job per manager */
  async function runPlan(items: PlanItem[], what = 'safe ') {
    let started = 0;
    for (const r of requestsFor(items)) {
      try {
        await api.post<JobResponse>('/packages/upgrade', r.ids ? { manager: r.manager, ids: r.ids } : { manager: r.manager });
        started += r.ids?.length ?? r.m.updates.length;
      } catch (e) {
        haptic('error');
        toast.error(e);
      }
    }
    if (started) {
      haptic('success');
      toast.show(`Installing ${started} ${what}${started === 1 ? 'update' : 'updates'}…`, { icon: 'download' });
    }
    return started;
  }
  let stopping = $state(false);
  $effect(() => {
    if (!runningJobs.length) stopping = false;
  });
  async function stop() {
    stopping = true;
    // a stopped job ends Update All too; `upgrade_all/cancel` (backend gap) makes that explicit
    if (d?.upgrade_all_running) await api.post('/packages/upgrade_all/cancel').catch(() => {});
    const res = await Promise.allSettled(runningJobs.map((j) => api.post(`/packages/jobs/${encodeURIComponent(j.id)}/cancel`)));
    const bad = res.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    if (bad) {
      stopping = false;
      toast.error(bad.reason);
    } else toast.show('Stopping after the current package…', { icon: 'stop' });
  }

  // skip a version / never update (backend gap: POST /packages/ignore, DELETE /packages/ignore/{manager}/{id})
  async function ignore(m: MgrX, u: PkgX, version: string | null) {
    try {
      await api.post('/packages/ignore', { manager: m.id, id: u.id, version });
      haptic('success');
      pkgOpen = false;
      toast.show(version ? `Skipping ${u.name} ${version}` : `${u.name} won’t be updated`, {
        icon: 'eye-off',
        action: { label: 'Undo', run: () => void unignore({ manager: m.id, id: u.id, name: u.name, version, since_ms: Date.now() }, true) },
      });
    } catch (e) {
      toast.error(e);
    }
  }
  async function unignore(g: Ignored, quiet = false) {
    busy['ig' + g.manager + g.id] = true;
    try {
      await api.del(`/packages/ignore/${encodeURIComponent(g.manager)}/${encodeURIComponent(g.id)}`);
      haptic('tick');
      if (!quiet) toast.show(`${g.name} is back in your updates`, { icon: 'download' });
    } catch (e) {
      toast.error(e);
    } finally {
      busy['ig' + g.manager + g.id] = false;
    }
  }

  // overnight window (backend gap: PUT /packages/maintenance)
  async function saveMaint(p: Partial<Maintenance>) {
    try {
      await api.put<Maintenance>('/packages/maintenance', p);
      haptic('tick');
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  // restart to finish (real: POST /power/restart {delay_s?}, POST /power/cancel)
  // idle → restarting (agent goes away) → back (agent reconnects) → dismissed
  let restartPhase = $state<'idle' | 'restarting' | 'back'>('idle');
  let wentDown = false;
  $effect(() => {
    if (restartPhase !== 'restarting') return;
    const stale = pk.stale;
    if (stale) wentDown = true;
    else if (wentDown || (d && !d.restart_required)) {
      untrack(() => {
        restartPhase = 'back';
        haptic('success');
      });
    }
  });
  // "Tonight at …" uses the overnight window's time (default 03:00)
  const nightAt = $derived(d?.maintenance?.at || '03:00');
  function nightDelay() {
    const [hh, mm] = nightAt.split(':').map(Number);
    return secondsUntil(Number.isFinite(hh) ? hh : 3, Number.isFinite(mm) ? mm : 0);
  }
  async function restartNow() {
    try {
      await api.post('/power/restart', {});
      wentDown = false;
      restartPhase = 'restarting';
      haptic('warning');
    } catch (e) {
      toast.error(e);
    }
  }
  async function restartTonight() {
    try {
      const delay = nightDelay();
      const r = await api.post<PowerState & { ok: boolean }>('/power/restart', { delay_s: delay });
      haptic('success');
      toast.success(`Your PC restarts at ${clock(r.scheduled?.at_ms ?? Date.now() + delay * 1000)}`, { icon: 'moon' });
    } catch (e) {
      toast.error(e);
    }
  }
  async function cancelRestart() {
    try {
      await api.post('/power/cancel');
      haptic('tick');
      toast.show('Restart cancelled');
    } catch (e) {
      toast.error(e);
    }
  }

  // ---------------------------------------------------------------- sheets
  let logOpen = $state(false);
  let logJob = $state<string | null>(null);
  function openLog(id: string) {
    pkgOpen = false;
    tonightOpen = false;
    logJob = id;
    logOpen = true;
  }
  let pkgOpen = $state(false);
  let sel = $state<{ m: MgrX; u: PkgX } | null>(null);
  let pkgAi = $state(0);
  function openPkg(m: MgrX, u: PkgX, ai = false) {
    sel = { m, u };
    pkgAi = ai ? Date.now() : 0;
    pkgOpen = true;
  }
  // keep the open sheet's manager in sync with live data (updates disappear once installed)
  const selLive = $derived(sel ? (managers.find((m) => m.id === sel!.m.id) ?? sel.m) : null);
  let planOpen = $state(false);
  let tonightOpen = $state(false);

  // deep links for screenshots / notifications: ?sheet=plan | tonight | pkg&id=… | log&job=… · ?ask=whatsnew | security
  let linked = false;
  $effect(() => {
    if (linked || !d) return;
    linked = true;
    untrack(() => {
      const s = params.sheet;
      if (s === 'plan') planOpen = true;
      else if (s === 'tonight' && d.maintenance) tonightOpen = true;
      else if (s === 'log' && params.job) openLog(params.job);
      else if (params.ask === 'whatsnew' || params.ask === 'security') pickAi(PROMPTS[params.ask === 'security' ? 1 : 0]);
      else if (s === 'pkg') {
        for (const m of managers) {
          const u = m.updates.find((x) => x.id === params.id || x.id.toLowerCase() === params.id?.toLowerCase());
          if (u) {
            openPkg(m, u, params.ai === '1');
            break;
          }
        }
      }
    });
  });

  // ---------------------------------------------------------------- AI
  const PROMPTS = [
    { label: 'What’s new?', question: 'Summarize what’s new in my pending updates, most interesting first, and pick up to 3 safe ones to install now.' },
    { label: 'Security fixes', question: 'Which of my pending updates contain security fixes I should install today? Pick up to 3 safe ones to install now.' },
  ];
  let aiQ = $state<{ label: string; question: string } | null>(null);
  let aiNonce = $state(0);
  let aiContext = $state<AskContext>({ topic: 'packages.updates' });
  let aiMode = $state<'whatsnew' | 'security'>('whatsnew');
  /** picks the answer proposed (`packages.upgrade {manager, ids}`); null until/unless the model sends any */
  let aiPicks = $state<PlanItem[] | null>(null);
  // no proposals (older agent / model skipped them): the deterministic plan's safe items stand in (snapshot at ask time)
  let aiFallback = $state<PlanItem[]>([]);
  let aiOff = $state<Record<string, boolean>>({});
  let aiRun = $state<'idle' | 'busy' | 'started'>('idle');
  /** apps the finished answer names, in reading order: tap one to open its sheet */
  let aiNamed = $state<PlanItem[]>([]);
  const VENDOR = /^(Microsoft|Google|Mozilla|ASUS|NVIDIA|Valve|Logitech|Adobe|Python Software Foundation)\s+/i;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function aliasesOf(u: PkgX): string[] {
    const out = new Set([u.name]);
    const short = u.name
      .replace(VENDOR, '')
      .replace(/\s*\(.*?\)\s*$/, '')
      .replace(/\s+(LTS|for Windows.*)$/i, '')
      .trim();
    if (short.length >= 3) out.add(short);
    if (u.id.length >= 4 && !/^[A-Z0-9]{10,}$/.test(u.id)) out.add(u.id);
    return [...out];
  }
  function namedIn(text: string): PlanItem[] {
    const hits: { it: PlanItem; at: number }[] = [];
    for (const m of managers)
      for (const u of m.updates) {
        let at = -1;
        for (const a of aliasesOf(u)) {
          const i = text.search(new RegExp(`(^|[^\\w.-])${esc(a)}(?![\\w-])`, 'i'));
          if (i >= 0 && (at < 0 || i < at)) at = i;
        }
        if (at >= 0) hits.push({ it: { m, u }, at });
      }
    return hits
      .sort((a, b) => a.at - b.at)
      .map((h) => h.it)
      .slice(0, 6);
  }
  /** short chip label: "VS Code", "Chrome", "Node.js" */
  const chipName = (u: PkgX) => (u.name.replace(VENDOR, '').replace(/\s*\(.*?\)\s*$/, '').replace(/\s+(LTS|for Windows.*)$/i, '').replace(/^Visual Studio Code$/, 'VS Code').trim() || u.name);
  function pickAi(p: { label: string; question: string }) {
    const safe = new Set(plan.run.map((i) => i.m.id + '\n' + i.u.id));
    aiMode = p.label === 'Security fixes' ? 'security' : 'whatsnew';
    // snapshot: AiAnswer re-asks whenever its context changes, and the topic changes every few seconds
    aiContext = {
      topic: 'packages.updates',
      title: 'Updates',
      data: {
        mode: aiMode,
        updates: managers.flatMap((m) =>
          m.updates.map((u) => ({ manager: m.id, manager_name: m.name, name: u.name, id: u.id, from: u.current, to: u.latest, source: u.source, detail: u.detail, security: isSecurity(u) || undefined, safe: safe.has(m.id + '\n' + u.id), restart: needsRestart(m, u) || undefined, pauses_mining: u.stops_miner || undefined })),
        ),
      },
    };
    aiPicks = null;
    aiFallback = (aiMode === 'security' ? plan.run.filter((i) => isSecurity(i.u)) : plan.run).slice(0, 3);
    aiOff = {};
    aiRun = 'idle';
    aiNamed = [];
    aiQ = p;
    aiNonce = Date.now();
  }
  function takeActions(list: ProposedAction[]) {
    const out: PlanItem[] = [];
    for (const a of list) {
      if (a.action !== 'packages.upgrade') continue;
      const m = managers.find((x) => x.id === a.args?.manager);
      const ids = Array.isArray(a.args?.ids) ? (a.args.ids as string[]) : [];
      for (const id of ids) {
        const u = m?.updates.find((x) => x.id === id);
        if (m && u && !out.some((o) => o.m.id === m.id && o.u.id === id)) out.push({ m, u });
      }
    }
    if (out.length) aiPicks = out.slice(0, 5);
  }
  const aiShown = $derived(aiPicks ?? aiFallback);
  const pickKey = (it: PlanItem) => it.m.id + '\n' + it.u.id;
  const aiChosen = $derived(aiShown.filter((it) => !aiOff[pickKey(it)]));
  const aiImpact = $derived(impactOf(aiChosen));
  function pickState(it: PlanItem): 'idle' | 'current' | 'waiting' | 'done' {
    const live = managers.find((m) => m.id === it.m.id);
    if (!live?.updates.some((x) => x.id === it.u.id)) return 'done';
    const s = rowState(live, it.u);
    return s === 'idle' && aiRun === 'started' ? 'waiting' : s;
  }
  const aiDone = $derived(aiRun === 'started' && aiChosen.every((it) => pickState(it) === 'done'));
  async function runPicks() {
    aiRun = 'busy';
    // the real agent's `packages.upgrade` action is POST /packages/upgrade {manager, ids}: run it directly so every pick
    // shares one job per manager (and the mock, which has no packages.upgrade action, behaves the same)
    const n = await runPlan(aiChosen, '');
    aiRun = n ? 'started' : 'idle';
  }

  // ---------------------------------------------------------------- display helpers
  const STATUS = {
    running: { icon: 'download', tint: 'accent', label: 'In progress' },
    success: { icon: 'check-circle', tint: 'good', label: 'Updated' },
    partial: { icon: 'warning', tint: 'warn', label: 'Some failed' },
    failed: { icon: 'error', tint: 'bad', label: 'Failed' },
    cancelled: { icon: 'close', tint: 'neutral', label: 'Cancelled' },
  } as const;
  const jobTitle = (j: PackageJob) => {
    const n = j.results.length || j.ids.length || j.steps_total;
    return `${nameOf(j.manager)} · ${n} ${n === 1 ? 'package' : 'packages'}`;
  };
  const groupFooter = (m: MgrX) =>
    m.error ??
    (m.id === 'winupdate'
      ? 'Installs through Windows Update. Some updates need a restart.'
      : [m.blurb, !m.features.upgrade_selected && m.updates.length > 1 ? `${m.name} updates everything at once.` : null].filter(Boolean).join('. ') || undefined);
  const maint = $derived(d?.maintenance ?? null);
  /** what tonight's window installs for the chosen scope: the same buckets as the hero, so "Safe only" reads 19 safe + 3 best tonight */
  const nightN = $derived(maint ? overnightItems(bk, maint.scope, maint.policy).length : 0);
  // last night's window (within ~a day): shown in the overnight row, linked to its log
  const lastNight = $derived(maint?.last_run && isLastNight(maint.last_run, now) ? maint.last_run : null);
  /** "3:00 AM · Safe only · 22 updates" / "19 safe + 3 best tonight" / mining / "Last night: 12 installed, 1 failed · Discord" */
  const nightSub = $derived.by(() => {
    if (!maint) return '';
    const scope = SCOPE_LABEL[maint.scope] ?? 'Safe only';
    const count = `${nightN} ${nightN === 1 ? 'update' : 'updates'}`;
    const when = maint.enabled && maint.next_ms ? `${clock(maint.next_ms)} · ${scope} · ${count}` : `Off · ${scope} · ${count} after ${hourLabel(maint.at)}`;
    const parts = nightN ? overnightParts(bk, maint.scope, maint.policy) : '';
    const mine = !hasMiner ? '' : maint.skip_mining ? 'Waits until mining stops' : maint.pause_miner ? `Pauses mining ~${Math.max(1, maint.pause_min ?? 10)} min, then resumes` : 'Mining keeps running';
    return [when, parts, mine, lastNight ? `Last night: ${lastRunLine(lastNight)}` : ''].filter(Boolean).join('\n');
  });
  const lastFailed = $derived(lastNight?.failed?.length ?? (lastNight && !lastNight.ok ? 1 : 0));
  /** the group header's Update / Update All: only when it does more than the row's own button (2+ installable,
   *  or the manager can only update everything at once). NVIDIA App (1 update) and Armoury Crate (1 + BIOS on Details) hide it. */
  function headerAll(m: MgrX) {
    const n = m.updates.filter((u) => !u.firmware && !u.explicit).length;
    if (n > 1) return true;
    if (!n) return false;
    const rowCanInstall = (m.features.upgrade_selected || m.updates.length === 1) && !m.updates.some((u) => u.truncated && !u.explicit);
    return !rowCanInstall;
  }
  const menuFor = (m: MgrX, u: PkgX) => {
    const notes = notesUrl(m, u);
    const canSingle = (m.features.upgrade_selected || m.updates.length === 1) && !u.truncated && !u.firmware;
    return [
      ...(canSingle ? [{ label: m.id === 'winupdate' ? 'Install' : 'Update', icon: 'download' as const, disabled: !!m.busy_job, run: () => void upgrade(m, [u.id]) }] : []),
      ...(aiOk ? [{ label: 'What changed?', icon: 'sparkle' as const, run: () => openPkg(m, u, true) }] : []),
      ...(notes ? [{ label: 'Release notes', icon: 'external' as const, run: () => void window.open(notes, '_blank', 'noopener') }] : []),
      ...(m.id !== 'winupdate' ? [{ label: `Skip ${u.latest}`, icon: 'eye-off' as const, run: () => void ignore(m, u, u.latest) }] : []),
      { label: 'Copy ID', icon: 'copy' as const, run: () => void copyId(u.id) },
    ];
  };
</script>

{#snippet checkBtn()}
  {#if d}
    <Button variant="plain" size="sm" icon="refresh" loading={d.checking} disabled={d.checking} label="Check for updates" onclick={() => check()}>Check</Button>
  {/if}
{/snippet}

<!-- the answer's picks as a confirm card (VPN-fix-plan style): untick any, then one tap installs them -->
{#snippet aiFooter()}
  {#if aiNamed.length}
    <div class="named">
      <p class="nmh">In this answer</p>
      <div class="nml" role="group" aria-label="Apps mentioned">
        {#each aiNamed as it (pickKey(it))}
          <Pressable class="nmc" haptic="tick" label="Open {it.u.name}" onclick={() => openPkg(it.m, it.u)}>
            <AppIcon manager={it.m.id} id={it.u.id} name={it.u.name} size={22} glyph={it.m.id === 'winupdate' ? (isSecurity(it.u) ? 'shield' : 'download') : undefined} tone={it.m.id === 'winupdate' ? (isSecurity(it.u) ? 'bad' : 'accent') : undefined} />
            <span class="nmn">{chipName(it.u)}</span>
            <span class="nmx" aria-hidden="true"><Icon name="chevron-right" size={13} stroke={2.4} /></span>
          </Pressable>
        {/each}
      </div>
    </div>
  {/if}
  {#if aiShown.length}
    <div class="picks">
      <p class="pkh">
        {#if aiRun === 'started'}
          {aiDone ? 'Updated' : 'Updating now'}
        {:else}
          Update {aiShown.length === 1 ? 'this' : `these ${aiShown.length}`} now
        {/if}
      </p>
      <div class="pkl" role="group" aria-label="Suggested updates">
        {#each aiShown as it (pickKey(it))}
          {@const st = pickState(it)}
          {@const on = !aiOff[pickKey(it)]}
          {@const v = verDiff(it.u.current, it.u.latest)}
          <Pressable
            class="pki"
            role="switch"
            pressed={on}
            disabled={aiRun !== 'idle' || st === 'done'}
            haptic="select"
            feedback="highlight"
            label="{it.u.name}, {it.u.current} to {it.u.latest}"
            onclick={() => (aiOff[pickKey(it)] = on)}
          >
            <AppIcon manager={it.m.id} id={it.u.id} name={it.u.name} size={32} done={st === 'done'} glyph={it.m.id === 'winupdate' ? (isSecurity(it.u) ? 'shield' : 'download') : undefined} tone={it.m.id === 'winupdate' ? (isSecurity(it.u) ? 'bad' : 'accent') : undefined} />
            <span class="pkt">
              <span class="pkn">{it.u.name}</span>
              <span class="pkv num">
                {#if st === 'done'}Updated to {it.u.latest}{:else}{#if v.base}<span class="pkb">{v.base} · </span>{/if}{v.from} → <b>{v.to}</b>{/if}
              </span>
            </span>
            <span class="pkx" aria-hidden="true">
              {#if st === 'done'}
                <span class="pok"><Icon name="check-circle" size={22} stroke={2} /></span>
              {:else if st === 'current'}
                <Spinner size={18} />
              {:else if st === 'waiting'}
                <span class="pwait"><Icon name="clock" size={18} stroke={2} /></span>
              {:else}
                <span class="box" class:on>{#if on}<Icon name="check" size={13} stroke={3} />{/if}</span>
              {/if}
            </span>
          </Pressable>
        {/each}
      </div>
      {#if aiRun !== 'started'}
        <Button full icon="download" haptic="medium" loading={aiRun === 'busy'} disabled={!aiChosen.length || aiRun === 'busy' || runningJobs.length > 0} onclick={runPicks}>
          {aiChosen.length ? `Update ${aiChosen.length === 1 ? aiChosen[0].u.name : aiChosen.length} Now` : 'Pick at least one'}
        </Button>
        <p class="pkf">
          {aiImpact.restart.length ? `${aiImpact.restart.length === 1 ? 'Needs' : `${aiImpact.restart.length} need`} a restart afterwards.` : 'No restart needed.'}
          {hasMiner ? (aiImpact.pauseS ? `Mining pauses ${approx(aiImpact.pauseS)}.` : 'Mining keeps running.') : ''}
          Nothing installs until you tap.
        </p>
      {/if}
    </div>
  {/if}
{/snippet}

<Page
  title="Updates"
  subtitle={d ? (d.checking ? 'Checking for updates…' : d.last_check_ms ? `Checked ${ago(d.last_check_ms, now)}` : 'Not checked yet') : undefined}
  actions={checkBtn}
  onrefresh={enabled ? () => check() : undefined}
>
  {#if !enabled}
    <EmptyState icon="package" title="Updates are off" body="Turn on the packages module in your PC’s AlwaysOn settings to manage app updates from here." />
  {:else if !d}
    <!-- mirrors the loaded page: hero card, its footer, then a group of app rows with an update capsule -->
    <div class="sk-hero surface" aria-hidden="true">
      <div class="hrow">
        <Skeleton w={56} h={56} r="16px" />
        <div class="skt"><Skeleton w="62%" h={20} r="7px" /><Skeleton w="40%" h={14} r="6px" /></div>
      </div>
      <div class="sk-imp"><Skeleton w={118} h={24} r="12px" /><Skeleton w={132} h={24} r="12px" /><Skeleton w={64} h={24} r="12px" /></div>
      <div class="hbtns"><Skeleton h={50} r="25px" /><Skeleton h={44} r="22px" /></div>
    </div>
    <div class="sk-foot" aria-hidden="true"><Skeleton w="78%" h={12} r="6px" /></div>
    <div class="sk-eye" aria-hidden="true"><Skeleton w={84} h={12} r="6px" /></div>
    <div class="sk-list surface" aria-label="Loading updates" role="status">
      {#each ['64%', '48%', '72%', '40%', '56%'] as w, i (i)}
        <div class="sk-row">
          <Skeleton w={40} h={40} r="10px" delay={200 + i * 40} />
          <div class="skt"><Skeleton {w} h={15} r="6px" delay={200 + i * 40} /><Skeleton w="34%" h={12} r="6px" delay={200 + i * 40} /></div>
          <Skeleton w={72} h={30} r="15px" delay={200 + i * 40} />
        </div>
      {/each}
    </div>
  {:else if !managers.length}
    <EmptyState icon="package" title="No package managers found" body="AlwaysOn couldn’t find winget, apt, npm, cargo or any other supported package manager on your PC." />
  {:else}
    {#if d.restart_required || restartPhase !== 'idle'}
      <RestartBanner
        rr={d.restart_required ?? null}
        scheduled={pw.value?.scheduled ?? null}
        {canPower}
        {mining}
        {now}
        phase={restartPhase}
        at={nightAt}
        stale={pk.stale && restartPhase === 'idle'}
        onrestart={restartNow}
        ontonight={restartTonight}
        oncancel={cancelRestart}
        ondismiss={() => (restartPhase = 'idle')}
      />
    {/if}

    <!-- hero -->
    <section class="hero surface" class:has-foot={!!(total && heroNote)} aria-label="Summary">
      {#if total}
        <div class="hrow">
          <span class="badge num">{total}</span>
          <div class="htxt">
            <h2>{total === 1 ? 'Update available' : 'Updates available'}</h2>
            {#if bucketParts.length > 1}
              <p class="bk">
                {#each bucketParts as p, i (p.label)}{#if i}<span class="bdot" aria-hidden="true"> · </span>{/if}<span class="bp tone-{p.tone}"><b class="num">{p.n}</b> {p.label}</span>{/each}
              </p>
            {/if}
            <p class="src">Across {withUpd} {withUpd === 1 ? 'source' : 'sources'}{allCount && impact.bytes ? ` · ${sizeLabel(impact.bytes)}` : ''}{d.checking ? ' · checking…' : ''}</p>
          </div>
        </div>
        {#if allCount && !d.upgrade_all_running && (restartN || (hasMiner && impact.pauseS))}
          <ul class="impact" aria-label="What Update All does">
            {#if restartN}<li class="warn"><Icon name="restart" size={13} stroke={2.4} />{restartN} {restartN === 1 ? 'needs' : 'need'} a restart</li>{/if}
            {#if hasMiner && impact.pauseS}<li><Icon name="pause" size={13} stroke={2.6} />Mining pauses {approx(impact.pauseS)}</li>{/if}
          </ul>
        {/if}
        <div class="hbtns">
          {#if d.upgrade_all_running}
            <Button full variant="gray" loading disabled>Updating everything…</Button>
          {:else}
            <HoldButton
              full
              icon="download"
              tone="accent"
              label={allCount ? `Update All (${allCount})` : 'Update All'}
              holdingLabel={restartN ? `Keep holding · ${restartN} restart${restartN === 1 ? '' : 's'} after` : 'Keep holding…'}
              disabled={!allCount || runningJobs.length > 0}
              onconfirm={upgradeAll}
            />
          {/if}
          {#if plan.run.length && (plan.hold.length || plan.later.length)}
            <Button full variant="plain" icon="shield" disabled={runningJobs.length > 0} onclick={() => (planOpen = true)}>Only the safe ones ({plan.run.length})</Button>
          {/if}
        </div>
      {:else}
        <div class="hrow">
          <span class="ok"><Icon name="check" size={26} stroke={2.6} /></span>
          <div class="htxt">
            <h2>{d.checking ? 'Checking for updates…' : 'You’re up to date'}</h2>
            <p>{managers.length} package {managers.length === 1 ? 'manager' : 'managers'}{d.last_check_ms ? ` · checked ${ago(d.last_check_ms, now)}` : ''}</p>
          </div>
        </div>
      {/if}
    </section>
    {#if total && heroNote}
      <p class="hfoot">{heroNote}</p>
    {/if}

    {#if runningJobs.length}
      <RunningCard jobs={runningJobs} {nameOf} all={d.upgrade_all_running} {minerPaused} {stopping} onlog={openLog} onstop={stop} />
    {/if}

    {#if maint}
      <ListGroup class="night-g">
        <ListRow title="Overnight updates" subtitle={nightSub} icon="moon" iconTint="cool" value={maint.enabled ? 'On' : undefined} chevron onclick={() => (tonightOpen = true)} />
        {#if lastNight?.job}
          <ListRow
            title="Last night’s log"
            icon={lastFailed ? 'warning' : 'check-circle'}
            iconTint={lastFailed ? 'warn' : 'good'}
            value={lastFailed ? `${lastFailed} failed` : 'All installed'}
            chevron
            onclick={() => openLog(lastNight.job!)}
          />
        {/if}
      </ListGroup>
    {/if}

    {#if total}
      <div class="chips"><AiChips prompts={PROMPTS} active={aiQ?.label} onpick={pickAi} /></div>
      {#if aiQ}
        <div class="ai"><AiAnswer context={aiContext} question={aiQ.question} title={aiQ.label} nonce={aiNonce} onclose={() => (aiQ = null)} onactions={takeActions} ontext={(t) => (aiNamed = namedIn(t))} footer={aiFooter} /></div>
      {/if}
    {/if}

    <!-- managers with updates -->
    {#each groups as m (m.id)}
      {@const mBusy = !!m.busy_job}
      {@const side = sideLabel(m)}
      <ListGroup class="pkg-g" footer={groupFooter(m)}>
        {#snippet action()}
          <div class="gh">
            <span class="gname">{m.name}</span>
            {#if side}<span class="side">{side}</span>{/if}
            {#if m.kind && m.kind !== 'apps' && m.kind !== 'dev' && m.kind !== 'system'}<span class="side">{KIND_LABEL[m.kind]}</span>{/if}
            <span class="gsp"></span>
            {#if mBusy}
              <Button variant="plain" size="sm" onclick={() => openLog(m.busy_job!)}>Progress</Button>
            {:else if headerAll(m)}
              <Button variant="plain" size="sm" loading={busy[m.id + '*']} onclick={() => upgrade(m)}>
                {m.id === 'winupdate' ? 'Install' : 'Update'}{m.updates.length > 1 ? ' All' : ''}
              </Button>
            {/if}
          </div>
        {/snippet}
        {#each m.updates as u (u.id)}
          <PkgRow {m} {u} state={rowState(m, u)} busy={busy[m.id + u.id]} locked={mBusy} menu={menuFor(m, u)} onopen={() => openPkg(m, u)} onupdate={() => upgrade(m, [u.id])} />
        {/each}
        {#each doneOf(m) as r (r.u.id)}
          <PkgRow {m} u={r.u} state="done" menu={[{ label: 'Copy ID', icon: 'copy', run: () => void copyId(r.u.id) }]} onopen={() => openPkg(m, r.u)} onupdate={() => {}} />
        {/each}
      </ListGroup>
    {/each}

    <!-- skipped -->
    {#if d.ignored?.length}
      <ListGroup header="Skipped" footer="Skipped versions come back when a newer one is out.">
        {#each d.ignored as g (g.manager + g.id)}
          <ListRow title={g.name} subtitle="{g.version ? `Skipping ${g.version}` : 'Never updated'} · {nameOf(g.manager)} · {ago(g.since_ms, now)}">
            {#snippet leading()}<AppIcon manager={g.manager} id={g.id} name={g.name} size={30} />{/snippet}
            {#snippet accessory()}
              <Button variant="plain" size="sm" loading={busy['ig' + g.manager + g.id]} onclick={() => unignore(g)}>Undo</Button>
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/if}

    <!-- up to date -->
    {#if upToDate.length}
      <ListGroup header={groups.length ? 'Up to date' : 'Package managers'}>
        {#each upToDate as m (m.id)}
          <ListRow
            title={m.name}
            subtitle={m.error ?? [m.version ? `v${m.version}` : null, sideLabel(m), m.features.check ? null : 'updates itself'].filter(Boolean).join(' · ')}
            icon={m.error ? 'warning' : m.checking ? 'refresh' : 'check'}
            iconTint={m.error ? 'warn' : m.checking ? 'neutral' : 'good'}
          >
            {#snippet accessory()}
              {#if m.checking}
                <Spinner size={18} />
              {:else if m.busy_job}
                <Button variant="plain" size="sm" onclick={() => openLog(m.busy_job!)}>Progress</Button>
              {:else if !m.features.check}
                <Button variant="tinted" size="sm" loading={busy[m.id + '*']} onclick={() => upgrade(m)}>Update</Button>
              {:else if m.error}
                <Button variant="plain" size="sm" onclick={() => check(m.id)}>Retry</Button>
              {/if}
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/if}

    <!-- history -->
    <ListGroup header="Recent activity">
      {#if history === null}
        <div class="hsk"><Skeleton w="60%" h={14} r="7px" /><Skeleton w="35%" h={12} r="6px" /></div>
      {:else if !history.length}
        <ListRow title="No updates installed yet" icon="history" iconTint="neutral" />
      {:else}
        {#each history as j (j.id)}
          {@const s = STATUS[j.status]}
          <ListRow
            title={jobTitle(j)}
            subtitle="{s.label} · {ago(j.finished_ms ?? j.started_ms, now)}{j.finished_ms ? ` · ${took(j.finished_ms - j.started_ms)}` : ''}"
            icon={s.icon}
            iconTint={s.tint}
            onclick={() => openLog(j.id)}
            chevron
          />
        {/each}
      {/if}
    </ListGroup>
  {/if}
</Page>

<PkgSheet
  bind:open={pkgOpen}
  bind:aiNonce={pkgAi}
  m={selLive}
  u={sel?.u ?? null}
  side={selLive ? sideLabel(selLive) : null}
  busy={!!sel && busy[sel.m.id + sel.u.id]}
  busyAll={!!sel && busy[sel.m.id + '*']}
  {mining}
  onupdate={() => (selLive && sel ? upgrade(selLive, [sel.u.id]) : undefined)}
  onupdateall={() => (selLive ? upgrade(selLive) : undefined)}
  onlog={openLog}
  onignore={(v) => (selLive && sel ? ignore(selLive, sel.u, v) : undefined)}
/>

<PlanSheet
  bind:open={planOpen}
  {managers}
  maintenance={maint}
  running={runningJobs.length > 0}
  onrun={runPlan}
  oninstall={(it) => upgrade(it.m, [it.u.id])}
  onopen={(it) => ((planOpen = false), openPkg(it.m, it.u))}
  ontonight={() => ((planOpen = false), (tonightOpen = true))}
/>

{#if maint}
  <TonightSheet bind:open={tonightOpen} mt={maint} {hasMiner} {now} count={nightN} parts={nightN ? overnightParts(bk, maint.scope, maint.policy) : ''} onsave={saveMaint} onlog={openLog} />
{/if}

<JobLog bind:open={logOpen} job={logJob} {nameOf} />

<style>
  .hero {
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    padding: var(--card-pad);
    margin-bottom: var(--sp-5);
  }
  .hrow {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .badge,
  .ok {
    flex: none;
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: 16px;
  }
  .badge {
    background: var(--accent);
    color: #fff;
    font-size: 28px;
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
  }
  .ok {
    background: color-mix(in oklch, var(--good) 16%, transparent);
    color: var(--good);
  }
  .htxt h2 {
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.01em;
  }
  .htxt p {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .hbtns {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 16px;
  }
  .hero.has-foot {
    margin-bottom: 0;
  }
  /* iOS Settings-style group footer under the hero card */
  .hfoot {
    padding: 7px var(--sp-4) 0;
    margin-bottom: var(--sp-5);
    font-size: var(--fs-footnote);
    line-height: 1.38;
    color: var(--label-3);
    text-wrap: pretty;
  }
  /* Update All roll-up: restarts, mining pause, download size */
  .htxt .bk {
    margin-top: 1px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .bk b {
    font-weight: var(--w-bold);
  }
  .bp.tone-good b {
    color: var(--good);
  }
  .bp.tone-cool b {
    color: var(--cool, var(--accent));
  }
  .bp.tone-warn b {
    color: color-mix(in oklch, var(--warn) 82%, var(--label));
  }
  .bdot {
    color: var(--label-3);
  }
  .htxt .src {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  /* Update All roll-up: one line that scrolls sideways rather than wrapping a lone chip */
  .impact {
    display: flex;
    flex-wrap: nowrap;
    gap: 6px;
    margin: 14px calc(-1 * var(--card-pad)) 0;
    padding: 0 var(--card-pad);
    list-style: none;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .impact::-webkit-scrollbar {
    display: none;
  }
  .impact li {
    flex: none;
  }
  .impact li {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 9px;
    border-radius: 12px;
    background: var(--fill);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    white-space: nowrap;
  }
  .impact li.warn {
    background: color-mix(in oklch, var(--warn) 15%, transparent);
    color: color-mix(in oklch, var(--warn) 78%, var(--label));
  }
  .impact + .hbtns {
    margin-top: 12px;
  }
  :global(.night-g .sub) {
    white-space: pre-line;
    line-height: 1.35;
  }

  /* apps the answer names: tap to open */
  .named {
    margin-top: 12px;
  }
  .nmh {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    margin-bottom: 6px;
  }
  .nml {
    display: flex;
    gap: 6px;
    margin: 0 calc(-1 * var(--card-pad));
    padding: 0 var(--card-pad) 2px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .nml::-webkit-scrollbar {
    display: none;
  }
  .nml :global(.nmc) {
    flex: none;
    display: inline-flex !important;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 0 10px 0 8px;
    border-radius: 22px;
    background: var(--fill);
  }
  .nmn {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
  }
  .nmx {
    display: grid;
    color: var(--label-3);
  }

  /* AI picks */
  .picks {
    margin-top: 14px;
    padding-top: 12px;
    border-top: 0.5px solid var(--separator);
  }
  .pkh {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    margin-bottom: 4px;
  }
  .pkl {
    display: flex;
    flex-direction: column;
    margin: 0 -8px 10px;
  }
  .pkl :global(.pki) {
    display: flex !important;
    align-items: center;
    gap: 11px;
    min-height: 52px;
    padding: 6px 8px;
    border-radius: 12px;
    text-align: left;
  }
  .pkt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .pkn {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pkv {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pkv b {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .pkb {
    color: var(--label-3);
  }
  .pkx {
    flex: none;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
  }
  .box {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 1.5px solid var(--label-4, var(--separator));
    display: grid;
    place-items: center;
    color: #fff;
    transition:
      background-color var(--dur-fast, 0.15s) ease,
      border-color var(--dur-fast, 0.15s) ease;
  }
  .box.on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .pok {
    color: var(--good);
    display: grid;
  }
  .pwait {
    color: var(--label-3);
    display: grid;
  }
  .pkf {
    margin-top: 8px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
    text-wrap: balance;
  }

  /* loading skeleton (mirrors the hero + rows) */
  .sk-hero {
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    padding: var(--card-pad);
  }
  .skt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .sk-imp {
    display: flex;
    gap: 6px;
    margin-top: 14px;
  }
  .sk-imp + .hbtns {
    margin-top: 12px;
  }
  .sk-foot {
    padding: 9px var(--sp-4) 0;
    margin-bottom: var(--sp-5);
  }
  .sk-eye {
    padding: 0 var(--sp-4) 8px;
  }
  .sk-list {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .sk-row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 64px;
    padding: 10px var(--card-pad);
    position: relative;
  }
  .sk-row + .sk-row::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--card-pad) + 52px);
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  .chips {
    margin-bottom: var(--sp-5);
  }
  .ai {
    margin-bottom: var(--sp-5);
  }

  .gh {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    margin: -6px 0;
  }
  .gname {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .side {
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--fill);
    font-size: var(--fs-caption2);
    font-weight: var(--w-bold);
    color: var(--label-2);
  }
  .gsp {
    flex: 1;
  }
  :global(.pkg-g > .gh > .ga) {
    flex: 1;
  }
  .hsk {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px var(--card-pad);
  }
</style>
