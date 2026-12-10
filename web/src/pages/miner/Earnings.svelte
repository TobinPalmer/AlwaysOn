<!--
  Miner earnings: today's take and run-rate after electricity, a per-day bar chart (7D / 30D),
  projections with an inline electricity editor (time-of-use aware), a monthly goal, per-coin pool
  accounts (balance → payout progress, payouts with explorer links, workers, network), an All Time
  section, payout alerts, and CSV exports (tax export values payouts at the price when received).
  When the price feed is down the page says so and shows the last known prices with their time.
-->
<script lang="ts">
  import { untrack } from 'svelte';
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
  import Segmented from '$lib/ui/Segmented.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import AIButton from '$lib/ui/AIButton.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { ago, dayDate, money, num, timeOfDay } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import type { MinerEarningsCoin, MinerEarningsReport, MinerHistory, MinerPayment, MinerStatus } from '$lib/types/miner';
  import type { PageProps } from '$lib/router/routes';
  import { autoHash, coinAmt, coinColor, joinMeta } from './shared';
  import { minerCfg } from './configStore.svelte.js';
  import { enablePush, syncPush } from '../core/settings/push';
  import {
    dailyBars,
    lifetimeUsd,
    dailyCsv,
    explorerOf,
    fileStamp,
    payoutsCsv,
    readKnown,
    receiptUsd,
    shareFile,
    sumText,
    touAverage,
    writeKnown,
    type EarningsCoinExt,
    type KnownPrices,
    type MinerPrices,
    type PaymentExt,
  } from './earnings/data';
  import DailyChart from './earnings/DailyChart.svelte';
  import ElectricityRow from './earnings/ElectricityRow.svelte';
  import GoalCard from './earnings/GoalCard.svelte';
  import { earningsGoal } from './earnings/goal.svelte.js';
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
      remember(rep.coins.map((c) => [c.id, c.price_usd]), rep.price_updated_ms ?? Date.now());
    } catch (e) {
      err = (e as Error).message;
      if (refresh) toast.error(e);
    }
  }

  // ------------------------------------------------------------------ price history (backend gap)
  let prices = $state<MinerPrices | null>(null);
  let pricesErr = $state<string | null>(null);
  async function loadPrices() {
    try {
      prices = await api.get<MinerPrices>('/miner/prices', { query: { range: '24h' } });
      pricesErr = null;
      remember(Object.entries(prices.coins).map(([id, c]) => [id, c.price_usd]), prices.updated_ms ?? Date.now());
    } catch (e) {
      prices = null; // older agent (404) or feed down: header shows the plain price + its time
      pricesErr = (e as Error).message;
    }
  }

  // last price seen per coin, kept on this phone so a feed outage shows "last known · time", not $0
  let known = $state<KnownPrices>(readKnown());
  function remember(list: [string, number | null | undefined][], ms: number) {
    let changed = false;
    const next = { ...known };
    for (const [id, usd] of list) {
      if (usd == null || !(usd > 0) || (next[id] && next[id].ms > ms)) continue;
      next[id] = { usd, ms };
      changed = true;
    }
    if (changed) {
      known = next;
      writeKnown(next);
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

  // live prices (pool report over status); a coin without one falls back to its last known price
  const livePrice = $derived<Record<string, number>>({
    ...Object.fromEntries(Object.entries(E?.price_usd ?? {}).filter((e): e is [string, number] => e[1] != null)),
    ...Object.fromEntries((rep?.coins ?? []).filter((c) => c.price_usd != null).map((c) => [c.id, c.price_usd as number])),
  });
  const priceMap = $derived<Record<string, number | null | undefined>>({
    ...Object.fromEntries(Object.entries(known).map(([id, k]) => [id, k.usd])),
    ...livePrice,
  });
  // the feed is down when the report says so or a mined coin came back without a price
  const priceDown = $derived(!!rep && (!!rep.market_error || rep.coins.some((c) => c.wallet_configured && c.price_usd == null)));
  const lastKnownMs = $derived.by(() => {
    const ids = (rep?.coins ?? []).filter((c) => c.wallet_configured).map((c) => c.id);
    const ms = ids.map((id) => known[id]?.ms).filter((v): v is number => v != null);
    return ms.length ? Math.min(...ms) : null;
  });
  const whenText = (ms: number) => (Date.now() - ms < 20 * 3600e3 ? `${timeOfDay(ms)}, ${ago(ms)}` : `${dayDate(ms)}, ${timeOfDay(ms)}`);

  // ------------------------------------------------------------------ electricity (time of use)
  // The agent prices power at the flat rate; with time-of-use windows set, scale its power cost to
  // the 24-hour average price (backend gap: agent should apply `tou_rates` itself).
  const stdKwh = $derived(minerCfg.cfg?.electricity_usd_per_kwh ?? E?.electricity_usd_per_kwh ?? 0.16);
  const kwh = $derived(touAverage(minerCfg.cfg?.tou_rates ?? [], stdKwh));
  const powerDay = $derived.by(() => {
    if (!E) return null;
    if ((E as typeof E & { tou_applied?: boolean }).tou_applied || !(E.electricity_usd_per_kwh > 0)) return E.electricity_daily_usd;
    return (E.electricity_daily_usd * kwh) / E.electricity_usd_per_kwh;
  });
  const netDay = $derived(E && powerDay != null ? E.daily_usd_estimate - powerDay : null);
  const barsFor = (r: Range) => {
    const h = hist[r];
    return h ? dailyBars(h, r === '7d' ? 7 : 30, priceMap, kwh, E?.today_usd) : null;
  };
  const bars = $derived(barsFor(range));
  // one lifetime figure for the tile and All Time › Total Earned (end of the cumulative curve)
  const lifetime = $derived(lifetimeUsd(rep?.coins, E?.lifetime_usd));

  // configured coins first, then by total value
  const coins = $derived(
    [...((rep?.coins ?? []) as EarningsCoinExt[])].sort(
      (a, b) => Number(b.wallet_configured) - Number(a.wallet_configured) || (b.total_usd ?? 0) - (a.total_usd ?? 0),
    ),
  );
  // one coin's pool account at a time (Segmented); coins without a wallet fold into one "Not Mining" row
  const dataCoins = $derived(coins.filter((c) => c.wallet_configured));
  const idleCoins = $derived(coins.filter((c) => !c.wallet_configured));
  let coinSel = $state<string | null>(untrack(() => params.coin) ?? null);
  const selId = $derived(dataCoins.find((c) => c.id === coinSel)?.id ?? dataCoins[0]?.id ?? null);
  const shownCoins = $derived(dataCoins.filter((c) => c.id === selId));
  let idleOpen = $state(false);
  const proj = $derived(
    E && powerDay != null && netDay != null
      ? [
          { k: 'Day', gross: E.daily_usd_estimate, power: powerDay, net: netDay },
          { k: 'Week', gross: E.daily_usd_estimate * 7, power: powerDay * 7, net: netDay * 7 },
          { k: 'Month', gross: E.daily_usd_estimate * 30, power: powerDay * 30, net: netDay * 30 },
        ]
      : [],
  );

  // monthly goal needs this month's days
  $effect(() => {
    if (earningsGoal.usd && !hist['30d']) void loadHist('30d');
  });
  const bars30 = $derived(barsFor('30d'));
  // deep link #/miner/earnings?goal=60 (assistant / Shortcuts: "set my mining goal to $60")
  $effect(() => {
    const g = Number(params.goal);
    if (params.goal && g > 0 && g <= 100000) untrack(() => earningsGoal.set(Math.round(g * 100) / 100));
  });
  // goal planning: gross/day, the miner's draw (kW) and the rates, so the projection follows the schedule
  const econ = $derived(
    E && powerDay != null && kwh > 0 && E.daily_usd_estimate > 0
      ? { grossDay: E.daily_usd_estimate, kw: powerDay / kwh / 24, standard: stdKwh, tou: minerCfg.cfg?.tou_rates ?? [] }
      : null,
  );

  // ------------------------------------------------------------------ unpaid breakdown
  let unpaidOpen = $state(false);
  // names/symbols come from the agent (pool report, else the status coin list) so new coins render
  function coinMeta(id: string): { name: string; symbol: string } {
    const c = rep?.coins.find((x) => x.id === id) ?? st.value?.coins.find((x) => x.id === id);
    return { name: c?.name ?? id.toUpperCase(), symbol: c?.symbol ?? id.toUpperCase() };
  }
  const unpaidParts = $derived(
    Object.entries(E?.by_coin ?? {})
      .map(([id, b]) => ({
        id,
        ...coinMeta(id),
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
    exporting = true;
    try {
      // the agent records each payout's price when it first sees it (backend gap: `price_usd` on payments);
      // older payouts fall back to the long price history (GET /miner/prices?range=all), else today's price
      const needHistory = rep.coins.some((c) => c.account?.payments.some((p) => receiptUsd(p as PaymentExt) == null));
      const history = needHistory
        ? await api
            .get<MinerPrices>('/miner/prices', { query: { range: 'all' } })
            .then((p) => p.coins)
            .catch(() => null)
        : null;
      const { csv, count, estimated } = payoutsCsv(rep.coins as EarningsCoinExt[], history);
      if (!count) {
        toast.show('No payouts to export yet', { icon: 'info' });
        return;
      }
      const r = await shareFile(csv, `alwayson-payouts-${fileStamp()}.csv`);
      if (r !== 'cancelled') {
        haptic('success');
        const what = `${r === 'shared' ? 'Shared' : 'Saved'} ${count} payout${count === 1 ? '' : 's'}`;
        if (estimated) toast.warning(`${what} — ${estimated === count ? 'all' : estimated} valued at today's price (no price history), marked as estimates`);
        else toast.success(`${what} with USD value at receipt`);
      }
    } finally {
      exporting = false;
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
      const b = dailyBars(h, 30, priceMap, kwh, E?.today_usd);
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
  function showElectricity() {
    elecOpen = true;
    void minerCfg.load();
    requestAnimationFrame(() =>
      document.getElementById('electricity')?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' }),
    );
  }
  function showGoal() {
    haptic('light');
    document.getElementById('goal')?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' });
  }
  const reduceMotion = () =>
    document.documentElement.dataset.motion === 'reduce' || (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const menuItems = $derived<MenuItem[]>([
    { label: 'Export for Taxes (CSV)', icon: 'download', disabled: !rep || exporting, run: exportPayouts },
    { label: 'Export Daily Earnings (CSV)', icon: 'chart', disabled: exporting, run: exportDaily },
    { label: 'Electricity Price', icon: 'bolt', disabled: !E, run: showElectricity },
    { label: earningsGoal.usd ? 'Monthly Goal' : 'Set Monthly Goal', icon: 'star', run: showGoal },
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
          electricity_per_day: powerDay,
          net_per_day: netDay,
          usd_per_kwh: kwh,
          time_of_use: (minerCfg.cfg?.tou_rates?.length ?? 0) > 0,
          monthly_goal_usd: earningsGoal.usd,
          prices_unavailable: priceDown,
          unpaid_usd: E.unpaid_usd,
          last_7_days_net: bars?.reduce((s, b) => s + b.net, 0),
          coins: coins.filter((c) => c.wallet_configured).map((c) => ({ coin: c.symbol, balance: c.account?.balance, min_payout: c.network?.min_payout, price: c.price_usd })),
        }
      : null,
  );
  const unsupported = $derived(caps.known && !caps.has('miner'));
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
          {#if !E}<Skeleton w="150px" h="42px" r="10px" delay={0} />{:else if E.today_usd == null}<span class="na" aria-label="Earned today unavailable">–</span>{:else}<NumberRoll value={E.today_usd} format={(v) => money(v)} label="Earned today" />{/if}
        </div>
        <div class="row3">
          {#if E}
            <Pressable class="tile unpaid" feedback="scale" haptic="light" pressed={unpaidOpen} label="Unpaid {money(E.unpaid_usd)}, show breakdown" onclick={() => (unpaidOpen = !unpaidOpen)}>
              <span class="k">Unpaid <span class="i"><Icon name="info" size={13} /></span></span>
              <b class="num">{money(E.unpaid_usd)}</b>
            </Pressable>
            <div class="tile" title="Projected net per day at the current hashrate, after electricity">
              <span class="k">Now</span>
              <b class="num" class:neg={(netDay ?? 0) < 0} class:pos={(netDay ?? 0) > 0}>{money(netDay)}<small>/day</small></b>
              <span class="cap">projected, net</span>
            </div>
            <div class="tile" title="Pool payouts plus the unpaid balance, valued at today's prices">
              <span class="k">Lifetime</span>
              <b class="num">{money(lifetime)}</b>
              <span class="cap">at today’s prices</span>
            </div>
          {:else}
            {#each ['Unpaid', 'Now', 'Lifetime'] as k (k)}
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

      {#if priceDown}
        <div class="pdown surface" role="status">
          <span class="pdi"><Icon name="warning" size={18} /></span>
          <div class="pdt">
            <b>Prices unavailable</b>
            <span>
              {#if lastKnownMs}Using last known prices, from {whenText(lastKnownMs)}.{:else}Coin values in USD return when the feed is back.{/if}
            </span>
          </div>
          <Button size="sm" variant="tinted" label="Retry prices" onclick={() => Promise.all([load(true), loadPrices()])}>Retry</Button>
        </div>
      {/if}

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
          <p class="note">Uses your current hashrate, live network difficulty and coin prices. Power is the miner's share of the PC's draw.</p>
        </Card>
        <ElectricityRow bind:open={elecOpen} std={stdKwh} power={powerDay} />
      {:else}
        <div class="card shell" aria-hidden="true">
          <Skeleton w="38%" h="18px" delay={0} />
          <div class="shrows"><Skeleton lines={3} h="16px" delay={0} /></div>
          <Skeleton h="44px" r="10px" delay={0} />
        </div>
      {/if}

      <div id="goal" class="anchor"><GoalCard bars={bars30} {netDay} {econ} /></div>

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
        {#if dataCoins.length > 1}
          <div class="coinseg">
            <Segmented
              label="Coin"
              value={selId ?? ''}
              options={dataCoins.map((c) => ({ value: c.id, label: c.name }))}
              onchange={(v) => (coinSel = v)}
            />
          </div>
        {/if}
        {#each shownCoins as c (c.id)}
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
                  <span class="pcol">
                    <span class="price num">{money(c.price_usd)}</span>
                    {#if !ps && pricesErr && rep?.price_updated_ms}<span class="pt">as of {timeOfDay(rep.price_updated_ms)}</span>{/if}
                  </span>
                  {#if ps?.change_pct != null}
                    <span class="chg num" class:down={!up} aria-label="{up ? 'Up' : 'Down'} {Math.abs(ps.change_pct).toFixed(1)}% in 24 hours">
                      <Icon name={up ? 'trending-up' : 'trending-down'} size={12} />{Math.abs(ps.change_pct).toFixed(1)}%
                    </span>
                  {/if}
                </span>
              {:else if c.wallet_configured}
                {@const k = known[c.id]}
                <span class="pricebox">
                  <span class="pcol">
                    <span class="price na num">{k ? money(k.usd) : 'No price'}</span>
                    <span class="pt">{k ? `last known ${ago(k.ms)}` : 'Price unavailable'}</span>
                  </span>
                </span>
              {/if}
            </header>

            {#if c.error || !c.account}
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
                  <span class="bu num">{c.balance_usd != null ? money(c.balance_usd) : priceMap[c.id] != null ? `≈ ${money(a.balance * (priceMap[c.id] as number))} at last known price` : 'USD value unavailable'}</span>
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
                  <div><span class="k">Paid</span><b>{coinAmt(a.paid)}</b><span class="dim">{c.paid_usd != null ? money(c.paid_usd) : priceMap[c.id] != null ? `≈ ${money(a.paid * (priceMap[c.id] as number))}` : '–'}</span></div>
                  <div><span class="k">All Time</span><b>{coinAmt(a.total)}</b><span class="dim">{c.total_usd != null ? `${money(c.total_usd)} today` : priceMap[c.id] != null ? `≈ ${money(a.total * (priceMap[c.id] as number))} today` : '–'}</span></div>
                  {#if a.hashrate != null || localHash(c.id) != null}
                    <div><span class="k">Pool Sees</span><b>{autoHash(a.hashrate)}</b><span class="dim">{localHash(c.id) != null ? `local ${autoHash(localHash(c.id))}` : 'not mining here now'}</span></div>
                  {:else}
                    <div><span class="k">Hashrate</span><b class="idle">Not mining</b><span class="dim">{a.last_share ? `last share ${ago(a.last_share * 1000)}` : 'no shares yet'}</span></div>
                  {/if}
                  <div>
                    <span class="k">Good Shares</span><b>{a.shares_good != null ? num(a.shares_good) : '–'}</b>
                    {#if a.hashrate != null || localHash(c.id) != null}<span class="dim">{a.last_share ? `last ${ago(a.last_share * 1000)}` : 'none yet'}</span>{:else}<span class="dim">all time</span>{/if}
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
                {@const pays = a.payments as PaymentExt[]}
                {@const list = showAll[c.id] ? pays : pays.slice(0, 5)}
                {@const recorded = pays.some((p) => receiptUsd(p) != null)}
                <ListGroup
                  class="pays"
                  header="Payouts"
                  footer={joinMeta(`${pays.length} payout${pays.length > 1 ? 's' : ''}`, recorded ? 'USD value when received' : c.price_usd ? 'USD at today\'s price' : null)}
                >
                  {#each list as p (p.tx)}
                    {@const atReceipt = receiptUsd(p)}
                    <ContextMenu items={payMenu(c, p)} title={joinMeta(`${coinAmt(p.amount)} ${c.symbol}`, dayDate(p.ts * 1000))}>
                      <ListRow
                        title={`${coinAmt(p.amount)} ${c.symbol}`}
                        subtitle={joinMeta(dayDate(p.ts * 1000), `${p.tx.slice(0, 6)}…${p.tx.slice(-4)}`)}
                        value={atReceipt != null ? money(atReceipt) : c.price_usd ? `${money(p.amount * c.price_usd)} now` : undefined}
                        icon="arrow-down"
                        iconTint="good"
                        chevron={false}
                        haptic="light"
                        onclick={() => openTx(c, p)}
                      >
                        {#snippet accessory()}<span class="ext" aria-hidden="true"><Icon name={ex ? 'external' : 'copy'} size={16} stroke={2} /></span>{/snippet}
                      </ListRow>
                    </ContextMenu>
                  {/each}
                  {#if a.payments.length > 5}
                    <ListRow title={showAll[c.id] ? 'Show Fewer' : `Show All ${a.payments.length}`} chevron={false} haptic="select" onclick={() => (showAll = { ...showAll, [c.id]: !showAll[c.id] })}>
                      {#snippet accessory()}<span class="disc acc" class:open={showAll[c.id]} aria-hidden="true"><Icon name="chevron-down" size={16} stroke={2.4} /></span>{/snippet}
                    </ListRow>
                  {/if}
                </ListGroup>
              {/if}

              {#if c.network}
                {@const nw = c.network}
                {#snippet netFoot()}
                  {joinMeta(c.pool, c.fetched_ms ? `updated ${ago(c.fetched_ms)}` : null)}
                  {#if idleCoins.length}<br />{@render idleToggle()}{/if}
                {/snippet}
                <ListGroup header="Network" footer={netFoot}>
                  <ListRow title="Network Hashrate" value={autoHash(nw.hashps)} icon="network" iconTint="cool" chevron={false} />
                  <ListRow title="Block Reward" value={`${num(nw.reward, 2)} ${c.symbol} / ${Math.round(nw.block_seconds / 60)} min`} icon="coin" iconTint="warn" chevron={false} />
                  <ListRow title="Pool Fee" value={`${num(nw.pool_fee * 100, nw.pool_fee * 100 < 1 ? 1 : 0)}%`} icon="dollar" iconTint="neutral" chevron={false} />
                </ListGroup>
              {/if}
            {/if}
            {#if idleCoins.length && (!c.network || c.error || !c.account)}<p class="idlefoot t-footnote">{@render idleToggle()}</p>{/if}
            {#if idleOpen}{@render idleList()}{/if}
          </section>
        {/each}
        {#if idleCoins.length && !shownCoins.length}
          <p class="idlefoot t-footnote">{@render idleToggle()}</p>
          {#if idleOpen}{@render idleList()}{/if}
        {/if}
        {#snippet idleToggle()}
          <button class="gf-link idlebtn" aria-expanded={idleOpen} onclick={() => { haptic('select'); idleOpen = !idleOpen; }}>
            Not mining ({idleCoins.length}) · {idleCoins.map((c) => c.name).join(', ')}
            <span class="disc" class:open={idleOpen} aria-hidden="true"><Icon name="chevron-down" size={13} stroke={2.6} /></span>
          </button>
        {/snippet}
        {#snippet idleList()}
          <ListGroup footer="Add a wallet address to start mining a coin and tracking its pool account here.">
              {#each idleCoins as c (c.id)}
                <ListRow
                  title={c.name}
                  subtitle={joinMeta(c.symbol, c.pool, c.price_usd != null ? money(c.price_usd) : null)}
                  icon="coin"
                  iconColor={coinColor(c.id)}
                  chevron={false}
                >
                  {#snippet accessory()}<Button size="sm" variant="tinted" onclick={() => nav.push('miner/config', { section: 'coins', coin: c.id })}>Add Wallet</Button>{/snippet}
                </ListRow>
              {/each}
          </ListGroup>
        {/snippet}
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
          {joinMeta(
            unpaidParts.length ? `${unpaidText} unpaid` : null,
            rep.price_updated_ms ? `Prices updated ${ago(rep.price_updated_ms)}` : lastKnownMs ? `Last known prices from ${ago(lastKnownMs)}` : 'Prices unavailable',
            rep.market_error,
          )}.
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
    color: var(--label-3);
  }
  .row3 :global(.unpaid .i) {
    display: inline-flex;
    color: var(--accent);
  }
  .na {
    color: var(--label-3);
  }
  .row3 b {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .row3 b small {
    font-size: var(--fs-footnote);
    font-weight: var(--w-regular);
    color: var(--label-3);
    margin-left: 1px;
  }
  .cap {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    line-height: 1.2;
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
  .note {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
  .anchor {
    scroll-margin: 80px;
  }
  .anchor > :global(.group) {
    margin-bottom: 0;
  }
  .pdown {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
  }
  .pdi {
    display: grid;
    place-items: center;
    color: var(--warn);
    flex: none;
  }
  .pdt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .pdt b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .pdt span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }
  .pcol {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    line-height: 1.15;
  }
  .pt {
    font-size: var(--fs-caption2, 11px);
    color: var(--label-3);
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
    padding: 0 var(--sp-4);
    min-height: 28px;
  }
  .coinseg {
    margin-top: var(--sp-3);
  }
  .coinseg + .coin {
    animation: coinIn 260ms var(--ease-out) both;
  }
  @keyframes coinIn {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }
  .idle {
    color: var(--label-2);
  }
  .disc {
    display: grid;
    place-items: center;
    color: var(--label-3);
    transition: transform 220ms var(--ease-out);
  }
  .disc.open {
    transform: rotate(180deg);
  }
  .disc.acc {
    color: var(--accent);
  }
  /* in-place disclosure ("Show All 24"): accent title, like an iOS text button */
  :global(.pays > .rows > .lrow .title) {
    color: var(--accent);
  }
  .idlefoot {
    margin: calc(-1 * var(--gap) + 2px) 0 0;
    padding: 0 var(--sp-4);
    color: var(--label-3);
  }
  .idlebtn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 44px;
    margin: -12px 0 -14px;
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    color: var(--accent);
    cursor: pointer;
    text-align: left;
  }
  .idlebtn .disc {
    color: inherit;
  }
  @media (prefers-reduced-motion: reduce) {
    .disc,
    .coinseg + .coin {
      transition: none;
      animation: none;
    }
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
    color: var(--label-3);
    margin-left: var(--sp-2);
  }
  .foot {
    margin: var(--sp-2) 2px 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
  }
</style>
