<!--
  Shortcuts: one-tap action lists you run yourself (iOS Shortcuts-style grid).
  Tap a tile to run it: real per-step progress streamed from the agent, with the current step as the
  meta line ("Dimming the screen…") and Undo afterwards for reversible shortcuts. ⋯ / long-press for
  Pin, Copy Link, Add to Home Screen / iOS Shortcuts and more · Edit to jiggle, drag to reorder,
  Select several to recolour or delete · search once the list grows, sections past 12.
  Deep links: ?new=1 · ?edit=<id> · ?run=<id> · ?ai=<text>
-->
<script lang="ts">
  import { onMount } from 'svelte';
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
  import { api, ApiError } from '$lib/core/api';
  import { listActions } from '$lib/core/actions';
  import { topic } from '$lib/core/live.svelte';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { settings } from '$lib/core/settings.svelte';
  import { ago } from '$lib/core/format';
  import AiComposer from './automation/AiComposer.svelte';
  import ShortcutEditor from './automation/ShortcutEditor.svelte';
  import ShortcutTile from './automation/ShortcutTile.svelte';
  import ShortcutShare from './automation/ShortcutShare.svelte';
  import RunDetail from './automation/RunDetail.svelte';
  import { GROUPS, PALETTE, isDangerous, metaFor, stepTitle, swatchFor, tileIcon } from './automation/catalog';
  import { Reorder } from './automation/reorder.svelte';
  import { streamRun } from './automation/run';
  import { copyText, isReversible, patternSuggestions, restoreSnapshot, runLink, runningLabel, takeSnapshot, type PatternSuggestion } from './automation/shortcutRun';

  let { params }: PageProps = $props();

  const live = topic<ShortcutsTopic>('shortcuts');
  let fetched = $state<Shortcut[] | null>(null);
  let fetchedAt = $state(0);
  let loadError = $state(false);
  let specs = $state<ActionSpec[]>([]);
  /** optimistic order while a PUT /shortcuts/order is in flight */
  let localOrder = $state<string[] | null>(null);

  const raw = $derived.by<Shortcut[] | null>(() => {
    const t = live.value;
    if (t && (!fetched || live.ts >= fetchedAt)) return t.shortcuts;
    return fetched;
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

  // ---------------------------------------------------------------- pins (local to this device)
  const PIN_KEY = 'ao.shortcuts.pinned';
  const readJson = <T,>(k: string, d: T): T => {
    try {
      return JSON.parse(localStorage.getItem(k) ?? '') as T;
    } catch {
      return d;
    }
  };
  let pinned = $state<string[]>(readJson<string[]>(PIN_KEY, []));
  function togglePin(s: Shortcut) {
    const on = !pinned.includes(s.id);
    pinned = on ? [...pinned, s.id] : pinned.filter((x) => x !== s.id);
    localStorage.setItem(PIN_KEY, JSON.stringify(pinned));
    haptic('select');
    toast.show(on ? `Pinned “${s.name}”` : `Unpinned “${s.name}”`, { icon: on ? 'pin' : 'pin-off', duration: 2200 });
  }

  // first-run explainer for the shield badge
  const TIP_KEY = 'ao.shortcuts.shieldTip';
  let tipSeen = $state(!!readJson<number>(TIP_KEY, 0));
  const showTip = $derived(!tipSeen && !!list?.some((s) => s.dangerous));
  function dismissTip() {
    tipSeen = true;
    localStorage.setItem(TIP_KEY, String(Date.now()));
    haptic('light');
  }

  // ---------------------------------------------------------------- running (real per-step progress)
  type RunState = { phase: 'run' | 'ok' | 'fail'; done: number; total: number; label: string; token: number };
  let runs = $state<Record<string, RunState>>({});
  let runToken = 0;

  const progressOf = (st: RunState) => (st.phase === 'ok' ? 1 : Math.max(st.phase === 'run' ? 0.06 : 0, st.total ? st.done / st.total : 0));
  const metaOf = (st: RunState | undefined) => (!st ? undefined : st.phase === 'run' ? st.label : st.phase === 'ok' ? 'Done' : 'Didn’t finish');

  function tap(s: Shortcut) {
    if (editing) return;
    if (s.dangerous) return askConfirm(s);
    void run(s);
  }

  async function run(s: Shortcut, confirm = false) {
    if (runs[s.id]?.phase === 'run') return;
    haptic('medium');
    const token = ++runToken;
    const snap = isReversible(s.actions) ? takeSnapshot(s.actions, liveState()) : null;
    runs[s.id] = { phase: 'run', done: 0, total: s.actions.length, label: runningLabel(s.actions[0], specs), token };
    const mine = () => (runs[s.id]?.token === token ? runs[s.id] : null);
    try {
      const res = await streamRun(`/shortcuts/${encodeURIComponent(s.id)}/run`, confirm ? { confirm: true } : {}, (e) => {
        const st = mine();
        if (!st) return;
        if (e.type === 'start') {
          st.total = e.total || st.total;
          st.label = runningLabel(s.actions[e.index], specs);
        } else if (e.type === 'step') {
          st.done = e.index + 1;
          if (e.step.ok && st.done < st.total) haptic('tick');
        }
      });
      const result: RunResult = res ?? { ok: true, ts: Date.now(), duration_ms: 0, reason: 'manual', steps: [] };
      const st = mine();
      if (st) runs[s.id] = { ...st, phase: result.ok ? 'ok' : 'fail', done: result.ok ? st.total : st.done };
      if (res) upsertLocal({ ...s, last_run_ms: res.ts, last_result: res });
      if (result.ok) {
        haptic('success');
        if (snap) toast.undo(`${s.name} ran`, () => void undo(s, snap), { icon: 'check-circle', duration: 6000 });
      } else {
        haptic('error');
        const bad = result.steps.find((x) => !x.ok);
        toast.show(`“${s.name}” didn’t finish`, {
          kind: 'error',
          icon: 'warning',
          detail: bad ? `${metaFor(bad.action, specs).title}: ${bad.error ?? 'failed'}` : undefined,
          duration: 5200,
          action: { label: 'Details', run: () => showRun(s, result) },
        });
      }
    } catch (e) {
      const st = mine();
      if (st) runs[s.id] = { ...st, phase: 'fail' };
      haptic('error');
      if (e instanceof ApiError && String(e.code) === 'confirm_required') {
        delete runs[s.id];
        askConfirm(s);
      } else toast.error(e, { detail: `“${s.name}” couldn’t start.` });
    }
    setTimeout(() => {
      if (runs[s.id]?.token === token) delete runs[s.id];
    }, 1800);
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

  // run detail
  let runOpen = $state(false);
  let runOf = $state<{ s: Shortcut; res: RunResult } | null>(null);
  function showRun(s: Shortcut, res: RunResult | null = s.last_result) {
    if (!res) return;
    runOf = { s, res };
    runOpen = true;
  }

  const recent = $derived(
    (list ?? [])
      .filter((s) => s.last_run_ms && s.last_result)
      .sort((a, b) => (b.last_run_ms ?? 0) - (a.last_run_ms ?? 0))
      .slice(0, 3),
  );
  function resultLine(s: Shortcut) {
    const r = s.last_result!;
    if (r.ok) return `Finished · ${s.actions.length === 1 ? '1 action' : `${s.actions.length} actions`}`;
    const bad = r.steps.find((x) => !x.ok);
    return bad ? `Stopped at ${metaFor(bad.action, specs).title}` : 'Didn’t finish';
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

  // ---------------------------------------------------------------- edit mode, reorder, multi-select
  let selecting = $state(false);
  let selected = $state<string[]>([]);
  function setEditing(on: boolean) {
    editing = on;
    selecting = false;
    selected = [];
    if (on) query = '';
    haptic(on ? 'medium' : 'light');
  }
  function toggleSelect(id: string) {
    selected = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
    haptic('select');
  }
  const r = new Reorder({
    commit: async (next) => {
      localOrder = next;
      try {
        const t = await api.put<ShortcutsTopic>('/shortcuts/order', { ids: next });
        fetched = t.shortcuts;
        fetchedAt = Date.now();
        live.patch(() => t);
      } catch (e) {
        haptic('error');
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

  /** stable per-tile jiggle phase + period so tiles never move in sync */
  function jiggleVars(id: string) {
    let h = 7;
    for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
    h = Math.abs(h);
    return `--jd: -${((h % 997) / 997) * 0.6}s; --jdur: ${0.25 + ((h >> 4) % 9) * 0.012}s`;
  }

  const bodyOf = (s: Shortcut, patch: Partial<ShortcutInput> = {}): ShortcutInput => ({ name: s.name, icon: s.icon, color: s.color, actions: $state.snapshot(s.actions), order: s.order, ...patch });

  async function recolorSelected(hex: string) {
    const items = selected.map((id) => byId.get(id)).filter((s): s is Shortcut => !!s);
    haptic('select');
    const res = await Promise.allSettled(items.map((s) => api.put<Shortcut>(`/shortcuts/${encodeURIComponent(s.id)}`, bodyOf(s, { color: hex }))));
    res.forEach((x) => x.status === 'fulfilled' && upsertLocal(x.value));
    const bad = res.filter((x) => x.status === 'rejected').length;
    if (bad) toast.warning(`${bad} couldn’t be changed`);
    else toast.success(`Changed ${items.length === 1 ? '1 shortcut' : `${items.length} shortcuts`}`, { icon: 'check' });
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
    try {
      await api.del(`/shortcuts/${encodeURIComponent(s.id)}`);
      removeLocal(s.id);
      haptic('success');
      toast.undo(`Deleted “${s.name}”`, () => {
        api
          .post<Shortcut>('/shortcuts', bodyOf(s))
          .then(upsertLocal)
          .catch((e) => toast.error(e));
      });
      if (list && list.length <= 1) editing = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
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

  function menuFor(s: Shortcut) {
    const isPinned = pinned.includes(s.id);
    return [
      { label: 'Run', icon: 'play' as const, run: () => tap(s) },
      { label: 'Edit', icon: 'edit' as const, run: () => openEdit(s) },
      { label: isPinned ? 'Unpin' : 'Pin', icon: (isPinned ? 'pin-off' : 'pin') as 'pin', run: () => togglePin(s) },
      { label: 'Duplicate', icon: 'copy' as const, run: () => duplicate(s) },
      { label: 'Copy Link', icon: 'link' as const, run: () => copyLink(s) },
      { label: 'Add to Home Screen', icon: 'plus' as const, run: () => share(s, 'home') },
      { label: 'Add to iOS Shortcuts', icon: 'shortcut' as const, run: () => share(s, 'ios') },
      { label: 'Last Run', icon: 'history' as const, disabled: !s.last_result, run: () => showRun(s) },
      { label: 'Rearrange', icon: 'drag-handle' as const, run: () => setEditing(true) },
      { label: 'Delete', icon: 'close' as const, destructive: true, run: () => remove(s) },
    ];
  }

  // ---------------------------------------------------------------- AI: "you often…" suggestions
  let patterns = $state<PatternSuggestion[]>([]);
  let patternsFor = '';
  $effect(() => {
    if (!list || !aiOn) return;
    const key = list.map((s) => s.id + s.updated_ms).join();
    if (key === patternsFor) return;
    patternsFor = key;
    const ctl = new AbortController();
    patternSuggestions(list, ctl.signal)
      .then((p) => (patterns = p))
      .catch(() => {});
    return () => ctl.abort();
  });
  const existingNames = $derived((list ?? []).map((s) => s.name));

  // deep links
  let linked = false;
  $effect(() => {
    if (linked) return;
    if (params.new) {
      linked = true;
      openNew();
    } else if (params.edit || params.run) {
      if (!list) return;
      linked = true;
      const s = list.find((x) => x.id === (params.edit ?? params.run));
      if (!s) toast.warning('That shortcut no longer exists');
      else if (params.edit) openEdit(s);
      else tap(s);
    } else linked = true;
  });

  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
</script>

{#snippet tile(s: Shortcut, inGrid: boolean)}
  {@const id = s.id}
  {@const st = runs[id]}
  {@const isSel = selected.includes(id)}
  <ContextMenu bind:this={menus[id]} disabled={editing} title={s.name} items={menuFor(s)}>
    <div
      class="jig"
      class:jiggle={editing && !selecting && r.drag?.id !== id}
      class:lifted={r.drag?.id === id}
      style={jiggleVars(id)}
      onpointerdown={inGrid && editing && !selecting ? (e) => r.down(e, id, ids) : undefined}
      onpointermove={inGrid && editing && !selecting ? r.move : undefined}
      onpointerup={inGrid && editing && !selecting ? (e) => editUp(e, s) : undefined}
      onpointercancel={inGrid && editing && !selecting ? r.up : undefined}
      role="presentation"
    >
      <ShortcutTile
        name={s.name}
        icon={tileIcon(s.icon)}
        color={s.color}
        count={s.actions.length}
        dangerous={s.dangerous}
        failed={!!s.last_result && !s.last_result.ok}
        pinned={pinned.includes(id)}
        phase={st?.phase ?? null}
        progress={st ? progressOf(st) : 0}
        meta={metaOf(st)}
        selected={selecting && isSel}
        pressLabel={editing ? (selecting ? `Select ${s.name}` : `Edit ${s.name}`) : `Run ${s.name}`}
        onpress={() => (editing ? (selecting ? toggleSelect(id) : openEdit(s)) : tap(s))}
      >
        {#snippet overlay()}
          {#if editing && selecting}
            <span class="check" class:on={isSel} aria-hidden="true"><Icon name="check" size={14} stroke={3} /></span>
          {:else if editing}
            <span class="del-wrap" in:scale={{ start: 0.4, duration: dur(180) }}>
              <Pressable class="del" label="Delete {s.name}" haptic="warning" onclick={() => remove(s)}><Icon name="minus" size={14} stroke={3} /></Pressable>
            </span>
          {:else}
            <Pressable class="more" feedback="none" label="More for {s.name}" haptic="light" onclick={() => menus[id]?.show()}><Icon name="more" size={18} stroke={2.4} /></Pressable>
          {/if}
        {/snippet}
      </ShortcutTile>
    </div>
  </ContextMenu>
{/snippet}

<Page title="Shortcuts" subtitle={list && list.length ? (editing ? (selecting ? `${selected.length} selected` : 'Drag to rearrange') : 'Tap to run') : undefined} onrefresh={load}>
  {#snippet actions()}
    {#if !gated && list && list.length}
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
      <Button variant="plain" onclick={() => setEditing(!editing)}>{editing ? 'Done' : 'Edit'}</Button>
    {/if}
    {#if !gated && !editing}<Button variant="plain" round icon="plus" label="New Shortcut" onclick={() => openNew()} />{/if}
  {/snippet}

  {#if gated}
    <EmptyState icon="shortcut" title="Shortcuts aren’t available" body="This PC’s AlwaysOn agent was built without shortcuts. Update the agent to turn them on." />
  {:else}
    {#if aiOn && !editing}
      <section class="ai">
        <AiComposer
          bind:this={composer}
          mode="shortcut"
          seedText={params.ai}
          existing={existingNames}
          suggestions={patterns}
          onedit={(input, look) => {
            fromAi = true;
            openNew({ name: input.name, actions: input.actions, icon: look.icon, color: look.color });
          }}
          oncreated={() => void load()}
        />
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
        <div class="grid" aria-busy="true">
          {#each [0, 1, 2, 3] as i (i)}<Skeleton h="112px" r="20px" delay={i * 70} />{/each}
        </div>
      {/if}
    {:else if list.length === 0}
      <ListGroup>
        <EmptyState icon="shortcut" title="No shortcuts yet" body="Bundle a few actions into one tap: dim the screen, set the volume and quiet the fans for movie night.">
          {#snippet action()}<Button variant="filled" size="sm" icon="plus" onclick={() => openNew()}>New Shortcut</Button>{/snippet}
        </EmptyState>
      </ListGroup>
      <ListGroup footer="Shortcuts run when you tap them. Automations run actions for you when something happens: at a time, when a game starts, when the GPU gets hot.">
        <ListRow icon="automation" iconTint="accent" title="Automations" to="automations" />
      </ListGroup>
    {:else}
      {#if showSearch}
        <label class="search">
          <Icon name="search" size={17} stroke={2.2} />
          <span class="sr-only">Search shortcuts</span>
          <input type="search" bind:value={query} placeholder="Search" autocomplete="off" enterkeyhint="search" />
          {#if query}
            <button type="button" class="clear" aria-label="Clear search" onclick={() => (query = '')}><Icon name="close" size={13} stroke={2.8} /></button>
          {/if}
        </label>
      {/if}

      {#if showTip && !editing}
        <div class="tip surface" role="note" transition:fade={{ duration: dur(160) }}>
          <span class="tip-ic"><Icon name="shield" size={18} stroke={2.2} /></span>
          <p>A shield means the shortcut includes protected actions, like Shut Down. You’ll hold to confirm before it runs.</p>
          <Button variant="plain" size="sm" onclick={dismissTip}>OK</Button>
        </div>
      {/if}

      {#if shown}
        {#if shown.length}
          <div class="grid" role="list" aria-label="Matching shortcuts">
            {#each shown as s (s.id)}
              <div class="cell" role="listitem">{@render tile(s, false)}</div>
            {/each}
          </div>
        {:else}
          <p class="none">No shortcuts match “{query.trim()}”.</p>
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
        <div class="grid" class:stale class:editing class:selecting class:dragging={!!r.drag} role="list" aria-label="Shortcuts">
          {#each view as id (id)}
            {@const s = byId.get(id)!}
            <div class="cell" role="listitem" bind:this={r.els[id]} style={r.style(id)} animate:flip={{ duration: r.drag?.id === id ? 0 : dur(300) }} in:scale={{ start: 0.9, duration: dur(220) }}>
              {@render tile(s, true)}
            </div>
          {/each}
          {#if !editing}
            <Pressable class="add" label="New Shortcut" onclick={() => openNew()}>
              <Icon name="plus" size={22} stroke={2.2} />
              <span>New Shortcut</span>
            </Pressable>
          {/if}
        </div>
      {/if}

      {#if stale}<p class="note">Showing your saved shortcuts. Reconnecting to your PC…</p>{/if}
      {#if editing && !selecting}<p class="note">Drag a tile to move it, tap it to edit, or tap − to delete.</p>{/if}

      {#if editing && selecting}
        <div class="selbar surface" transition:fade={{ duration: dur(160) }}>
          <div class="sw-row" role="group" aria-label="Change colour of selected shortcuts">
            {#each PALETTE as p (p.key)}
              <button type="button" class="sw" style="--sw: {p.hex}" aria-label="Make selected {p.name}" disabled={!selected.length} onclick={() => recolorSelected(p.hex)}></button>
            {/each}
          </div>
          <Button variant="destructive" size="sm" icon="close" disabled={!selected.length} onclick={deleteSelected}>{selected.length ? `Delete ${selected.length}` : 'Delete'}</Button>
        </div>
      {/if}

      {#if !editing && !q && recent.length}
        <ListGroup header="Recently Run">
          {#each recent as s (s.id)}
            {@const sw = swatchFor(s.color)}
            <ListRow title={s.name} subtitle={resultLine(s)} value={ago(s.last_run_ms)} onclick={() => showRun(s)}>
              {#snippet leading()}
                <span class="mini" class:ink={sw.ink} style="--sw: {sw.hex}"><Icon name={tileIcon(s.icon)} size={16} stroke={2.2} /></span>
              {/snippet}
              {#snippet accessory()}
                {#if !s.last_result?.ok}<span class="bad" aria-label="Failed"><Icon name="warning" size={16} stroke={2.2} /></span>{/if}
              {/snippet}
            </ListRow>
          {/each}
        </ListGroup>
      {/if}
    {/if}
  {/if}
</Page>

<ShortcutEditor bind:open={editorOpen} shortcut={editingShortcut} {seed} onsaved={saved} ondeleted={(s) => removeLocal(s.id)} />

<ShortcutShare bind:open={shareOpen} shortcut={shareOf} mode={shareMode} />

<RunDetail bind:open={runOpen} name={runOf?.s.name ?? ''} result={runOf?.res ?? null} steps={runOf?.s.actions} {specs} onrunagain={() => runOf && tap(runOf.s)} />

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

  .search {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    margin: -6px 0 12px;
    padding: 0 10px;
    border-radius: 12px;
    background: var(--fill-3);
    color: var(--label-2);
  }
  .search input {
    flex: 1;
    min-width: 0;
    height: 40px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: 17px;
    outline: none;
  }
  .search input::placeholder {
    color: var(--label-2);
  }
  .search input::-webkit-search-cancel-button {
    display: none;
  }
  .clear {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-right: -10px;
    border: 0;
    background: none;
    color: var(--label-2);
  }
  .clear :global(svg) {
    box-sizing: content-box;
    padding: 3px;
    border-radius: 50%;
    background: var(--fill-2);
  }

  .tip {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 14px;
    padding: 10px 6px 10px 14px;
  }
  .tip p {
    flex: 1;
    margin: 0;
    font-size: 14px;
    line-height: 1.35;
    color: var(--label-2);
  }
  .tip-ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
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
  .none {
    margin: 18px 16px 26px;
    text-align: center;
    font-size: 15px;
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
  .jig :global(.more)::before {
    content: '';
    position: absolute;
    inset: 8px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.2);
    transition:
      transform 0.16s var(--ease-out),
      opacity 0.16s;
  }
  .jig :global(.tile.ink .more)::before {
    background: rgb(0 0 0 / 0.1);
  }
  .jig :global(.more[data-pressed])::before {
    transform: scale(1.18);
    opacity: 1.6;
    background: rgb(255 255 255 / 0.34);
  }
  .jig :global(.tile.ink .more[data-pressed])::before {
    background: rgb(0 0 0 / 0.2);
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
    color: transparent;
    transition:
      background-color 0.15s,
      color 0.15s;
  }
  .check.on {
    border-color: #fff;
    background: #fff;
    color: var(--accent);
  }
  :global(.tile.ink) .check {
    border-color: rgb(0 0 0 / 0.5);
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

  /* add tile */
  .grid :global(.add) {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 112px;
    border-radius: 20px;
    border: 1.5px dashed var(--separator);
    color: var(--label-2);
    font-size: 14px;
    font-weight: 500;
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
    align-items: center;
    gap: 10px;
    margin: 0 0 20px;
    padding: 6px 10px;
  }
  .sw-row {
    flex: 1;
    display: flex;
    justify-content: space-between;
    min-width: 0;
  }
  .sw {
    width: 30px;
    height: 44px;
    border: 0;
    padding: 0;
    background: radial-gradient(circle, var(--sw) 0 11px, transparent 11.5px);
  }
  .sw:disabled {
    opacity: 0.35;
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
  .bad {
    display: grid;
    color: var(--bad);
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
