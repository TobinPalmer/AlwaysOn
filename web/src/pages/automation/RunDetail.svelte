<!--
  Run detail sheet: the last 10 runs of an automation (status dots, selectable), what the metric looked
  like when it fired, how long each step took, and, for a failed run, a streamed "Ask Gemini why"
  explanation with one-tap fixes.

  Contract (additions only): `automationId` loads GET /automations/{id}/runs?limit=10 (newest first) and
  the automation itself (for fixes + diagnosis); `onfix(input)` receives `{actions}` for the host to
  PUT /automations/{id}. Without `automationId` it shows `result` alone, like before.
  `shortcutId` does the same for a shortcut: its runs come from shortcutRuns() (GET /shortcuts/{id}/runs when the
  agent has it, else this session's runs + `result`), and `onfix` receives `{actions}` for PUT /shortcuts/{id}.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep, Automation, AutomationInput, RunResult, StepResult } from '$lib/types/extras';
  import { fly, fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api } from '$lib/core/api';
  import { since as ago, stamp } from './failure';
  import { md } from '$lib/core/md';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { metaFor, stepTitle } from './catalog';
  import { triggerContext, type TriggerContext } from './reasons';
  import { diagnose, fixesFor, type Fix } from './diagnose';
  import { shortcutRuns } from './shortcut-activity.svelte.js';

  /** Newer agents may add per-step `ms` and `trigger_context` (backend gap); shown only when present. */
  type RunX = Omit<RunResult, 'steps'> & { steps: (StepResult & { ms?: number })[]; trigger_context?: TriggerContext | null };

  interface Props {
    open?: boolean;
    name: string;
    result: RunResult | null;
    /** configured steps (used for nicer titles when the result only has ids) */
    steps?: ActionStep[];
    specs?: ActionSpec[];
    onrunagain?: () => void;
    /** loads this automation's last 10 runs + enables diagnosis */
    automationId?: string;
    /** apply a one-tap fix: the host PUTs `input` to /automations/{automationId} */
    onfix?: (input: Partial<AutomationInput>) => void | Promise<void>;
    /** a shortcut's run history (+ fixes saved to the shortcut through `onfix`) */
    shortcutId?: string;
  }
  let { open = $bindable(false), name, result, steps = [], specs = [], onrunagain, automationId, onfix, shortcutId }: Props = $props();

  const motion = (ms: number) => (settings.reducedMotion ? 0 : ms);
  const fmt = (ms: number) => (ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);
  /** compact age for the history strip: 4m, 6h, 2d, 3w */
  function short(ts: number, now = Date.now()) {
    const s = Math.max(0, (now - ts) / 1000);
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.round(s / 60)}m`;
    if (s < 86400) return `${Math.round(s / 3600)}h`;
    if (s < 86400 * 14) return `${Math.round(s / 86400)}d`;
    return `${Math.round(s / (86400 * 7))}w`;
  }

  // ---- data
  let runs = $state<RunX[] | null>(null);
  let auto = $state<Automation | null>(null);
  let loading = $state(false);
  let sel = $state(0);
  /** steps after a one-tap fix on a shortcut (automations reload theirs) */
  let fixedSteps = $state<ActionStep[] | null>(null);
  const historyOf = $derived(automationId || shortcutId);
  /** open on the run the host asked about (a row in the editor's history), not always the newest */
  const startAt = (list: { ts: number }[]) => Math.max(0, result ? list.findIndex((r) => r.ts === result.ts) : 0);

  $effect(() => {
    if (!open || automationId || !shortcutId) return;
    const id = shortcutId;
    const ctrl = new AbortController();
    loading = true;
    sel = 0;
    fixedSteps = null;
    runs = null;
    shortcutRuns({ id, last_result: result }, 10, ctrl.signal)
      .then((r) => {
        if (ctrl.signal.aborted) return;
        runs = r.runs as RunX[];
        sel = startAt(r.runs);
        loading = false;
      })
      .catch(() => {
        if (!ctrl.signal.aborted) loading = false;
      });
    return () => ctrl.abort();
  });

  $effect(() => {
    if (!open || !automationId) return;
    const id = automationId;
    const ctrl = new AbortController();
    loading = true;
    sel = 0;
    Promise.allSettled([
      api.get<{ runs: RunX[] }>(`/automations/${encodeURIComponent(id)}/runs`, { query: { limit: 10 }, signal: ctrl.signal }),
      api.get<Automation>(`/automations/${encodeURIComponent(id)}`, { signal: ctrl.signal }),
    ]).then(([r, a]) => {
      if (ctrl.signal.aborted) return;
      runs = r.status === 'fulfilled' ? (r.value.runs ?? []).slice(0, 10) : null;
      auto = a.status === 'fulfilled' ? a.value : null;
      if (runs) sel = startAt(runs);
      loading = false;
    });
    return () => ctrl.abort();
  });

  const list = $derived<RunX[]>(runs?.length ? runs : result ? [result as RunX] : []);
  const run = $derived<RunX | null>(list[sel] ?? null);
  const actions = $derived<ActionStep[]>(auto?.actions ?? fixedSteps ?? steps);
  const okCount = $derived(list.filter((r) => r.ok).length);
  const failed = $derived(run?.steps.filter((s) => !s.ok).length ?? 0);
  const ctx = $derived(run ? triggerContext(run.reason, run.trigger_context) : null);
  const titleFor = (i: number, id: string) => (actions[i]?.action === id ? stepTitle(actions[i], specs) : metaFor(id, specs).title);
  /** steps that never ran because an earlier one stopped the run (results are a prefix of the configured steps) */
  const skipped = $derived.by<ActionStep[]>(() => {
    if (!run || run.ok || run.steps.length >= actions.length) return [];
    const prefix = run.steps.every((s, i) => actions[i]?.action === s.action);
    return prefix ? actions.slice(run.steps.length) : [];
  });
  const maxMs = $derived(Math.max(1, ...(run?.steps.map((s) => s.ms ?? 0) ?? [0])));
  const timed = $derived(!!run?.steps.some((s) => typeof s.ms === 'number'));

  // ---- diagnosis + fixes
  const tw = new Typewriter();
  let asking = $state(false);
  let askError = $state<string | null>(null);
  let ctrl: AbortController | null = null;
  let applied = $state<string | null>(null);
  let applying = $state<string | null>(null);
  const fixes = $derived<Fix[]>(run && !run.ok && onfix && historyOf ? fixesFor({ actions }, run) : []);
  const canAsk = $derived(!!run && !run.ok && (!caps.known || caps.has('ai')));

  // a different run (or sheet closed) → start over
  $effect(() => {
    void run?.ts;
    void open;
    ctrl?.abort();
    ctrl = null;
    tw.reset();
    asking = false;
    askError = null;
    applied = null;
  });

  async function askWhy() {
    if (!run || asking) return;
    haptic('light');
    ctrl?.abort();
    ctrl = new AbortController();
    const c = ctrl;
    tw.reset();
    askError = null;
    asking = true;
    try {
      const a = { name: auto?.name ?? name, trigger: auto?.trigger ?? { type: 'manual' as const }, actions, conditions: auto?.conditions };
      for await (const piece of diagnose(a, run, c.signal)) tw.push(piece);
    } catch (e) {
      if (!c.signal.aborted) askError = e instanceof Error ? e.message : 'Couldn’t reach the assistant.';
    } finally {
      if (!c.signal.aborted) {
        tw.end();
        asking = false;
      }
    }
  }

  async function apply(f: Fix) {
    if (!onfix || applying || applied) return;
    applying = f.id;
    try {
      const next = f.apply(actions);
      await onfix({ actions: next });
      if (auto) auto = { ...auto, actions: next };
      else if (shortcutId) fixedSteps = next;
      applied = f.id;
    } catch {
      haptic('error');
    } finally {
      applying = null;
    }
  }

  function pick(i: number) {
    if (i === sel) return;
    haptic('select');
    sel = i;
  }

</script>

<Sheet bind:open title={historyOf ? 'Run History' : 'Last Run'} subtitle={name} detents={['medium', 'large']} closeButton class="ao-form-sheet">
  {#if historyOf && loading && !runs && !(shortcutId && result)}
    <div class="strip sk" aria-hidden="true">
      {#each Array(6) as _, i (i)}<Skeleton w="40px" h="52px" r="12px" delay={i * 40} />{/each}
    </div>
    <Skeleton w="60%" h="28px" r="8px" />
  {:else if run}
    {#if list.length > 1}
      <div class="hist">
        <div class="strip" role="listbox" aria-label="Recent runs">
          {#each list as r, i (r.ts)}
            <button
              type="button"
              role="option"
              aria-selected={i === sel}
              class="dotb"
              class:on={i === sel}
              title="{r.ok ? 'Succeeded' : 'Failed'} · {ago(r.ts)}"
              aria-label="{r.ok ? 'Succeeded' : 'Failed'}, {stamp(r.ts)}"
              onclick={() => pick(i)}
            >
              <span class="dot" class:bad={!r.ok} aria-hidden="true"></span>
              <span class="age num" aria-hidden="true">{short(r.ts)}</span>
            </button>
          {/each}
        </div>
        <p class="sum num">{okCount} of {list.length} succeeded</p>
      </div>
    {/if}

    {#key run.ts}
      <div class="hero" class:bad={!run.ok} in:fade={{ duration: motion(160) }}>
        <span class="badge"><Icon name={run.ok ? 'check' : 'close'} size={26} stroke={2.8} /></span>
        <div class="ht">
          <span class="h">{run.ok ? 'Succeeded' : failed === 1 ? '1 step failed' : `${failed} steps failed`}</span>
          <span class="s num">{ago(run.ts)} · took {fmt(run.duration_ms)}</span>
        </div>
      </div>
    {/key}

    {#if ctx}
      <div class="why surface">
        <span class="wi"><Icon name="bolt" size={16} stroke={2.2} /></span>
        <span class="wt">
          <span class="wh">{ctx.text}</span>
          {#if ctx.detail}<span class="wd">{ctx.detail}</span>{/if}
        </span>
      </div>
    {/if}

    {#if canAsk || fixes.length}
      <section class="dx">
        {#if canAsk}
          {#if !tw.shown && !asking && !askError}
            <Button variant="tinted" icon="sparkle" full onclick={askWhy}>Ask Gemini Why</Button>
          {:else}
            <div class="answer surface" in:fly={{ y: 8, duration: motion(240), easing: cubicOut }} out:fade={{ duration: motion(140) }}>
              <div class="ah"><Icon name="sparkle" size={14} stroke={2.2} /> Gemini</div>
              {#if askError}
                <p class="aerr">{askError}</p>
                <Button size="sm" variant="gray" icon="refresh" onclick={askWhy}>Try Again</Button>
              {:else if !tw.shown}
                <div class="think" aria-label="Thinking">
                  <Skeleton w="92%" h="12px" r="6px" /><Skeleton w="78%" h="12px" r="6px" delay={60} /><Skeleton w="54%" h="12px" r="6px" delay={120} />
                </div>
              {:else}
                <div class="md" class:typing={!tw.done} aria-live="polite">{@html md(tw.shown)}</div>
              {/if}
            </div>
          {/if}
        {/if}

        {#if fixes.length}
          <div class="gh"><h3 class="t-eyebrow">Suggested Fixes</h3></div>
          <ul class="fixes surface">
            {#each fixes as f (f.id)}
              <li class:done={applied === f.id}>
                <span class="fic"><Icon name={applied === f.id ? 'check-circle' : f.icon} size={18} stroke={2} /></span>
                <span class="ftx">
                  <span class="ft">{f.title}</span>
                  <span class="fd">{applied === f.id ? `Saved to this ${shortcutId && !automationId ? 'shortcut' : 'automation'}` : f.detail}</span>
                </span>
                {#if applied === f.id}
                  <span class="fok">Applied</span>
                {:else}
                  <Button size="sm" variant="tinted" loading={applying === f.id} disabled={!!applied || (!!applying && applying !== f.id)} onclick={() => apply(f)}>Apply</Button>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/if}

    <div class="gh"><h3 class="t-eyebrow">Steps</h3></div>
    <ol class="list surface">
      {#each run.steps as s, i (i)}
        {@const m = metaFor(s.action, specs)}
        <li class:fail={!s.ok}>
          <span class="st"><Icon name={s.ok ? 'check-circle' : 'error'} size={20} stroke={2} /></span>
          <span class="txt">
            <span class="t">{titleFor(i, s.action)}</span>
            {#if s.action === 'insomnia.demo' && s.ok && s.result && typeof s.result === 'object' && 'email' in s.result}
              <small>Local demo · {String(s.result.email)}</small>
            {/if}
            {#if s.error}<span class="e">{s.error}</span>{:else if !s.ok}<span class="e">Didn’t complete</span>{/if}
            {#if timed && typeof s.ms === 'number'}
              <span class="bar" aria-hidden="true"><span style:transform="scaleX({Math.max(0.02, s.ms / maxMs)})"></span></span>
            {/if}
          </span>
          {#if timed && typeof s.ms === 'number'}
            <span class="ms num">{fmt(s.ms)}</span>
          {:else}
            <span class="ic"><Icon name={m.icon} size={16} stroke={2} /></span>
          {/if}
        </li>
      {/each}
      {#each skipped as s, k (k)}
        <li class="skip">
          <span class="st"><Icon name="next" size={18} stroke={2} /></span>
          <span class="txt"><span class="t">{stepTitle(s, specs)}</span><span class="e">Skipped</span></span>
        </li>
      {/each}
      {#if !run.steps.length && !skipped.length}
        <li><span class="txt"><span class="t">No steps ran</span></span></li>
      {/if}
    </ol>
    {#if onrunagain}
      <div class="again"><Button variant="tinted" icon="play" full onclick={onrunagain}>Run Again</Button></div>
    {/if}
  {:else}
    <p class="empty">It hasn’t run yet.</p>
  {/if}
</Sheet>

<style>
  .hist {
    margin: 0 calc(-1 * var(--sp-4)) var(--sp-3);
  }
  .strip {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    padding: 2px var(--sp-4) 4px;
    scrollbar-width: none;
  }
  .strip::-webkit-scrollbar {
    display: none;
  }
  .strip.sk {
    margin: 0 0 var(--sp-4);
    padding: 0;
  }
  .dotb {
    flex: 0 0 auto;
    min-width: 44px;
    min-height: 52px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    position: relative;
    border: 0;
    border-radius: 12px;
    background: transparent;
    color: var(--label-3);
    font: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  /* selected run: a fill that cross-fades in (opacity only) */
  .dotb::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--fill-3);
    opacity: 0;
    transition: opacity 0.18s var(--ease-out);
  }
  .dotb.on::before {
    opacity: 1;
  }
  .dotb > span {
    position: relative;
  }
  :global([data-motion='reduce']) .dotb::before {
    transition: none;
  }
  .dotb.on {
    color: var(--label);
  }
  .dotb:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--good);
  }
  .dot.bad {
    background: var(--bad);
  }
  .age {
    font-size: var(--fs-caption2, 11px);
  }
  .sum {
    margin: 2px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .hero {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    padding: var(--sp-2) 0 var(--sp-4);
  }
  .badge {
    width: 52px;
    height: 52px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--good-bg);
    color: var(--good);
    flex-shrink: 0;
  }
  .bad .badge {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .ht {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .h {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.015em;
  }
  .s {
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .why {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    margin: 0 0 var(--sp-4);
  }
  .wi {
    color: var(--warn, var(--accent));
    display: inline-grid;
    margin-top: 2px;
    flex-shrink: 0;
  }
  .wt {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .wh {
    font-size: var(--fs-body);
    text-wrap: pretty;
  }
  .wd {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .dx {
    display: flex;
    flex-direction: column;
    margin: 0 0 var(--sp-4);
  }
  .answer {
    padding: var(--sp-3) var(--sp-4);
  }
  .ah {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    color: var(--accent);
    margin-bottom: 6px;
  }
  .think {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 4px 0 6px;
  }
  .md {
    font-size: var(--fs-subhead);
    line-height: 1.45;
    color: var(--label);
    text-wrap: pretty;
  }
  .md :global(p) {
    margin: 0 0 0.6em;
  }
  .md :global(p:last-child) {
    margin-bottom: 0;
  }
  .md :global(ul),
  .md :global(ol) {
    margin: 0 0 0.6em;
    padding-left: 1.2em;
  }
  .md.typing :global(:last-child)::after {
    content: '';
    display: inline-block;
    width: 0.5em;
    height: 1em;
    margin-left: 2px;
    vertical-align: -0.12em;
    border-radius: 2px;
    background: var(--accent);
    opacity: 0.6;
  }
  .aerr {
    margin: 0 0 var(--sp-2);
    font-size: var(--fs-subhead);
    color: var(--bad);
  }
  .gh {
    padding: var(--sp-4) var(--sp-4) 7px;
  }
  .gh h3 {
    margin: 0;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
    color: var(--label-2);
  }
  .fixes {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow: hidden;
  }
  .fixes li {
    min-height: 60px;
  }
  .fic {
    color: var(--accent);
    display: inline-grid;
    flex-shrink: 0;
  }
  .done .fic {
    color: var(--good);
  }
  .ftx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .ft {
    font-size: var(--fs-body);
  }
  .fd {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-wrap: pretty;
  }
  .fok {
    font-size: var(--fs-subhead);
    color: var(--good);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow: hidden;
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: var(--sp-2) var(--sp-4);
  }
  li + li {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .st {
    color: var(--good);
    display: inline-grid;
    flex-shrink: 0;
  }
  .fail .st {
    color: var(--bad);
  }
  .skip .st,
  .skip .t {
    color: var(--label-3);
  }
  .skip .e {
    color: var(--label-3);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .t {
    font-size: var(--fs-body);
  }
  .e {
    font-size: var(--fs-footnote);
    color: var(--bad);
    text-wrap: pretty;
  }
  .bar {
    display: block;
    height: 3px;
    margin-top: 5px;
    border-radius: 2px;
    background: var(--fill-3);
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
    border-radius: inherit;
    transform-origin: left;
    opacity: 0.75;
  }
  .fail .bar span {
    background: var(--bad);
  }
  .ms {
    font-size: var(--fs-subhead);
    color: var(--label-3);
    flex-shrink: 0;
  }
  .ic {
    color: var(--label-4);
    display: inline-grid;
  }
  .again {
    margin: var(--sp-5) 0 var(--sp-4);
  }
  .empty {
    margin: 0 0 var(--sp-4);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
</style>
