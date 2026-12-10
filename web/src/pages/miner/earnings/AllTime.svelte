<!--
  All Time: cumulative earnings curve (pool payouts + current balance, at today's prices) and the
  lifetime stats that used to live on the Miner home page — mining time, total earned, mined per
  coin, payouts — including what was imported from the old pearl setup (status.legacy).
-->
<script lang="ts">
  import AreaChart from '$lib/ui/AreaChart.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { dayDate, duration, money } from '$lib/core/format';
  import type { MinerEarningsReport, MinerStatus } from '$lib/types/miner';
  import { coinAmt, coinColor } from '../shared';
  import { cumulative, lifetimeUsd, moneyAxis, sumText } from './data';
  import LegacySheet from './LegacySheet.svelte';

  interface Props {
    st: MinerStatus | undefined;
    rep: MinerEarningsReport | null;
  }
  let { st, rep }: Props = $props();

  const cum = $derived(rep ? cumulative(rep.coins) : null);
  // same function as the Earnings › Lifetime tile, so the page shows one lifetime figure
  const total = $derived(lifetimeUsd(rep?.coins, st?.earnings.lifetime_usd));
  const axMax = $derived(cum?.values.length ? Math.max(...cum.values) : 0);
  const legacy = $derived(st?.legacy);
  const mined = $derived(
    (rep?.coins ?? [])
      .map((c) => ({ c, amt: c.account?.total ?? st?.earnings.by_coin[c.id]?.lifetime ?? 0, usd: c.total_usd ?? st?.earnings.by_coin[c.id]?.lifetime_usd ?? null }))
      .filter((x) => x.amt > 1e-12),
  );
  const payouts = $derived((rep?.coins ?? []).flatMap((c) => (c.account?.payments ?? []).map((p) => ({ c, p }))));
  const paidText = $derived(sumText((rep?.coins ?? []).map((c) => ({ amount: c.account?.paid ?? 0, symbol: c.symbol })), (v) => coinAmt(v)));
  // a single coin's colour when only one contributes; else the accent
  const lineColor = $derived(mined.length === 1 ? coinColor(mined[0].c.id) : 'var(--good)');

  let legacyOpen = $state(false);
  const xLabel = (i: number) => (cum?.times[i] ? dayDate(cum.times[i]) : '');
  // provenance: what the totals carry over from the old pearl setup (moved here from the Miner dashboard)
  const legacyNote = $derived.by(() => {
    const s = legacy?.imported ? legacy.mining_seconds : null;
    if (!s) return null;
    const d = Math.floor(s / 86400);
    return `Includes ${d >= 1 ? `${d} day${d === 1 ? '' : 's'}` : duration(s)} from your previous Pearl setup.`;
  });
  const curve = $derived(!!cum && cum.values.length > 1);
</script>

<section class="all">
  {#snippet foot()}
    {#if cum?.since}{`Since ${dayDate(cum.since)}. `}{/if}{#if curve}Pool payouts plus the unpaid balance, valued at today’s prices. Pull a CSV from ••• for tax records.{:else if rep}The curve appears after your first pool payout.{/if}
    {#if legacyNote}<br />{legacyNote}{/if}
  {/snippet}
  <ListGroup header="All Time" footer={foot}>
    <div class="cbody">
      <span class="k">Total Earned</span>
      <div class="tv num">{#if total != null}{money(total)}{:else}<Skeleton w="120px" h="30px" delay={0} />{/if}</div>
      <span class="tsub">Payouts + unpaid balance, at today’s prices</span>
      {#if cum && curve}
        <div class="chart">
          <AreaChart series={[{ values: cum.values, color: lineColor, label: 'Earned' }]} height={150} format={(v) => moneyAxis(v, axMax)} {xLabel} label="Cumulative earnings" />
        </div>
      {:else if !rep}
        <div class="chart"><Skeleton h="150px" r="10px" delay={0} /></div>
      {/if}
    </div>
  </ListGroup>

  <ListGroup header="Lifetime">
    <ListRow title="Time Mining" value={st ? duration(st.total_mining_seconds) : '–'} icon="clock" iconTint="good" chevron={false} />
    <ListRow title="Lifetime Earnings" subtitle="Payouts + unpaid, at today’s prices" value={money(total)} icon="coin" iconTint="good" chevron={false} />
    {#each mined as m (m.c.id)}
      <ListRow title="Mined {m.c.name}" subtitle={m.usd != null ? `${money(m.usd)} at today’s price` : undefined} value={coinAmt(m.amt, m.c.symbol)} icon="pickaxe" iconTint="warn" chevron={false} />
    {/each}
    {#if payouts.length}
      <ListRow title="Payouts" subtitle={paidText} value={`${payouts.length}`} icon="arrow-down" iconTint="cool" chevron={false} />
    {/if}
    <ListRow
      title="Old Pearl Miner"
      subtitle={legacy?.imported ? (legacy.imported_ms ? `Imported ${dayDate(legacy.imported_ms)}` : 'Imported') : 'Preview what an import adds'}
      value={legacy?.imported ? (legacy.history_points ? `${legacy.history_points.toLocaleString()} pts` : undefined) : 'Not imported'}
      icon="download"
      iconTint="neutral"
      onclick={() => (legacyOpen = true)}
    />
  </ListGroup>
</section>

<LegacySheet bind:open={legacyOpen} {legacy} />

<style>
  .all {
    display: flex;
    flex-direction: column;
    margin-top: var(--sp-3);
  }
  .all > :global(.group:last-child) {
    margin-bottom: 0;
  }
  .cbody {
    padding: var(--card-pad);
  }
  .k {
    display: block;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .tv {
    font-size: var(--fs-title1);
    font-weight: var(--w-bold);
    color: var(--label);
    line-height: 1.15;
    min-height: 34px;
  }
  .tsub {
    display: block;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .chart {
    margin-top: var(--sp-3);
  }
</style>
