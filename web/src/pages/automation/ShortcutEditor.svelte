<!--
  Shortcut editor sheet. Order: (new: AI "Describe it" composer) · live tile preview · name, icon row (opens the
  searchable ShortcutIconSheet) and color swatches · ACTIONS (+ starter chips on new shortcuts; once it has a name, AI
  Suggest Actions right under them) · Ask Each Time · Test Run with per-step progress · Add to Home Screen / Copy Link / Run on a
  Schedule · Delete (confirmed by an action sheet, undo toast after; Undo hands the restored shortcut back via onrestored).
  Saved shortcuts whose last run failed open with the red EditorFailure callout (Ask Gemini + Run Again) and list their
  run history (EditorHistory). Protected steps are confirmed with EditorConfirm's hold-to-run, like AutomationEditor.
  Until the user picks an icon or color, both follow the name as it's typed (catalog.ts lookFromName).
-->
<script lang="ts">
  import { tick } from 'svelte';
  import { fade } from 'svelte/transition';
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep, RunResult, Shortcut, ShortcutInput } from '$lib/types/extras';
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
  import ShortcutEditorAsk from './ShortcutEditorAsk.svelte';
  import { PALETTE, iconLabel, isDangerous, lookFromName, starterSteps, swatchFor, tileIcon, type AskStep, type StepIdea } from './catalog';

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
  const valid = $derived(named && draft.actions.length > 0);
  const hasDanger = $derived(draft.actions.some((s) => isDangerous(s.action, specs)));
  const invalidHint = $derived(!named && !draft.actions.length ? 'Name it and add an action to save' : !named ? 'Name it to save' : !draft.actions.length ? 'Add an action to save' : '');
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
      haptic('warning');
      toast.warning(!named ? 'Give it a name first' : 'Add at least one action');
      if (!named) nameEl?.focus();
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
    guard(shortcut && dirty ? 'Test Changes' : 'Test Run', () => void startRun(hasDanger));
  }

  function runAgain() {
    if (!draft.actions.length || run.running) return;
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
        // an unsaved draft: each step through POST /actions/{id}
        await testSteps(steps, (e) => {
          run.on(e);
          if (e.type === 'step' && e.step.ok && e.index + 1 < steps.length) haptic('tick');
        }, run.signal);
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

<FormSheet bind:open title={shortcut ? 'Edit Shortcut' : 'New Shortcut'} doneLabel={shortcut ? 'Save' : 'Add'} busy={saving} {dirty} ondone={save} doneDisabled={!valid}>
  {#if !shortcut && !seed && aiOn}
    <div class="compose">
      <AiComposer variant="inline" mode="shortcut" onedit={(input, look) => prefill(input, look)} />
    </div>
  {/if}

  <div class="hero">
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
    <label class="name">
      <span class="sr-only">Name</span>
      <input bind:this={nameEl} bind:value={draft.name} type="text" placeholder="Name" maxlength="40" enterkeyhint="done" autocomplete="off" />
    </label>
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
    <StepList bind:steps={draft.actions} {specs} {specsError} exclude={['shortcut.run']} dangerNote="Asks you to confirm before running" onretry={() => loadSpecs(true)} />
    {#if starters.length}
      <div class="starters" role="group" aria-label="Common actions">
        {#each starters as s (s.step.action)}
          <button type="button" class="starter" onclick={(e) => addStarter(s, e)} aria-label="Add {s.label}" out:fade={{ duration: dur(140) }}>
            <Icon name={s.icon} size={15} stroke={2.1} />
            <span>{s.label}</span>
          </button>
        {/each}
      </div>
    {/if}
    {#if aiOn && named}
      <!-- AI help sits where the shortcut is being built, as soon as it has a name to go on -->
      <div class="suggest" transition:fade={{ duration: dur(160) }}>
        <ShortcutEditorSuggest name={draft.name} steps={draft.actions} {specs} onadd={addStep} />
      </div>
    {/if}
    {#if invalidHint}
      <p class="hint" transition:fade={{ duration: dur(150) }}>{invalidHint}</p>
    {:else if hasDanger}
      <p class="fine"><Icon name="shield" size={14} stroke={2.2} /> This shortcut has protected steps, so you’ll hold to confirm each time you run it.</p>
    {/if}
  </section>

  <ShortcutEditorAsk bind:steps={draft.actions} {specs} />

  {#if draft.actions.length}
    <ListGroup footer={run.kind ? undefined : shortcut && !dirty ? 'Runs the saved shortcut on your PC now.' : `Runs each step on your PC now${askedCount ? ', using the values set above' : ''}. Nothing is saved.`}>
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
      <ListRow title="Delete Shortcut" destructive onclick={askDelete} chevron={false} haptic={false} />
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
  .compose {
    margin: 0 0 var(--sp-4);
  }
  .hero {
    display: grid;
    place-items: center;
    padding: 4px 0 22px;
  }
  .stack {
    display: grid;
  }
  .layer {
    grid-area: 1 / 1;
  }

  .name {
    display: block;
    padding: 0 16px;
  }
  .name input {
    width: 100%;
    min-height: 48px;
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
  }
  .cl {
    padding: 0 16px;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .swatches {
    display: grid;
    /* every cell is at least 44pt wide × 48pt tall (8 across on a 393pt phone; wraps on narrower screens) */
    grid-template-columns: repeat(auto-fit, minmax(44px, 1fr));
    padding: 0 4px;
  }
  .swb {
    display: grid;
    place-items: center;
    height: 48px;
    min-width: 44px;
    border: 0;
    padding: 0;
    background: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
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
  .starters {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 12px 0 0;
  }
  /* quick-add chips: filled tinted capsules (accent at 12%, accent label), 44pt tall */
  .starter {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px 0 12px;
    border: 0;
    border-radius: 22px;
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium, 500);
    color: var(--accent);
    background: color-mix(in oklab, var(--accent) 12%, transparent);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform 0.15s var(--ease-out);
  }
  .starter :global(svg) {
    color: currentColor;
  }
  .starter:active {
    transform: scale(0.95);
  }
  :global([data-motion='reduce']) .starter {
    transition: none;
  }
  .starter:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .hint {
    margin: 10px 16px 0;
    font-size: 13px;
    color: var(--label-3);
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
