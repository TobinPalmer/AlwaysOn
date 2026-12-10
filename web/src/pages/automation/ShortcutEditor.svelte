<!--
  Shortcut editor sheet. Order: live tile preview · (new: AI "Describe it" composer right under it) · name (captioned, with an
  inline clear button), icon row (opens the searchable ShortcutIconSheet) and color swatches · ACTIONS (+ starter chips inside
  the Add Action card on new shortcuts; once it has a name, AI Suggest Actions right under them; each step's ⋯ menu has Ask
  Each Time) · Test Run with per-step progress · Add to Home Screen / Copy Link / Run on a Schedule · Delete (confirmed by an
  action sheet, undo toast after; Undo hands the restored shortcut back via onrestored). While it can't be saved, the sheet's
  footer says why and jumps to the missing piece (EditorHint).
  Run Shortcut steps reuse another shortcut ("Done for today" runs "Leaving"); picks that would loop back here, at any depth,
  are refused on pick and before save/run (catalog.ts stepIssue).
  Saved shortcuts whose last run failed open with the red EditorFailure callout (Ask Gemini + Run Again) and list their
  run history (EditorHistory). Protected steps are confirmed with EditorConfirm's hold-to-run, like AutomationEditor.
  Until the user picks an icon or color, both follow the name as it's typed (catalog.ts lookFromName).
-->
<script lang="ts">
  import { tick } from 'svelte';
  import { fade } from 'svelte/transition';
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep, RunResult, Shortcut, ShortcutInput, ShortcutsTopic } from '$lib/types/extras';
  import type { IconName } from '$lib/ui/icons';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { listActions } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { topic } from '$lib/core/live.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import FormSheet from './FormSheet.svelte';
  import StepList from './StepList.svelte';
  import AiComposer from './AiComposer.svelte';
  import EditorActionSheet from './EditorActionSheet.svelte';
  import EditorRun from './EditorRun.svelte';
  import EditorConfirm from './EditorConfirm.svelte';
  import EditorFailure from './EditorFailure.svelte';
  import EditorHistory from './EditorHistory.svelte';
  import { recordRun } from './shortcut-activity.svelte.js';
  import { EditorRunState } from './editor-run.svelte.js';
  import { friendlyError } from './editor-checks';
  import { streamRun, testSteps } from './run';
  import { copyText, runLink, runningLabel } from './shortcutRun';
  import ShortcutTile from './ShortcutTile.svelte';
  import ShortcutShare from './ShortcutShare.svelte';
  import ShortcutIconSheet from './ShortcutIconSheet.svelte';
  import ShortcutEditorSuggest from './ShortcutEditorSuggest.svelte';
  import EditorHint from './EditorHint.svelte';
  import AddChips from './AddChips.svelte';
  import { PALETTE, iconLabel, isDangerous, lookFromName, runsProtected, starterSteps, stepIssue, swatchFor, tileIcon, type AskStep, type ShortcutRef, type StepIdea } from './catalog';

  interface Props {
    open?: boolean;
    shortcut?: Shortcut | null;
    seed?: ShortcutInput | null;
    onsaved?: (s: Shortcut) => void;
    ondeleted?: (s: Shortcut) => void;
    /** Undo after Delete re-created the shortcut (it comes back with a new id) */
    onrestored?: (s: Shortcut) => void;
  }
  let { open = $bindable(false), shortcut = null, seed = null, onsaved, ondeleted, onrestored }: Props = $props();

  const DEFAULT_ICON: IconName = 'bolt';
  type Draft = { name: string; icon: IconName; color: string; actions: AskStep[] };
  let draft = $state<Draft>({ name: '', icon: DEFAULT_ICON, color: PALETTE[0].hex, actions: [] });
  let initial = $state('');
  let saving = $state(false);
  let specs = $state<ActionSpec[]>([]);
  let specsError = $state(false);
  let nameEl = $state<HTMLInputElement>();
  /** the user (or a saved shortcut / AI draft) chose the look: stop following the name */
  let lookChosen = $state(false);
  let iconSheet = $state(false);
  let confirmDelete = $state(false);
  /** protected steps: hold-to-run confirmation before any run (guard) */
  let confirmOpen = $state(false);
  let confirmVerb = $state('Run');
  let pending: (() => void) | null = null;
  /** the saved shortcut's latest run from this editor (feeds the failure callout + history) */
  let savedRun = $state<RunResult | null>(null);
  let runVersion = $state(0);
  let doEl = $state<HTMLElement>();
  let shareOpen = $state(false);
  let swatchEls: HTMLButtonElement[] = $state([]);
  let stepList = $state<{ openPicker: () => void }>();
  let nameFocus = $state(false);
  const nameId = `sc-name-${Math.random().toString(36).slice(2, 8)}`;

  // every shortcut (live topic, else fetched when the sheet opens): what a Run Shortcut step can pick
  const scTopic = topic<ShortcutsTopic>('shortcuts');
  let fetchedList = $state<Shortcut[] | null>(null);
  const allShortcuts = $derived<ShortcutRef[] | null>(
    (() => {
      const src = scTopic.value?.shortcuts ?? fetchedList;
      return src ? [...src].sort((a, b) => a.order - b.order) : null;
    })(),
  );

  const aiOn = $derived(!caps.known || caps.has('ai'));
  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
  const run = new EditorRunState();

  function loadSpecs(force = false) {
    specsError = false;
    listActions(force)
      .then((s) => (specs = s))
      .catch(() => (specsError = true));
  }

  let wasOpen = false;
  $effect(() => {
    if (open && !wasOpen) {
      const src = shortcut ?? seed;
      draft = {
        name: src?.name ?? '',
        icon: src?.icon ? tileIcon(src.icon) : DEFAULT_ICON,
        color: swatchFor(src?.color ?? PALETTE[0].hex).hex,
        actions: structuredClone($state.snapshot(src?.actions ?? []) as AskStep[]),
      };
      lookChosen = !!(shortcut || seed?.icon || seed?.color);
      initial = JSON.stringify(draft);
      run.clear();
      tilePhase = null;
      savedRun = null;
      loadSpecs();
      api
        .get<ShortcutsTopic>('/shortcuts')
        .then((r) => (fetchedList = r.shortcuts))
        .catch(() => {});
      if (!src && !aiOn) setTimeout(() => nameEl?.focus(), 450);
    }
    if (!open && wasOpen) run.abort();
    wasOpen = open;
  });

  // icon + color follow the name until one is picked
  const guess = $derived(lookChosen ? null : lookFromName(draft.name));
  const autoLook = $derived(!lookChosen && !!guess);
  $effect(() => {
    if (lookChosen || !open) return;
    const g = guess;
    draft.icon = g?.icon ?? DEFAULT_ICON;
    draft.color = g?.color ?? PALETTE[0].hex;
  });

  const sw = $derived(swatchFor(draft.color));
  const dirty = $derived(open && JSON.stringify(draft) !== initial);
  const named = $derived(!!draft.name.trim());
  /** Run Shortcut steps that can't run: none chosen, gone, or looping back here (at any depth) */
  const issues = $derived(draft.actions.map((s) => stepIssue(s, { selfId: shortcut?.id, shortcuts: allShortcuts })));
  const firstIssue = $derived(issues.findIndex(Boolean));
  const valid = $derived(named && draft.actions.length > 0 && firstIssue < 0);
  const hasDanger = $derived(draft.actions.some((s) => isDangerous(s.action, specs) || runsProtected(s, allShortcuts, specs)));
  const reason = $derived(
    !named && !draft.actions.length ? 'Name it and add an action to save' : !named ? 'Name it to save' : !draft.actions.length ? 'Add an action to save' : firstIssue >= 0 ? (issues[firstIssue] ?? '') : '',
  );
  const starters = $derived(!shortcut ? starterSteps(specs, draft.actions) : []);
  /** what the failure callout explains: a run from this editor, else the saved shortcut's last run */
  const lastResult = $derived<RunResult | null>(savedRun ?? shortcut?.last_result ?? null);

  function pickIcon(ic: IconName) {
    draft.icon = ic;
    lookChosen = true;
  }
  function pickColor(hex: string) {
    haptic('select');
    draft.color = hex;
    lookChosen = true;
  }
  function swatchKey(e: KeyboardEvent, i: number) {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = (i + d + PALETTE.length) % PALETTE.length;
    pickColor(PALETTE[n].hex);
    swatchEls[n]?.focus();
  }

  function addStep(step: ActionStep) {
    draft.actions = [...draft.actions, step];
  }

  function clearName() {
    haptic('light');
    draft.name = '';
    nameEl?.focus();
  }

  /** the footer hint (and a tap on the disabled Add/Save): jump to what's missing */
  function resolve() {
    haptic('light');
    const behavior: ScrollBehavior = dur(1) ? 'smooth' : 'auto';
    if (!named) {
      nameEl?.scrollIntoView({ behavior, block: 'center' });
      nameEl?.focus({ preventScroll: true });
      return;
    }
    if (!draft.actions.length) {
      doEl?.scrollIntoView({ behavior, block: 'center' });
      setTimeout(() => stepList?.openPicker(), dur(280));
      return;
    }
    const rows = doEl?.querySelectorAll<HTMLElement>('.steps > [role="listitem"]');
    (rows?.[firstIssue] ?? doEl)?.scrollIntoView({ behavior, block: 'center' });
  }
  function explain() {
    haptic('warning');
    toast.warning(reason || 'Add at least one action', { icon: 'warning' });
    resolve();
  }
  /** quick-add chip → new step: the new row flies in from the chip (FLIP, transform/opacity only) */
  async function addStarter(i: StepIdea, e: MouseEvent) {
    const from = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect();
    haptic('light');
    addStep(structuredClone($state.snapshot(i.step)) as ActionStep);
    if (!from || settings.reducedMotion) return;
    await tick();
    const rows = doEl?.querySelectorAll<HTMLElement>('.steps > [role="listitem"]');
    const el = rows?.[rows.length - 1];
    if (!el || typeof el.animate !== 'function') return;
    const to = el.getBoundingClientRect();
    if (!to.width || !to.height) return;
    const s = Math.min(1, Math.max(0.35, from.height / to.height));
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${s})`, opacity: 0.4 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 360, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    );
  }

  /** AI composer → prefill the form (never saves by itself). */
  function prefill(input: { name: string; actions: ActionStep[] }, look: { icon: string; color: string }) {
    draft = {
      name: input.name ?? draft.name,
      icon: look.icon ? tileIcon(look.icon) : draft.icon,
      color: look.color ? swatchFor(look.color).hex : draft.color,
      actions: structuredClone($state.snapshot(input.actions ?? []) as AskStep[]),
    };
    lookChosen = !!(look.icon || look.color);
    haptic('success');
  }

  async function save(): Promise<Shortcut | null> {
    if (!valid) {
      explain();
      return null;
    }
    saving = true;
    const body: ShortcutInput = { ...$state.snapshot(draft), name: draft.name.trim() };
    try {
      const saved = shortcut ? await api.put<Shortcut>(`/shortcuts/${encodeURIComponent(shortcut.id)}`, body) : await api.post<Shortcut>('/shortcuts', body);
      haptic('success');
      toast.success(shortcut ? 'Saved' : `Added “${saved.name}”`, { icon: 'shortcut' });
      initial = JSON.stringify(draft);
      open = false;
      onsaved?.(saved);
      return saved;
    } catch (e) {
      haptic('error');
      toast.error(e);
      return null;
    } finally {
      saving = false;
    }
  }

  // ---------------------------------------------------------------- test run (per-step progress on the tile + list)
  let tilePhase = $state<'run' | 'ok' | 'fail' | null>(null);
  let tileTimer: ReturnType<typeof setTimeout> | undefined;
  const tileProgress = $derived(tilePhase === 'ok' ? 1 : run.steps.length ? Math.max(0.06, run.results.filter(Boolean).length / run.steps.length) : 0);
  const tileMeta = $derived(tilePhase === 'run' ? runningLabel(run.steps[Math.max(0, run.current)], specs) : tilePhase === 'ok' ? 'Done' : tilePhase === 'fail' ? 'Didn’t finish' : undefined);
  const askedCount = $derived(draft.actions.reduce((n, s) => n + (s.ask?.length ?? 0), 0));

  /** protected steps run only after EditorConfirm's hold-to-run (same as AutomationEditor) */
  function guard(verb: string, fn: () => void) {
    if (hasDanger) {
      haptic('warning');
      confirmVerb = verb;
      pending = fn;
      confirmOpen = true;
    } else fn();
  }

  function testRun() {
    if (!draft.actions.length || run.running) return;
    if (firstIssue >= 0) return explain();
    guard(shortcut && dirty ? 'Test Changes' : 'Test Run', () => void startRun(hasDanger));
  }

  function runAgain() {
    if (!draft.actions.length || run.running) return;
    if (firstIssue >= 0) return explain();
    guard('Run', () => void startRun(hasDanger));
  }

  async function startRun(confirm: boolean) {
    haptic('medium');
    clearTimeout(tileTimer);
    const steps = $state.snapshot(draft.actions) as ActionStep[];
    run.start('test', steps);
    tilePhase = 'run';
    try {
      if (shortcut && !dirty) {
        // the saved shortcut, exactly as the tile runs it (streams per-step progress)
        const res = await streamRun(`/shortcuts/${encodeURIComponent(shortcut.id)}/run`, confirm ? { confirm: true } : {}, (e) => {
          run.on(e);
          if (e.type === 'step' && e.step.ok && e.index + 1 < steps.length) haptic('tick');
        }, run.signal);
        if (!res && run.running) run.finish({ ok: true, ts: Date.now(), duration_ms: Date.now() - run.started, reason: 'manual', steps: steps.map((s) => ({ action: s.action, ok: true })) } satisfies RunResult);
        if (run.result) {
          savedRun = run.result;
          recordRun(shortcut.id, run.result);
          runVersion++;
        }
      } else {
        // an unsaved draft: each step through POST /actions/{id}; Run Shortcut steps run the other shortcut's steps
        const all = allShortcuts;
        await testSteps(
          steps,
          (e) => {
            run.on(e);
            if (e.type === 'step' && e.step.ok && e.index + 1 < steps.length) haptic('tick');
          },
          run.signal,
          { shortcut: (id) => (id === shortcut?.id ? undefined : all?.find((s) => s.id === id)) },
        );
      }
      const ok = !!run.result?.ok;
      tilePhase = ok ? 'ok' : 'fail';
      haptic(ok ? 'success' : 'error');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'aborted') return;
      run.fail(friendlyError(e instanceof Error ? e.message : String(e)));
      tilePhase = 'fail';
      haptic('error');
    }
    tileTimer = setTimeout(() => (tilePhase = null), 1800);
  }

  // ---------------------------------------------------------------- share / schedule / delete
  async function copyLink() {
    if (!shortcut) return;
    if (await copyText(runLink(shortcut.id))) {
      haptic('success');
      toast.success('Link copied', { icon: 'link', detail: 'Opening it runs this shortcut.' });
    } else {
      haptic('error');
      toast.warning('Couldn’t copy the link');
    }
  }

  async function schedule() {
    if (!shortcut) return;
    let id = shortcut.id;
    if (dirty) {
      const s = await save();
      if (!s) return;
      id = s.id;
    } else open = false;
    nav.push('automations', { new: '1', shortcut: id });
  }

  function askDelete() {
    haptic('warning');
    confirmDelete = true;
  }

  async function remove() {
    if (!shortcut) return;
    const s = shortcut;
    try {
      await api.del(`/shortcuts/${encodeURIComponent(s.id)}`);
      haptic('success');
      open = false;
      ondeleted?.(s);
      toast.undo(`Deleted “${s.name}”`, async () => {
        try {
          const back = await api.post<Shortcut>('/shortcuts', { name: s.name, icon: s.icon, color: s.color, actions: $state.snapshot(s.actions), order: s.order } satisfies ShortcutInput);
          haptic('success');
          onrestored?.(back);
        } catch (e) {
          haptic('error');
          toast.error(e, { detail: `“${s.name}” couldn’t be put back.` });
        }
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  const previewName = $derived(draft.name.trim() || 'New Shortcut');
</script>

{#snippet hint()}
  <EditorHint text={reason} icon={!named ? 'pencil' : firstIssue >= 0 ? 'warning' : 'plus'} onclick={resolve} />
{/snippet}

{#snippet starterChips()}
  <AddChips items={starters} key={(s) => s.step.action} text={(s) => s.label} label="Common actions" onadd={(s, e) => addStarter(s, e)} />
{/snippet}

<FormSheet
  bind:open
  title={shortcut ? 'Edit Shortcut' : 'New Shortcut'}
  doneLabel={shortcut ? 'Save' : 'Add'}
  busy={saving}
  {dirty}
  ondone={save}
  doneDisabled={!valid}
  ondisabled={explain}
  footer={valid ? undefined : hint}
>
  <div class="hero" class:tight={!shortcut && !seed && aiOn}>
    <div class="stack">
      {#key sw.key}
        <div class="layer" in:fade={{ duration: dur(260) }} out:fade={{ duration: dur(260) }}>
          <ShortcutTile
            size="preview"
            name={previewName}
            placeholder={!named}
            icon={draft.icon}
            color={sw.hex}
            count={draft.actions.length}
            dangerous={hasDanger}
            phase={tilePhase}
            progress={tileProgress}
            meta={tileMeta}
          />
        </div>
      {/key}
    </div>
  </div>

  {#if !shortcut && !seed && aiOn}
    <div class="compose">
      <AiComposer variant="inline" mode="shortcut" onedit={(input, look) => prefill(input, look)} />
    </div>
  {/if}

  {#if shortcut && lastResult && !lastResult.ok}
    <EditorFailure
      shortcut={{ name: draft.name.trim() || shortcut.name, actions: shortcut.actions }}
      result={lastResult}
      steps={draft.actions}
      {specs}
      running={run.running}
      onrunagain={runAgain}
      onfix={(next) => (draft.actions = next as AskStep[])}
    />
  {/if}

  <ListGroup footer={autoLook ? 'Icon and color follow the name until you pick one.' : undefined}>
    <div class="name">
      <label class="cap" for={nameId}>Name</label>
      <div class="nrow">
        <input
          id={nameId}
          bind:this={nameEl}
          bind:value={draft.name}
          type="text"
          placeholder="e.g. Movie Night"
          maxlength="40"
          enterkeyhint="done"
          autocomplete="off"
          onfocus={() => (nameFocus = true)}
          onblur={() => (nameFocus = false)}
        />
        {#if nameFocus && draft.name}
          <button type="button" class="clear" aria-label="Clear name" onpointerdown={(e) => e.preventDefault()} onclick={clearName} transition:fade={{ duration: dur(120) }}>
            <span class="x"><Icon name="close" size={10} stroke={3} /></span>
          </button>
        {/if}
      </div>
    </div>
    <ListRow title="Icon" value={iconLabel(draft.icon)} chevron onclick={() => (iconSheet = true)} haptic="light">
      {#snippet leading()}
        <span class="glyph" class:ink={sw.ink} style="--sw: {sw.hex}"><Icon name={draft.icon} size={17} stroke={2.1} /></span>
      {/snippet}
    </ListRow>
    <div class="color">
      <span class="cl">Color</span>
      <div class="swatches" role="radiogroup" aria-label="Color">
        {#each PALETTE as p, i (p.key)}
          {@const on = sw.key === p.key}
          <button
            bind:this={swatchEls[i]}
            type="button"
            class="swb"
            role="radio"
            aria-checked={on}
            aria-label={p.name}
            tabindex={on ? 0 : -1}
            onclick={() => pickColor(p.hex)}
            onkeydown={(e) => swatchKey(e, i)}
          >
            <span class="dot" class:on style="--sw: {p.hex}"></span>
          </button>
        {/each}
      </div>
    </div>
  </ListGroup>

  <section class="do" bind:this={doEl}>
    <div class="gh"><h3 class="t-eyebrow">Actions</h3><span class="n">{draft.actions.length > 1 ? 'Runs top to bottom' : ''}</span></div>
    <StepList
      bind:this={stepList}
      bind:steps={draft.actions}
      {specs}
      {specsError}
      include={['shortcut.run']}
      ask
      shortcuts={allShortcuts}
      selfId={shortcut?.id}
      onretry={() => loadSpecs(true)}
      starters={starters.length ? starterChips : undefined}
    />
    {#if aiOn && named}
      <!-- AI help sits where the shortcut is being built, as soon as it has a name to go on -->
      <div class="suggest" transition:fade={{ duration: dur(160) }}>
        <ShortcutEditorSuggest name={draft.name} steps={draft.actions} {specs} onadd={addStep} />
      </div>
    {/if}
    {#if hasDanger}
      <p class="fine"><Icon name="shield" size={14} stroke={2.2} /> This shortcut has protected steps, so you’ll hold to confirm each time you run it.</p>
    {/if}
  </section>

  {#if draft.actions.length}
    <ListGroup footer={run.kind ? undefined : shortcut && !dirty ? 'Runs the saved shortcut on your PC now.' : `Runs each step on your PC now${askedCount ? ', using the values in the steps' : ''}. Nothing is saved.`}>
      <ListRow
        title={run.running ? 'Running…' : run.kind ? 'Test Again' : 'Test Run'}
        icon="play"
        iconTint="good"
        disabled={run.running}
        onclick={testRun}
        haptic={false}
      />
      {#if run.kind}
        <div transition:fade={{ duration: dur(160) }}><EditorRun {run} {specs} /></div>
      {/if}
    </ListGroup>
  {/if}

  {#if shortcut}
    <EditorHistory
      {shortcut}
      {specs}
      version={runVersion}
      onrunagain={runAgain}
      onfix={(input) => {
        if (!input.actions) return;
        draft.actions = structuredClone($state.snapshot(input.actions)) as AskStep[];
        haptic('success');
        toast.show('Fix added to the steps. Save to keep it.', { icon: 'wand' });
      }}
    />

    <ListGroup>
      <ListRow title="Add to Home Screen" icon="plus" iconTint="accent" chevron onclick={() => (shareOpen = true)} />
      <ListRow title="Copy Link" subtitle="Opening the link runs it" icon="link" iconTint="cool" chevron={false} onclick={copyLink} />
      <ListRow title="Run on a Schedule…" subtitle="Make an automation that runs it" icon="clock" iconTint="warn" chevron onclick={schedule} />
    </ListGroup>

    <ListGroup>
      <button type="button" class="del" onclick={askDelete}>Delete Shortcut</button>
    </ListGroup>
  {/if}
</FormSheet>

<ShortcutIconSheet bind:open={iconSheet} icon={draft.icon} color={draft.color} onpick={pickIcon} />

{#if shortcut}
  <ShortcutShare bind:open={shareOpen} {shortcut} mode="home" />
{/if}

<EditorActionSheet
  bind:open={confirmDelete}
  message={`“${shortcut?.name ?? 'This shortcut'}” will be removed from every paired device. You can undo right after.`}
  actions={[{ label: 'Delete Shortcut', destructive: true, onclick: remove }]}
/>

<EditorConfirm bind:open={confirmOpen} name={draft.name.trim()} noun="Shortcut" steps={draft.actions} {specs} verb={confirmVerb} onconfirm={() => pending?.()} />

<style>
  .hero {
    display: grid;
    place-items: center;
    padding: 4px 0 22px;
  }
  /* new shortcut: Describe It sits directly under the preview */
  .hero.tight {
    padding-bottom: 14px;
  }
  .compose {
    margin: 0 0 var(--sp-5, 24px);
  }
  .stack {
    display: grid;
  }
  .layer {
    grid-area: 1 / 1;
  }

  /* captioned name field: a small "Name" label keeps it reading as editable once filled */
  .name {
    display: block;
    padding: 8px 0 0 16px;
  }
  .cap {
    display: block;
    font-size: 13px;
    line-height: 16px;
    color: var(--label-3);
  }
  .nrow {
    display: flex;
    align-items: center;
  }
  .name input {
    flex: 1;
    min-width: 0;
    min-height: 38px;
    padding: 0 16px 4px 0;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: 17px;
    outline: none;
  }
  .name input::placeholder {
    color: var(--label-3);
  }
  /* inline clear: 18pt gray circle inside a 44pt target, overlapping the caption band so the row stays compact */
  .clear {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -6px 0 -2px -12px;
    border: 0;
    padding: 0;
    background: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .clear .x {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--label-3);
    color: var(--surface);
    transition: transform 0.15s var(--ease-out), opacity 0.15s var(--ease-out);
  }
  .clear:active .x {
    transform: scale(0.86);
    opacity: 0.7;
  }
  .clear:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
    border-radius: 12px;
  }
  :global([data-motion='reduce']) .clear .x {
    transition: none;
  }
  /* hairlines between the custom rows and the ListRow, inset to the text like iOS */
  .name,
  .color {
    position: relative;
  }
  .color::before,
  .name + :global(.lrow)::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: 16px;
    height: 0.5px;
    background: var(--separator);
    z-index: 1;
  }
  .name + :global(.lrow) {
    position: relative;
  }
  .glyph {
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border-radius: 8px;
    background: var(--sw);
    color: #fff;
  }
  .glyph.ink {
    color: #1d1503;
  }

  .color {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 0 6px;
    container-type: inline-size;
  }
  .cl {
    padding: 0 16px;
    font-size: var(--fs-body);
    color: var(--label);
  }
  /* one row of 8 inside the group's 16pt content margins: the first ring lines up with "Color", the last ends 16pt from
     the card edge. Each cell is 40pt wide with a ::before widening the target to 44pt (neighbours overlap by 2pt). */
  .swatches {
    display: flex;
    justify-content: space-between;
    padding: 0 16px;
  }
  .swb {
    position: relative;
    display: grid;
    place-items: center;
    flex: 0 1 40px;
    height: 48px;
    min-width: 36px;
    border: 0;
    padding: 0;
    background: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .swb::before {
    content: '';
    position: absolute;
    inset: 0 -2px;
  }
  /* too narrow for 8 rings + margins (each cell may give up 4pt first): two rows of four */
  @container (max-width: 319px) {
    .swatches {
      display: grid;
      grid-template-columns: repeat(4, 44px);
      justify-content: space-between;
    }
    .swb {
      width: 44px;
    }
    .swb::before {
      inset: 0;
    }
  }
  .swb:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: 12px;
  }
  .dot {
    position: relative;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--sw);
    transition: transform 0.18s var(--ease-out);
  }
  .swb:active .dot {
    transform: scale(0.88);
  }
  /* selection ring in the label color (≥ 3:1 on the card in both themes) with a gap of card background between it and
     the swatch; opacity/scale only */
  .dot::after {
    content: '';
    position: absolute;
    inset: -5px;
    border-radius: 50%;
    border: 2.5px solid var(--label);
    opacity: 0;
    transform: scale(0.85);
    transition:
      opacity 0.18s var(--ease-out),
      transform 0.18s var(--ease-out);
  }
  .dot.on::after {
    opacity: 1;
    transform: none;
  }
  :global([data-motion='reduce']) .dot,
  :global([data-motion='reduce']) .dot::after {
    transition: none;
  }

  .do {
    margin-bottom: 26px;
  }
  .gh {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 0 16px 7px;
  }
  .gh h3 {
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .n {
    font-size: 13px;
    color: var(--label-3);
  }
  .del {
    display: block;
    width: 100%;
    min-height: 48px;
    padding: 0 var(--sp-4);
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-body);
    color: var(--bad);
    text-align: center;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: opacity var(--dur-press) var(--ease-out);
  }
  .del:active {
    opacity: 0.55;
  }
  .del:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  :global([data-motion='reduce']) .del {
    transition: none;
  }
  .fine {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin: 10px 16px 0;
    font-size: 13px;
    line-height: 1.35;
    color: var(--label-2);
  }
  .fine :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--warn);
  }
  .suggest {
    margin: 12px 0 0;
  }
</style>
