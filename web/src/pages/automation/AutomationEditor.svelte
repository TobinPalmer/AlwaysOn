<!--
  Automation builder sheet (new / edit / from template / from an AI draft / imported):
  Describe it (AI) · look + name · failed-run callout · When (+ insight) · Only If (Any/All) · Do (+ Test Run,
  Run Now, live progress) · checks · Explain / Optimize · Options · Protected Actions · History · ⋯ menu.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep, Automation, AutomationInput, AutomationsTopic, RunResult } from '$lib/types/extras';
  import { fade, fly } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api } from '$lib/core/api';
  import { listActions } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import FormSheet from './FormSheet.svelte';
  import TriggerEditor from './TriggerEditor.svelte';
  import ConditionList from './ConditionList.svelte';
  import StepList from './StepList.svelte';
  import AiComposer from './AiComposer.svelte';
  import EditorLook from './EditorLook.svelte';
  import EditorInsight from './EditorInsight.svelte';
  import EditorRun from './EditorRun.svelte';
  import EditorCooldown from './EditorCooldown.svelte';
  import EditorActionSheet from './EditorActionSheet.svelte';
  import EditorFailure from './EditorFailure.svelte';
  import EditorHistory from './EditorHistory.svelte';
  import EditorChecks from './EditorChecks.svelte';
  import EditorAI from './EditorAI.svelte';
  import EditorShare from './EditorShare.svelte';
  import EditorProtected from './EditorProtected.svelte';
  import EditorConfirm from './EditorConfirm.svelte';
  import { isDangerous, triggerStarterSteps, type StepIdea } from './catalog';
  import { blankAutomation, kindOf } from './triggers';
  import { automationLook, type Look } from './templates';
  import { optimizeFixes, suggestName, type Draft, type DraftFix } from './editor-checks';
  import { copyAutomationJson, importLink, shareAutomation, type ImportedAutomation } from './editor-share';
  import { EditorRunState } from './editor-run.svelte.js';
  import { streamRun, testSteps } from './run';
  import { dur } from './editor-motion';

  /** Fields the agent doesn't persist yet (backend gap) ride along on the body. */
  type Extra = { icon?: string; color?: string; match?: 'all' | 'any'; unattended_home?: boolean };

  interface Props {
    open?: boolean;
    /** editing an existing automation */
    automation?: Automation | null;
    /** starting point for a new one (template / AI draft / import) */
    seed?: AutomationInput | null;
    onsaved?: (a: Automation) => void;
    ondeleted?: (a: Automation) => void;
    /** Undo after delete re-created it (new id): the host should put it back in its list */
    onrestored?: (a: Automation) => void;
    onhistory?: (a: Automation) => void;
  }
  let { open = $bindable(false), automation = null, seed = null, onsaved, ondeleted, onrestored, onhistory: _onhistory }: Props = $props();

  // every bound field needs a value up front (bind:x={undefined} on a prop with a fallback throws)
  const fresh = (): Draft => ({ ...blankAutomation(), conditions: [], cooldown_s: 60, match: 'all', allow_dangerous: false, unattended_home: false, notify: false });
  let draft = $state<Draft>(fresh());
  let initial = $state('');
  let saving = $state(false);
  let specs = $state<ActionSpec[]>([]);
  let specsError = $state(false);
  let others = $state<Automation[]>([]);
  let nameEl = $state<HTMLInputElement>();
  let doEl = $state<HTMLElement>();
  let shake = $state(false);
  let menuOpen = $state(false);
  let shareOpen = $state(false);
  let importOnly = $state(false);
  let confirmOpen = $state(false);
  let deleteOpen = $state(false);
  let confirmVerb = $state('Run');
  let pending: (() => void) | null = null;
  let runVersion = $state(0);
  const run = new EditorRunState();

  function loadSpecs(force = false) {
    specsError = false;
    listActions(force)
      .then((s) => (specs = s))
      .catch(() => (specsError = true));
  }

  function setDraft(src: AutomationInput & Extra) {
    const d = structuredClone($state.snapshot(src) as Draft);
    d.conditions ??= [];
    d.cooldown_s ??= 60;
    d.match ??= 'all';
    d.allow_dangerous ??= false;
    d.unattended_home ??= false;
    d.notify ??= false;
    draft = d;
  }

  // (re)initialise whenever the sheet opens
  let wasOpen = false;
  $effect(() => {
    if (open && !wasOpen) {
      const a = automation as (Automation & Extra) | null;
      const src: AutomationInput & Extra = a
        ? { name: a.name, description: a.description, enabled: a.enabled, trigger: a.trigger, conditions: a.conditions, actions: a.actions, cooldown_s: a.cooldown_s, allow_dangerous: a.allow_dangerous, notify: a.notify ?? false, template: a.template, icon: a.icon, color: a.color, match: a.match, unattended_home: a.unattended_home }
        : ((seed as AutomationInput & Extra) ?? blankAutomation());
      setDraft(src);
      initial = JSON.stringify(draft);
      run.clear();
      loadSpecs();
      api
        .get<AutomationsTopic>('/automations')
        .then((r) => (others = r.automations ?? []))
        .catch(() => (others = []));
      if (!automation && !seed) setTimeout(() => nameEl?.focus(), 450);
    }
    if (!open && wasOpen) run.abort();
    wasOpen = open;
  });

  const dirty = $derived(open && JSON.stringify(draft) !== initial);
  const hasDanger = $derived(draft.actions.some((s) => isDangerous(s.action, specs)));
  const suggestion = $derived(suggestName(draft, specs));
  const valid = $derived(draft.actions.length > 0 && !!(draft.name.trim() || suggestion));
  const title = $derived(automation ? 'Edit Automation' : 'New Automation');
  // until the name/steps suggest a look, show the neutral automation glyph — the trigger's own icon
  // (e.g. the orange clock) sits right below, so deriving from it would stack two clocks
  const look = $derived<Look>(
    automationLook({ name: draft.name, actions: draft.actions, template: draft.template }).icon === 'automation'
      ? { icon: 'automation', color: 'graphite' }
      : automationLook({ ...draft, icon: undefined, color: undefined }),
  );
  /** temperature-trigger tweaks shown right under the threshold slider */
  const triggerFixes = $derived(optimizeFixes(draft as Draft).filter((f) => f.id === 'opt-hold' || f.id === 'opt-cool'));
  /** cooldown only matters for triggers that can re-fire (sensor, event, power) */
  const canRefire = $derived(draft.trigger.type !== 'schedule' && draft.trigger.type !== 'manual');
  const context = $derived(others.map((o) => ({ id: o.id, name: o.name, trigger: o.trigger, actions: o.actions })));
  const lastResult = $derived<RunResult | null>(run.kind === 'run' && run.result ? run.result : (automation?.last_result ?? null));
  const reason = $derived(!draft.actions.length ? 'Add an action to save this automation.' : !draft.name.trim() && !suggestion ? 'Give it a name to save this automation.' : '');
  let stepList = $state<{ openPicker: () => void }>();
  /** new automation, few steps so far: one-tap actions that fit the chosen trigger */
  const starters = $derived(!automation && draft.actions.length < 3 ? triggerStarterSteps(kindOf(draft.trigger), specs, draft.actions) : []);

  function addStarter(i: StepIdea) {
    haptic('light');
    draft.actions = [...draft.actions, structuredClone($state.snapshot(i.step)) as ActionStep];
  }

  /** footer hint tap: jump to what's missing */
  function resolve() {
    haptic('light');
    if (!draft.actions.length) {
      doEl?.scrollIntoView({ behavior: dur(1) ? 'smooth' : 'auto', block: 'center' });
      setTimeout(() => stepList?.openPicker(), dur(1) ? 280 : 0);
    } else nameEl?.focus();
  }

  function bodyOf(): AutomationInput & Extra {
    const s = $state.snapshot(draft) as Draft;
    return { ...s, name: s.name.trim() || suggestion, allow_dangerous: hasDanger && !!s.allow_dangerous, unattended_home: hasDanger && !!s.allow_dangerous && !!s.unattended_home };
  }

  function explain() {
    haptic('warning');
    toast.warning(reason || 'Add at least one step', { icon: 'warning' });
    doEl?.scrollIntoView({ behavior: dur(1) ? 'smooth' : 'auto', block: 'center' });
    if (!dur(1)) return;
    shake = false;
    requestAnimationFrame(() => (shake = true));
    setTimeout(() => (shake = false), 450);
  }

  async function save() {
    if (!valid) return explain();
    if (hasDanger && !draft.allow_dangerous) {
      haptic('warning');
      toast.warning('Hold “Allow” under Protected Actions to save', { detail: 'This automation shuts down, restarts or removes things.' });
      return;
    }
    saving = true;
    const body = bodyOf();
    try {
      const saved = automation ? await api.put<Automation>(`/automations/${encodeURIComponent(automation.id)}`, body) : await api.post<Automation>('/automations', body);
      haptic('success');
      toast.success(automation ? 'Saved' : `“${saved.name}” is on`, { icon: 'automation' });
      initial = JSON.stringify(draft);
      open = false;
      onsaved?.(saved);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      saving = false;
    }
  }

  // ---- runs
  function guard(verb: string, fn: () => void) {
    if (hasDanger) {
      haptic('warning');
      confirmVerb = verb;
      pending = fn;
      confirmOpen = true;
    } else fn();
  }

  async function testRun() {
    const steps = $state.snapshot(draft.actions) as ActionStep[];
    if (!steps.length) return explain();
    haptic('medium');
    run.start('test', steps);
    try {
      const r = await testSteps(steps, run.on, run.signal);
      haptic(r.ok ? 'success' : 'error');
    } catch (e) {
      run.fail((e as Error).message);
      haptic('error');
    }
  }

  async function runNow() {
    if (!automation) return;
    const a = automation;
    haptic('medium');
    run.start('run', a.actions);
    try {
      const r = await streamRun(`/automations/${encodeURIComponent(a.id)}/run`, {}, run.on, run.signal);
      if (r) haptic(r.ok ? 'success' : 'error');
      else {
        // fire-and-forget agent: watch the run history for the outcome
        run.waiting = true;
        const since = run.started;
        for (let i = 0; i < 40 && run.waiting; i++) {
          await new Promise((res) => setTimeout(res, 1500));
          const got = await api.get<{ runs: RunResult[] }>(`/automations/${encodeURIComponent(a.id)}/runs?limit=1`).catch(() => null);
          const last = got?.runs?.[0];
          if (last && last.ts >= since - 1000) {
            run.finish(last);
            haptic(last.ok ? 'success' : 'error');
            break;
          }
        }
        if (run.waiting) run.fail('It started, but didn’t report back yet. Check History in a moment.');
      }
    } catch (e) {
      if (!run.signal?.aborted) {
        run.fail((e as Error).message);
        haptic('error');
      }
    } finally {
      runVersion++;
    }
  }

  // ---- edits from helpers
  function applyFix(f: DraftFix) {
    f.apply(draft);
    toast.show(`${f.label}. Save to keep it.`, { icon: 'wand' });
  }
  function applyInput(input: Partial<AutomationInput>) {
    Object.assign(draft, structuredClone(input));
    haptic('success');
    toast.show('Fix added to the draft. Save to keep it.', { icon: 'wand' });
  }
  function prefill(input: AutomationInput, l: { icon: string; color: string }) {
    const keepName = draft.name.trim();
    setDraft({ ...blankAutomation(), ...input, icon: l.icon, color: l.color, name: input.name || keepName });
  }
  function imported(a: ImportedAutomation) {
    setDraft({ ...blankAutomation(), ...a });
  }
  function otherChanged(a: Automation) {
    others = others.map((o) => (o.id === a.id ? a : o));
  }

  // ---- ⋯ menu
  async function duplicate() {
    const body = { ...bodyOf(), name: `${(draft.name.trim() || suggestion).slice(0, 54)} copy`, enabled: false, allow_dangerous: false };
    try {
      const copy = await api.post<Automation>('/automations', body);
      haptic('success');
      toast.success(`Made “${copy.name}”`, { icon: 'copy', detail: 'It’s off until you turn it on.' });
      open = false;
      onsaved?.(copy);
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  async function remove() {
    if (!automation) return;
    const a = automation as Automation & Extra;
    try {
      await api.del(`/automations/${encodeURIComponent(a.id)}`);
      haptic('success');
      open = false;
      ondeleted?.(a);
      toast.undo(`Deleted “${a.name}”`, async () => {
        const { id: _i, created_ms: _c, updated_ms: _u, last_run_ms: _l, last_result: _r, run_count: _n, ...input } = a;
        try {
          const back = await api.post<Automation>('/automations', input);
          onrestored?.(back);
        } catch (e) {
          toast.error(e);
        }
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  /** both the ⋯ menu and the bottom row confirm first (the undo toast still follows the delete) */
  function askDelete(fromMenu = false) {
    if (!fromMenu) haptic('light');
    // let the ⋯ sheet finish closing before the confirm sheet rises
    setTimeout(() => (deleteOpen = true), fromMenu ? dur(280) : 0);
  }

  const shareable = $derived({ ...(draft as Draft), name: draft.name.trim() || suggestion || 'Automation' });
  const menu = $derived(
    automation
      ? [
          { label: 'Share…', onclick: () => shareAutomation(shareable).then((r) => r === 'copied' && toast.success('Link copied', { icon: 'link' })) },
          { label: 'Show QR Code', onclick: () => ((importOnly = false), (shareOpen = true)) },
          { label: 'Copy Link', onclick: () => navigator.clipboard.writeText(importLink(shareable)).then(() => toast.success('Link copied', { icon: 'link' }), (e) => toast.error(e)) },
          { label: 'Export JSON', onclick: () => copyAutomationJson(shareable).then(() => toast.success('JSON copied', { icon: 'copy' }), (e) => toast.error(e)) },
          { label: 'Duplicate', onclick: duplicate },
          { label: 'Delete Automation', destructive: true, onclick: () => askDelete(true) },
        ]
      : [
          { label: 'Import from Link or JSON…', onclick: () => ((importOnly = true), (shareOpen = true)) },
          ...(draft.actions.length ? [{ label: 'Show QR Code', onclick: () => ((importOnly = false), (shareOpen = true)) }, { label: 'Export JSON', onclick: () => copyAutomationJson(shareable).then(() => toast.success('JSON copied', { icon: 'copy' }), (e) => toast.error(e)) }] : []),
        ],
  );
</script>

{#snippet trailing()}
  <button type="button" class="more" aria-label="More" onclick={() => (haptic('light'), (menuOpen = true))}><Icon name="ellipsis" size={20} stroke={2.2} /></button>
{/snippet}
{#snippet why()}
  <button type="button" class="why" in:fade={{ duration: dur(150) }} onclick={resolve}>
    <Icon name={draft.actions.length ? 'pencil' : 'plus'} size={14} stroke={2.4} /> {reason}
  </button>
{/snippet}

<FormSheet bind:open {title} doneLabel={automation ? 'Save' : 'Add'} busy={saving} {dirty} ondone={save} doneDisabled={!valid} ondisabled={explain} {trailing} footer={valid ? undefined : why}>
  {#if !automation}
    <div class="describe">
      <AiComposer variant="inline" mode="automation" {context} base={draft.actions.length ? (draft as AutomationInput) : null} onedit={prefill} />
    </div>
  {/if}

  <div class="head">
    <EditorLook bind:icon={draft.icon} bind:color={draft.color} fallback={look} />
    <label class="name">
      <span class="sr-only">Name</span>
      <input bind:this={nameEl} bind:value={draft.name} type="text" placeholder={suggestion || 'Name'} maxlength="60" enterkeyhint="done" autocomplete="off" />
    </label>
    {#if !draft.name.trim() && suggestion}
      <button type="button" class="use" onclick={() => (haptic('tick'), (draft.name = suggestion))} transition:fade={{ duration: dur(120) }}>Use</button>
    {:else if draft.template}
      <span class="from" title="Started from a template"><Icon name="star" size={14} stroke={2} /></span>
    {/if}
  </div>

  {#if automation && lastResult && !lastResult.ok}
    <EditorFailure {automation} result={lastResult} steps={draft.actions} {specs} running={run.running} onrunagain={() => guard('Run', runNow)} onfix={(next) => (draft.actions = next)} />
  {/if}

  <TriggerEditor bind:trigger={draft.trigger} fixes={triggerFixes} onfix={applyFix} />
  <div class="insight">
    <EditorInsight trigger={draft.trigger} cooldown={draft.cooldown_s ?? 0} />
  </div>

  <ConditionList bind:conditions={draft.conditions!} bind:match={draft.match!} trigger={draft.trigger} actions={draft.actions} />

  <section class="do" class:shake bind:this={doEl}>
    <div class="gh"><h3 class="t-eyebrow">Do</h3></div>
    <StepList bind:this={stepList} bind:steps={draft.actions} {specs} {specsError} exclude={automation ? ['automation.run', 'automation.set_enabled'] : []} onretry={() => loadSpecs(true)} />
    {#if starters.length}
      <div class="starters" role="group" aria-label="Actions that fit this trigger" in:fly={{ y: 6, duration: dur(200) }}>
        {#each starters as s (s.step.action)}
          <button type="button" class="starter" onclick={() => addStarter(s)} aria-label="Add {s.label}" in:fly={{ y: 4, duration: dur(180) }} out:fade={{ duration: dur(120) }} animate:flip={{ duration: dur(200) }}>
            <Icon name="plus" size={13} stroke={2.8} />
            <span>{s.label}</span>
          </button>
        {/each}
      </div>
    {/if}
    {#if draft.actions.length}
      <div class="runs">
        <button type="button" class="rb" onclick={() => guard(automation && dirty ? 'Test Changes' : 'Test Run', testRun)} disabled={run.running}>
          {#if run.running && run.kind === 'test'}<Spinner size={14} />{:else}<Icon name="play" size={15} stroke={2.2} />{/if}
          {automation && dirty ? 'Test Changes' : 'Test Run'}
        </button>
        {#if automation}
          <button type="button" class="rb good" onclick={() => guard('Run', runNow)} disabled={run.running}>
            {#if run.running && run.kind === 'run'}<Spinner size={14} />{:else}<Icon name="bolt" size={15} stroke={2.2} />{/if}
            Run Now
          </button>
        {/if}
      </div>
      {#if !run.kind}
        <p class="note">
          {automation ? 'Test Run tries your unsaved changes and saves nothing. Run Now runs the saved automation.' : 'Test Run tries these steps now. Nothing is saved.'}
        </p>
      {/if}
      {#if run.kind}
        <div class="live" transition:fade={{ duration: dur(160) }}>
          <EditorRun {run} {specs} />
          {#if run.kind === 'run' && dirty}<p class="note">Run Now uses the saved version. Test Changes tries your edits.</p>{/if}
        </div>
      {/if}
    {/if}
  </section>

  <EditorChecks {draft} {others} selfId={automation?.id} onapply={applyFix} onother={otherChanged} />
  {#if draft.actions.length}
    <EditorAI {draft} {specs} onapply={applyFix} />
  {/if}

  <ListGroup header="Options">
    <ListRow icon="bell" iconTint="bad" title="Notify When It Runs">
      {#snippet accessory()}<Switch checked={!!draft.notify} label="Notify when it runs" onchange={(v) => (draft.notify = v)} />{/snippet}
    </ListRow>
    {#if canRefire}
      <EditorCooldown value={draft.cooldown_s ?? 0} onchange={(s) => (draft.cooldown_s = s)} />
    {/if}
  </ListGroup>

  <EditorProtected steps={draft.actions} {specs} bind:allow={draft.allow_dangerous!} bind:home={draft.unattended_home!} />

  {#if automation}
    <EditorHistory {automation} {specs} version={runVersion} onrunagain={() => guard('Run', runNow)} onfix={applyInput} />
    <ListGroup>
      <button type="button" class="del" onclick={() => askDelete()}>Delete Automation</button>
    </ListGroup>
  {/if}
</FormSheet>

<EditorActionSheet bind:open={menuOpen} title={draft.name.trim() || suggestion || title} actions={menu} />
<EditorActionSheet
  bind:open={deleteOpen}
  message="Delete “{draft.name.trim() || suggestion || 'this automation'}”? It stops running right away."
  actions={[{ label: 'Delete Automation', destructive: true, onclick: remove }]}
/>
<EditorShare bind:open={shareOpen} automation={shareable} {importOnly} onimport={automation ? undefined : imported} />
<EditorConfirm bind:open={confirmOpen} name={draft.name.trim() || suggestion} steps={draft.actions} {specs} verb={confirmVerb} onconfirm={() => pending?.()} />

<style>
  .describe {
    margin: 0 0 var(--sp-4);
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin: 0 0 var(--sp-6);
    padding: 0 var(--sp-1);
  }
  .name {
    flex: 1;
    min-width: 0;
  }
  .name input {
    width: 100%;
    min-height: 48px;
    border: 0;
    outline: none;
    background: none;
    font: inherit;
    font-size: var(--fs-title2);
    font-weight: var(--w-bold, 700);
    letter-spacing: -0.02em;
    color: var(--label);
    text-overflow: ellipsis;
  }
  .name input::placeholder {
    color: var(--label-4);
  }
  .use {
    flex: none;
    min-height: 44px;
    padding: 0 var(--sp-3);
    border: 0;
    border-radius: 999px;
    background: none;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    cursor: pointer;
  }
  .from {
    color: var(--label-3);
    display: inline-grid;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .insight {
    margin: calc(var(--sp-6) * -1 + var(--sp-2)) 0 var(--sp-6);
  }
  .insight:empty {
    display: none;
  }
  .do {
    margin: 0 0 var(--sp-6);
  }
  .do.shake {
    animation: shake 0.42s cubic-bezier(0.36, 0.07, 0.19, 0.97);
  }
  @keyframes shake {
    15%,
    85% {
      transform: translateX(-2px);
    }
    30%,
    70% {
      transform: translateX(5px);
    }
    45%,
    55% {
      transform: translateX(-6px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .do.shake {
      animation: none;
    }
  }
  .gh {
    padding: 0 var(--sp-4) 7px;
  }
  .gh h3 {
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .runs {
    display: flex;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .rb {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    border: 0;
    border-radius: var(--r-control);
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    background: var(--surface);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform 0.15s var(--ease-out);
  }
  .rb.good {
    color: var(--good);
  }
  .rb:active:not(:disabled) {
    transform: scale(0.98);
  }
  .rb:disabled {
    opacity: 0.55;
  }
  .starters {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin: var(--sp-3) 0 0;
  }
  .starter {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px 0 12px;
    border: 0;
    border-radius: 999px;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition:
      transform 0.15s var(--ease-out),
      opacity 0.15s var(--ease-out);
  }
  .starter:active {
    transform: scale(0.96);
    opacity: 0.7;
  }
  .starter:focus-visible,
  .del:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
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
  :global([data-motion='reduce']) .rb,
  :global([data-motion='reduce']) .starter,
  :global([data-motion='reduce']) .del {
    transition: none;
  }
  .live {
    margin-top: var(--sp-3);
  }
  .note {
    margin: var(--sp-2) 0 0;
    padding: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .more {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--accent);
    cursor: pointer;
  }
  .more:active {
    background: var(--fill-3);
  }
  .why {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 100%;
    min-height: 44px;
    margin: 0;
    padding: var(--sp-2) var(--sp-4);
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-footnote);
    color: var(--accent);
    cursor: pointer;
    transition: opacity var(--dur-press) var(--ease-out);
  }
  .why:active {
    opacity: 0.5;
  }
</style>
