<!--
  Electricity row under the Projected card: a standard ListRow (bolt · "Electricity" · $/kWh now ·
  chevron) that expands inline into the price editor — Standard Rate (direct entry) and Time-of-Use
  windows (TouSheet). Saves through the shared miner config store; projections on the page use the
  time-of-use 24-hour average (the agent itself still prices power at the flat rate — backend gap).
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { fly, fade } from 'svelte/transition';
  import { money } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte.js';
  import { minerCfg, type TouRate } from '../configStore.svelte.js';
  import PriceField from '../PriceField.svelte';
  import TouSheet from '../TouSheet.svelte';
  import { hmText, joinMeta } from '../shared';
  import { touAverage, touContains } from './data';

  interface Props {
    /** expanded (bindable so the ••• menu can open it) */
    open?: boolean;
    /** standard $/kWh (config, else the agent's status) */
    std: number;
    /** miner power cost per day at the effective (time-of-use) price */
    power: number | null;
  }
  let { open = $bindable(false), std, power }: Props = $props();

  const rates = $derived<TouRate[]>(minerCfg.cfg?.tou_rates ?? []);
  const avg = $derived(touAverage(rates, std));
  // re-evaluated every minute so "now" follows the clock across window boundaries
  let minute = $state(nowMin());
  function nowMin() {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  }
  $effect(() => {
    const iv = setInterval(() => (minute = nowMin()), 60e3);
    return () => clearInterval(iv);
  });
  const win = $derived(rates.find((r) => touContains(r, minute)) ?? null);
  const rateNow = $derived(win?.price ?? std);

  const kwhText = (v: number) => `$${v.toFixed(Math.round(v * 1000) % 10 ? 3 : 2)}`;
  const subtitle = $derived(
    rates.length
      ? joinMeta(win ? `Until ${hmText(win.to)}` : 'Standard rate now', `avg ${kwhText(avg)}`)
      : power != null
        ? `${money(power)}/day to mine`
        : undefined,
  );
  const footer = $derived(
    rates.length && power != null ? `Time-of-use applied: ${money(power)}/day at a 24-hour average of ${kwhText(avg)}/kWh.` : undefined,
  );

  let touOpen = $state(false);
  const reduce = () => document.documentElement.dataset.motion === 'reduce';

  function toggle() {
    open = !open;
    if (open) void minerCfg.load();
  }
  function setStd(v: number) {
    const prev = minerCfg.cfg?.electricity_usd_per_kwh;
    if (prev == null || Math.abs(prev - v) < 1e-9) return;
    minerCfg.save((c) => (c.electricity_usd_per_kwh = v));
    toast.undo(`Electricity set to ${kwhText(v)}/kWh`, () => minerCfg.save((c) => (c.electricity_usd_per_kwh = prev)));
  }
</script>

<div id="electricity" class="wrap">
  <ListGroup {footer}>
    <div class="head" class:open>
      <ListRow
        icon="bolt"
        iconTint="warn"
        title="Electricity"
        {subtitle}
        value="{kwhText(rateNow)}/kWh"
        chevron
        haptic="light"
        onclick={toggle}
      />
    </div>
    {#if open}
      <div class="drawer" role="region" aria-label="Electricity price" in:fly={{ y: -6, duration: reduce() ? 0 : 220 }} out:fade={{ duration: reduce() ? 0 : 120 }}>
        {#if minerCfg.cfg}
          {@const cfg = minerCfg.cfg}
          <ListRow title={rates.length ? 'Standard Rate' : 'Price per kWh'} subtitle={rates.length ? 'Outside time-of-use windows' : 'From your power bill'} icon="dollar" iconTint="good" chevron={false}>
            {#snippet accessory()}<PriceField value={cfg.electricity_usd_per_kwh} label="Electricity price per kilowatt-hour" onchange={setStd} />{/snippet}
          </ListRow>
          <ListRow
            title="Time-of-Use"
            icon="clock"
            iconTint="cool"
            subtitle={rates.length ? undefined : 'Peak and off-peak prices'}
            value={rates.length ? `${rates.length} ${rates.length === 1 ? 'window' : 'windows'}` : 'Off'}
            chevron
            onclick={() => (touOpen = true)}
          />
        {:else if minerCfg.err}
          <ListRow title="Couldn't load miner settings" subtitle={minerCfg.err} value="Retry" icon="warning" iconTint="bad" chevron={false} onclick={() => minerCfg.load()} />
        {:else}
          <div class="sk" aria-hidden="true"><Skeleton w="45%" h="16px" delay={0} /><Skeleton w="72px" h="34px" r="8px" delay={0} /></div>
        {/if}
      </div>
    {/if}
  </ListGroup>
</div>

{#if minerCfg.cfg}
  <TouSheet bind:open={touOpen} {rates} standard={minerCfg.cfg.electricity_usd_per_kwh} onchange={(r) => minerCfg.save((c) => (c.tou_rates = r), 400)} />
{/if}

<style>
  .wrap {
    scroll-margin: 80px;
  }
  /* the page stack's gap spaces the groups; ListGroup's own bottom margin would double it */
  .wrap > :global(.group) {
    margin-bottom: 0;
  }
  .head :global(.chev) {
    display: inline-flex;
    transition: transform 220ms var(--ease-out);
  }
  .head.open :global(.chev) {
    transform: rotate(90deg);
  }
  :global([data-motion='reduce']) .head :global(.chev) {
    transition: none;
  }
  /* the drawer's first row needs the inset hairline the ListRow sibling rule can't reach */
  .drawer > :global(.lrow:first-child .main::before),
  .sk::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .sk {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: var(--row-h);
    margin-left: calc(var(--sp-4) + 30px + var(--sp-3));
    padding-right: var(--sp-4);
  }
</style>
