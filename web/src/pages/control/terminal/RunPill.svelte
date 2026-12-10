<script lang="ts" module>
  /** whether each run was waiting when the pill last saw it: it buzzes on the change to waiting, once per
   *  prompt, not again when it remounts (it hides while the run's output or row is on screen) */
  const lastWaiting = new Map<string, boolean>();
</script>

<script lang="ts">
  // Compact "Live Activity" for the run in progress: floats above the tab bar while the output card is
  // off screen. Shows the command and the elapsed time, opens the output on tap, and offers to notify
  // you when a long run finishes. A run blocked on a prompt can't finish on its own, so instead of the
  // bell it offers Answer (the output with its input line focused) and buzzes once when it starts waiting.
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { duration } from '../term';
  import { LONG_MS, askNotify, notifyPerm } from './notify';
  import type { Job } from './model';

  interface Props {
    job: Job;
    now: number;
    more?: number;
    onopen: () => void;
    /** open the output with the run's input line focused */
    onanswer: () => void;
  }
  let { job, now, more = 0, onopen, onanswer }: Props = $props();
  const elapsed = $derived(Math.max(0, now - job.started_ms));
  let perm = $state(notifyPerm());
  const offer = $derived(!job.waiting && elapsed > LONG_MS && perm === 'default');

  $effect(() => {
    const w = !!job.waiting;
    if (w && !lastWaiting.get(job.id)) haptic('warning');
    lastWaiting.set(job.id, w);
  });
  function answer(e: MouseEvent) {
    e.stopPropagation();
    haptic('select');
    onanswer();
  }

  async function bell(e: MouseEvent) {
    e.stopPropagation();
    haptic('select');
    perm = await askNotify();
    if (perm === 'granted') toast.success('You’ll get a notification when it finishes', { icon: 'bell-ring' });
    else if (perm === 'denied') toast.show('Notifications are off for this site. Turn them on in Settings to get them.', { icon: 'bell-off' });
  }
</script>

<div class="pill" class:wait={job.waiting} role="status">
  <button type="button" class="main" onclick={onopen} aria-label="Show output of {job.command}">
    <span class="ic">
      {#if job.waiting}<Icon name="keyboard" size={15} />{:else}<Spinner size={14} />{/if}
    </span>
    <span class="txt">
      <span class="cmd">{job.command}</span>
      <span class="sub num">{job.waiting ? 'Needs your input' : duration(elapsed)}{more ? ` · ${more} more running` : ''}</span>
    </span>
  </button>
  {#if job.waiting}
    <button type="button" class="answer" aria-label="Answer {job.command}" onclick={answer}>Answer</button>
  {:else if offer}
    <button type="button" class="bell" aria-label="Notify me when it finishes" onclick={bell}><Icon name="bell" size={16} /></button>
  {/if}
</div>

<style>
  .pill {
    position: fixed;
    left: 50%;
    bottom: calc(var(--tabbar-space) - 4px);
    z-index: 40;
    translate: -50% 0;
    display: flex;
    align-items: center;
    gap: 4px;
    width: min(92vw, 420px);
    padding: 4px;
    border-radius: var(--r-pill);
    background: var(--material-thick);
    -webkit-backdrop-filter: saturate(180%) blur(20px);
    backdrop-filter: saturate(180%) blur(20px);
    box-shadow:
      var(--shadow-float),
      inset 0 0 0 0.5px var(--separator);
    animation: rise var(--dur-ui) var(--ease-out);
  }
  @keyframes rise {
    from {
      opacity: 0;
      translate: -50% 12px;
    }
  }
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    padding: 0 12px 0 6px;
    border: 0;
    background: none;
    font: inherit;
    text-align: left;
    color: var(--label);
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .wait .ic {
    background: color-mix(in srgb, var(--warn) 18%, transparent);
    color: var(--warn);
  }
  .txt {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .cmd {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .sub {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .wait .sub {
    color: var(--warn);
  }
  .bell {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--accent);
  }
  .answer {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 44px;
    padding: 0 18px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--warn);
    color: #000;
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    transition: scale var(--dur-ui) var(--ease-out);
  }
  .answer:active {
    scale: 0.95;
  }
  @media (prefers-reduced-motion: reduce) {
    .pill {
      animation: none;
    }
  }
</style>
