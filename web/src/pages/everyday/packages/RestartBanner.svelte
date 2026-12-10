<!-- "Restart to finish" banner after Windows Update / BIOS installs: hold to restart now, or schedule it for
     3 AM (POST /power/restart {delay_s}) and cancel it again. -->
<script lang="ts">
  import type { PowerScheduled } from '$lib/types/system';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { ago } from '$lib/core/format';
  import { clock, type RestartRequired } from './model';

  interface Props {
    rr: RestartRequired;
    scheduled: PowerScheduled | null;
    canPower: boolean;
    mining: boolean;
    now: number;
    restarting?: boolean;
    onrestart: () => Promise<unknown> | void;
    ontonight: () => Promise<unknown> | void;
    oncancel: () => void;
  }
  let { rr, scheduled, canPower, mining, now, restarting = false, onrestart, ontonight, oncancel }: Props = $props();
  let scheduling = $state(false);
  const sched = $derived(scheduled && scheduled.action === 'restart' ? scheduled : null);
  const what = $derived(rr.items.length === 1 ? rr.items[0] : `${rr.items.length} updates`);
</script>

<section class="rb surface" aria-label="Restart required">
  <div class="top">
    <span class="ic" aria-hidden="true"><Icon name="restart" size={22} stroke={2.2} /></span>
    <div class="tx">
      <h2>{restarting ? 'Restarting your PC…' : sched ? `Restarts at ${clock(sched.at_ms)}` : 'Restart to finish updating'}</h2>
      <p>{what} installed {ago(rr.since_ms, now)}{rr.items.length > 1 ? `: ${rr.items.join(', ')}` : ''}</p>
    </div>
  </div>
  {#if !restarting && canPower}
    <div class="btns">
      <HoldButton full icon="restart" tone="warn" label="Restart now" holdingLabel="Keep holding to restart" onconfirm={onrestart} />
      {#if sched}
        <Button full variant="gray" icon="close" onclick={oncancel}>Cancel the {clock(sched.at_ms)} restart</Button>
      {:else}
        <Button full variant="gray" icon="moon" loading={scheduling} onclick={async () => ((scheduling = true), await ontonight(), (scheduling = false))}>Tonight at 3 AM</Button>
      {/if}
    </div>
  {:else if !canPower}
    <p class="ft">Restart your PC to finish installing.</p>
  {/if}
  {#if mining && !restarting}
    <p class="ft"><Icon name="miner" size={13} stroke={2.2} />Mining stops for the restart and starts again on its own.</p>
  {/if}
</section>

<style>
  .rb {
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    padding: var(--card-pad);
    margin-bottom: var(--sp-5);
    border: 0.5px solid color-mix(in oklch, var(--warn) 35%, transparent);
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
    border-radius: 12px;
    background: color-mix(in oklch, var(--warn) 16%, transparent);
    color: color-mix(in srgb, var(--warn) 85%, var(--label));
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
    color: var(--label-3);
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
