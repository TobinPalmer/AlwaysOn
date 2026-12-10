<!--
  "Do it on screen" — a small computer-use agent for the Input page. Takes a screenshot of the selected
  monitor, asks the vision model (POST /ai/vision) for a plan of clicks / keys / text, then walks through it
  one step at a time: each step is drawn on the screenshot ('Click at (1361, 756) on “Pause”') and only runs
  when you tap "Do step N" — a pulsing ring marks exactly where each click will land. After every step it
  takes a fresh screenshot so you can see what happened. The sheet sizes to its content; Stop and the next
  action share a full-width bottom bar.

  <AgentSheet bind:open {link} {monitor} goal="Pause the music" autostart />
-->
<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { haptic } from '$lib/core/haptics';
  import type { Monitor } from '$lib/types/desktop';
  import Chord from './Chord.svelte';
  import Target from './Target.svelte';
  import { describe, keyLabel, planScreen, runStep, screenshot, type Plan, type Shot, type Step } from './plan';
  import { monitorName, type InputLink } from '../inputLink.svelte.js';

  interface Props {
    open: boolean;
    link: InputLink | null;
    monitor?: Monitor;
    goal?: string;
    /** start planning `goal` as soon as the sheet opens (deep link) */
    autostart?: boolean;
    canAi?: boolean;
    canShot?: boolean;
  }
  let { open = $bindable(), link, monitor, goal: initial = '', autostart = false, canAi = true, canShot = true }: Props = $props();

  const SUGGESTIONS = ['Pause the music', 'Open PR #128', 'Close Chrome', 'Accept the UAC prompt', 'Close the Steam popup'];

  type Phase = 'idle' | 'looking' | 'confirm' | 'running' | 'done' | 'error';
  let phase = $state<Phase>('idle');
  let goal = $state('');
  let asked = $state('');
  let shot = $state<Shot | null>(null);
  let thought = $state('');
  let plan = $state<Plan | null>(null);
  let index = $state(0);
  let status = $state<('todo' | 'done' | 'skipped')[]>([]);
  let error = $state('');
  let refreshing = $state(false);
  /** a fresh screenshot arrived after a step ran (drives the "Updated" chip + crossfade) */
  let fresh = $state(0);
  /** where the last click landed, kept on the fresh screenshot so you can check it hit the right thing */
  let landed = $state<{ x: number; y: number; target?: string } | null>(null);
  let freshTimer: ReturnType<typeof setTimeout> | undefined;
  /** the user stopped part-way through a plan */
  let stopped = $state(false);
  let ctl: AbortController | null = null;
  let field = $state<HTMLInputElement>();

  const real = $derived(monitor ? { width: monitor.width, height: monitor.height } : shot ? { width: shot.width, height: shot.height } : { width: 1920, height: 1080 });
  const step = $derived<Step | null>(plan && index < plan.steps.length ? plan.steps[index] : null);
  const ready = $derived(canAi && canShot);
  const screenName = $derived(monitorName(monitor?.name, 'your PC'));

  function setShot(s: Shot | null) {
    if (shot) URL.revokeObjectURL(shot.url);
    shot = s;
  }
  function reset() {
    ctl?.abort();
    phase = 'idle';
    plan = null;
    thought = '';
    error = '';
    index = 0;
    status = [];
    stopped = false;
    landed = null;
    fresh = 0;
  }
  /** Stop: cancel planning, or end a plan part-way (keeping what was done visible) */
  function stop() {
    if (!plan || phase === 'looking') return reset();
    ctl?.abort();
    stopped = true;
    phase = 'done';
    haptic('light');
  }

  async function start(q = goal) {
    q = q.trim();
    if (!q || !ready) return;
    ctl?.abort();
    const c = (ctl = new AbortController());
    goal = q;
    asked = q;
    phase = 'looking';
    plan = null;
    thought = '';
    error = '';
    index = 0;
    stopped = false;
    landed = null;
    fresh = 0;
    haptic('light');
    field?.blur();
    try {
      const s = await screenshot(monitor?.index ?? link?.monitor ?? 0, c.signal);
      if (c.signal.aborted) return URL.revokeObjectURL(s.url);
      setShot(s);
      const p = await planScreen(q, s, real, c.signal, (t) => (thought = t));
      if (c.signal.aborted) return;
      plan = p;
      status = p.steps.map(() => 'todo');
      phase = p.steps.length ? 'confirm' : 'done';
      haptic(p.steps.length ? 'light' : 'warning');
    } catch (e) {
      if (c.signal.aborted) return;
      error = (e as Error).message || 'Something went wrong.';
      phase = 'error';
      haptic('error');
    }
  }

  /** Re-capture the screen (after a step, or when you tap Retake) so you can see what actually happened. */
  async function refresh(c: AbortController = new AbortController()) {
    if (refreshing) return;
    refreshing = true;
    try {
      const s = await screenshot(monitor?.index ?? link?.monitor ?? 0, c.signal);
      if (c.signal.aborted) URL.revokeObjectURL(s.url);
      else {
        setShot(s);
        fresh++;
        clearTimeout(freshTimer);
        freshTimer = setTimeout(() => (fresh = 0), 4000);
      }
    } catch {
      /* keep the old one */
    }
    refreshing = false;
  }
  function retake() {
    haptic('light');
    void refresh();
  }

  async function advance(run: boolean) {
    if (!plan || !step || !link) return;
    const c = (ctl = new AbortController());
    if (run) {
      phase = 'running';
      haptic('medium');
      const ran = step;
      await runStep(link, ran);
      if (c.signal.aborted) return;
      status[index] = 'done';
      landed = ran.kind === 'click' ? { x: ran.x, y: ran.y, target: ran.target } : null;
    } else {
      status[index] = 'skipped';
      haptic('select');
    }
    index++;
    const last = index >= plan.steps.length;
    if (run) await new Promise((r) => setTimeout(r, step?.kind === 'wait' ? 0 : 650));
    if (c.signal.aborted) return;
    if (run) await refresh(c);
    if (c.signal.aborted) return;
    phase = last ? 'done' : 'confirm';
    if (last) haptic('success');
  }

  $effect(() => {
    if (!open) {
      untrack(reset);
      return;
    }
    untrack(() => {
      goal = initial;
      if (autostart && initial) void start(initial);
      else void tick().then(() => !initial && field?.focus());
    });
  });
  onDestroy(() => {
    ctl?.abort();
    clearTimeout(freshTimer);
    setShot(null);
  });

  const done = $derived(status.filter((s) => s === 'done').length);
  /** the previous step ran and we're waiting on you: check the fresh screenshot before the next one */
  const verify = $derived(phase === 'confirm' && index > 0 && status[index - 1] === 'done');
  const total = $derived(plan?.steps.length ?? 0);
</script>

<Sheet bind:open title="Do it on screen" subtitle={monitor ? screenName : undefined} detents={['auto']} footer={ready && phase !== 'idle' ? foot : undefined}>
  {#snippet leading()}
    <span class="badge" aria-hidden="true"><Icon name="wand" size={16} /></span>
  {/snippet}

  <div class="body">
    {#if !ready}
      <div class="note">
        <Icon name="info" size={20} />
        <p>{!canAi ? 'Gemini isn’t set up on this PC.' : 'This agent can’t capture the screen.'} The on-screen agent needs both a screenshot and the vision model.</p>
      </div>
    {:else}
      <form
        class="ask"
        onsubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <Icon name="sparkle" size={18} />
        <input
          bind:this={field}
          bind:value={goal}
          placeholder="What should happen on screen?"
          aria-label="Goal"
          enterkeyhint="go"
          autocomplete="off"
          disabled={phase === 'looking' || phase === 'running'}
        />
        {#if goal.trim() && phase !== 'looking' && phase !== 'running'}
          <button class="go" type="submit" aria-label="Look at the screen and plan">
            <Icon name="arrow-up" size={18} />
          </button>
        {/if}
      </form>

      {#if phase === 'idle'}
        <div class="chips" role="group" aria-label="Suggestions">
          {#each SUGGESTIONS as s (s)}
            <Pressable class="chip" haptic="select" onclick={() => start(s)}>{s}</Pressable>
          {/each}
        </div>
        <p class="fine">Gemini looks at a screenshot of {screenName} and proposes clicks and keys. Every step waits for your OK.</p>
      {:else}
        <figure class="shot" style:aspect-ratio={shot ? `${shot.width} / ${shot.height}` : `${real.width} / ${real.height}`}>
          {#if shot}
            {#key shot.url}
              <img class:in={fresh > 0} src={shot.url} alt="Screenshot of {monitor ? screenName : 'the PC'}{fresh ? ', taken just now' : ''}" />
            {/key}
          {/if}
          {#if phase === 'looking'}
            <div class="scan" aria-hidden="true"></div>
          {/if}
          {#if landed && phase !== 'running' && !refreshing}
            <!-- where the last click went, on the screenshot taken after it -->
            <div class="landed" style:left="{landed.x * 100}%" style:top="{landed.y * 100}%" aria-hidden="true">
              <i><Icon name="check" size={12} /></i>
            </div>
          {/if}
          {#if refreshing}
            <span class="fresh" role="status"><Spinner size={12} /> Taking a new screenshot…</span>
          {:else if fresh && phase !== 'looking'}
            {#key fresh}
              <span class="fresh ok" role="status"><Icon name="check" size={12} /> Updated just now</span>
            {/key}
          {:else if shot && phase !== 'looking' && phase !== 'running'}
            <button type="button" class="fresh btn" aria-label="Take a new screenshot" onclick={retake}>
              <Icon name="refresh" size={12} /> Retake
            </button>
          {/if}
          {#if step?.kind === 'click' && (phase === 'confirm' || phase === 'running')}
            <div class="mark" style:left="{step.x * 100}%" style:top="{step.y * 100}%" aria-hidden="true">
              <b class="ripple"></b>
              <b class="ripple late"></b>
              <i></i>
              {#if step.target}<span class:below={step.y < 0.18} class:left={step.x > 0.8} class:right={step.x < 0.2}>{step.target}</span>{/if}
            </div>
          {/if}
        </figure>

        {#if phase === 'looking'}
          <div class="thinking" role="status">
            <Spinner size={18} />
            <p>{thought || (shot ? 'Looking at the screen…' : 'Taking a screenshot…')}</p>
          </div>
        {:else if phase === 'error'}
          <div class="note bad" role="alert">
            <Icon name="warning" size={20} />
            <p>{error}</p>
          </div>
        {:else if plan}
          {#if thought || plan.summary}
            <p class="thought">{thought || plan.summary}</p>
          {/if}
          {#if plan.steps.length}
            <ol class="steps" aria-label="Plan">
              {#each plan.steps as s, i (i)}
                <li class={status[i]} class:now={i === index && phase !== 'done'}>
                  <span class="n" aria-hidden="true">
                    {#if status[i] === 'done'}<Icon name="check" size={12} />{:else if status[i] === 'skipped'}<Icon name="minus" size={12} />{:else}{i + 1}{/if}
                  </span>
                  <span class="what">
                    {#if s.kind === 'key'}
                      <span class="verb">Press</span>
                      <Chord key={s.key} modifiers={s.modifiers} size="sm" />
                    {:else}
                      <span class="verb">{describe(s)}</span>
                    {/if}
                    {#if s.note}<span class="sub">{s.note}</span>{/if}
                  </span>
                </li>
              {/each}
            </ol>
          {:else}
            <div class="note">
              <Icon name="shield" size={20} />
              <p>Nothing to do — Gemini didn’t find a safe way to do that from here.</p>
            </div>
          {/if}
          {#if verify}
            <p class="check" role="status">
              <Icon name="eye" size={16} />
              <span>Step {index} sent. {refreshing ? 'Taking a new screenshot…' : 'Check the screenshot above shows it worked, then do the next step.'}</span>
            </p>
          {/if}
          {#if phase === 'done' && plan.steps.length}
            <p class="fine" role="status">
              {stopped ? `Stopped — ${done} of ${plan.steps.length} steps sent.` : done === plan.steps.length ? 'All steps sent.' : `${done} of ${plan.steps.length} steps sent.`}
              {done ? 'The screenshot above is fresh — check it worked.' : ''}
            </p>
          {/if}
        {/if}
      {/if}
    {/if}
  </div>

</Sheet>

{#snippet foot()}
  {#if step && (phase === 'confirm' || phase === 'running')}
    <div class="next">
      {#if phase === 'confirm' && (step.kind === 'key' || step.kind === 'text')}
        <!-- keys and text go to whatever has focus, so name it before you tap Do -->
        <Target lead={step.kind === 'key' ? `Will press ${[...(step.modifiers ?? []), step.key].map(keyLabel).join(' + ')} in` : 'Will type it in'} class="tgt" />
      {:else}
        <p aria-live="polite">
          {#if total > 1}<span>Step {index + 1} of {total}</span> · {/if}{phase === 'running' ? 'Doing it now…' : 'Nothing happens until you tap Do'}
        </p>
      {/if}
      <Button variant="plain" size="sm" label="Skip this step" disabled={phase === 'running'} onclick={() => advance(false)}>Skip</Button>
    </div>
  {/if}
  <div class="actions" class:one={phase === 'looking'}>
    {#if phase === 'confirm' || phase === 'running'}
      <Button variant="gray" full icon="stop" label="Stop" onclick={stop}>Stop</Button>
      <Button variant="filled" full icon={step?.kind === 'click' ? 'cursor' : 'keyboard'} label="Do step {index + 1}: {step ? describe(step) : ''}" loading={phase === 'running'} disabled={!link} onclick={() => advance(true)}>
        Do step {index + 1}{plan && plan.steps.length > 1 ? ` of ${plan.steps.length}` : ''}
      </Button>
    {:else if phase === 'looking'}
      <Button variant="gray" full icon="stop" label="Stop" onclick={stop}>Stop</Button>
    {:else}
      <Button variant="gray" full label="New task" onclick={() => (reset(), (goal = ''), tick().then(() => field?.focus()))}>New task</Button>
      {#if phase === 'error'}
        <Button variant="filled" full icon="refresh" label="Try again" onclick={() => start(asked)}>Try again</Button>
      {:else}
        <Button variant="filled" full label="Done" onclick={() => (open = false)}>Done</Button>
      {/if}
    {/if}
  </div>
{/snippet}

<style>
  .badge {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
  .ask {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 52px;
    padding: 0 6px 0 var(--sp-4);
    border-radius: var(--r-control);
    background: var(--surface);
    color: var(--accent);
  }
  .ask input {
    flex: 1;
    min-width: 0;
    height: 44px;
    border: 0;
    outline: none;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
  }
  .ask input::placeholder {
    color: var(--label-3);
  }
  .go {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
    flex: none;
    transform: scale(0.82);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .chips :global(.chip) {
    display: inline-flex !important;
    align-items: center;
    min-height: 44px;
    padding: 0 16px;
    border-radius: var(--r-pill);
    background: var(--surface);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
  }
  .fine {
    margin: 0 var(--sp-1);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.45;
  }
  .shot {
    position: relative;
    margin: 0;
    border-radius: var(--r-card);
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: inset 0 0 0 0.5px var(--separator);
  }
  .shot img {
    display: block;
    width: 100%;
    height: 100%;
  }
  /* the screenshot taken after a step fades in over the old one */
  .shot img.in {
    animation: shot-in 420ms var(--ease-out);
  }
  @keyframes shot-in {
    from {
      opacity: 0.35;
    }
  }
  .scan {
    position: absolute;
    inset: 0;
    background: var(--accent);
    opacity: 0;
    animation: scan 1.4s var(--ease-in-out) infinite alternate;
  }
  @keyframes scan {
    to {
      opacity: 0.16;
    }
  }
  .fresh {
    position: absolute;
    top: var(--sp-2);
    right: var(--sp-2);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.6);
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
  }
  .fresh.ok {
    animation: chip-in var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  .fresh.ok :global(svg) {
    color: oklch(0.82 0.17 150);
  }
  .fresh.btn {
    border: 0;
    font-family: inherit;
    cursor: pointer;
  }
  /* the visible chip is small; the hit area is 44 pt */
  .fresh.btn::before {
    content: '';
    position: absolute;
    inset: -10px -6px;
  }
  .fresh.btn:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
  @keyframes chip-in {
    from {
      opacity: 0;
      transform: translateY(-4px) scale(0.92);
    }
  }
  /* where the last click landed, shown on the screenshot taken after it */
  .landed {
    position: absolute;
    width: 0;
    height: 0;
  }
  .landed i {
    position: absolute;
    left: -12px;
    top: -12px;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--good);
    color: #fff;
    box-shadow:
      0 0 0 2.5px rgb(255 255 255 / 0.9),
      0 2px 8px rgb(0 0 0 / 0.35);
    animation: landed-in var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  @keyframes landed-in {
    from {
      opacity: 0;
      transform: scale(0.4);
    }
  }
  .check {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    margin: 0;
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
    background: var(--good-bg);
    color: var(--label);
    font-size: var(--fs-subhead);
    line-height: 1.4;
  }
  .check :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--good);
  }
  .mark {
    position: absolute;
    width: 0;
    height: 0;
  }
  .mark i {
    position: absolute;
    left: -16px;
    top: -16px;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: 2.5px solid var(--accent);
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    box-shadow: 0 0 0 3px rgb(255 255 255 / 0.85);
    animation: ring 1.2s var(--ease-out) infinite;
  }
  @keyframes ring {
    0% {
      transform: scale(0.85);
    }
    50% {
      transform: scale(1.08);
    }
    100% {
      transform: scale(0.85);
    }
  }
  /* expanding ripples so the target reads at a glance on a busy screenshot */
  .ripple {
    position: absolute;
    left: -16px;
    top: -16px;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: 2px solid var(--accent);
    opacity: 0;
    animation: ripple 1.8s var(--ease-out) infinite;
  }
  .ripple.late {
    animation-delay: 0.9s;
  }
  @keyframes ripple {
    0% {
      opacity: 0.9;
      transform: scale(1);
    }
    100% {
      opacity: 0;
      transform: scale(2.6);
    }
  }
  .mark span {
    position: absolute;
    bottom: 22px;
    left: 0;
    translate: -50% 0;
    padding: 4px 10px;
    border-radius: var(--r-pill);
    background: var(--accent);
    color: var(--on-accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .mark span.below {
    bottom: auto;
    top: 22px;
  }
  .mark span.left {
    translate: -100% 0;
  }
  .mark span.right {
    translate: 0 0;
  }
  .thinking,
  .note {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
    color: var(--label-2);
  }
  .note :global(svg) {
    flex: none;
    color: var(--accent);
  }
  .note.bad :global(svg) {
    color: var(--warn);
  }
  .thinking p,
  .note p {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.45;
    color: var(--label);
  }
  .thought {
    margin: 0 var(--sp-1);
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.45;
  }
  .steps {
    list-style: none;
    margin: 0;
    padding: 0;
    border-radius: var(--r-card);
    background: var(--surface);
    overflow: hidden;
  }
  .steps li {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: var(--sp-2) var(--sp-4);
    transition: background var(--dur-ui) var(--ease-out);
  }
  .steps li + li {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .steps li.now {
    background: var(--accent-soft);
  }
  .steps li.skipped .what {
    opacity: 0.5;
  }
  .n {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    flex: none;
  }
  .steps li.now .n,
  .steps li.done .n {
    background: var(--accent);
    color: var(--on-accent);
  }
  .what {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px var(--sp-2);
    min-width: 0;
  }
  .verb {
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .sub {
    flex-basis: 100%;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  /* full-width bottom bar: [Stop][Do step N] — or a single full-width button */
  .actions {
    display: grid;
    grid-template-columns: 1fr 1.6fr;
    gap: var(--sp-2);
    width: 100%;
  }
  .actions.one {
    grid-template-columns: 1fr;
  }
  .next {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    margin: -6px 0 var(--sp-1);
  }
  .next p {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
    text-wrap: pretty;
  }
  .next :global(.tgt) {
    flex: 1;
  }
  .next p span {
    color: var(--label);
    font-weight: var(--w-semibold);
    margin-right: 2px;
  }
  :global([data-motion='reduce']) .scan,
  :global([data-motion='reduce']) .mark i,
  :global([data-motion='reduce']) .ripple,
  :global([data-motion='reduce']) .shot img.in,
  :global([data-motion='reduce']) .fresh.ok,
  :global([data-motion='reduce']) .landed i {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .scan,
    .mark i,
    .ripple,
    .shot img.in,
    .fresh.ok,
    .landed i {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .scan {
    opacity: 0.12;
  }
</style>
