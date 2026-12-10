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
  import { cumulative, sumText } from './data';
  import LegacySheet from './LegacySheet.svelte';

  interface Props {
    st: MinerStatus | undefined;
    rep: MinerEarningsReport | null;
  }
  let { st, rep }: Props = $props();

  const cum = $derived(rep ? cumulative(rep.coins) : null);
  const total = $derived(cum?.values.length ? cum.values[cum.values.length - 1] : (st?.earnings.lifetime_usd ?? null));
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
</script>

<section class="all" aria-labelledby="alltime-h">
  <header class="sh">
    <h2 id="alltime-h">All Time</h2>
    {#if cum?.since}<span class="since">since {dayDate(cum.since)}</span>{/if}
  </header>

  <div class="card">
    <span class="k">Total Earned</span>
    <div class="tv num">{#if total != null}{money(total)}{:else}<Skeleton w="120px" h="30px" delay={0} />{/if}</div>
    {#if cum && cum.values.length > 1}
      <div class="chart">
        <AreaChart series={[{ values: cum.values, color: lineColor, label: 'Earned' }]} height={150} format={(v) => (v >= 100 ? `$${Math.round(v)}` : `$${v.toFixed(v < 10 ? 1 : 0)}`)} {xLabel} label="Cumulative earnings" />
      </div>
      <p class="fn">Pool payouts plus the unpaid balance, valued at today's prices. Pull a CSV from ••• for tax records.</p>
    {:else if !rep}
      <div class="chart"><Skeleton h="150px" r="10px" delay={0} /></div>
    {:else}
      <p class="fn">The curve appears after your first pool payout.</p>
    {/if}
  </div>

  <ListGroup
    header="Lifetime"
    footer={legacy?.imported && legacy.mining_seconds ? `Includes ${duration(legacy.mining_seconds)} of mining imported from the old pearl setup.` : undefined}
  >
    <ListRow title="Time Mining" value={st ? duration(st.total_mining_seconds) : '–'} icon="clock" iconTint="good" chevron={false} />
    <ListRow title="Lifetime Earnings" subtitle="At today's prices" value={money(st?.earnings.lifetime_usd)} icon="coin" iconTint="good" chevron={false} />
    {#each mined as m (m.c.id)}
      <ListRow title="Mined {m.c.name}" subtitle={m.usd != null ? money(m.usd) : undefined} value={coinAmt(m.amt, m.c.symbol)} icon="pickaxe" iconTint="warn" chevron={false} />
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
    gap: var(--gap);
    margin-top: var(--sp-3);
  }
  .sh {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    padding: 0 2px;
  }
  .sh h2 {
    margin: 0;
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    color: var(--label);
  }
  .since {
    margin-left: auto;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .card {
    background: var(--surface);
    border-radius: var(--r-card);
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
  .chart {
    margin-top: var(--sp-3);
  }
  .fn {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.35;
  }
</style>
