<!--
  Shortcuts: one-tap action lists you run yourself (iOS Shortcuts-style grid).
  Tap a tile to run it: real per-step progress streamed from the agent, with the current step as the
  meta line ("Dimming the screen…"), a Live Activity banner for long runs (<ShortcutActivity>) and Undo
  afterwards for reversible shortcuts. Shortcuts with ask-at-run steps ask for those values first.
  ⋯ / long-press for Pin, Copy Link, Run on a Schedule…, Add to Home Screen / iOS Shortcuts and more ·
  Edit to jiggle, drag (or ←/→) to reorder, Select several to recolor or delete · pinned tiles wear a pin badge
  (pins feed Home and the app-icon shortcuts) · − / Delete confirm in an action sheet, then remove optimistically
  with Undo · "Suggested for You" routines Gemini noticed in the timeline · search once the list grows, sections past 12.
  Deep links: ?new=1 · ?edit=<id> · ?run=<id> · ?ai=<text>
-->
<script lang="ts" module>
  const ENTER_KEY = 'ao.shortcuts.entered';
  /** the grid's entrance plays once per session */
  function firstVisit() {
    try {
      return !sessionStorage.getItem(ENTER_KEY);
    } catch {
      return false;
    }
  }
</script>

<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { flip } from 'svelte/animate';
  import { scale, fade } from 'svelte/transition';
  import type { PageProps } from '$lib/router/routes';
  import type { ActionSpec } from '$lib/types/core';
  import type { RunResult, Shortcut, ShortcutInput, ShortcutsTopic } from '$lib/types/extras';
  import type { AudioState, DisplayState, MediaState } from '$lib/types/desktop';
  import type { PerfState } from '$lib/types/system';
  import type { MinerStatus } from '$lib/types/miner';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { listActions } from '$lib/core/actions';
  import { topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { clock, failureSentence, since as ago } from './automation/failure';
  import { remedyFor, type Remedy } from './automation/diagnose';
  import { takeShortcutSeed } from './automation/automation-suggestions.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import AiComposer from './automation/AiComposer.svelte';
  import ShortcutEditor from './automation/ShortcutEditor.svelte';
  import ShortcutTile from './automation/ShortcutTile.svelte';
  import ShortcutShare from './automation/ShortcutShare.svelte';
  import ShortcutActivity from './automation/ShortcutActivity.svelte';
  import ShortcutAsk from './automation/ShortcutAsk.svelte';
  import ShortcutPatterns from './automation/ShortcutPatterns.svelte';
  import EditorActionSheet from './automation/EditorActionSheet.svelte';
  import RunDetail from './automation/RunDetail.svelte';
  import { GROUPS, PALETTE, isDangerous, metaFor, stepTitle, swatchFor, tileIcon } from './automation/catalog';
  import { Reorder } from './automation/reorder.svelte.js';
  import { copyText, draftShortcut, isReversible, restoreSnapshot, runLink, takeSnapshot } from './automation/shortcutRun';
  import { activity, applyInputs, asksAtRun, failedStep, runShortcut, type RunInputs } from './automation/shortcut-activity.svelte.js';
  import { pins, syncManifestShortcuts } from './automation/shortcut-pins.svelte.js';
  import { asSuggestion, findPatterns, patterns as patternStore, shortcutPrompt, type Pattern } from './automation/shortcut-patterns.svelte.js';

  let { params }: PageProps = $props();

  const live = topic<ShortcutsTopic>('shortcuts');
  let fetched = $state<Shortcut[] | null>(null);
  let fetchedAt = $state(0);
  let loadError = $state(false);
  let specs = $state<ActionSpec[]>([]);
  /** optimistic order while a PUT /shortcuts/order is in flight */
  let localOrder = $state<string[] | null>(null);
  /** optimistically deleted while the DELETE is in flight (a live push mid-flight can't bring them back) */
  let deleting = $state<string[]>([]);

  const raw = $derived.by<Shortcut[] | null>(() => {
    const t = live.value;
    const src = t && (!fetched || live.ts >= fetchedAt) ? t.shortcuts : fetched;
    return src && deleting.length ? src.filter((s) => !deleting.includes(s.id)) : src;
  });
  const list = $derived.by(() => {
    if (!raw) return null;
    const sorted = [...raw].sort((a, b) => a.order - b.order || a.created_ms - b.created_ms);
    if (!localOrder) return sorted;
    const idx = (id: string) => (localOrder!.indexOf(id) < 0 ? 999 : localOrder!.indexOf(id));
    return sorted.sort((a, b) => idx(a.id) - idx(b.id));
  });
  const byId = $derived(new Map((list ?? []).map((s) => [s.id, s])));
  const ids = $derived((list ?? []).map((s) => s.id));
  const names = $derived(Object.fromEntries((list ?? []).map((s) => [s.id, s.name])));
  const stale = $derived(!!list && live.stale);

  const gated = $derived(caps.known && !caps.has('shortcuts'));
  const aiOn = $derived(!caps.known || caps.has('ai'));

  // live state, read before a run so Undo can put things back (kept subscribed while the page is open)
  const audioT = topic<AudioState>('audio');
  const displayT = topic<DisplayState>('display');
  const perfT = topic<PerfState>('perf');
  const minerT = topic<MinerStatus>('miner');
  const mediaT = topic<MediaState>('media');
  const liveState = () => ({ audio: audioT.value, display: displayT.value, perf: perfT.value, miner: minerT.value, media: mediaT.value });
  $effect(() => {
    void liveState();
  });

  async function load() {
    loadError = false;
    try {
      const r = await api.get<ShortcutsTopic>('/shortcuts');
      fetched = r.shortcuts;
      fetchedAt = Date.now();
    } catch {
      if (!list) loadError = true;
    }
  }

  onMount(() => {
    void load();
    listActions()
      .then((s) => (specs = s))
      .catch(() => {});
  });

  function upsertLocal(s: Shortcut) {
    const merge = (arr: Shortcut[]) => (arr.some((x) => x.id === s.id) ? arr.map((x) => (x.id === s.id ? s : x)) : [...arr, s]);
    if (fetched) fetched = merge(fetched);
    live.patch((t) => ({ ...t, shortcuts: merge(t.shortcuts) }));
  }
  function removeLocal(id: string) {
    if (fetched) fetched = fetched.filter((x) => x.id !== id);
    live.patch((t) => ({ ...t, shortcuts: t.shortcuts.filter((x) => x.id !== id) }));
  }

  // ---------------------------------------------------------------- entrance (first visit this session only)
  let entering = $state(firstVisit());
  const hasList = $derived(!!list?.length);
  $effect(() => {
    if (!hasList || !entering) return;
    try {
      sessionStorage.setItem(ENTER_KEY, '1');
    } catch {
      /* private mode */
    }
    const n = untrack(() => list?.length ?? 0);
    const t = setTimeout(() => (entering = false), 360 + (n + 1) * 20);
    return () => clearTimeout(t);
  });

  // ---------------------------------------------------------------- pins (local to this device)
  function togglePin(s: Shortcut) {
    const on = pins.toggle(s.id);
    haptic('select');
    toast.show(on ? `Pinned “${s.name}”` : `Unpinned “${s.name}”`, { icon: on ? 'pin' : 'pin-off', detail: on ? 'It’s one tap away on Home and from the app icon.' : undefined, duration: 2600 });
  }
  // pinned shortcuts also become app-icon shortcuts (long-press the installed app)
  let manifestFor = '';
  $effect(() => {
    if (!list) return;
    const key = pins.ids.join() + '|' + list.map((s) => s.id + s.name).join();
    if (key === manifestFor) return;
    manifestFor = key;
    void syncManifestShortcuts(list);
  });

  // first-run explainer for the shield badge: a note above the grid (it never pushes tiles around)
  const TIP_KEY = 'ao.shortcuts.shieldTip';
  let tipSeen = $state(!!localStorage.getItem(TIP_KEY));
  function dismissTip() {
    tipSeen = true;
    localStorage.setItem(TIP_KEY, String(Date.now()));
    haptic('light');
  }

  // ---------------------------------------------------------------- running (real per-step progress, kept in `activity`)
  function tap(s: Shortcut) {
    if (editing) return;
    if (asksAtRun(s)) return askInputs(s);
    if (s.dangerous) return askConfirm(s);
    void run(s);
  }

  async function run(s: Shortcut, confirm = false, inputs?: RunInputs) {
    if (activity.runs[s.id]?.phase === 'run') return;
    haptic('medium');
    const steps = inputs ? applyInputs(s.actions, inputs) : s.actions;
    const snap = isReversible(steps) ? takeSnapshot(steps, liveState()) : null;
    try {
      const res = await runShortcut(s, { confirm, inputs, specs, names });
      const result: RunResult = res ?? { ok: true, ts: Date.now(), duration_ms: 0, reason: 'manual', steps: [] };
      if (res) upsertLocal({ ...s, last_run_ms: res.ts, last_result: res });
      if (result.ok) {
        haptic('success');
        if (snap) toast.undo(`${s.name} ran`, () => void undo(s, snap), { icon: 'check-circle', duration: 6000 });
      } else {
        haptic('error');
        toast.show(`“${s.name}” didn’t finish`, {
          kind: 'error',
          icon: 'warning',
          detail: failedStep(result, specs),
          duration: 5200,
          action: { label: 'Details', run: () => showRun(s, result) },
        });
      }
    } catch (e) {
      haptic('error');
      if (e instanceof ApiError && String(e.code) === 'confirm_required') {
        delete activity.runs[s.id];
        askConfirm(s);
      } else toast.error(e, { detail: `“${s.name}” couldn’t start.` });
    }
  }

  async function undo(s: Shortcut, snap: NonNullable<ReturnType<typeof takeSnapshot>>) {
    try {
      const n = await restoreSnapshot(snap);
      haptic('success');
      toast.success(`Put back ${n === 1 ? 'the setting' : `${n} settings`}`, { icon: 'history', detail: `As they were before “${s.name}”.` });
    } catch (e) {
      haptic('error');
      toast.error(e, { detail: 'Couldn’t put everything back.' });
    }
  }

  // protected shortcuts: hold to confirm
  let confirmOpen = $state(false);
  let confirmOf = $state<Shortcut | null>(null);
  const protectedSteps = $derived(confirmOf ? confirmOf.actions.filter((a) => isDangerous(a.action, specs)) : []);
  function askConfirm(s: Shortcut) {
    haptic('warning');
    confirmOf = s;
    confirmOpen = true;
  }

  // ask-at-run: values the shortcut's steps leave open
  let askOpen = $state(false);
  let askOf = $state<Shortcut | null>(null);
  function askInputs(s: Shortcut) {
    haptic('light');
    askOf = s;
    askOpen = true;
  }

  // run detail
  let runOpen = $state(false);
  let runOf = $state<{ s: Shortcut; res: RunResult } | null>(null);
  function showRun(s: Shortcut, res: RunResult | null = s.last_result) {
    if (!res) return;
    runOf = { s, res };
    runOpen = true;
  }

  /** last run failed: floated into Needs Attention (top of the page) with a one-tap Fix…, like Automations */
  const failing = (s: Shortcut) => !!s.last_result && !s.last_result.ok;
  const attention = $derived((list ?? []).filter(failing).sort((a, b) => (b.last_run_ms ?? 0) - (a.last_run_ms ?? 0)));

  /** Needs Attention: when the diagnosis has a one-tap remedy (restart the app the error names, restart the miner) */
  let remedying = $state<string | null>(null);
  async function applyRemedy(s: Shortcut, rem: Remedy) {
    if (remedying) return;
    haptic('medium');
    remedying = s.id;
    try {
      const r = await rem.run();
      haptic('success');
      toast.success(r.message, { detail: r.detail, duration: 6000, action: { label: 'Run Again', run: () => tap(s) } });
    } catch (e) {
      haptic('error');
      toast.error(e, { action: { label: 'Details', run: () => showRun(s) } });
    } finally {
      remedying = null;
    }
  }

  /** apply one of Gemini's one-tap fixes from the run sheet: saved straight to the shortcut */
  async function applyFix(input: { actions?: ShortcutInput['actions'] }) {
    if (!runOf) return;
    const cur = runOf;
    try {
      const s = await api.put<Shortcut>(`/shortcuts/${encodeURIComponent(cur.s.id)}`, bodyOf(cur.s, input.actions ? { actions: input.actions } : {}));
      upsertLocal(s);
      runOf = { s, res: cur.res };
      haptic('success');
      toast.success('Fix applied', { detail: 'It’s used the next time you run it.' });
    } catch (e) {
      haptic('error');
      toast.error(e);
      throw e;
    }
  }

  const recent = $derived(
    (list ?? [])
      .filter((s) => s.last_run_ms && s.last_result && !failing(s))
      .sort((a, b) => (b.last_run_ms ?? 0) - (a.last_run_ms ?? 0))
      .slice(0, 3),
  );
  /** 'Finished · 3 actions · 10:53 PM' (the precise time lives in the subtitle, not a heavy trailing value) */
  function resultLine(s: Shortcut) {
    const r = s.last_result!;
    const at = s.last_run_ms ? ` · ${clock(s.last_run_ms)}` : '';
    if (r.ok) return `Finished · ${s.actions.length === 1 ? '1 action' : `${s.actions.length} actions`}${at}`;
    const bad = r.steps.find((x) => !x.ok);
    return (bad ? `Stopped at ${metaFor(bad.action, specs).title}` : 'Didn’t finish') + at;
  }

  /** edit mode (jiggle, drag to reorder, multi-select) */
  let editing = $state(false);

  // ---------------------------------------------------------------- search + sections
  let query = $state('');
  const q = $derived(query.trim().toLowerCase());
  const showSearch = $derived(!!list && list.length >= 6 && !editing);
  const matches = (s: Shortcut) => !q || s.name.toLowerCase().includes(q) || s.actions.some((a) => stepTitle(a, specs).toLowerCase().includes(q));
  const shown = $derived(editing || !q ? null : (list ?? []).filter(matches));
  /** past 12 shortcuts, group by what each one mostly does */
  const sections = $derived.by(() => {
    if (!list || list.length <= 12 || editing || q) return null;
    const by = new Map<string, Shortcut[]>();
    for (const s of list) {
      const counts = new Map<string, number>();
      for (const a of s.actions) {
        const g = metaFor(a.action, specs).group;
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
      const top = [...counts].sort((x, y) => y[1] - x[1])[0]?.[0];
      const title = GROUPS.find((g) => g.id === top)?.title ?? 'Other';
      by.set(title, [...(by.get(title) ?? []), s]);
    }
    return [...by];
  });
  /** the shield note shows above the plain grid while it has a protected tile */
  const tipFor = $derived(!tipSeen && !editing && !shown && !sections ? (list?.find((s) => s.dangerous)?.id ?? null) : null);

  // ---------------------------------------------------------------- edit mode, reorder, multi-select
  let selecting = $state(false);
  let selected = $state<string[]>([]);
  /** VoiceOver: "Moved Movie night to position 3" */
  let announce = $state('');
  function setEditing(on: boolean) {
    editing = on;
    selecting = false;
    selected = [];
    if (on) query = '';
    haptic(on ? 'medium' : 'success');
    announce = on ? 'Editing. Drag a shortcut, or use the left and right arrow keys, to move it.' : 'Done editing';
  }
  function toggleSelect(id: string) {
    selected = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
    haptic('select');
  }
  /** the one item that moved between two orders (for a swap, the one we nudged) */
  function movedOf(prev: string[], next: string[], hint?: string) {
    if (hint) return hint;
    return next.find((id, i) => prev.indexOf(id) !== i && prev.filter((x) => x !== id).join() === next.filter((x) => x !== id).join());
  }
  let nudged: string | undefined;
  const r = new Reorder({
    commit: async (next) => {
      const moved = movedOf(ids, next, nudged);
      nudged = undefined;
      if (moved) announce = `Moved ${byId.get(moved)?.name ?? 'shortcut'} to position ${next.indexOf(moved) + 1} of ${next.length}`;
      localOrder = next;
      try {
        const t = await api.put<ShortcutsTopic>('/shortcuts/order', { ids: next });
        fetched = t.shortcuts;
        fetchedAt = Date.now();
        live.patch(() => t);
      } catch (e) {
        haptic('error');
        announce = 'The order wasn’t saved';
        toast.error(e, { detail: 'The order wasn’t saved.' });
      } finally {
        localOrder = null;
      }
    },
  });
  const view = $derived(r.view(ids));

  function editUp(e: PointerEvent, s: Shortcut) {
    const dragged = !!r.drag;
    r.up(e);
    if (!dragged && e.type === 'pointerup') openEdit(s);
  }
  function editKey(e: KeyboardEvent, id: string) {
    const dir = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    nudged = id;
    r.nudge(ids, id, dir);
  }

  /** stable per-tile jiggle phase + period so tiles never move in sync */
  function jiggleVars(id: string) {
    let h = 7;
    for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
    h = Math.abs(h);
    return `--jd: -${((h % 997) / 997) * 0.6}s; --jdur: ${0.25 + ((h >> 4) % 9) * 0.012}s`;
  }

  const bodyOf = (s: Shortcut, patch: Partial<ShortcutInput> = {}): ShortcutInput => ({ name: s.name, icon: s.icon, color: s.color, actions: $state.snapshot(s.actions), order: s.order, ...patch });

  async function recolorSelected(hex: string) {
    const items = selected.map((id) => byId.get(id)).filter((s): s is Shortcut => !!s && s.color !== hex);
    if (!items.length) {
      haptic('tick');
      return;
    }
    haptic('select');
    // snapshot first: Undo puts every color back exactly as it was
    const before = items.map((s) => $state.snapshot(s) as Shortcut);
    before.forEach((s) => upsertLocal({ ...s, color: hex }));
    const res = await Promise.allSettled(before.map((s) => api.put<Shortcut>(`/shortcuts/${encodeURIComponent(s.id)}`, bodyOf(s, { color: hex }))));
    const ok: Shortcut[] = [];
    res.forEach((x, i) => {
      if (x.status === 'fulfilled') {
        upsertLocal(x.value);
        ok.push(before[i]);
      } else upsertLocal(before[i]);
    });
    const bad = res.length - ok.length;
    if (!ok.length) {
      haptic('error');
      toast.error(new Error('The colors weren’t changed'));
      return;
    }
    haptic('success');
    toast.undo(`Recolored ${ok.length === 1 ? `“${ok[0].name}”` : `${ok.length} shortcuts`}`, () => void restoreColors(ok), {
      icon: 'check',
      detail: bad ? `${bad} couldn’t be changed.` : undefined,
    });
  }
  async function restoreColors(items: Shortcut[]) {
    items.forEach((s) => upsertLocal(s));
    const res = await Promise.allSettled(items.map((s) => api.put<Shortcut>(`/shortcuts/${encodeURIComponent(s.id)}`, bodyOf(s))));
    res.forEach((x) => x.status === 'fulfilled' && upsertLocal(x.value));
    if (res.some((x) => x.status === 'rejected')) toast.warning('Some colors couldn’t be put back');
    else haptic('success');
  }

  async function deleteSelected() {
    const items = selected.map((id) => byId.get(id)).filter((s): s is Shortcut => !!s);
    const res = await Promise.allSettled(items.map((s) => api.del(`/shortcuts/${encodeURIComponent(s.id)}`)));
    const gone = items.filter((_, i) => res[i].status === 'fulfilled');
    gone.forEach((s) => removeLocal(s.id));
    selected = [];
    if (!gone.length) {
      haptic('error');
      toast.error(new Error('Nothing was deleted'));
      return;
    }
    haptic('success');
    toast.undo(`Deleted ${gone.length === 1 ? `“${gone[0].name}”` : `${gone.length} shortcuts`}`, () => {
      for (const s of gone)
        api
          .post<Shortcut>('/shortcuts', bodyOf(s))
          .then(upsertLocal)
          .catch((e) => toast.error(e));
    });
    if (list && list.length === 0) setEditing(false);
  }

  // ---------------------------------------------------------------- editor / CRUD
  let editorOpen = $state(false);
  let editingShortcut = $state<Shortcut | null>(null);
  let seed = $state<ShortcutInput | null>(null);
  let composer = $state<{ clear: () => void }>();
  let fromAi = false;
  let menus = $state<Record<string, { show: () => void }>>({});

  function openNew(s: ShortcutInput | null = null) {
    editingShortcut = null;
    seed = s;
    editorOpen = true;
  }
  function openEdit(s: Shortcut) {
    editingShortcut = s;
    seed = null;
    editorOpen = true;
  }
  function saved(s: Shortcut) {
    upsertLocal(s);
    if (fromAi) composer?.clear();
    fromAi = false;
  }

  async function duplicate(s: Shortcut) {
    try {
      const copy = await api.post<Shortcut>('/shortcuts', { name: `${s.name} copy`, icon: s.icon, color: s.color, actions: $state.snapshot(s.actions) });
      upsertLocal(copy);
      haptic('success');
      toast.success('Duplicated', { icon: 'copy' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  async function remove(s: Shortcut) {
    // optimistic: the tile scales out and its neighbours flip into place now; it comes back if the server says no
    deleting = [...deleting, s.id];
    removeLocal(s.id);
    haptic('success');
    if (list && list.length === 0 && editing) setEditing(false);
    const req = api.del(`/shortcuts/${encodeURIComponent(s.id)}`);
    toast.undo(`Deleted “${s.name}”`, async () => {
      try {
        await req;
      } catch {
        return; // never deleted: the rollback below already put it back
      }
      restore(s);
    });
    try {
      await req;
    } catch (e) {
      upsertLocal(s);
      haptic('error');
      toast.error(e, { detail: `“${s.name}” wasn’t deleted.` });
    } finally {
      deleting = deleting.filter((id) => id !== s.id);
    }
  }
  function restore(s: Shortcut) {
    api
      .post<Shortcut>('/shortcuts', bodyOf(s))
      .then((back) => {
        haptic('success');
        upsertLocal(back);
      })
      .catch((e) => toast.error(e, { detail: `“${s.name}” couldn’t be put back.` }));
  }

  // − in edit mode and Delete in the ⋯ menu confirm first (iOS action sheet)
  let delOpen = $state(false);
  let delOf = $state<Shortcut | null>(null);
  function askRemove(s: Shortcut) {
    haptic('warning');
    delOf = s;
    delOpen = true;
  }

  // ---------------------------------------------------------------- sharing (?run= deep link)
  let shareOpen = $state(false);
  let shareOf = $state<Shortcut | null>(null);
  let shareMode = $state<'home' | 'ios'>('home');
  function share(s: Shortcut, mode: 'home' | 'ios') {
    shareOf = s;
    shareMode = mode;
    shareOpen = true;
  }
  async function copyLink(s: Shortcut) {
    if (await copyText(runLink(s.id))) {
      haptic('success');
      toast.success('Link copied', { icon: 'link', detail: `Opening it runs “${s.name}”.` });
    } else toast.warning('Couldn’t copy the link');
  }

  /** "Run on a Schedule…": Automations opens a new automation that runs this shortcut */
  function schedule(s: Shortcut) {
    haptic('light');
    nav.push('automations', { new: '1', shortcut: s.id });
  }

  function menuFor(s: Shortcut) {
    const isPinned = pins.has(s.id);
    return [
      { label: 'Run', icon: 'play' as const, run: () => tap(s) },
      { label: 'Edit', icon: 'edit' as const, run: () => openEdit(s) },
      { label: isPinned ? 'Unpin' : 'Pin', icon: (isPinned ? 'pin-off' : 'pin') as 'pin', run: () => togglePin(s) },
      { label: 'Run on a Schedule…', icon: 'clock' as const, run: () => schedule(s) },
      { label: 'Duplicate', icon: 'copy' as const, run: () => duplicate(s) },
      { label: 'Copy Link', icon: 'link' as const, run: () => copyLink(s) },
      { label: 'Add to Home Screen', icon: 'plus' as const, run: () => share(s, 'home') },
      { label: 'Add to iOS Shortcuts', icon: 'shortcut' as const, run: () => share(s, 'ios') },
      { label: 'Last Run', icon: 'history' as const, disabled: !s.last_result, run: () => showRun(s) },
      { label: 'Rearrange', icon: 'drag-handle' as const, run: () => setEditing(true) },
      { label: 'Delete', icon: 'trash' as const, destructive: true, run: () => askRemove(s) },
    ];
  }

  // ---------------------------------------------------------------- AI: routines Gemini noticed in the timeline
  let pats = $state<Pattern[]>([]);
  let patsLoading = $state(false);
  let patsFor = '';
  let patsCtl: AbortController | null = null;
  $effect(() => {
    if (!list) return;
    const key = list.map((s) => s.id + s.updated_ms).join() + (aiOn ? '|ai' : '');
    if (key === patsFor) return;
    patsFor = key;
    patsCtl?.abort();
    const ctl = (patsCtl = new AbortController());
    const acc: Pattern[] = [];
    patsLoading = true;
    findPatterns(untrack(() => list) ?? [], {
      ai: aiOn,
      signal: ctl.signal,
      onItem: (p) => {
        acc.push(p);
        pats = [...acc];
      },
    })
      .then((p) => (pats = p))
      .catch(() => {})
      .finally(() => {
        if (patsCtl === ctl) patsLoading = false;
      });
  });
  onDestroy(() => patsCtl?.abort());
  const livePats = $derived(pats.filter((p) => !patternStore.dismissed.includes(p.key)));
  /** cards show the first three; the composer gets the rest as "You often…" chips (it fills up to three) */
  const CARDS = 3;
  const existingNames = $derived((list ?? []).map((s) => s.name));
  /** the composer appears once the list has loaded (it filters example chips against existing names); its chip pool
   *  waits for the patterns too, so the chips never reflow or suggest a shortcut that already exists */
  const chipsReady = $derived(!!list && !patsLoading);
  const chipPool = $derived(chipsReady ? livePats.slice(CARDS).map(asSuggestion) : []);

  async function fromPattern(p: Pattern) {
    haptic('light');
    try {
      const d = await draftShortcut({ text: shortcutPrompt(p) });
      openNew({ name: p.title, icon: p.icon ?? d.shortcut.icon, color: p.color ?? d.shortcut.color, actions: d.shortcut.actions });
    } catch {
      openNew({ name: p.title, icon: p.icon, color: p.color, actions: [] });
      toast.warning('Couldn’t draft it', { detail: 'Add the actions yourself.' });
    }
  }

  // deep links
  let linked = false;
  $effect(() => {
    if (linked) return;
    if (params.new) {
      linked = true;
      // ?seed=1: Automations' "Make Shortcut" handed over a prefilled draft
      openNew(params.seed ? takeShortcutSeed() : null);
    } else if (params.edit || params.run) {
      if (!list) return;
      linked = true;
      const s = list.find((x) => x.id === (params.edit ?? params.run));
      if (!s) toast.warning('That shortcut no longer exists');
      else if (params.edit) openEdit(s);
      else tap(s);
    } else {
      linked = true;
      // ?q= opens with that search filled in (Spotlight-style deep link)
      if (params.q) query = String(params.q);
    }
  });

  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
</script>

{#snippet tile(s: Shortcut, inGrid: boolean)}
  {@const id = s.id}
  {@const st = activity.runs[id]}
  {@const isSel = selected.includes(id)}
  {@const reorderable = inGrid && editing && !selecting}
  <ContextMenu bind:this={menus[id]} disabled={editing} title={s.name} items={menuFor(s)}>
    <div
      class="jig"
      class:jiggle={editing && !selecting && r.drag?.id !== id}
      class:lifted={r.drag?.id === id}
      style={jiggleVars(id)}
      onpointerdown={reorderable ? (e) => r.down(e, id, ids) : undefined}
      onpointermove={reorderable ? r.move : undefined}
      onpointerup={reorderable ? (e) => editUp(e, s) : undefined}
      onpointercancel={reorderable ? r.up : undefined}
      onkeydown={reorderable ? (e) => editKey(e, id) : undefined}
      role="presentation"
    >
      <ShortcutTile
        name={s.name}
        icon={tileIcon(s.icon)}
        color={s.color}
        count={s.actions.length}
        dangerous={s.dangerous}
        failed={!!s.last_result && !s.last_result.ok}
        pinned={pins.has(id)}
        phase={st?.phase ?? null}
        progress={activity.progress(st)}
        meta={activity.meta(st)}
        selected={selecting && isSel}
        pressLabel={editing
          ? selecting
            ? `Select ${s.name}`
            : `Edit ${s.name}, position ${view.indexOf(id) + 1} of ${view.length}`
          : s.dangerous
            ? `${s.name}, protected, hold to run`
            : asksAtRun(s)
              ? `Run ${s.name}, asks before running`
              : `Run ${s.name}`}
        onpress={() => (editing ? (selecting ? toggleSelect(id) : openEdit(s)) : tap(s))}
        onfailed={editing ? undefined : () => showRun(s)}
      >
        {#snippet overlay()}
          {#if editing && selecting}
            <span class="check" class:on={isSel} aria-hidden="true"><Icon name="check" size={14} stroke={3} /></span>
          {:else if editing}
            <span class="del-wrap" in:scale={{ start: 0.4, duration: dur(180) }}>
              <Pressable class="del" label="Delete {s.name}" haptic={false} onclick={() => askRemove(s)}><Icon name="minus" size={14} stroke={3} /></Pressable>
            </span>
          {:else}
            <Pressable class="more" feedback="none" label="More for {s.name}" haptic="light" onclick={() => menus[id]?.show()}><Icon name="ellipsis" size={18} stroke={2.4} /></Pressable>
          {/if}
        {/snippet}
      </ShortcutTile>
    </div>
  </ContextMenu>
{/snippet}

<Page title="Shortcuts" subtitle={list && list.length ? (editing ? (selecting ? `${selected.length} selected` : 'Drag to rearrange') : 'Tap to run') : undefined} onrefresh={load}>
  {#snippet actions()}
    {#if !gated && (!list || list.length)}
      {#if editing}
        <Button
          variant="plain"
          onclick={() => {
            selecting = !selecting;
            selected = [];
            haptic('light');
          }}>{selecting ? 'Cancel' : 'Select'}</Button
        >
      {/if}
      <Button variant="plain" disabled={!list} onclick={() => setEditing(!editing)}>{editing ? 'Done' : 'Edit'}</Button>
    {/if}
    {#if !gated && !editing}<Button variant="plain" round icon="plus" label="New Shortcut" onclick={() => openNew()} />{/if}
  {/snippet}

  <div class="sr-only" aria-live="polite">{announce}</div>

  {#if gated}
    <EmptyState icon="shortcut" title="Shortcuts aren’t available" body="This PC’s AlwaysOn agent was built without shortcuts. Update the agent to turn them on." />
  {:else}
    {#if aiOn && !editing}
      <section class="ai">
        {#if list}
          <AiComposer
            bind:this={composer}
            mode="shortcut"
            seedText={params.ai}
            existing={existingNames}
            suggestions={chipPool}
            onedit={(input, look) => {
              fromAi = true;
              openNew({ name: input.name, actions: input.actions, icon: look.icon, color: look.color });
            }}
            oncreated={() => void load()}
          />
        {:else}
          <Skeleton h="52px" r="var(--r-card, 16px)" />
        {/if}
      </section>
    {/if}

    {#if !list}
      {#if loadError}
        <ListGroup>
          <EmptyState icon="warning" tone="warn" compact title="Couldn’t load shortcuts" body="Check that your PC is awake and connected.">
            {#snippet action()}<Button variant="tinted" size="sm" onclick={load}>Try Again</Button>{/snippet}
          </EmptyState>
        </ListGroup>
      {:else}
        <div class="grid" aria-busy="true" aria-label="Loading shortcuts">
          {#each [0, 1, 2, 3, 4, 5] as i (i)}<Skeleton h="112px" r="20px" delay={120 + i * 40} />{/each}
        </div>
      {/if}
    {:else if list.length === 0}
      <ListGroup>
        <EmptyState icon="shortcut" title="No shortcuts yet" body="Bundle a few actions into one tap: dim the screen, set the volume and quiet the fans for movie night.">
          {#snippet action()}<Button variant="filled" size="sm" icon="plus" onclick={() => openNew()}>New Shortcut</Button>{/snippet}
        </EmptyState>
      </ListGroup>
      <ShortcutPatterns items={livePats} loading={patsLoading} onshortcut={fromPattern} max={CARDS} ai={aiOn} />
      <ListGroup footer="Shortcuts run when you tap them. Automations run actions for you when something happens: at a time, when a game starts, when the GPU gets hot.">
        <ListRow icon="automation" iconTint="accent" title="Automations" to="automations" />
      </ListGroup>
    {:else}
      {#if showSearch}
        <div class="find">
          <SearchField bind:value={query} placeholder="Search shortcuts" cancel={false} />
        </div>
      {/if}

      <!-- needs attention: the last run failed (same card + Fix… sheet as Automations) -->
      {#if !editing && !q && attention.length}
        <ListGroup header="Needs Attention">
          {#each attention as s (s.id)}
            {@const sw = swatchFor(s.color)}
            {@const rem = remedyFor(s.last_result)}
            <div class="att">
              <Pressable class="amain" feedback="highlight" label="{s.name}: run history" onclick={() => showRun(s)}>
                <span class="mini" class:ink={sw.ink} style="--sw: {sw.hex}"><Icon name={tileIcon(s.icon)} size={17} stroke={2.1} /></span>
                <span class="atxt">
                  <span class="anm">{s.name}</span>
                  <span class="awhy">{failureSentence(s.actions, s.last_result, specs)}</span>
                  <span class="ast">Failed {ago(s.last_run_ms)}</span>
                </span>
              </Pressable>
              <div class="afix">
                {#if rem}
                  <Button variant="tinted" size="sm" label="{rem.label} to fix {s.name}" loading={remedying === s.id} onclick={() => applyRemedy(s, rem)}>{rem.short}</Button>
                {:else}
                  <Button variant="tinted" size="sm" label="Fix {s.name}" onclick={() => showRun(s)}>Fix…</Button>
                {/if}
              </div>
            </div>
          {/each}
        </ListGroup>
      {/if}

      {#if shown}
        {#if shown.length}
          <div class="grid" role="list" aria-label="Matching shortcuts">
            {#each shown as s (s.id)}
              <div class="cell" role="listitem">{@render tile(s, false)}</div>
            {/each}
          </div>
        {:else}
          <ListGroup>
            <EmptyState icon="search" compact title="No Results for “{query.trim()}”" body="Check the spelling or try a different word. Search covers names and steps.">
              {#snippet action()}<Button variant="tinted" size="sm" onclick={() => (query = '')}>Clear Search</Button>{/snippet}
            </EmptyState>
          </ListGroup>
        {/if}
      {:else if sections}
        {#each sections as [title, items] (title)}
          <h3 class="t-eyebrow sh">{title}</h3>
          <div class="grid" role="list" aria-label={title}>
            {#each items as s (s.id)}
              <div class="cell" role="listitem">{@render tile(s, false)}</div>
            {/each}
          </div>
        {/each}
      {:else}
        {#if tipFor && !editing}
          <!-- above the grid, so it never wedges between tiles or covers a control -->
          <div class="tip" role="note" in:fade={{ duration: dur(200), delay: dur(300) }} out:fade={{ duration: dur(140) }}>
            <span class="tip-ic"><Icon name="shield" size={16} stroke={2.3} /></span>
            <p>The shield means a shortcut includes protected actions, like Shut Down. You’ll hold to run it.</p>
            <Button variant="plain" size="sm" onclick={dismissTip}>OK</Button>
          </div>
        {/if}
        <div class="grid" class:enter={entering} class:stale class:editing class:selecting class:dragging={!!r.drag} role="list" aria-label="Shortcuts">
          {#each view as id, i (id)}
            {@const s = byId.get(id)!}
            <div
              class="cell"
              role="listitem"
              bind:this={r.els[id]}
              style="--i: {i}; {r.style(id)}"
              animate:flip={{ duration: r.drag?.id === id ? 0 : dur(300) }}
              out:scale={{ start: 0.5, duration: dur(220) }}
            >
              {@render tile(s, true)}
            </div>
          {/each}
        </div>
      {/if}

      {#if stale}<p class="note">Showing your saved shortcuts. Reconnecting to your PC…</p>{/if}
      {#if editing && !selecting}<p class="note">Drag a tile to move it, tap it to edit, or tap − to delete.</p>{/if}

      {#if editing && selecting}
        <div class="selbar surface" transition:fade={{ duration: dur(160) }}>
          <div class="sw-row" role="group" aria-label="Change color of selected shortcuts">
            {#each PALETTE as p (p.key)}
              <button type="button" class="sw" style="--sw: {p.hex}" aria-label="Make selected {p.name}" disabled={!selected.length} onclick={() => recolorSelected(p.hex)}></button>
            {/each}
          </div>
          <div class="sel-foot">
            <span class="sel-n" aria-live="polite">{selected.length ? `${selected.length} Selected` : 'Select Shortcuts'}</span>
            <Button variant="destructive" size="sm" icon="trash" disabled={!selected.length} onclick={deleteSelected}>{selected.length ? `Delete ${selected.length}` : 'Delete'}</Button>
          </div>
        </div>
      {/if}

      {#if !editing && !q}
        <ShortcutPatterns items={livePats} loading={patsLoading} onshortcut={fromPattern} max={CARDS} ai={aiOn} />
      {/if}

      {#if !editing && !q && recent.length}
        <ListGroup header="Recently Run">
          {#each recent as s (s.id)}
            {@const sw = swatchFor(s.color)}
            <ListRow title={s.name} subtitle={resultLine(s)} onclick={() => showRun(s)} chevron>
              {#snippet leading()}
                <span class="mini" class:ink={sw.ink} style="--sw: {sw.hex}"><Icon name={tileIcon(s.icon)} size={16} stroke={2.2} /></span>
              {/snippet}
            </ListRow>
          {/each}
        </ListGroup>
      {/if}
    {/if}
  {/if}
</Page>

<ShortcutActivity />

<ShortcutEditor bind:open={editorOpen} shortcut={editingShortcut} {seed} onsaved={saved} ondeleted={(s) => removeLocal(s.id)} onrestored={upsertLocal} />

<EditorActionSheet
  bind:open={delOpen}
  title={`Delete “${delOf?.name ?? ''}”?`}
  message="It’s removed from every paired device. You can undo right after."
  actions={[{ label: 'Delete', destructive: true, onclick: () => delOf && void remove(delOf) }]}
/>

<ShortcutShare bind:open={shareOpen} shortcut={shareOf} mode={shareMode} />

<ShortcutAsk bind:open={askOpen} shortcut={askOf} {specs} onrun={(inputs) => askOf && void run(askOf, !!askOf.dangerous, inputs)} />

<RunDetail
  bind:open={runOpen}
  name={runOf?.s.name ?? ''}
  result={runOf?.res ?? null}
  steps={runOf?.s.actions}
  {specs}
  shortcutId={runOf?.s.id}
  onfix={applyFix}
  onrunagain={() => runOf && tap(runOf.s)}
/>

<Sheet bind:open={confirmOpen} title="Run “{confirmOf?.name ?? ''}”?" detents={['medium']} closeButton class="ao-form-sheet">
  {#if confirmOf}
    <div class="confirm">
      <p class="cl">This shortcut includes protected steps that can’t be undone:</p>
      <ul class="plist surface">
        {#each protectedSteps.length ? protectedSteps : confirmOf.actions.filter((a) => a.action === 'shortcut.run') as a, i (i)}
          <li><Icon name={metaFor(a.action, specs).icon} size={17} stroke={2} /> {stepTitle(a, specs)}</li>
        {/each}
      </ul>
      <HoldButton
        label="Hold to Run"
        holdingLabel="Keep holding…"
        icon="play"
        tone="bad"
        full
        onconfirm={() => {
          const s = confirmOf!;
          confirmOpen = false;
          void run(s, true);
        }}
      />
      <p class="fine">Save your work first. Anything open may close.</p>
    </div>
  {/if}
</Sheet>

<style>
  .ai {
    margin-bottom: 22px;
  }

  .find {
    margin: -6px 0 14px;
  }

  /* one-time explainer for protected (shield) tiles, shown above the grid */
  .cell {
    position: relative;
  }
  .tip {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0 0 12px;
    padding: 10px 4px 10px 12px;
    border-radius: 16px;
    background: var(--surface-2, var(--surface));
    box-shadow: 0 0 0 0.5px var(--separator);
  }
  :global([data-theme='light']) .tip {
    background: var(--surface);
  }
  .tip p {
    flex: 1;
    margin: 0;
    font-size: 14px;
    line-height: 1.35;
    color: var(--label);
  }
  .tip-ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    background: color-mix(in oklab, var(--warn) 18%, transparent);
    color: var(--warn);
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    margin-bottom: 14px;
    transition: opacity 0.25s;
  }
  @media (min-width: 560px) {
    .grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
  @media (min-width: 900px) {
    .grid {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
  .grid.stale {
    opacity: 0.62;
  }
  .grid + :global(.group) {
    margin-top: 22px;
  }
  .cell {
    min-width: 0;
  }
  .cell > :global(*) {
    height: 100%;
  }
  .sh {
    margin: 4px 16px 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
    color: var(--label-2);
  }

  .jig {
    border-radius: 20px;
  }
  .grid.editing:not(.selecting) .jig {
    touch-action: none;
    cursor: grab;
  }
  .grid.editing:not(.selecting) .jig :global(.tap) {
    pointer-events: none;
  }
  .jig.lifted {
    cursor: grabbing;
    box-shadow: 0 18px 34px -12px rgb(0 0 0 / 0.45);
  }

  /* ⋯: a full 44×44 hit area in the corner, with its own pressed state (the tile itself doesn't scale) */
  .jig :global(.more) {
    position: absolute;
    top: 0;
    right: 0;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    color: inherit;
  }
  /* the circle's color never changes; pressing only scales it and raises its opacity */
  .jig :global(.more)::before {
    content: '';
    position: absolute;
    inset: 8px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.34);
    opacity: 0.6;
    transition:
      transform 0.16s var(--ease-out),
      opacity 0.16s;
  }
  .jig :global(.tile.ink .more)::before {
    background: rgb(0 0 0 / 0.18);
  }
  .jig :global(.more[data-pressed])::before {
    transform: scale(1.18);
    opacity: 1;
  }
  :global([data-motion='reduce']) .jig :global(.more)::before {
    transition: none;
  }
  .jig :global(.more svg) {
    position: relative;
  }

  .del-wrap {
    position: absolute;
    top: 0;
    right: 0;
  }
  .del-wrap :global(.del) {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
  }
  .del-wrap :global(.del)::before {
    content: '';
    position: absolute;
    inset: 10px;
    border-radius: 50%;
    background: rgb(0 0 0 / 0.55);
  }
  .del-wrap :global(.del svg) {
    position: relative;
    color: #fff;
  }

  /* selection check: a white disc + accent tick fade/scale in (opacity and transform only) */
  .check {
    position: absolute;
    top: 10px;
    right: 10px;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: 2px solid rgb(255 255 255 / 0.85);
    color: var(--accent);
  }
  .check::before {
    content: '';
    position: absolute;
    inset: -2px;
    border-radius: 50%;
    background: #fff;
  }
  .check::before,
  .check :global(svg) {
    opacity: 0;
    transform: scale(0.6);
    transition:
      opacity 0.15s,
      transform 0.22s var(--ease-out);
  }
  .check :global(svg) {
    position: relative;
  }
  .check.on::before,
  .check.on :global(svg) {
    opacity: 1;
    transform: none;
  }
  :global(.tile.ink) .check {
    border-color: rgb(0 0 0 / 0.5);
  }
  :global([data-motion='reduce']) .check::before,
  :global([data-motion='reduce']) .check :global(svg) {
    transition: none;
  }

  /* first visit this session: tiles settle in (0.97 → 1 + fade), 20 ms apart; never on revisits */
  .grid.enter .cell {
    animation: cell-in 0.34s var(--ease-out) backwards;
    animation-delay: calc(var(--i, 0) * 20ms);
  }
  @keyframes cell-in {
    from {
      opacity: 0;
      transform: scale(0.97);
    }
  }
  :global([data-motion='reduce']) .grid.enter .cell {
    animation: none;
  }

  /* jiggle: ±1.5°, linear, each tile on its own phase and period */
  .jig.jiggle {
    animation: jiggle var(--jdur, 0.28s) linear infinite;
    animation-delay: var(--jd, 0s);
    transform-origin: 50% 55%;
  }
  @keyframes jiggle {
    0%,
    100% {
      transform: rotate(-1.5deg);
    }
    50% {
      transform: rotate(1.5deg);
    }
  }
  :global([data-motion='reduce']) .jig.jiggle {
    animation: none;
  }

  .note {
    margin: 0 16px 20px;
    font-size: 13px;
    color: var(--label-2);
    text-align: center;
  }

  .selbar {
    position: sticky;
    bottom: calc(var(--tabbar-h, 0px) + 12px);
    z-index: 3;
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0 0 20px;
    padding: 4px 6px 6px;
  }
  /* 44×44 targets around 28pt dots; scrolls sideways when 8 × 44 doesn't fit */
  .sw-row {
    display: flex;
    justify-content: space-between;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .sw-row::-webkit-scrollbar {
    display: none;
  }
  .sw {
    flex: none;
    width: 44px;
    height: 44px;
    border: 0;
    padding: 0;
    border-radius: 50%;
    background: radial-gradient(circle, var(--sw) 0 14px, transparent 14.5px);
    transition: transform 0.15s;
  }
  .sw:active:not(:disabled) {
    transform: scale(0.9);
  }
  .sw:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .sw:disabled {
    opacity: 0.35;
  }
  .sel-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 0 4px 0 10px;
  }
  .sel-n {
    font-size: 15px;
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }

  .mini {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--sw);
    color: #fff;
  }
  .mini.ink {
    color: #1d1503;
  }

  /* needs attention rows (mirrors Automations): name, the failure sentence, "Failed 6 hr ago" and Fix… */
  .att {
    position: relative;
    display: flex;
    align-items: center;
  }
  .att + .att::before {
    content: '';
    position: absolute;
    z-index: 1;
    top: 0;
    left: 60px;
    right: 0;
    height: 0.5px;
    background: var(--separator);
    pointer-events: none;
  }
  .att > :global(:first-child) {
    flex: 1;
    min-width: 0;
  }
  .att :global(.amain) {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    width: 100%;
    min-height: 64px;
    padding: 12px 8px 12px 16px;
    text-align: left;
  }
  .att .mini {
    flex: none;
    margin-top: 1px;
  }
  .atxt {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .anm {
    font-size: 17px;
    letter-spacing: -0.01em;
    line-height: 1.25;
    color: var(--label);
  }
  .awhy {
    font-size: 14px;
    line-height: 1.3;
    color: var(--label);
    text-wrap: pretty;
  }
  .ast {
    margin-top: 2px;
    font-size: 13px;
    line-height: 1.3;
    color: var(--bad);
    font-variant-numeric: tabular-nums;
  }
  .afix {
    flex: none;
    padding-right: 16px;
  }

  /* confirm sheet */
  .confirm {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 4px 0 8px;
  }
  .cl {
    margin: 0 4px;
    font-size: 15px;
    color: var(--label-2);
    line-height: 1.4;
  }
  .plist {
    list-style: none;
    margin: 0;
    padding: 4px 0;
  }
  .plist li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 16px;
    font-size: 16px;
    color: var(--label);
  }
  .plist li + li {
    border-top: 0.5px solid var(--separator);
  }
  .plist :global(svg) {
    color: var(--bad);
  }
  .fine {
    margin: 0;
    text-align: center;
    font-size: 13px;
    color: var(--label-2);
  }
</style>
