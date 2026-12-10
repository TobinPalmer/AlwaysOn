<!--
  Miner earnings: today's take and run-rate after electricity, a per-day bar chart (7D / 30D),
  per-coin pool accounts (balance → payout progress, payouts with explorer links, workers, network),
  an All Time section with the cumulative curve + lifetime stats, payout alerts and CSV export.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import AIButton from '$lib/ui/AIButton.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { settings } from '$lib/core/settings.svelte';
  import { ago, dayDate, money, num } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import type { MinerEarningsCoin, MinerEarningsReport, MinerHistory, MinerPayment, MinerStatus } from '$lib/types/miner';
  import type { PageProps } from '$lib/router/routes';
  import { autoHash, coinAmt, coinColor } from './shared';
  import { minerCfg } from './configStore.svelte';
  import { enablePush, syncPush } from '../core/settings/push';
  import { dailyBars, dailyCsv, explorerOf, fileStamp, payoutsCsv, shareFile, sumText, type EarningsCoinExt, type MinerPrices } from './earnings/data';
  import DailyChart from './earnings/DailyChart.svelte';
  import ElectricitySheet from './earnings/ElectricitySheet.svelte';
  import AllTime from './earnings/AllTime.svelte';

  let { params }: PageProps = $props();

  const st = topic<MinerStatus>('miner');
  const E = $derived(st.value?.earnings);

  // ------------------------------------------------------------------ pool report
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

  // ------------------------------------------------------------------ price history (backend gap)
  let prices = $state<MinerPrices | null>(null);
  async function loadPrices() {
    try {
      prices = await api.get<MinerPrices>('/miner/prices', { query: { range: '24h' } });
    } catch {
      prices = null; // older agent: header shows the plain price
    }
  }

  // ------------------------------------------------------------------ daily history
  type Range = '7d' | '30d';
  let range = $state<Range>('7d');
  let hist = $state<Partial<Record<Range, MinerHistory>>>({});
  let histErr = $state<string | null>(null);
  async function loadHist(r: Range): Promise<MinerHistory | null> {
    try {
      const h = await api.get<MinerHistory>('/miner/history', { query: { range: r } });
      hist = { ...hist, [r]: h };
      histErr = null;
      return h;
    } catch (e) {
      histErr = (e as Error).message;
      return null;
    }
  }

  $effect(() => {
    void load(params.refresh === '1');
    void loadPrices();
    void minerCfg.load();
    const iv = setInterval(() => {
      void load();
      void loadPrices();
    }, 120e3);
    return () => clearInterval(iv);
  });
  $effect(() => {
    const r = range;
    void loadHist(r);
    const iv = setInterval(() => loadHist(r), 300e3);
    return () => clearInterval(iv);
  });

  const priceMap = $derived<Record<string, number | null | undefined>>({
    ...(E?.price_usd ?? {}),
    ...Object.fromEntries((rep?.coins ?? []).map((c) => [c.id, c.price_usd])),
  });
  const kwh = $derived(E?.electricity_usd_per_kwh ?? 0.16);
  const barsFor = (r: Range) => {
    const h = hist[r];
    return h ? dailyBars(h, r === '7d' ? 7 : 30, priceMap, kwh) : null;
  };
  const bars = $derived(barsFor(range));

  // configured coins first, then by total value
  const coins = $derived(
    [...((rep?.coins ?? []) as EarningsCoinExt[])].sort(
      (a, b) => Number(b.wallet_configured) - Number(a.wallet_configured) || (b.total_usd ?? 0) - (a.total_usd ?? 0),
    ),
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

  // ------------------------------------------------------------------ unpaid breakdown
  let unpaidOpen = $state(false);
  const NAMES: Record<string, string> = { prl: 'Pearl', erg: 'Ergo', xmr: 'Monero' };
  const SYM: Record<string, string> = { prl: 'PRL', erg: 'ERG', xmr: 'XMR' };
  const unpaidParts = $derived(
    Object.entries(E?.by_coin ?? {})
      .map(([id, b]) => ({
        id,
        name: rep?.coins.find((c) => c.id === id)?.name ?? NAMES[id] ?? id.toUpperCase(),
        symbol: rep?.coins.find((c) => c.id === id)?.symbol ?? SYM[id] ?? id.toUpperCase(),
        amount: b.unpaid ?? 0,
        usd: b.unpaid_usd,
        immature: (rep?.coins.find((c) => c.id === id) as EarningsCoinExt | undefined)?.immature ?? null,
      }))
      .filter((p) => p.amount > 1e-12)
      .sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0)),
  );
  const unpaidText = $derived(sumText(unpaidParts, (v) => coinAmt(v)));

  // ------------------------------------------------------------------ payouts
  function payoutOf(c: MinerEarningsCoin) {
    const min = c.network?.min_payout ?? st.value?.earnings.by_coin[c.id]?.min_payout ?? null;
    if (!c.account || !min) return null;
    const perDayUsd = st.value?.earnings.by_coin[c.id]?.est_daily_usd ?? st.value?.coins.find((x) => x.id === c.id)?.est_daily_usd ?? null;
    const perDay = perDayUsd && c.price_usd ? perDayUsd / c.price_usd : null;
    const f = Math.min(1, c.account.balance / min);
    const days = perDay && perDay > 0 ? Math.max(0, (min - c.account.balance) / perDay) : null;
    return { f, min, days };
  }
  const eta = (d: number | null) =>
    d == null ? 'not mining' : d < 1 / 24 ? 'any minute' : d < 1 ? `in ~${Math.max(1, Math.round(d * 24))} h` : `in ~${d < 10 ? d.toFixed(1) : Math.round(d)} days`;

  let showAll = $state<Record<string, boolean>>({});
  function copy(text: string, what: string) {
    navigator.clipboard?.writeText(text).then(
      () => {
        haptic('success');
        toast.success(`${what} copied`);
      },
      () => toast.error('Copy failed'),
    );
  }
  function openTx(c: EarningsCoinExt, p: MinerPayment) {
    const ex = explorerOf(c);
    if (!ex) return copy(p.tx, 'Transaction ID');
    window.open(ex.url(p.tx), '_blank', 'noopener');
  }
  function payMenu(c: EarningsCoinExt, p: MinerPayment): MenuItem[] {
    const ex = explorerOf(c);
    return [
      ...(ex ? [{ label: `Open in ${ex.name}`, icon: 'external' as const, run: () => openTx(c, p) }] : []),
      { label: 'Copy Transaction ID', icon: 'copy', run: () => copy(p.tx, 'Transaction ID') },
      { label: 'Copy Amount', icon: 'coin', run: () => copy(String(p.amount), 'Amount') },
      ...(ex ? [{ label: 'Share Link', icon: 'share' as const, run: () => share(ex.url(p.tx), `${coinAmt(p.amount)} ${c.symbol} payout`) }] : []),
    ];
  }
  async function share(url: string, title: string) {
    if (navigator.share) {
      try {
        await navigator.share({ url, title });
      } catch {
        /* cancelled */
      }
    } else copy(url, 'Link');
  }
  const localHash = (id: string) => st.value?.coins.find((c) => c.id === id)?.hashrate ?? null;

  // ------------------------------------------------------------------ CSV export (taxes)
  let menu = $state<ContextMenu>();
  let exporting = $state(false);
  async function exportPayouts() {
    if (!rep) await load();
    if (!rep) return;
    const { csv, count } = payoutsCsv(rep.coins as EarningsCoinExt[]);
    if (!count) {
      toast.show('No payouts to export yet', { icon: 'info' });
      return;
    }
    const r = await shareFile(csv, `alwayson-payouts-${fileStamp()}.csv`);
    if (r !== 'cancelled') {
      haptic('success');
      toast.success(`${r === 'shared' ? 'Shared' : 'Saved'} ${count} payout${count === 1 ? '' : 's'} as CSV`);
    }
  }
  async function exportDaily() {
    exporting = true;
    try {
      const h = hist['30d'] ?? (await loadHist('30d'));
      if (!h) {
        toast.error(histErr ?? "Couldn't load history");
        return;
      }
      const b = dailyBars(h, 30, priceMap, kwh);
      const r = await shareFile(dailyCsv(b), `alwayson-daily-earnings-${fileStamp()}.csv`);
      if (r !== 'cancelled') {
        haptic('success');
        toast.success(`${r === 'shared' ? 'Shared' : 'Saved'} ${b.filter((x) => !x.empty).length} days as CSV`);
      }
    } finally {
      exporting = false;
    }
  }
  let elecOpen = $state(false);
  const menuItems = $derived<MenuItem[]>([
    { label: 'Export Payouts (CSV)', icon: 'download', disabled: !rep, run: exportPayouts },
    { label: 'Export Daily Earnings (CSV)', icon: 'chart', disabled: exporting, run: exportDaily },
    { label: 'Electricity Price…', icon: 'bolt', disabled: !E, run: () => (elecOpen = true) },
    { label: 'Refresh Pool Data', icon: 'refresh', run: () => load(true) },
  ]);

  // ------------------------------------------------------------------ payout alerts
  const pcAlerts = $derived(minerCfg.cfg?.notify_desktop ?? null);
  const n = $derived(settings.notifications);
  const phoneAlerts = $derived(n.enabled && n.categories.payouts !== false && n.categories.miner !== false);
  let phoneBusy = $state(false);
  async function setPhone(on: boolean) {
    const prev = $state.snapshot(n);
    const next = { ...prev, enabled: on ? true : prev.enabled, categories: { ...prev.categories, payouts: on, ...(on ? { miner: true } : {}) } };
    phoneBusy = true;
    try {
      if (on && !prev.enabled) {
        const p = await enablePush(next);
        if (p !== 'granted') {
          toast.warning(p === 'denied' ? 'Notifications are blocked for this app in iOS Settings' : 'Notifications not allowed');
          return;
        }
      } else if (prev.enabled) await syncPush(next);
      settings.set('notifications', next);
      haptic('success');
    } catch (e) {
      haptic('error');
      toast.error(e instanceof ApiError && e.status === 404 ? "This PC's agent doesn't support push notifications yet" : e);
    } finally {
      phoneBusy = false;
    }
  }

  const aiData = $derived(
    E
      ? {
          today_usd: E.today_usd,
          gross_per_day: E.daily_usd_estimate,
          electricity_per_day: E.electricity_daily_usd,
          net_per_day: E.net_daily_usd,
          usd_per_kwh: E.electricity_usd_per_kwh,
          unpaid_usd: E.unpaid_usd,
          last_7_days_net: bars?.reduce((s, b) => s + b.net, 0),
          coins: coins.filter((c) => c.wallet_configured).map((c) => ({ coin: c.symbol, balance: c.account?.balance, min_payout: c.network?.min_payout, price: c.price_usd })),
        }
      : null,
  );
  const unsupported = $derived(caps.known && !caps.has('miner'));
  const kwhText = (v: number) => `$${v.toFixed(v * 100 === Math.round(v * 100) ? 2 : 3)}`;
</script>

<Page
  title="Earnings"
  onrefresh={async () => {
    await Promise.all([load(true), loadPrices(), loadHist(range)]);
  }}
>
  {#snippet actions()}
    {#if aiData}<AIButton context={{ topic: 'miner.earnings', title: 'Earnings', data: aiData }} question="Is mining worth it for me right now?" />{/if}
    <ContextMenu bind:this={menu} items={menuItems}>
      <Button variant="plain" round icon="ellipsis" label="More" onclick={() => menu?.show()} />
    </ContextMenu>
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="No Miner on This PC" body="The agent on this PC doesn't include the miner module." />
  {:else}
    <div class="stack">
      <!-- hero -->
      <div class="hero">
        <span class="k">Today</span>
        <div class="big num">
          {#if E}<NumberRoll value={E.today_usd ?? 0} format={(v) => money(v)} label="Earned today" />{:else}<Skeleton w="150px" h="42px" r="10px" delay={0} />{/if}
        </div>
        <div class="row3">
          {#if E}
            <Pressable class="tile unpaid" feedback="scale" haptic="light" pressed={unpaidOpen} label="Unpaid {money(E.unpaid_usd)}, show breakdown" onclick={() => (unpaidOpen = !unpaidOpen)}>
              <span class="k">Unpaid <Icon name="info" size={12} /></span>
              <b class="num">{money(E.unpaid_usd)}</b>
            </Pressable>
            <div class="tile"><span class="k">Net / Day</span><b class="num" class:neg={E.net_daily_usd < 0} class:pos={E.net_daily_usd > 0}>{money(E.net_daily_usd)}</b></div>
            <div class="tile"><span class="k">Lifetime</span><b class="num">{money(E.lifetime_usd)}</b></div>
          {:else}
            {#each ['Unpaid', 'Net / Day', 'Lifetime'] as k (k)}
              <div class="tile"><span class="k">{k}</span><Skeleton w="64px" h="20px" delay={0} /></div>
            {/each}
          {/if}
        </div>
        {#if unpaidOpen && E}
          <div class="explain surface" role="region" aria-label="Unpaid breakdown">
            {#each unpaidParts as p (p.id)}
              <div class="erow" style="--cc:{coinColor(p.id)}">
                <span class="dot"></span>
                <span class="en">{p.name}</span>
                <span class="ea num">{coinAmt(p.amount)} {p.symbol}</span>
                <span class="eu num">{money(p.usd)}</span>
              </div>
              {#if p.immature}<p class="imm">includes {coinAmt(p.immature)} {p.symbol} immature — not yet confirmed by the pool</p>{/if}
            {:else}
              <p class="imm">Nothing owed right now.</p>
            {/each}
            <p class="ex">
              <b>Unpaid</b> is everything the pools owe you, across coins, at live prices. Each coin's <b>Balance</b> below is its share — it's paid out once it reaches that coin's minimum.
            </p>
          </div>
        {/if}
      </div>

      <!-- daily -->
      <DailyChart {bars} {range} error={bars ? null : histErr} onrange={(r) => (range = r)} />

      <!-- projections -->
      {#if E}
        <Card title="Projected" icon="trending-up" tint="good">
          <div class="ptable num">
            <span></span><span class="h">Gross</span><span class="h">Power</span><span class="h">Net</span>
            {#each proj as p (p.k)}
              <span class="rk">{p.k}</span>
              <span>{money(p.gross)}</span>
              <span class="dim">−{money(p.power)}</span>
              <span class="net" class:neg={p.net < 0}>{money(p.net)}</span>
            {/each}
          </div>
          <Pressable class="elec" feedback="highlight" haptic="light" label="Electricity price {kwhText(E.electricity_usd_per_kwh)} per kilowatt-hour, edit" onclick={() => (elecOpen = true)}>
            <Icon name="bolt" size={17} />
            <span class="el">Electricity</span>
            <span class="ev num">{kwhText(E.electricity_usd_per_kwh)}/kWh</span>
            <Icon name="chevron-right" size={15} />
          </Pressable>
          <p class="note">Uses your current hashrate, live network difficulty and coin prices. Power is the miner's share of the PC's draw.</p>
        </Card>
      {:else}
        <div class="card shell" aria-hidden="true">
          <Skeleton w="38%" h="18px" delay={0} />
          <div class="shrows"><Skeleton lines={3} h="16px" delay={0} /></div>
          <Skeleton h="44px" r="10px" delay={0} />
        </div>
      {/if}

      {#if err && !rep}
        <EmptyState icon="warning" tone="bad" title="Couldn't Reach the Pools" body={err}>
          {#snippet action()}<Button variant="tinted" icon="refresh" onclick={() => load(true)}>Try Again</Button>{/snippet}
        </EmptyState>
      {:else if !rep}
        {#each [0, 1] as i (i)}
          <section class="coin" aria-hidden="true">
            <header class="ch"><Skeleton w="120px" h="22px" delay={0} /></header>
            <div class="card shell">
              <Skeleton w="44%" h="30px" delay={0} />
              <Skeleton h="8px" r="4px" delay={0} />
              <div class="shgrid">
                {#each [0, 1, 2, 3] as j (j)}<Skeleton lines={2} h="14px" delay={0} />{/each}
              </div>
            </div>
          </section>
        {/each}
      {:else}
        {#each coins as c (c.id)}
          {@const po = payoutOf(c)}
          {@const ps = prices?.coins[c.id]}
          {@const up = (ps?.change_pct ?? 0) >= 0}
          <section class="coin" style="--cc:{coinColor(c.id)}">
            <header class="ch">
              <span class="dot"></span>
              <h2>{c.name}</h2>
              <span class="sym">{c.symbol}</span>
              {#if c.price_usd != null}
                <span class="pricebox">
                  {#if ps && ps.points.length > 2}
                    <span class="spark"><Sparkline data={ps.points.map((p) => p[1])} color={up ? 'var(--good)' : 'var(--bad)'} height={22} fill={false} dot={false} strokeWidth={1.5} label="{c.name} price, last 24 hours" /></span>
                  {/if}
                  <span class="price num">{money(c.price_usd)}</span>
                  {#if ps?.change_pct != null}
                    <span class="chg num" class:down={!up} aria-label="{up ? 'Up' : 'Down'} {Math.abs(ps.change_pct).toFixed(1)}% in 24 hours">
                      <Icon name={up ? 'trending-up' : 'trending-down'} size={12} />{Math.abs(ps.change_pct).toFixed(1)}%
                    </span>
                  {/if}
                </span>
              {/if}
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
              {@const ex = explorerOf(c)}
              <div class="card acct">
                <div class="bal">
                  <span class="k">Balance</span>
                  <span class="bv num">{coinAmt(a.balance)}<small>{c.symbol}</small></span>
                  <span class="bu num">{money(c.balance_usd)}</span>
                  {#if c.immature}
                    <span class="bfn">includes {coinAmt(c.immature)} {c.symbol} immature (awaiting confirmations)</span>
                  {:else if E && unpaidParts.length > 1 && a.balance > 0}
                    <span class="bfn">Part of {money(E.unpaid_usd)} unpaid across {unpaidParts.length} coins</span>
                  {/if}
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
                  <div>
                    <span class="k">Good Shares</span><b>{a.shares_good != null ? num(a.shares_good) : '–'}</b><span class="dim">{a.last_share ? `last ${ago(a.last_share * 1000)}` : '–'}</span>
                  </div>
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
                <ListGroup
                  header="Payouts"
                  footer={`${a.payments.length} payout${a.payments.length > 1 ? 's' : ''} · ${ex ? `tap to open in ${ex.name}, ` : ''}touch and hold for more`}
                >
                  {#each list as p (p.tx)}
                    <ContextMenu items={payMenu(c, p)} title="{coinAmt(p.amount)} {c.symbol} · {dayDate(p.ts * 1000)}">
                      <ListRow
                        title={`${coinAmt(p.amount)} ${c.symbol}`}
                        subtitle={`${dayDate(p.ts * 1000)} · ${p.tx.slice(0, 8)}…${p.tx.slice(-6)}`}
                        value={c.price_usd ? money(p.amount * c.price_usd) : undefined}
                        icon="arrow-down"
                        iconTint="good"
                        chevron={false}
                        haptic="light"
                        onclick={() => openTx(c, p)}
                      >
                        {#snippet accessory()}<span class="ext"><Icon name={ex ? 'external' : 'copy'} size={15} /></span>{/snippet}
                      </ListRow>
                    </ContextMenu>
                  {/each}
                  {#if a.payments.length > 5}
                    <ListRow title={showAll[c.id] ? 'Show Fewer' : `Show All ${a.payments.length}`} chevron={false} onclick={() => (showAll = { ...showAll, [c.id]: !showAll[c.id] })} />
                  {/if}
                </ListGroup>
              {/if}

              {#if c.network}
                {@const nw = c.network}
                <ListGroup header="Network" footer={c.fetched_ms ? `${c.pool} · updated ${ago(c.fetched_ms)}` : c.pool}>
                  <ListRow title="Network Hashrate" value={autoHash(nw.hashps)} icon="network" iconTint="cool" chevron={false} />
                  <ListRow title="Block Reward" value={`${num(nw.reward, 2)} ${c.symbol} / ${Math.round(nw.block_seconds / 60)} min`} icon="coin" iconTint="warn" chevron={false} />
                  <ListRow title="Pool Fee" value={`${num(nw.pool_fee * 100, nw.pool_fee * 100 < 1 ? 1 : 0)}%`} icon="dollar" iconTint="neutral" chevron={false} />
                </ListGroup>
              {/if}
            {/if}
          </section>
        {/each}
      {/if}

      <AllTime st={st.value} {rep} />

      <ListGroup header="Payout Alerts" footer="Get told the moment a pool pays out — amount and value included.">
        <ListRow title="On This PC" subtitle="Windows notification" icon="desktop" iconTint="cool" chevron={false}>
          {#snippet accessory()}
            {#if pcAlerts == null}<Skeleton w="51px" h="31px" r="16px" delay={0} />{:else}<Switch checked={pcAlerts} label="Payout alerts on this PC" onchange={(v) => minerCfg.save((cfg) => (cfg.notify_desktop = v))} />{/if}
          {/snippet}
        </ListRow>
        <ListRow title="On This Phone" subtitle={n.enabled ? 'Push notification' : 'Turns on push notifications'} icon="bell-ring" iconTint="good" chevron={false}>
          {#snippet accessory()}<Switch checked={phoneAlerts} disabled={phoneBusy} label="Payout alerts on this phone" onchange={setPhone} />{/snippet}
        </ListRow>
      </ListGroup>

      {#if rep}
        <p class="foot">
          {unpaidParts.length ? `${unpaidText} unpaid · ` : ''}Prices updated {ago(rep.price_updated_ms)}{rep.market_error ? ` · ${rep.market_error}` : ''}. Pull down to refresh pool data.
        </p>
      {/if}
    </div>
  {/if}
</Page>

{#if E}
  <ElectricitySheet bind:open={elecOpen} kwh={E.electricity_usd_per_kwh} gross={E.daily_usd_estimate} power={E.electricity_daily_usd} />
{/if}

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-bottom: var(--sp-6);
  }
  /* lib/ui Skeleton is ~invisible on the light grouped background (0.92 on 0.965): darken locally */
  :global([data-theme='light']) .stack {
    --skeleton: oklch(0.885 0.006 var(--hue));
    --skeleton-hi: oklch(0.93 0.004 var(--hue));
  }
  .hero {
    padding: var(--sp-2) 2px var(--sp-1);
  }
  .k {
    display: flex;
    align-items: center;
    gap: 3px;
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
    display: flex;
    align-items: center;
  }
  .row3 {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .row3 :global(.tile) {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 3px;
    min-height: 44px;
    min-width: 0;
    text-align: left;
  }
  .row3 :global(.unpaid .k) {
    color: var(--accent);
  }
  .row3 b {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .explain {
    margin-top: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
    animation: drop 220ms var(--ease-out);
  }
  @keyframes drop {
    from {
      opacity: 0;
      transform: translateY(-6px);
    }
  }
  :global([data-motion='reduce']) .explain {
    animation: none;
  }
  .erow {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 32px;
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .en {
    flex: 1;
    font-weight: var(--w-semibold);
  }
  .ea {
    color: var(--label-2);
  }
  .eu {
    min-width: 64px;
    text-align: right;
    font-weight: var(--w-semibold);
  }
  .imm {
    margin: 0 0 4px 18px;
    font-size: var(--fs-footnote);
    color: var(--warn);
  }
  .ex {
    margin: var(--sp-2) 0 0;
    padding-top: var(--sp-2);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .ex b {
    color: var(--label);
    font-weight: var(--w-semibold);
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
  :global(.elec) {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 44px;
    margin: var(--sp-3) calc(-1 * var(--sp-2)) 0;
    padding: 0 var(--sp-2);
    border-top: 0.5px solid var(--separator);
    border-radius: 0 0 8px 8px;
    color: var(--warn);
    width: calc(100% + 2 * var(--sp-2));
  }
  .el {
    flex: 1;
    font-size: var(--fs-subhead);
    color: var(--label);
    text-align: left;
  }
  .ev {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  :global(.elec) > :global(svg:last-child) {
    color: var(--label-4);
  }
  .note {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
  .coin {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    margin-top: var(--sp-3);
  }
  .ch {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 0 2px;
    min-height: 28px;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--cc);
    flex: none;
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
  .pricebox {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .spark {
    width: 48px;
    display: block;
  }
  .price {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .chg {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 20px;
    padding: 0 6px;
    border-radius: var(--r-pill);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--good);
    background: color-mix(in oklch, var(--good) 16%, transparent);
  }
  .chg.down {
    color: var(--bad);
    background: color-mix(in oklch, var(--bad) 16%, transparent);
  }
  .card {
    background: var(--surface);
    border-radius: var(--r-card);
    padding: var(--card-pad);
  }
  .shell {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .shrows {
    padding: var(--sp-1) 0;
  }
  .shgrid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-3);
    margin-top: var(--sp-2);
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
  .bfn {
    font-size: var(--fs-footnote);
    color: var(--label-3);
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
  .ext {
    display: grid;
    place-items: center;
    color: var(--label-4);
    margin-left: var(--sp-2);
  }
  .foot {
    margin: var(--sp-2) 2px 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
  }
</style>
