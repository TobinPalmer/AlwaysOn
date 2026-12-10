<!--
  "Wake up at" for sleep / hibernate: a switch, and — once on — a tappable time pill that opens the
  wheel picker inline (the one way to enter a time; no stepper). Disabled with a note when the power
  plan blocks wake timers (`power.wake.timers_allowed`).

    <WakeAtRow bind:on bind:min allowed={wake.timers_allowed} />      min = minutes after midnight
-->
<script lang="ts">
  import Switch from '$lib/ui/Switch.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import TimeWheel from './TimeWheel.svelte';
  import { hm } from '../power';

  interface Props {
    on: boolean;
    min: number;
    allowed: boolean;
    /** card background (inside a grouped sheet) vs. plain surface */
    flat?: boolean;
  }
  let { on = $bindable(), min = $bindable(), allowed, flat = false }: Props = $props();

  let picking = $state(false);
  function toggle(v: boolean) {
    on = v;
    picking = v; // turning it on shows the wheel straight away
  }
</script>

<div class="wa" class:flat class:dim={!allowed}>
  <div class="row">
    <span class="lbl"><Icon name="sunrise" size={16} stroke={2} />Wake up at</span>
    {#if on}
      <Pressable class="pill {picking ? 'open' : ''}" haptic="select" pressed={picking} label="Wake time {hm(min)}. Change" onclick={() => (picking = !picking)}>
        {hm(min)}
      </Pressable>
    {/if}
    <Switch checked={on} disabled={!allowed} label="Wake up automatically" onchange={toggle} />
  </div>
  {#if on && picking}
    <div class="wheel"><TimeWheel bind:value={min} label="Wake up at" /></div>
  {/if}
  {#if !allowed}
    <p class="note">Wake timers are off in this power plan.</p>
  {/if}
</div>

<style>
  .wa {
    align-self: stretch;
    border-radius: var(--r-card);
    background: var(--surface);
    padding: 4px var(--sp-4);
    text-align: left;
  }
  .wa.flat {
    background: var(--fill-3);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
  }
  .dim .row {
    opacity: 0.5;
  }
  .lbl {
    flex: 1;
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--label);
    font-size: var(--fs-body);
  }
  .lbl :global(svg) {
    color: var(--label-3);
  }
  .row :global(.pill) {
    min-height: 36px;
    padding: 0 12px;
    display: inline-grid !important;
    place-items: center;
    border-radius: 9px;
    background: var(--fill-2);
    color: var(--label);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    transition: color var(--dur-ui) var(--ease-out);
  }
  .row :global(.pill.open) {
    color: var(--accent);
  }
  .wheel {
    padding: var(--sp-1) 0 var(--sp-3);
    animation: ao-fade-in 200ms var(--ease-out) backwards;
  }
  .note {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
