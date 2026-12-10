<!-- "Restart to finish" card after Windows Update / BIOS installs: hold to restart now, or schedule it for the
     overnight window's time (POST /power/restart {delay_s}) and cancel it again. While the PC restarts it says
     so, and once the agent is back it shows a short "Your PC is back" success state. -->
<script lang="ts">
  import type { PowerScheduled } from '$lib/types/system';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { ago } from '$lib/core/format';
  import { clock, hourLabel, type RestartRequired } from './model';

  interface Props {
    rr: RestartRequired | null;
    scheduled: PowerScheduled | null;
    canPower: boolean;
    mining: boolean;
    now: number;
    phase?: 'idle' | 'restarting' | 'back';
    /** local "HH:MM" used for "Tonight at …" (the overnight window's time) */
    at: string;
    /** offline: actions off */
    stale?: boolean;
    onrestart: () => Promise<unknown> | void;
    ontonight: () => Promise<unknown> | void;
    oncancel: () => void;
    ondismiss: () => void;
  }
  let { rr, scheduled, canPower, mining, now, phase = 'idle', at, stale = false, onrestart, ontonight, oncancel, ondismiss }: Props = $props();
  let scheduling = $state(false);
  const sched = $derived(scheduled && scheduled.action === 'restart' ? scheduled : null);
  const what = $derived(rr ? (rr.items.length === 1 ? rr.items[0] : `${rr.items.length} updates`) : '');
  async function tonight() {
    scheduling = true;
    try {
      await ontonight();
    } finally {
      scheduling = false;
    }
  }
</script>

<section class="rb surface" aria-label={phase === 'back' ? 'Restart finished' : 'Restart required'}>
  <div class="top">
    <span class="ic {phase}" aria-hidden="true">
      {#if phase === 'restarting'}
        <Spinner size={22} />
      {:else if phase === 'back'}
        <Icon name="check" size={22} stroke={2.6} />
      {:else}
        <Icon name="restart" size={22} stroke={2.2} />
      {/if}
    </span>
    <div class="tx" role="status">
      {#if phase === 'back'}
        <h2>Your PC is back</h2>
        <p>Updates finished installing{mining ? ' and mining is running again' : ''}.</p>
      {:else if phase === 'restarting'}
        <h2>Restarting your PC…</h2>
        <p>This page reconnects on its own, usually within a few minutes.</p>
      {:else if rr}
        <h2>{sched ? `Restarts at ${clock(sched.at_ms)}` : 'Restart to finish updating'}</h2>
        <p>{what} installed {ago(rr.since_ms, now)}{rr.items.length > 1 ? `: ${rr.items.join(', ')}` : ''}</p>
      {/if}
    </div>
  </div>
  {#if phase === 'back'}
    <div class="btns">
      <Button full variant="gray" onclick={ondismiss}>Done</Button>
    </div>
  {:else if phase === 'idle' && canPower}
    <div class="btns">
      <HoldButton full icon="restart" tone="warn" label="Restart now" holdingLabel="Keep holding to restart" disabled={stale} onconfirm={onrestart} />
      {#if sched}
        <Button full variant="gray" icon="close" disabled={stale} onclick={oncancel}>Cancel the {clock(sched.at_ms)} restart</Button>
      {:else}
        <Button full variant="gray" icon="moon" loading={scheduling} disabled={stale} onclick={tonight}>Tonight at {hourLabel(at)}</Button>
      {/if}
    </div>
  {:else if phase === 'idle' && !canPower}
    <p class="ft">Restart your PC to finish installing.</p>
  {/if}
  {#if mining && phase === 'idle'}
    <p class="ft"><Icon name="miner" size={13} stroke={2.2} />Mining stops for the restart and starts again on its own.</p>
  {/if}
</section>

<style>
  .rb {
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    padding: var(--card-pad);
    margin-bottom: var(--sp-5);
  }
  .top {
    display: flex;
    gap: 12px;
    align-items: center;
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: var(--r-control);
    background: var(--warn-bg);
    color: color-mix(in srgb, var(--warn) 85%, var(--label));
  }
  .ic.restarting {
    background: var(--accent-softer);
    color: var(--accent);
  }
  .ic.back {
    background: var(--good-bg);
    color: var(--good);
    animation: in var(--dur-spring) var(--spring-smooth) both;
  }
  @keyframes in {
    from {
      transform: scale(0.9);
      opacity: 0;
    }
  }
  .tx {
    min-width: 0;
  }
  h2 {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
  }
  .tx p {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .btns {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 14px;
  }
  .ft {
    margin-top: 10px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-align: center;
    text-wrap: balance;
  }
  /* inline so a wrapped line keeps the icon next to its text instead of stranded at the edge */
  .ft :global(svg) {
    display: inline-block;
    vertical-align: -2px;
    margin-right: 5px;
  }
</style>
