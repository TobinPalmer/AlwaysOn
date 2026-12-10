<!--
  Miner earnings: what you've made today, the run-rate after electricity, and per-coin pool
  accounts (balance → payout progress, payments, workers, network).
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import AIButton from '$lib/ui/AIButton.svelte';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { ago, dayDate, money, num } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import type { MinerEarningsCoin, MinerEarningsReport, MinerStatus } from '$lib/types/miner';
  import type { PageProps } from '$lib/router/routes';
  import { autoHash, coinAmt, coinColor } from './shared';

  let { params }: PageProps = $props();

  const st = topic<MinerStatus>('miner');
  const E = $derived(st.value?.earnings);

  let rep = $state<MinerEarningsReport | null>(null);
  let err = $state<string | null>(null);
  async function load(refresh = false) {
    err = null;
    try {
      rep = await api.get<MinerEarningsReport>('/miner/earnings', refresh ? { query: { refresh: 1 } } : undefined);
    } catch (e) {
      err = (e as Error).message;
      if (refresh) toast.error(e);
    }
  }
  $effect(() => {
    load(params.refresh === '1');
    const iv = setInterval(() => load(), 120e3);
    return () => clearInterval(iv);
  });

  // configured coins first, then by total value
  const coins = $derived(
    [...(rep?.coins ?? [])].sort((a, b) => Number(b.wallet_configured) - Number(a.wallet_configured) || (b.total_usd ?? 0) - (a.total_usd ?? 0)),
  );
  const proj = $derived(
    E
      ? [
          { k: 'Day', gross: E.daily_usd_estimate, power: E.electricity_daily_usd, net: E.net_daily_usd },
          { k: 'Week', gross: E.daily_usd_estimate * 7, power: E.electricity_daily_usd * 7, net: E.net_daily_usd * 7 },
          { k: 'Month', gross: E.daily_usd_estimate * 30, power: E.electricity_daily_usd * 30, net: E.net_daily_usd * 30 },
        ]
      : [],
  );

  function payoutOf(c: MinerEarningsCoin) {
    const min = c.network?.min_payout ?? st.value?.earnings.by_coin[c.id]?.min_payout ?? null;
    if (!c.account || !min) return null;
    const perDayUsd = st.value?.earnings.by_coin[c.id]?.est_daily_usd ?? st.value?.coins.find((x) => x.id === c.id)?.est_daily_usd ?? null;
    const perDay = perDayUsd && c.price_usd ? perDayUsd / c.price_usd : null;
    const f = Math.min(1, c.account.balance / min);
    const days = perDay && perDay > 0 ? Math.max(0, (min - c.account.balance) / perDay) : null;
    return { f, min, days };
  }
  const eta = (d: number | null) => (d == null ? 'not mining' : d < 1 / 24 ? 'any minute' : d < 1 ? `in ~${Math.max(1, Math.round(d * 24))} h` : `in ~${d < 10 ? d.toFixed(1) : Math.round(d)} days`);

  let showAll = $state<Record<string, boolean>>({});
  function copyTx(tx: string) {
    navigator.clipboard?.writeText(tx).then(
      () => {
        haptic('success');
        toast.success('Transaction ID copied');
      },
      () => toast.error('Copy failed'),
    );
  }
  const localHash = (id: string) => st.value?.coins.find((c) => c.id === id)?.hashrate ?? null;

  const aiData = $derived(
    E
      ? {
          today_usd: E.today_usd,
          gross_per_day: E.daily_usd_estimate,
          electricity_per_day: E.electricity_daily_usd,
          net_per_day: E.net_daily_usd,
          usd_per_kwh: E.electricity_usd_per_kwh,
          unpaid_usd: E.unpaid_usd,
          coins: coins.filter((c) => c.wallet_configured).map((c) => ({ coin: c.symbol, balance: c.account?.balance, min_payout: c.network?.min_payout, price: c.price_usd })),
        }
      : null,
  );
  const unsupported = $derived(caps.known && !caps.has('miner'));
</script>

<Page title="Earnings" onrefresh={() => load(true)}>
  {#snippet actions()}
    {#if aiData}<AIButton context={{ topic: 'miner.earnings', title: 'Earnings', data: aiData }} question="Is mining worth it for me right now?" />{/if}
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="No Miner on This PC" body="The agent on this PC doesn't include the miner module." />
  {:else}
    <div class="stack">
      <!-- hero -->
      <div class="hero">
        <span class="k">Today</span>
        <div class="big num">
          {#if E}<NumberRoll value={E.today_usd ?? 0} format={(v) => money(v)} label="Earned today" />{:else}<Skeleton w="140px" h="40px" />{/if}
        </div>
        {#if E}
          <div class="row3">
            <div><span class="k">Unpaid</span><b class="num">{money(E.unpaid_usd)}</b></div>
            <div><span class="k">Net / Day</span><b class="num" class:neg={E.net_daily_usd < 0} class:pos={E.net_daily_usd > 0}>{money(E.net_daily_usd)}</b></div>
            <div><span class="k">Lifetime</span><b class="num">{money(E.lifetime_usd)}</b></div>
          </div>
        {/if}
      </div>

      <!-- projections -->
      {#if E}
        <Card title="Projected" icon="trending-up" tint="good" meta={`at $${E.electricity_usd_per_kwh.toFixed(2)}/kWh`}>
          <div class="ptable num">
            <span></span><span class="h">Gross</span><span class="h">Power</span><span class="h">Net</span>
            {#each proj as p (p.k)}
              <span class="rk">{p.k}</span>
              <span>{money(p.gross)}</span>
              <span class="dim">−{money(p.power)}</span>
              <span class="net" class:neg={p.net < 0}>{money(p.net)}</span>
            {/each}
          </div>
          <p class="note">Projections use your current hashrate, live network difficulty and coin prices. Electricity is the miner's share of power draw.</p>
          <div class="cfg">
            <Button size="sm" variant="gray" icon="bolt" onclick={() => nav.push('miner/config', { section: 'power' })}>Electricity Price</Button>
          </div>
        </Card>
      {/if}

      {#if err && !rep}
        <EmptyState icon="warning" tone="bad" title="Couldn't Reach the Pools" body={err}>
          {#snippet action()}<Button variant="tinted" icon="refresh" onclick={() => load(true)}>Try Again</Button>{/snippet}
        </EmptyState>
      {:else if !rep}
        <Skeleton h="260px" r="var(--r-card)" />
        <Skeleton h="180px" r="var(--r-card)" />
      {:else}
        {#each coins as c (c.id)}
          {@const po = payoutOf(c)}
          <section class="coin" style="--cc:{coinColor(c.id)}">
            <header class="ch">
              <span class="dot"></span>
              <h2>{c.name}</h2>
              <span class="sym">{c.symbol}</span>
              {#if c.price_usd != null}<span class="price num">{money(c.price_usd)}</span>{/if}
            </header>

            {#if !c.wallet_configured}
              <div class="card nowallet">
                <Icon name="key" size={22} />
                <div>
                  <b>No wallet set up</b>
                  <span>Add a {c.name} wallet address to mine {c.symbol} and track payouts from {c.pool}.</span>
                </div>
                <Button size="sm" variant="tinted" onclick={() => nav.push('miner/config', { section: 'coins', coin: c.id })}>Add</Button>
              </div>
            {:else if c.error || !c.account}
              <div class="card nowallet bad">
                <Icon name="warning" size={22} />
                <div>
                  <b>Pool unavailable</b>
                  <span>{c.error ?? `${c.pool} didn't return account data.`}</span>
                </div>
                <Button size="sm" variant="gray" icon="refresh" label="Retry" onclick={() => load(true)} />
              </div>
            {:else}
              {@const a = c.account}
              <div class="card acct">
                <div class="bal">
                  <span class="k">Balance</span>
                  <span class="bv num">{coinAmt(a.balance)}<small>{c.symbol}</small></span>
                  <span class="bu num">{money(c.balance_usd)}</span>
                </div>
                {#if po}
                  <div class="pay">
                    <div class="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(po.f * 100)} aria-label="Progress to next payout">
                      <i style="transform:scaleX({po.f})"></i>
                    </div>
                    <div class="payl">
                      <span class="num">{Math.round(po.f * 100)}% of {coinAmt(po.min)} {c.symbol} payout</span>
                      <span>{eta(po.days)}</span>
                    </div>
                  </div>
                {/if}
                <div class="grid num">
                  <div><span class="k">Paid</span><b>{coinAmt(a.paid)}</b><span class="dim">{money(c.paid_usd)}</span></div>
                  <div><span class="k">All Time</span><b>{coinAmt(a.total)}</b><span class="dim">{money(c.total_usd)}</span></div>
                  <div><span class="k">Pool Sees</span><b>{autoHash(a.hashrate)}</b><span class="dim">local {autoHash(localHash(c.id))}</span></div>
                  <div><span class="k">Good Shares</span><b>{a.shares_good != null ? num(a.shares_good) : '–'}</b><span class="dim">{a.last_share ? `last ${ago(a.last_share * 1000)}` : '–'}</span></div>
                </div>
              </div>

              {#if a.workers.length}
                <ListGroup header="Workers">
                  {#each a.workers as w (w.name)}
                    {@const fresh = w.last_share != null && Date.now() / 1000 - w.last_share < 900}
                    <ListRow
                      title={w.name}
                      subtitle={w.last_share ? `Last share ${ago(w.last_share * 1000)}` : 'No shares yet'}
                      value={w.hashrate ? autoHash(w.hashrate) : 'Offline'}
                      icon={fresh ? 'check-circle' : 'sleep'}
                      iconTint={fresh ? 'good' : 'neutral'}
                      chevron={false}
                    />
                  {/each}
                </ListGroup>
              {/if}

              {#if a.payments.length}
                {@const list = showAll[c.id] ? a.payments : a.payments.slice(0, 5)}
                <ListGroup header="Payouts" footer={`${a.payments.length} payout${a.payments.length > 1 ? 's' : ''} · tap one to copy its transaction ID`}>
                  {#each list as p (p.tx)}
                    <ListRow
                      title={`${coinAmt(p.amount)} ${c.symbol}`}
                      subtitle={`${dayDate(p.ts * 1000)} · ${p.tx.slice(0, 8)}…${p.tx.slice(-6)}`}
                      value={c.price_usd ? money(p.amount * c.price_usd) : undefined}
                      icon="arrow-down"
                      iconTint="good"
                      chevron={false}
                      onclick={() => copyTx(p.tx)}
                    />
                  {/each}
                  {#if a.payments.length > 5}
                    <ListRow title={showAll[c.id] ? 'Show Fewer' : `Show All ${a.payments.length}`} chevron={false} onclick={() => (showAll = { ...showAll, [c.id]: !showAll[c.id] })} />
                  {/if}
                </ListGroup>
              {/if}

              {#if c.network}
                {@const n = c.network}
                <ListGroup header="Network" footer={c.fetched_ms ? `${c.pool} · updated ${ago(c.fetched_ms)}` : c.pool}>
                  <ListRow title="Network Hashrate" value={autoHash(n.hashps)} icon="network" iconTint="cool" chevron={false} />
                  <ListRow title="Block Reward" value={`${num(n.reward, 2)} ${c.symbol} / ${Math.round(n.block_seconds / 60)} min`} icon="coin" iconTint="warn" chevron={false} />
                  <ListRow title="Pool Fee" value={`${num(n.pool_fee * 100, n.pool_fee * 100 < 1 ? 1 : 0)}%`} icon="dollar" iconTint="neutral" chevron={false} />
                </ListGroup>
              {/if}
            {/if}
          </section>
        {/each}
        <p class="foot">
          Prices updated {ago(rep.price_updated_ms)}{rep.market_error ? ` · ${rep.market_error}` : ''}. Pull down to refresh pool data.
        </p>
      {/if}
    </div>
  {/if}
</Page>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-bottom: var(--sp-6);
  }
  .hero {
    padding: var(--sp-2) 2px var(--sp-1);
  }
  .k {
    display: block;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .big {
    font-size: 44px;
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    line-height: 1.1;
    color: var(--label);
    min-height: 50px;
  }
  .row3 {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .row3 b {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .pos {
    color: var(--good) !important;
  }
  .neg {
    color: var(--bad) !important;
  }
  .ptable {
    display: grid;
    grid-template-columns: auto 1fr 1fr 1fr;
    gap: 10px var(--sp-3);
    align-items: baseline;
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .ptable span:not(.rk):not(:first-child) {
    text-align: right;
  }
  .ptable .h {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .rk {
    font-weight: var(--w-semibold);
  }
  .net {
    font-weight: var(--w-semibold);
    color: var(--good);
  }
  .dim {
    color: var(--label-3);
  }
  .note {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .cfg {
    margin-top: var(--sp-3);
  }
  .coin {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    margin-top: var(--sp-3);
  }
  .ch {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    padding: 0 2px;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--cc);
    align-self: center;
  }
  .ch h2 {
    margin: 0;
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    color: var(--label);
  }
  .sym {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .price {
    margin-left: auto;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .card {
    background: var(--surface);
    border-radius: var(--r-card);
    padding: var(--card-pad);
  }
  .nowallet {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    color: var(--label-3);
  }
  .nowallet.bad {
    color: var(--bad);
  }
  .nowallet div {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .nowallet b {
    color: var(--label);
    font-weight: var(--w-semibold);
    font-size: var(--fs-subhead);
  }
  .nowallet span {
    color: var(--label-2);
    font-size: var(--fs-footnote);
    line-height: 1.35;
  }
  .bal {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .bv {
    font-size: var(--fs-title1);
    font-weight: var(--w-bold);
    color: var(--label);
    line-height: 1.1;
  }
  .bv small {
    font-size: var(--fs-subhead);
    color: var(--label-3);
    font-weight: var(--w-semibold);
    margin-left: 5px;
  }
  .bu {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .pay {
    margin-top: var(--sp-3);
  }
  .bar {
    height: 8px;
    border-radius: 4px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
    background: var(--cc);
    transform-origin: left;
    border-radius: 4px;
    transition: transform 600ms var(--ease-out);
  }
  .payl {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-2);
    margin-top: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-3);
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .grid div {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .grid b {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .grid .dim {
    font-size: var(--fs-footnote);
  }
  .foot {
    margin: var(--sp-2) 2px 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
  }
</style>
