<!--
  Automations: "when this happens, do that" rules running on the PC.
  List with enable switches, swipe Run / Delete and last run · describe-it AI composer · templates
  (rail when you have few automations, otherwise a Browse row + gallery) · suggestions from usage ·
  global pause · recent activity.
  Deep links: ?new=1 · ?new=1&shortcut=<id> · ?edit=<id> · ?run=<id> (alias ?history=<id>) ·
              ?ai=<text> · ?template=<id> · ?templates=1 (gallery)
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { ActionSpec } from '$lib/types/core';
  import type { SystemStatic } from '$lib/types/system';
  import type { Automation, AutomationInput, AutomationsTopic, Shortcut } from '$lib/types/extras';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import { api } from '$lib/core/api';
  import { listActions } from '$lib/core/actions';
  import { topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import Workflow from './automation/Workflow.svelte';
  import AiComposer from './automation/AiComposer.svelte';
  import AutomationEditor from './automation/AutomationEditor.svelte';
  import RunDetail from './automation/RunDetail.svelte';
  import ListSwipe from './automation/ListSwipe.svelte';
  import ListPause from './automation/ListPause.svelte';
  import ListSuggest, { type SuggestItem } from './automation/ListSuggest.svelte';
  import ListTemplates from './automation/ListTemplates.svelte';
  import ListTemplateCard from './automation/ListTemplateCard.svelte';
  import { PALETTE } from './automation/catalog';
  import { triggerText } from './automation/triggers';
  import { didText, failureSentence, since } from './automation/failure';
  import { remedyFor, type Remedy } from './automation/diagnose';
  import { automationSeed, shortcutSeed, stashShortcutSeed, suggestions, toItem } from './automation/automation-suggestions.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { backtestAll, canBacktest } from './automation/template-backtest';
  import { adoptedTemplates, automationLook, mergeTemplates, rankTemplates, shortGpu, type Hardware, type TemplateCard, type WithLook } from './automation/templates';

  let { params }: PageProps = $props();

  const live = topic<AutomationsTopic>('automations');
  let fetched = $state<Automation[] | null>(null);
  let fetchedAt = $state(0);
  let loadError = $state(false);
  let serverTemplates = $state<Automation[] | undefined>(undefined);
  let specs = $state<ActionSpec[]>([]);
  let sys = $state<SystemStatic | null>(null);
  /** optimistic enable flips, keyed by id */
  let pending = $state<Record<string, boolean>>({});

  const list = $derived.by<Automation[] | null>(() => {
    const t = live.value;
    if (t && (!fetched || live.ts >= fetchedAt)) return t.automations;
    return fetched;
  });
  const stale = $derived(!!list && live.stale);
  const enabledOf = (a: Automation) => pending[a.id] ?? a.enabled;
  const onCount = $derived(list?.filter(enabledOf).length ?? 0);
  const names = $derived((list ?? []).map((a) => a.name));
  const context = $derived((list ?? []).map((a) => ({ id: a.id, name: a.name, trigger: a.trigger, actions: a.actions })));

  const gated = $derived(caps.known && !caps.has('automations'));
  const aiOn = $derived(!caps.known || caps.has('ai'));

  // ---------------------------------------------------------------- templates (contextual)
  const hw = $derived<Hardware | null>(
    sys || caps.known
      ? {
          gpu: shortGpu(sys?.gpus?.[0]?.name),
          model: sys?.machine?.model ?? undefined,
          laptop: caps.has('battery'),
          miner: caps.has('miner'),
          vpn: caps.has('vpn'),
          packages: caps.has('packages'),
        }
      : null,
  );
  const allTemplates = $derived(mergeTemplates(serverTemplates));
  const adopted = $derived(adoptedTemplates(list, allTemplates));
  const ranked = $derived(rankTemplates(allTemplates, adopted, hw));
  const recCount = $derived(ranked.filter((t) => t.why).length);
  /** few automations → the rail sits right under the composer; otherwise a Browse row */
  const few = $derived(!!list && list.length < 3);
  let galleryOpen = $state(false);
  const browseSub = $derived(
    recCount && hw?.gpu ? `${recCount} picked for your ${hw.gpu}` : recCount ? `${recCount} picked for this PC` : `${ranked.length} ready to use`,
  );

  // ---------------------------------------------------------------- recent activity: failures + last 24 h
  const HIDE_KEY = 'ao.automations.hiddenRuns';
  let hiddenRuns = $state<Set<string>>(new Set(readHidden()));
  function readHidden(): string[] {
    try {
      return JSON.parse(localStorage.getItem(HIDE_KEY) ?? '[]');
    } catch {
      return [];
    }
  }
  const runKey = (a: Automation) => `${a.id}:${a.last_run_ms}`;
  /** on, and the last run failed: floated into Needs Attention with a one-tap Fix */
  const failing = (a: Automation) => enabledOf(a) && !!a.last_result && !a.last_result.ok;
  const attention = $derived((list ?? []).filter(failing));
  const recent = $derived.by(() => {
    const cutoff = Date.now() - 86400_000;
    return (list ?? [])
      .filter((a) => a.last_run_ms && a.last_result && !failing(a) && (!a.last_result.ok || a.last_run_ms > cutoff) && !hiddenRuns.has(runKey(a)))
      .sort((a, b) => (b.last_run_ms ?? 0) - (a.last_run_ms ?? 0))
      .slice(0, 5);
  });
  /** Recent Activity trailing time: the section only holds the last 24 h, so the time of day is the precise part */
  const timeOfDay = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

  // ---------------------------------------------------------------- Needs Attention: one-tap remedies
  let remedying = $state<string | null>(null);
  async function applyRemedy(a: Automation, rem: Remedy) {
    if (remedying) return;
    haptic('medium');
    remedying = a.id;
    try {
      const r = await rem.run();
      haptic('success');
      toast.success(r.message, { detail: r.detail, duration: 6000, action: { label: 'Run Again', run: () => void runNow(a) } });
    } catch (e) {
      haptic('error');
      toast.error(e, { detail: `Couldn’t ${rem.label.charAt(0).toLowerCase()}${rem.label.slice(1)}.`, action: { label: 'Details', run: () => showRun(a) } });
    } finally {
      remedying = null;
    }
  }

  // ---------------------------------------------------------------- Suggested for You (shared ListSuggest)
  const sugg = $derived(list ? suggestions.shown(names) : []);
  const suggItems = $derived(sugg.map(toItem));
  const suggOf = (s: SuggestItem) => sugg.find((x) => x.id === s.key);
  function dismissSuggestion(s: SuggestItem) {
    haptic('light');
    suggestions.dismiss(s.key);
    toast.undo(`Won’t suggest “${s.title}” again`, () => suggestions.undismiss(s.key), { icon: 'eye-off' });
    // after the Undo window, tell the agent too (a no-op if it was undone)
    setTimeout(() => suggestions.commitDismiss(s.key), 5400);
  }

  // ---------------------------------------------------------------- search + filter (8 or more)
  type Kind = 'all' | 'time' | 'app' | 'sensor' | 'miner';
  const KINDS: { value: Kind; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'time', label: 'Time' },
    { value: 'app', label: 'App' },
    { value: 'sensor', label: 'Sensor' },
    { value: 'miner', label: 'Miner' },
  ];
  function kindOf(a: Automation): Kind {
    const t = a.trigger;
    if (t.type === 'schedule') return 'time';
    if (t.type === 'metric') {
      if (/^(system\.)?miner|hashrate/.test(t.path)) return 'miner';
      if (t.path === 'windows' || t.path.endsWith('.windows')) return 'app';
      return 'sensor';
    }
    if (t.type === 'event') return t.topic === 'miner' ? 'miner' : t.topic === 'process' || t.topic === 'windows' ? 'app' : 'sensor';
    if (t.type === 'power') return 'sensor';
    return 'all';
  }
  let query = $state('');
  let kind = $state<Kind>('all');
  const searchable = $derived(!!list && list.length >= 8);
  const kindsPresent = $derived(KINDS.filter((k) => k.value === 'all' || (list ?? []).some((a) => kindOf(a) === k.value)));
  const shownList = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return (list ?? []).filter(
      (a) => !failing(a) && (kind === 'all' || kindOf(a) === kind) && (!q || a.name.toLowerCase().includes(q) || triggerText(a.trigger).toLowerCase().includes(q)),
    );
  });
  const filtering = $derived(!!query.trim() || kind !== 'all');
  function hideRun(a: Automation) {
    hiddenRuns = new Set([...hiddenRuns, runKey(a)]);
    try {
      localStorage.setItem(HIDE_KEY, JSON.stringify([...hiddenRuns].slice(-200)));
    } catch {
      /* private mode */
    }
  }

  async function load() {
    loadError = false;
    try {
      const r = await api.get<AutomationsTopic>('/automations');
      fetched = r.automations;
      fetchedAt = Date.now();
    } catch {
      if (!list) loadError = true;
    }
    api
      .get<{ templates: Automation[] }>('/automations/templates')
      .then((r) => (serverTemplates = r.templates))
      .catch(() => (serverTemplates = []));
  }

  onMount(() => {
    void load();
    void suggestions.load();
    listActions()
      .then((s) => (specs = s))
      .catch(() => {});
    api
      .get<SystemStatic>('/system/static')
      .then((s) => (sys = s))
      .catch(() => {});
  });

  function upsertLocal(a: Automation) {
    const merge = (arr: Automation[]) => (arr.some((x) => x.id === a.id) ? arr.map((x) => (x.id === a.id ? a : x)) : [...arr, a]);
    if (fetched) fetched = merge(fetched);
    live.patch((t) => ({ ...t, automations: merge(t.automations) }));
  }
  function removeLocal(id: string) {
    if (fetched) fetched = fetched.filter((x) => x.id !== id);
    live.patch((t) => ({ ...t, automations: t.automations.filter((x) => x.id !== id) }));
  }
  /** put an item back at its old position (undo) */
  function insertLocal(a: Automation, at: number) {
    const ins = (arr: Automation[]) => (arr.some((x) => x.id === a.id) ? arr : [...arr.slice(0, at), a, ...arr.slice(at)]);
    if (fetched) fetched = ins(fetched);
    live.patch((t) => ({ ...t, automations: ins(t.automations) }));
  }
  /** swap the restored copy for the server's (new id), keeping its position */
  function replaceLocal(id: string, a: Automation) {
    const rep = (arr: Automation[]) => (arr.some((x) => x.id === id) ? arr.map((x) => (x.id === id ? a : x)) : arr.some((x) => x.id === a.id) ? arr : [...arr, a]);
    if (fetched) fetched = rep(fetched);
    live.patch((t) => ({ ...t, automations: rep(t.automations) }));
  }

  async function toggle(a: Automation, on: boolean) {
    // flip now and tick, like a native switch; the server only gets a say if it refuses
    haptic('select');
    pending[a.id] = on;
    try {
      const saved = await api.put<Automation>(`/automations/${encodeURIComponent(a.id)}`, { enabled: on });
      upsertLocal(saved);
    } catch (e) {
      haptic('warning');
      toast.error(e, { detail: `“${a.name}” is still ${a.enabled ? 'on' : 'off'}.` });
    } finally {
      // dropping the optimistic flip rolls the switch back when the save failed
      delete pending[a.id];
    }
  }

  async function runNow(a: Automation) {
    haptic('medium');
    try {
      await api.post(`/automations/${encodeURIComponent(a.id)}/run`);
      toast.show(`Running “${a.name}”…`, { icon: 'play' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  async function duplicate(a: Automation) {
    const { id: _i, created_ms: _c, updated_ms: _u, last_run_ms: _l, last_result: _r, run_count: _n, ...input } = $state.snapshot(a) as Automation;
    try {
      const saved = await api.post<Automation>('/automations', { ...input, name: `${a.name} copy`, enabled: false });
      upsertLocal(saved);
      haptic('success');
      toast.success('Duplicated', { detail: 'The copy is off until you turn it on.' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  async function remove(a: Automation) {
    const snap = $state.snapshot(a) as Automation;
    const at = Math.max(0, (list ?? []).findIndex((x) => x.id === a.id));
    removeLocal(a.id);
    try {
      await api.del(`/automations/${encodeURIComponent(a.id)}`);
      haptic('success');
      toast.undo(`Deleted “${a.name}”`, () => {
        // back in the list right away; the server copy (new id) replaces it when the POST lands
        insertLocal(snap, at);
        const { id: _i, created_ms: _c, updated_ms: _u, last_run_ms: _l, last_result: _r, run_count: _n, ...input } = snap;
        api
          .post<Automation>('/automations', input)
          .then((saved) => replaceLocal(snap.id, saved))
          .catch((e) => {
            removeLocal(snap.id);
            toast.error(e);
          });
      });
    } catch (e) {
      insertLocal(snap, at);
      haptic('error');
      toast.error(e);
    }
  }

  // ---------------------------------------------------------------- swipe (one open row at a time)
  let swiped = $state<{ key: string; side: 'lead' | 'trail' } | null>(null);
  const sideOf = (key: string) => (swiped?.key === key ? swiped.side : null);
  const setSide = (key: string) => (side: 'lead' | 'trail' | null) => (swiped = side ? { key, side } : swiped?.key === key ? null : swiped);

  // ---------------------------------------------------------------- editor + run detail
  let editorOpen = $state(false);
  let editing = $state<Automation | null>(null);
  let seed = $state<AutomationInput | null>(null);
  let composer = $state<{ clear: () => void }>();
  let fromAi = false;

  function openNew(s: AutomationInput | null = null) {
    editing = null;
    seed = s;
    editorOpen = true;
  }
  function openEdit(a: Automation) {
    editing = a;
    seed = null;
    editorOpen = true;
  }
  function useTemplate(t: TemplateCard) {
    haptic('light');
    fromAi = false;
    galleryOpen = false;
    openNew(structuredClone($state.snapshot(t.input) as AutomationInput));
  }
  function saved(a: Automation) {
    upsertLocal(a);
    if (fromAi) composer?.clear();
    fromAi = false;
  }

  /** composer: the user accepted "Change X instead" */
  async function updateFromComposer(id: string, input: AutomationInput) {
    try {
      const a = await api.put<Automation>(`/automations/${encodeURIComponent(id)}`, input);
      upsertLocal(a);
      composer?.clear();
      haptic('success');
      toast.success(`Updated “${a.name}”`);
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  /** ?new=1&shortcut=<id>: a schedule that runs that shortcut */
  async function newForShortcut(id: string) {
    try {
      const r = await api.get<{ shortcuts: Shortcut[] }>('/shortcuts');
      const s = r.shortcuts.find((x) => x.id === id);
      if (!s) {
        toast.warning('That shortcut no longer exists');
        openNew();
        return;
      }
      const input: WithLook<AutomationInput> = {
        name: `Run ${s.name}`,
        trigger: { type: 'schedule', time: '20:00', weekdays: [] },
        actions: [{ action: 'shortcut.run', args: s.dangerous ? { id: s.id, confirm: true } : { id: s.id } }],
        ...(s.dangerous ? { allow_dangerous: true } : {}),
      };
      fromAi = false;
      openNew(input);
    } catch (e) {
      toast.error(e);
    }
  }

  let runOpen = $state(false);
  let runOf = $state<Automation | null>(null);
  function showRun(a: Automation) {
    if (!a.last_result && !a.run_count) {
      toast.show(`“${a.name}” hasn’t run yet`, { icon: 'history' });
      return;
    }
    runOf = a;
    editorOpen = false;
    runOpen = true;
  }
  async function applyFix(input: Partial<AutomationInput>) {
    if (!runOf) return;
    try {
      const a = await api.put<Automation>(`/automations/${encodeURIComponent(runOf.id)}`, input);
      upsertLocal(a);
      runOf = a;
      haptic('success');
      toast.success('Fix applied', { detail: 'It’s used the next time this runs.' });
    } catch (e) {
      haptic('error');
      toast.error(e);
      throw e;
    }
  }

  // ---------------------------------------------------------------- pause
  let pauseOpen = $state(false);
  let paused = $state(false);
  let pauseReady = $state(false);
  let pauser = $state<{ resume: () => Promise<void> }>();
  /** first load done: the list and the pause state are both in (or the list failed) */
  const ready = $derived((!!list && pauseReady) || loadError);

  // ---------------------------------------------------------------- template backtests ("Would have run 4× this week")
  let lines = $state<Record<string, string | null>>({});
  const wantLines = $derived(galleryOpen || (few && ranked.length > 0));
  let linesStarted = false;
  $effect(() => {
    if (!wantLines || linesStarted || !ranked.length) return;
    linesStarted = true;
    const ctl = new AbortController();
    const cards = ranked.map((t) => ({ id: t.id, trigger: t.input.trigger, cooldown_s: t.input.cooldown_s }));
    void backtestAll(cards, (id, line) => (lines = { ...lines, [id]: line }), ctl.signal);
  });

  // deep links (once the data they need is here)
  let linked = false;
  $effect(() => {
    if (params.templates) galleryOpen = true;
  });
  $effect(() => {
    if (linked) return;
    if (params.new) {
      linked = true;
      if (params.shortcut) void newForShortcut(params.shortcut);
      else openNew();
    } else if (params.template) {
      if (serverTemplates === undefined) return;
      linked = true;
      const t = mergeTemplates(serverTemplates).find((x) => x.id === params.template);
      if (t) useTemplate(t);
    } else if (params.edit || params.history || params.run) {
      if (!list) return;
      linked = true;
      const id = params.edit ?? params.run ?? params.history;
      const a = list.find((x) => x.id === id);
      if (!a) toast.warning('That automation no longer exists');
      else if (params.edit) openEdit(a);
      else showRun(a);
    } else linked = true;
  });

  // ---------------------------------------------------------------- row bits
  function status(a: Automation): { text: string; tone: 'good' | 'bad' | 'off' | 'idle' } {
    if (!enabledOf(a)) return { text: a.last_run_ms ? `Off · last ran ${since(a.last_run_ms)}` : 'Off', tone: 'off' };
    if (!a.last_run_ms || !a.last_result) return { text: 'Hasn’t run yet', tone: 'idle' };
    return a.last_result.ok ? { text: `Ran ${since(a.last_run_ms)}`, tone: 'good' } : { text: `Failed ${since(a.last_run_ms)}`, tone: 'bad' };
  }
  const swatch = (key: string) => PALETTE.find((p) => p.key === key) ?? PALETTE[0];
  const conds = (a: Automation) => (a.conditions.length ? `${a.conditions.length} ${a.conditions.length === 1 ? 'condition' : 'conditions'}` : '');
  /** healthy rows are two lines (name / trigger) with the last run as trailing text; the status line only when it matters */
  const needsStatus = (a: Automation) => !enabledOf(a) || a.conditions.length > 0;
  const subtitle = $derived(list && list.length ? (paused ? `All paused · ${onCount} of ${list.length} on` : `${onCount} of ${list.length} on`) : undefined);
</script>

{#snippet row(a: Automation, fix: boolean, recentRow = false)}
  {@const look = automationLook(a)}
  {@const sw = swatch(look.color)}
  {@const st = status(a)}
  {@const on = enabledOf(a)}
  {@const cc = conds(a)}
  {@const key = recentRow ? `r:${a.id}` : a.id}
  {@const rem = fix ? remedyFor(a.last_result) : null}
  {@const showSt = !fix && needsStatus(a)}
  {@const ago = !fix && on && a.last_run_ms && a.last_result ? since(a.last_run_ms) : ''}
  <div class="item">
    <ListSwipe
      open={sideOf(key)}
      onopenchange={setSide(key)}
      lead={{ label: recentRow ? 'Run Again' : 'Run', icon: 'play', tone: 'accent', run: () => runNow(a) }}
      trail={recentRow
        ? { label: 'Hide', icon: 'eye-off', tone: 'gray', destructive: true, run: () => hideRun(a) }
        : { label: 'Delete', icon: 'trash', tone: 'bad', destructive: true, run: () => remove(a) }}
    >
      <div class="arow" class:off={!on}>
        <ContextMenu
          title={a.name}
          items={[
            { label: 'Run Now', icon: 'play', run: () => runNow(a) },
            { label: 'Edit', icon: 'edit', run: () => openEdit(a) },
            fix ? { label: 'What Went Wrong…', icon: 'wand', run: () => showRun(a) } : { label: 'Run History', icon: 'history', disabled: !a.last_result, run: () => showRun(a) },
            { label: 'Duplicate', icon: 'copy', run: () => duplicate(a) },
            ...(fix ? [on ? { label: 'Turn Off', icon: 'pause' as const, run: () => toggle(a, false) } : { label: 'Turn On', icon: 'play' as const, run: () => toggle(a, true) }] : []),
            { label: 'Delete', icon: 'trash', destructive: true, run: () => remove(a) },
          ]}
        >
          <Pressable class="amain" feedback="highlight" label="Edit {a.name}" onclick={() => openEdit(a)}>
            <span class="chip" class:ink={sw.key === 'amber'} style="--sw: {sw.hex}"
              ><Icon name={look.icon} size={17} stroke={2.1} />{#if recentRow}<span class="badge bad" aria-hidden="true"><Icon name="close" size={8} stroke={3.4} /></span>{/if}</span
            >
            <span class="txt">
              <span class="nm">{a.name}</span>
              {#if fix}
                <span class="why">{failureSentence(a.actions, a.last_result, specs)}</span>
                <span class="st"><span class="tone-bad">Failed {since(a.last_run_ms)}</span>{#if !on}<span class="cc">&nbsp;· Off</span>{/if}</span>
              {:else}
                <span class="when">{triggerText(a.trigger)}</span>
                {#if showSt}
                  <span class="st">
                    {#if !on}<span class="tone-off"><span class="dot"></span>{st.text}</span>{/if}
                    {#if cc}<span class="cc">{#if !on}&nbsp;·&nbsp;{:else}<Icon name="filter" size={12} stroke={2.2} />&nbsp;{/if}{cc}</span>{/if}
                  </span>
                {/if}
              {/if}
            </span>
            {#if ago}<span class="ago">{ago}</span>{/if}
          </Pressable>
        </ContextMenu>
        {#if fix}
          <div class="sw noswipe">
            {#if rem}
              <!-- the diagnosis has a one-tap remedy: offer it here; the full sheet stays one tap away (row menu · Details) -->
              <Button variant="tinted" size="sm" label="{rem.label} for {a.name}" loading={remedying === a.id} disabled={!!remedying && remedying !== a.id} onclick={() => applyRemedy(a, rem)}
                >{rem.short}</Button
              >
            {:else}
              <Button variant="tinted" size="sm" label="Fix {a.name}" onclick={() => showRun(a)}>Fix…</Button>
            {/if}
          </div>
        {:else}
          <div class="sw noswipe"><Switch checked={on} label="{a.name} enabled" onchange={(v) => toggle(a, v)} /></div>
        {/if}
      </div>
    </ListSwipe>
  </div>
{/snippet}

<Page title="Automations" {subtitle} onrefresh={load}>
  {#snippet actions()}
    {#if !gated}
      {#if paused}
        <Button variant="tinted" size="sm" icon="play" label="Resume all automations" onclick={() => pauser?.resume()}>Paused</Button>
      {:else}
        <Button variant="plain" size="sm" label="Pause all automations" disabled={!ready} onclick={() => (pauseOpen = true)}>Pause All</Button>
      {/if}
      <Button variant="plain" round icon="plus" label="New Automation" onclick={() => openNew()} />
    {/if}
  {/snippet}

  {#snippet header()}
    {#if searchable && !gated}
      <div class="find">
        <SearchField bind:value={query} placeholder="Search automations" cancel={false} />
        <div class="kinds" role="radiogroup" aria-label="Filter by trigger">
          {#each kindsPresent as k (k.value)}
            <button
              type="button"
              class="kind"
              class:on={kind === k.value}
              role="radio"
              aria-checked={kind === k.value}
              onclick={() => {
                haptic('select');
                kind = k.value;
              }}>{k.label}</button
            >
          {/each}
        </div>
      </div>
    {/if}
  {/snippet}

  {#if gated}
    <EmptyState icon="automation" title="Automations aren’t available" body="This PC’s AlwaysOn agent was built without automations. Update the agent to turn them on." />
  {:else}
    <ListPause bind:this={pauser} bind:open={pauseOpen} bind:paused bind:ready={pauseReady} />

    {#if !filtering}<Workflow {aiOn} oncreated={() => void load()} />{/if}
    {#if aiOn && !filtering}
      <section class="ai">
        <AiComposer
          bind:this={composer}
          seedText={params.ai}
          existing={names}
          {context}
          onupdate={updateFromComposer}
          onedit={(input) => {
            fromAi = true;
            openNew(input);
          }}
          oncreated={() => void load()}
        />
      </section>
    {/if}

    <!-- needs attention: on, but the last run failed -->
    {#if attention.length && !filtering && ready}
      <ListGroup header="Needs Attention">
        {#each attention as a (a.id)}
          {@render row(a, true)}
        {/each}
      </ListGroup>
    {/if}

    <!-- your automations -->
    {#if !ready}
      {#if loadError}
        <ListGroup>
          <EmptyState icon="warning" tone="warn" compact title="Couldn’t load automations" body="Check that your PC is awake and connected.">
            {#snippet action()}<Button variant="tinted" size="sm" onclick={load}>Try Again</Button>{/snippet}
          </EmptyState>
        </ListGroup>
      {:else}
        <!-- the whole group (card included) waits 200 ms, so a fast load never flashes an empty card -->
        <div class="skwrap" aria-busy="true" aria-label="Loading automations">
          <ListGroup header="Your Automations">
            {#each [0, 1, 2] as i (i)}
              <div class="sk">
                <Skeleton w="30px" h="30px" r="8px" delay={i * 80} />
                <div class="skl"><Skeleton w="{58 - i * 9}%" h="15px" delay={i * 80} /><Skeleton w="{78 - i * 6}%" h="12px" delay={i * 80 + 40} /></div>
                <Skeleton w="51px" h="31px" r="16px" delay={i * 80} />
              </div>
            {/each}
          </ListGroup>
        </div>
      {/if}
    {:else if !list}
      <!-- unreachable: ready implies list or loadError -->
    {:else if list.length === 0}
      <ListGroup>
        <EmptyState icon="automation" title="No automations yet" body="Make your PC react on its own — pause mining when a game starts, quiet the fans at night, or ping you when updates finish.">
          {#snippet action()}<Button variant="filled" size="sm" icon="plus" onclick={() => openNew()}>New Automation</Button>{/snippet}
        </EmptyState>
      </ListGroup>
    {:else if filtering && !shownList.length}
      <ListGroup>
        <EmptyState icon="search" compact title="No matches" body={query.trim() ? `Nothing called “${query.trim()}”${kind !== 'all' ? ` in ${KINDS.find((k) => k.value === kind)?.label}` : ''}.` : 'None of your automations use this kind of trigger.'}>
          {#snippet action()}<Button variant="tinted" size="sm" onclick={() => ((query = ''), (kind = 'all'))}>Show All</Button>{/snippet}
        </EmptyState>
      </ListGroup>
    {:else if shownList.length}
      <ListGroup
        header={filtering ? `${shownList.length} ${shownList.length === 1 ? 'Result' : 'Results'}` : 'Your Automations'}
        class={stale ? 'stale' : ''}
        footer={stale ? 'Showing the last known state — reconnecting to your PC.' : undefined}
      >
        {#each shownList as a (a.id)}
          {@render row(a, false)}
        {/each}
      </ListGroup>
    {/if}

    {#if !filtering}
      <!-- suggestions + templates sit below the list, so late data never pushes it down -->
      <ListSuggest
        items={suggItems}
        loading={suggestions.loading && !!list}
        primary="automation"
        onautomation={(s) => {
          const x = suggOf(s);
          if (!x) return;
          fromAi = false;
          openNew(automationSeed(x));
        }}
        onshortcut={(s) => {
          const x = suggOf(s);
          if (!x) return;
          stashShortcutSeed(shortcutSeed(x));
          nav.push('shortcuts', { new: '1', seed: '1' });
        }}
        ondismiss={dismissSuggestion}
      />

      {#if few && ranked.length}
        <section class="tpl">
          <div class="gh">
            <h3 class="t-eyebrow">{recCount && hw?.gpu ? `Picked for Your ${hw.gpu}` : 'Start From a Template'}</h3>
            <button type="button" class="see" onclick={() => (haptic('tick'), (galleryOpen = true))}>See All</button>
          </div>
          <div class="rail" role="list">
            {#each ranked.slice(0, 8) as t (t.id)}
              <div role="listitem"><ListTemplateCard {t} onuse={useTemplate} line={lines[t.id]} reserve={canBacktest(t.input.trigger)} /></div>
            {/each}
          </div>
        </section>
      {:else if list && ranked.length}
        <ListGroup>
          <ListRow icon="apps" iconTint="accent" title="Browse Templates" subtitle={browseSub} onclick={() => (galleryOpen = true)} chevron />
        </ListGroup>
      {/if}

      <!-- recent activity: the last 24 hours (failures of automations that are on live in Needs Attention) -->
      {#if recent.length}
        <ListGroup header="Recent Activity">
          {#each recent as a (a.id)}
            {#if !a.last_result!.ok}
              <!-- a failure looks the same everywhere on the page: the sentence, when, and a one-tap Fix… -->
              {@render row(a, true, true)}
            {:else}
              <div class="item ritem">
                <ListSwipe
                  open={sideOf(`r:${a.id}`)}
                  onopenchange={setSide(`r:${a.id}`)}
                  lead={{ label: 'Run Again', icon: 'play', tone: 'accent', run: () => runNow(a) }}
                  trail={{ label: 'Hide', icon: 'eye-off', tone: 'gray', destructive: true, run: () => hideRun(a) }}
                >
                  {@const look = automationLook(a)}
                  {@const sw = swatch(look.color)}
                  <Pressable class="amain rmain" feedback="highlight" label="{a.name}: last run" onclick={() => showRun(a)}>
                    <span class="chip" class:ink={sw.key === 'amber'} style="--sw: {sw.hex}"
                      ><Icon name={look.icon} size={17} stroke={2.1} /><span class="badge good" aria-hidden="true"><Icon name="check" size={8} stroke={3.4} /></span></span
                    >
                    <span class="txt">
                      <span class="nm">{a.name}</span>
                      <span class="when">{didText(a.actions, a.last_result, specs)}</span>
                    </span>
                    <span class="ago">{timeOfDay.format(a.last_run_ms!)}</span>
                    <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={14} stroke={2.6} /></span>
                  </Pressable>
                </ListSwipe>
              </div>
            {/if}
          {/each}
        </ListGroup>
      {/if}

      <ListGroup footer="Shortcuts are one-tap action lists you run yourself.">
        <ListRow icon="shortcut" iconTint="accent" title="Shortcuts" to="shortcuts" />
        <ListRow icon="timeline" iconTint="neutral" title="Full History" to="timeline" />
      </ListGroup>
    {/if}
  {/if}
</Page>

<AutomationEditor bind:open={editorOpen} automation={editing} {seed} onsaved={saved} ondeleted={(a) => removeLocal(a.id)} onrestored={(a) => upsertLocal(a)} />
<RunDetail
  bind:open={runOpen}
  name={runOf?.name ?? ''}
  result={runOf?.last_result ?? null}
  steps={runOf?.actions}
  {specs}
  automationId={runOf?.id}
  onfix={applyFix}
  onrunagain={() => runOf && runNow(runOf)}
/>
<ListTemplates bind:open={galleryOpen} cards={ranked} hidden={adopted.size} onuse={useTemplate} {lines} />

<style>
  /* the composer card carries its own bottom margin */
  .ai {
    margin-bottom: -4px;
  }

  /* --- search + trigger filter (8 or more) --- */
  .find {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-bottom: 14px;
  }
  .kinds {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 -16px;
    padding: 0 16px;
  }
  .kinds::-webkit-scrollbar {
    display: none;
  }
  .kind {
    flex: none;
    position: relative;
    min-height: 32px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform var(--dur-press) var(--ease-out);
  }
  .kind::after {
    content: '';
    position: absolute;
    inset: -6px 0;
  }
  .kind:active {
    transform: scale(calc(1 - 0.05 * var(--dur-move)));
  }
  .kind.on {
    background: var(--label);
    color: var(--bg);
    font-weight: var(--w-semibold);
  }
  .kind:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .why {
    font-size: 14px;
    color: var(--label);
    line-height: 1.3;
    text-wrap: pretty;
  }

  /* --- rows (each wrapped in a swipe container) --- */
  .item {
    position: relative;
  }
  .item + .item::before {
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
  .arow {
    position: relative;
    display: flex;
    align-items: center;
  }
  .arow > :global(:first-child) {
    flex: 1;
    min-width: 0;
  }
  .arow :global(.amain) {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    width: 100%;
    padding: 12px 8px 12px 16px;
    text-align: left;
    min-height: 64px;
  }
  .sw {
    flex: none;
    padding-right: 16px;
  }
  .chip {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--sw);
    color: #fff;
    margin-top: 1px;
  }
  .chip.ink {
    color: #1d1503;
  }
  /* run status in the look chip's corner (Recent Activity) */
  .chip {
    position: relative;
  }
  .badge {
    position: absolute;
    right: -4px;
    bottom: -4px;
    display: grid;
    place-items: center;
    width: 15px;
    height: 15px;
    border-radius: 50%;
    color: #fff;
    box-shadow: 0 0 0 2px var(--surface);
  }
  .badge.good {
    background: var(--good);
  }
  .badge.bad {
    background: var(--bad);
  }
  :global([data-theme='dark']) .badge.good {
    color: oklch(0.18 0.02 150);
  }
  /* trailing secondary text on the title line ('yesterday', '10:53 PM') */
  .ago {
    flex: none;
    margin-left: auto;
    padding-left: 8px;
    font-size: 15px;
    line-height: 21px;
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .arow :global(.rmain) {
    padding-right: 16px;
    min-height: 60px;
  }
  .chev {
    flex: none;
    display: grid;
    height: 21px;
    place-items: center;
    margin-left: 6px;
    color: var(--label-4, var(--label-3));
  }
  .txt {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .nm {
    font-size: 17px;
    font-weight: var(--w-regular);
    letter-spacing: -0.01em;
    color: var(--label);
    line-height: 1.25;
  }
  .when {
    font-size: 14px;
    color: var(--label-2);
    line-height: 1.3;
    text-wrap: pretty;
  }
  .st {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    margin-top: 2px;
    font-size: 13px;
    line-height: 1.3;
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .st > span:first-child {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .cc {
    display: inline-flex;
    align-items: center;
    color: var(--label-3);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--label-4);
  }
  .tone-bad {
    color: var(--bad);
  }
  /* off: monochrome chip, dimmed name; the row itself stays fully opaque */
  .arow.off .chip {
    filter: grayscale(1);
  }
  .arow.off .nm {
    color: var(--label-2);
  }
  :global(.stale) .arow {
    opacity: 0.6;
  }

  /* skeleton rows */
  .skwrap {
    animation: sk-in var(--dur-ui, 0.2s) var(--ease-out) 200ms both;
  }
  @keyframes sk-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .skwrap {
      animation-duration: 1ms;
    }
  }
  .sk {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 16px;
  }
  .skl {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  /* --- templates rail --- */
  .tpl {
    margin: 0 0 26px;
  }
  .gh {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    padding: 0 16px 7px;
  }
  .gh h3 {
    margin: 0;
    min-width: 0;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .see {
    margin: -12px -8px -8px 0;
    min-height: 44px;
    padding: 0 8px;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .see:active {
    opacity: 0.5;
  }
  .see:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -6px;
    border-radius: 10px;
  }
  .rail {
    display: flex;
    gap: 12px;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    scroll-padding: 0 16px;
    padding: 2px 16px 6px;
    margin: 0 -16px;
    scrollbar-width: none;
  }
  .rail::-webkit-scrollbar {
    display: none;
  }
  .rail > div {
    scroll-snap-align: start;
    flex: none;
  }
</style>
