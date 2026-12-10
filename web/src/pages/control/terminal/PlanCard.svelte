<script lang="ts">
  // The AI "Fix It" plan, step by step: each step explains what it learned, proposes one command and
  // waits for Run (tap) — or Hold to Run when the command is dangerous. The step's output streams in
  // the output card above; when it ends, the assistant reads it and proposes the next step. When the
  // assistant is done, the plan re-runs the original command itself and ends on "Fixed: exit 0" (or the
  // next diagnosis, when it still fails).
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { md } from '$lib/core/md';
  import { isDangerous, shellMeta, statusText } from '../term';
  import DangerNote from './DangerNote.svelte';
  import { fadeEnd, softBreaks } from './fade';
  import type { FixPlan, Step } from './plan.svelte.js';
  import type { Job } from './model';

  interface Props {
    plan: FixPlan;
    jobs: Job[] | null;
    /** show a step's job in the output card */
    onopen: (jobId: string) => void;
    onclose: () => void;
  }
  let { plan, jobs, onopen, onclose }: Props = $props();

  const waiting = (s: Step) => !!s.jobId && !!jobs?.find((j) => j.id === s.jobId)?.waiting;
  const ran = $derived(plan.steps.filter((s) => s.state === 'done').length);
  const ok = (s: Step) => s.code === 0 || s.status === 'success';
  const meta = $derived(
    plan.outcome?.fixed ? 'Fixed' : plan.finished ? `${ran} step${ran === 1 ? '' : 's'} run` : plan.checking ? 'Checking the fix' : `Step ${plan.steps.length}`,
  );
  const out = $derived(plan.outcome);
</script>

<Card title="Fix It" icon="wand" tint={out?.fixed ? 'good' : 'cool'} {meta}>
  {#snippet accessory()}
    {#if plan.finished}
      <Button variant="plain" size="sm" icon="close" round label="Close plan" onclick={onclose} />
    {:else}
      <Button variant="plain" size="sm" onclick={() => plan.stop()}>Stop</Button>
    {/if}
  {/snippet}
  <p class="for mono"><span class="x">Exit {plan.failed.code ?? '?'}</span> {plan.failed.command}</p>
  <ol class="steps">
    {#each plan.steps as s (s.n)}
      {@const danger = !!s.command && isDangerous(s.command)}
      <li class="step st-{s.state}" class:last={s === plan.current} class:failed={s.state === 'done' && !ok(s) && s.status !== 'cancelled'}>
        <span class="dot" aria-hidden="true">
          {#if s.state === 'done' && ok(s)}<Icon name="check" size={13} stroke={2.8} />
          {:else if s.state === 'done'}<Icon name="close" size={13} stroke={2.8} />
          {:else if s.state === 'skipped'}<Icon name="minus" size={13} stroke={2.8} />
          {:else if s.state === 'final'}<Icon name="sparkle" size={13} />
          {:else if s.state === 'running' || s.state === 'starting' || s.state === 'thinking'}<Spinner size={12} />
          {:else if s.kind === 'check'}<Icon name="restart" size={13} stroke={2.4} />
          {:else}{s.n}{/if}
        </span>
        <div class="body">
          {#if s.state === 'error'}
            <EmptyState compact tone="bad" icon="warning" title="Couldn’t plan the next step" body={s.error ?? ''}>
              {#snippet action()}
                <Button variant="tinted" size="sm" onclick={() => plan.retry()}>Try Again</Button>
              {/snippet}
            </EmptyState>
          {:else if !s.tw.shown}
            <span class="sr">Reading the output…</span>
            <Skeleton lines={2} />
          {:else}
            {#if s.text}<div class="md selectable" class:typing={s.state === 'thinking' && !s.preview}>{@html md(s.text)}</div>{/if}
            {#if s.preview && s.state !== 'final'}
              <div class="code mono selectable" class:typing={s.state === 'thinking'} class:muted={s.state === 'skipped'} use:fadeEnd><span class="p">{shellMeta(s.shell).prompt}</span> {#each softBreaks(s.preview) as seg, i (i)}{seg}<wbr />{/each}</div>
            {/if}
            {#if s.state === 'proposed'}
              {#if danger && s.command}<DangerNote command={s.command} showCommand={false} />{/if}
              <div class="acts">
                {#if danger}
                  <HoldButton label={s.kind === 'check' ? 'Hold to Run Again' : 'Hold to Run'} holdingLabel="Keep holding…" icon="play" tone="bad" full onconfirm={() => plan.run(s)} />
                {:else}
                  <Button variant="filled" icon="play" full haptic="medium" onclick={() => plan.run(s)}>{s.kind === 'check' ? 'Run It Again' : `Run Step ${s.n}`}</Button>
                {/if}
                <Button variant="gray" onclick={() => plan.skip(s)}>Skip</Button>
              </div>
              {#if s.actions.length}<ProposalChips actions={s.actions} />{/if}
            {:else if s.state === 'starting'}
              <p class="st">Starting…</p>
            {:else if s.state === 'running'}
              <button type="button" class="st link" class:warn-t={waiting(s)} onclick={() => s.jobId && onopen(s.jobId)}>
                <Icon name={waiting(s) ? 'keyboard' : 'terminal'} size={14} />
                {waiting(s) ? 'Waiting for your input in the output above' : s.kind === 'check' ? 'Checking — output above' : 'Running — output above'}
              </button>
            {:else if s.state === 'done'}
              <button type="button" class="st link" onclick={() => s.jobId && onopen(s.jobId)}>
                <span class:good={ok(s)} class:bad-t={!ok(s)}>{s.kind === 'check' ? (ok(s) ? 'Fixed: exit 0' : `Still failing: ${statusText({ status: s.status ?? 'failed', code: s.code })}`) : statusText({ status: s.status ?? 'failed', code: s.code })}</span>
                · View output <Icon name="chevron-right" size={12} />
              </button>
              {#if s === plan.current && s.status === 'cancelled' && !plan.finished}
                <Button variant="tinted" size="sm" onclick={() => plan.next()}>Continue</Button>
              {/if}
            {:else if s.state === 'skipped'}
              <p class="st">Skipped</p>
            {/if}
          {/if}
        </div>
      </li>
    {/each}
  </ol>
  {#if out}
    <div class="result" class:fixed={out.fixed} role="status">
      <span class="r-ic"><Icon name={out.fixed ? 'check-circle' : 'warning'} size={20} /></span>
      <span class="r-txt">
        <span class="r-t">{out.fixed ? 'Fixed: exit 0' : `Still failing: ${statusText({ status: out.status, code: out.code }).toLowerCase()}`}</span>
        <span class="r-s">{out.fixed ? 'The original command runs cleanly now.' : 'Open its output and ask AI about it, or try another way.'}</span>
      </span>
      {#if out.jobId}
        <Button variant="plain" size="sm" onclick={() => out.jobId && onopen(out.jobId)}>View Output</Button>
      {/if}
    </div>
  {/if}
  {#if plan.finished}
    <p class="fine">AI can make mistakes. Every step ran only after you confirmed it.</p>
  {/if}
</Card>

<style>
  .mono {
    font-family: var(--font-mono);
  }
  .for {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .x {
    margin-right: 6px;
    padding: 1px 7px;
    border-radius: var(--r-pill);
    background: var(--bad-bg);
    color: var(--bad);
    font-family: var(--font-sans, inherit);
    font-weight: var(--w-semibold);
  }
  .steps {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .step {
    position: relative;
    display: grid;
    grid-template-columns: 24px 1fr;
    gap: 12px;
    padding-bottom: var(--sp-4);
  }
  .step.last {
    padding-bottom: 0;
  }
  /* connector */
  .step:not(.last)::before {
    content: '';
    position: absolute;
    left: 11.5px;
    top: 28px;
    bottom: 4px;
    width: 1px;
    background: var(--separator);
  }
  .dot {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--cool-bg, var(--fill-3));
    color: var(--cool);
    font-size: var(--fs-caption1);
    font-weight: var(--w-bold, 700);
  }
  .st-done .dot {
    background: var(--good-bg);
    color: var(--good);
  }
  .st-done.failed .dot {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .result {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: var(--sp-4);
    padding: 12px 8px 12px 14px;
    border-radius: var(--r-inner);
    background: color-mix(in srgb, var(--warn) 12%, transparent);
    animation: ao-rise-in var(--dur-ui) var(--ease-out);
  }
  .result.fixed {
    background: var(--good-bg);
  }
  .r-ic {
    flex: none;
    display: grid;
    color: var(--warn);
  }
  .fixed .r-ic {
    color: var(--good);
  }
  .r-txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .r-t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .r-s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .bad-t {
    color: var(--bad);
  }
  :global([data-motion='reduce']) .result {
    animation: none;
  }
  .st-skipped .dot {
    background: var(--fill-3);
    color: var(--label-3);
  }
  .body {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding-top: 2px;
  }
  .st-skipped .md,
  .st-done:not(.last) .md {
    color: var(--label-2);
  }
  .md {
    font-size: var(--fs-callout);
    line-height: 1.45;
    color: var(--label);
    overflow-wrap: anywhere;
  }
  .md :global(p) {
    margin: 0 0 var(--sp-2);
  }
  .md :global(p:last-child) {
    margin-bottom: 0;
  }
  .md :global(code) {
    font-family: var(--font-mono);
    font-size: 0.86em;
    padding: 1px 5px;
    border-radius: var(--r-xs);
    background: var(--fill-3);
  }
  .code {
    padding: 10px 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    font-size: var(--fs-footnote);
    line-height: 1.5;
    color: var(--label);
    white-space: pre-wrap;
    /* wrap at spaces and after / ; | , (the <wbr>s), never mid-word; scroll if a token is too long */
    overflow-wrap: normal;
    word-break: keep-all;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .code::-webkit-scrollbar {
    display: none;
  }
  .code:global([data-more]) {
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  }
  .code.muted {
    color: var(--label-3);
    text-decoration: line-through;
  }
  .p {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .acts {
    display: flex;
    gap: var(--sp-2);
  }
  .acts > :global(:first-child) {
    flex: 1;
  }
  .st {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    align-self: flex-start;
    min-height: 32px;
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .st.link {
    position: relative;
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .st.link::before {
    content: '';
    position: absolute;
    inset: -6px -8px;
  }
  .st.warn-t {
    color: var(--warn);
  }
  .good {
    color: var(--good);
  }
  .bad {
    color: var(--bad);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .typing::after {
    content: '';
    display: inline-block;
    width: 0.5em;
    height: 0.5em;
    margin-left: 4px;
    border-radius: 50%;
    background: var(--cool);
    vertical-align: middle;
    animation: ao-pulse 1s infinite;
  }
  .fine {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  :global([data-motion='reduce']) .typing::after {
    animation: none;
  }
</style>
