<!--
  Miner tab: the state machine (orb + controls), live/historical hashrate with detected drops,
  shares/pool/power/session, earnings, thermal guard, coins, rules, AI and lifetime stats.
-->
<script module lang="ts">
  // Live samples survive navigation so the Live chart keeps its tail.
  const lv: number[] = [];
  const lt: number[] = [];
  let lastSample = 0;
  // 24 h history cache for the drop counter / banner
  let h24: { at: number; data: import('$lib/types/miner').MinerHistory } | null = null;
</script>

<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import AIButton from '$lib/ui/AIButton.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { runAction } from '$lib/core/actions';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { overlays } from '$lib/core/overlays.svelte';
  import { caps } from '$lib/core/session.svelte';
  import { duration, money, num, timeOfDay } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { MinerConfig, MinerConfigSaved, MinerHistory, MinerHistoryRange, MinerLogLine, MinerStatus } from '$lib/types/miner';
  import StateOrb from './miner/StateOrb.svelte';
  import Stepper from './miner/Stepper.svelte';
  import HashChart from './miner/HashChart.svelte';
  import ThermalBar from './miner/ThermalBar.svelte';
  import CoinSheet from './miner/CoinSheet.svelte';
  import { prefs, legacyResult, type ChartRange } from './miner/prefs.svelte';
  import { classify, KIND_COLOR } from './miner/log';
  import {
    STATE_LABEL,
    stateTone,
    unitScale,
    primaryCoin,
    startStep,
    totalHash,
    detectAnomalies,
    ANOMALY_LABEL,
    ANOMALY_TONE,
    coinColor,
    coinAmt,
    digest,
    hmText,
    daysText,
    type Band,
  } from './miner/shared';

  let { params }: PageProps = $props();

  const t = topic<MinerStatus>('miner');
  const m = $derived(t.value);
  /** GPU memory-junction temp: not reported by the agent yet (see backend gaps); shown when present */
  const memTemp = $derived((m?.gpu as { mem_temp_c?: number | null } | undefined)?.mem_temp_c ?? null);
  const coin = $derived(primaryCoin(m));
  const unit = $derived(coin?.display_unit ?? 'MH/s');
  const total = $derived(m ? m.coins.filter((c) => c.device === coin?.device).reduce((s, c) => s + (c.hashrate ?? 0), 0) : 0);
  const unsupported = $derived(caps.known && !caps.has('miner'));

  // ----- live samples
  let liveV = $state<number[]>([...lv]);
  let liveT = $state<number[]>([...lt]);
  $effect(() => {
    if (!m || m.updated_ms === lastSample) return;
    lastSample = m.updated_ms;
    lv.push(m.state === 'mining' ? total : 0);
    lt.push(m.updated_ms);
    if (lv.length > 120) {
      lv.shift();
      lt.shift();
    }
    liveV = [...lv];
    liveT = [...lt];
  });

  // ----- config (limits, rules, auto-start)
  let cfg = $state<MinerConfig | null>(null);
  async function loadCfg() {
    try {
      cfg = await api.get<MinerConfig>('/miner/config');
    } catch {
      /* optional; rows fall back to status */
    }
  }
  async function saveCfg(mut: (c: MinerConfig) => void) {
    if (!cfg) return;
    const prev = $state.snapshot(cfg) as MinerConfig;
    const next = structuredClone(prev);
    mut(next);
    cfg = next;
    try {
      const r = await api.put<MinerConfigSaved>('/miner/config', next);
      cfg = r.config;
      if (r.restarted?.length) toast.show(`Restarted ${r.restarted.map((id) => id.toUpperCase()).join(', ')} with new settings`, { icon: 'restart' });
    } catch (e) {
      cfg = prev;
      haptic('error');
      toast.error(e);
    }
  }

  // ----- history
  let hist = $state<MinerHistory | null>(null);
  let histErr = $state<string | null>(null);
  let histLoading = $state(false);
  let reqId = 0;
  async function loadHist(r: ChartRange) {
    if (r === 'live') return;
    const id = ++reqId;
    histLoading = true;
    histErr = null;
    try {
      const h = await api.get<MinerHistory>('/miner/history', { query: { range: r } });
      if (id !== reqId) return;
      hist = h;
      if (r === '24h') h24 = { at: Date.now(), data: h };
    } catch (e) {
      if (id === reqId) histErr = (e as Error).message;
    } finally {
      if (id === reqId) histLoading = false;
    }
  }
  let day = $state<MinerHistory | null>(h24?.data ?? null);
  async function loadDay(force = false) {
    if (!force && h24 && Date.now() - h24.at < 120e3) {
      day = h24.data;
      return;
    }
    try {
      const d = await api.get<MinerHistory>('/miner/history', { query: { range: '24h' } });
      h24 = { at: Date.now(), data: d };
      day = d;
    } catch {
      /* banner/counter just stay hidden */
    }
  }

  $effect(() => {
    const r = prefs.range;
    loadHist(r);
    if (r === 'live') return;
    // short ranges keep up with the live tail
    const every = r === '1h' ? 30e3 : r === '24h' ? 120e3 : 0;
    if (!every) return;
    const iv = setInterval(() => loadHist(r), every);
    return () => clearInterval(iv);
  });
  $effect(() => {
    loadCfg();
    loadDay();
  });

  const reduceC = $derived(m?.thermal_gpu.reduce_c ?? cfg?.thermal.gpu_reduce_c ?? 85);
  const chart = $derived.by(() => {
    if (prefs.range === 'live') return { values: liveV, times: liveT, anomalies: [] as ReturnType<typeof detectAnomalies>, stepS: 3 };
    if (!hist) return null;
    const pts = hist.points;
    return { values: pts.map((p) => totalHash(p)), times: pts.map((p) => p.ts), anomalies: detectAnomalies(pts, hist.step_s, reduceC), stepS: hist.step_s };
  });
  const bands = $derived<Band[]>(
    chart && chart.values.length > 1
      ? chart.anomalies.map((a) => ({ f0: a.i0 / (chart.values.length - 1), f1: (a.i1 + 1) / (chart.values.length - 1), tone: ANOMALY_TONE[a.kind] }))
      : [],
  );
  const stats = $derived.by(() => {
    if (!chart || chart.values.length < 2) return null;
    const on = chart.values.filter((v) => v > 0);
    if (!on.length) return { avg: 0, peak: 0, low: 0, up: 0 };
    return { avg: on.reduce((a, b) => a + b, 0) / on.length, peak: Math.max(...on), low: Math.min(...on), up: on.length / chart.values.length };
  });
  const scale = $derived(unitScale(unit));
  const fmtH = (v: number) => {
    const x = v / scale;
    return x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2);
  };

  const dayDrops = $derived(day ? detectAnomalies(day.points, day.step_s, reduceC) : []);
  const recentDrop = $derived.by(() => {
    // only relevant while hashing — in other states the hero already explains why it's down
    if (m?.state !== 'mining') return null;
    const last = dayDrops[dayDrops.length - 1];
    return last && Date.now() - last.end < 45 * 60e3 ? last : null;
  });

  // ----- controls
  let busy = $state<string | null>(null);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function control(verb: 'start' | 'stop' | 'pause' | 'resume') {
    if (busy && busy !== 'restart') return;
    if (busy !== 'restart') busy = verb;
    const optimisticState = ({ start: 'starting', stop: 'stopping', pause: 'paused', resume: 'starting' } as const)[verb];
    t.patch((v) => ({ ...v, state: optimisticState }));
    try {
      const r = await api.post<MinerStatus>(`/miner/${verb}`, {});
      if (r?.coins) t.patch(() => r);
      haptic(verb === 'start' || verb === 'resume' ? 'success' : 'medium');
    } catch (e) {
      haptic('error');
      toast.error(e);
      throw e;
    } finally {
      if (busy === verb) busy = null;
    }
  }

  async function restart() {
    if (busy) return;
    busy = 'restart';
    haptic('medium');
    try {
      await control('stop');
      for (let i = 0; i < 30 && t.value?.state !== 'stopped'; i++) await sleep(300);
      await control('start');
    } catch {
      /* toasted */
    } finally {
      busy = null;
    }
  }

  // ----- sheets
  let coinOpen = $state(false);
  let coinId = $state<string | undefined>(undefined);
  let chooseOpen = $state(false);
  // deep links: #/miner?sheet=coin&coin=prl, #/miner?sheet=coins
  // (the router drops params on tab roots, so fall back to the initial URL query once)
  const initialQuery = new URLSearchParams(location.hash.split('?')[1] ?? '');
  $effect(() => {
    const sheet = params.sheet ?? initialQuery.get('sheet');
    if (sheet === 'coin') {
      coinId = params.coin ?? initialQuery.get('coin') ?? undefined;
      coinOpen = true;
    } else if (sheet === 'coins') chooseOpen = true;
  });
  const sheetCoin = $derived(m?.coins.find((c) => c.id === (coinId ?? coin?.id)));
  function openCoin(id: string) {
    coinId = id;
    coinOpen = true;
  }

  let picked = $state<string[]>([]);
  let applying = $state(false);
  $effect(() => {
    if (chooseOpen && m) picked = m.coins.filter((c) => c.desired || (c.running && c.state !== 'stopping')).map((c) => c.id);
  });
  async function applyCoins() {
    applying = true;
    try {
      await runAction('miner.set_coins', { coins: picked }, { silent: true });
      haptic('success');
      toast.success(picked.length ? `Mining ${picked.map((id) => m?.coins.find((c) => c.id === id)?.name ?? id).join(' + ')}` : 'All coins stopped');
      chooseOpen = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      applying = false;
    }
  }

  // ----- log preview
  let tail = $state<MinerLogLine[]>([]);
  $effect(() => {
    api
      .get<{ lines: MinerLogLine[] }>('/miner/log', { query: { lines: 4 } })
      .then((r) => (tail = r.lines))
      .catch(() => {});
    const iv = setInterval(() => {
      api
        .get<{ lines: MinerLogLine[] }>('/miner/log', { query: { lines: 4 } })
        .then((r) => (tail = r.lines))
        .catch(() => {});
    }, 4000);
    return () => clearInterval(iv);
  });

  // ----- derived display bits
  const step = $derived(startStep(coin));
  const countdown = $derived(
    m?.state === 'cooling' ? (m.thermal.until_ms ?? m.thermal_gpu.until_ms) : m?.state === 'retrying' ? (coin?.next_retry_ms ?? null) : null,
  );
  const countTotal = $derived(m?.state === 'cooling' ? (cfg?.thermal.cooldown_seconds ?? 60) * 1000 : (cfg?.restart.base_seconds ?? 10) * 4000);
  const held = $derived(!!m && !m.rules.allowed && !!m.rules.hold_reason);
  const subline = $derived.by(() => {
    if (!m || !coin) return '';
    if (m.state === 'mining') return [coin.pool, coin.latency_ms != null ? `${coin.latency_ms} ms` : null, m.uptime_s != null ? `up ${duration(m.uptime_s)}` : null].filter(Boolean).join(' · ');
    if (m.state === 'stopped') return held ? m.rules.hold_reason! : coin.wallet_configured ? `Ready to mine ${coin.name} on ${coin.device === 'gpu' ? (m.gpu.name ?? 'the GPU') : 'the CPU'}` : `Add a wallet to start mining`;
    if (m.state === 'paused') return m.rules.hold_reason ? 'Held by your mining rules' : 'Process kept alive — resumes instantly';
    return m.message ?? STATE_LABEL[m.state];
  });

  const E = $derived(m?.earnings);
  const priceOf = (id: string) => m?.earnings.price_usd[id] ?? m?.coins.find((c) => c.id === id)?.price_usd ?? null;
  const coinsPer = (usd: number | null | undefined, id: string | undefined) => {
    const p = id ? priceOf(id) : null;
    return usd != null && p ? usd / p : null;
  };
  const payout = $derived.by(() => {
    if (!m || !coin) return null;
    const d = m.earnings.by_coin[coin.id];
    if (!d || d.unpaid == null || !d.min_payout) return null;
    const perDay = coinsPer(d.est_daily_usd ?? coin.est_daily_usd, coin.id);
    const f = Math.min(1, d.unpaid / d.min_payout);
    const days = perDay ? Math.max(0, (d.min_payout - d.unpaid) / perDay) : null;
    return { f, unpaid: d.unpaid, min: d.min_payout, usd: d.unpaid_usd, days, symbol: coin.symbol };
  });

  const TH_LABEL = { normal: 'Normal', reducing: 'Easing Off', cooling: 'Cooling', stopped: 'Stopped' } as const;
  const TH_TONE = { normal: 'good', reducing: 'warn', cooling: 'cool', stopped: 'bad' } as const;

  const rejPct = $derived(coin?.accepted ? ((coin.rejected ?? 0) / Math.max(1, coin.accepted + (coin.rejected ?? 0))) * 100 : null);
  const legacy = legacyResult();

  async function refresh() {
    await Promise.all([
      api
        .get<MinerStatus>('/miner')
        .then((r) => t.patch(() => r))
        .catch(() => {}),
      loadHist(prefs.range),
      loadCfg(),
      loadDay(true),
    ]);
  }

  function explain() {
    if (!m) return;
    overlays.openExplain({ topic: 'miner', title: 'Miner', data: { ...digest(m), drops_24h: dayDrops.map((a) => ({ kind: a.kind, at: timeOfDay(a.start), minutes: a.minutes, depth_pct: Math.round(a.depth * 100) })) } }, 'Explain my miner right now');
  }
  function diagnose(a: (typeof dayDrops)[number]) {
    overlays.openExplain(
      { topic: 'miner.anomaly', title: ANOMALY_LABEL[a.kind], data: { kind: a.kind, when: timeOfDay(a.start), minutes: a.minutes, depth_pct: Math.round(a.depth * 100), gpu_peak_c: a.gpuPeak, reduce_c: reduceC, baseline: fmtH(a.baseline) + ' ' + unit } },
      `Why did my hashrate drop at ${timeOfDay(a.start)}?`,
    );
  }

  const RANGES: { value: ChartRange; label: string }[] = [
    { value: 'live', label: 'Live' },
    { value: '1h', label: '1H' },
    { value: '24h', label: '24H' },
    { value: '7d', label: '7D' },
    { value: '30d', label: '30D' },
  ];
  const histRange = $derived<MinerHistoryRange>(prefs.range === 'live' ? '1h' : prefs.range);

  const scheduleText = $derived.by(() => {
    const w = cfg?.rules.windows ?? [];
    if (!w.length) return 'Any time';
    if (w.length > 1) return `${w.length} windows`;
    return `${hmText(w[0].start)} – ${hmText(w[0].end)}`;
  });
</script>

<Page title="Miner" large onrefresh={refresh}>
  {#snippet actions()}
    {#if m}<AIButton context={{ topic: 'miner', title: 'Miner', data: digest(m) }} question="Explain my miner right now" />{/if}
    <Button variant="plain" round icon="settings" label="Miner Settings" to="miner/config" />
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="Miner not available" body="This PC doesn't report the miner module. Install BzMiner and enable [miner] in AlwaysOn's config." />
  {:else}
    <div class="stack">
      <!-- ===================================================== hero -->
      <Card stale={t.stale} class="hero-card" label="Miner status">
        {#if m && coin}
          <div class="hero-top">
            <Badge tone={stateTone(m.state)} live={m.state === 'mining'}>{STATE_LABEL[m.state]}</Badge>
            <Pressable class="coin-pill" label="{coin.name} details" onclick={() => openCoin(coin.id)}>
              <span class="cdot" style="background:{coinColor(coin.id)}"></span>{coin.name}<span class="sym">{coin.symbol}</span><Icon name="chevron-right" size={14} />
            </Pressable>
          </div>
          <div class="orb-wrap">
            <StateOrb state={m.state} value={m.state === 'mining' ? total / scale : null} {unit} {step} until={countdown} total={countTotal} {held} />
          </div>
          <p class="subline">{subline}</p>
          {#if m.state === 'starting'}
            <div class="stepper-wrap"><Stepper {step} pool={coin.pool} /></div>
          {/if}

          <div class="controls">
            {#if m.state === 'mining'}
              <Button variant="gray" size="lg" icon="pause" full loading={busy === 'pause'} onclick={() => control('pause').catch(() => {})}>Pause</Button>
              {#if !coin.external}<Button variant="gray" size="lg" icon="restart" full loading={busy === 'restart'} onclick={restart}>Restart</Button>{/if}
              <Button variant="destructive" size="lg" icon="power" full loading={busy === 'stop'} onclick={() => control('stop').catch(() => {})}>Stop</Button>
            {:else if m.state === 'starting'}
              <Button variant="gray" size="lg" icon="close" full loading={busy === 'stop'} disabled={busy === 'restart'} onclick={() => control('stop').catch(() => {})}>Cancel</Button>
            {:else if m.state === 'stopping'}
              <Button variant="gray" size="lg" full loading disabled>Stopping…</Button>
            {:else if m.state === 'paused' && m.rules.hold_reason}
              <Button variant="destructive" size="lg" icon="power" full loading={busy === 'stop'} onclick={() => control('stop').catch(() => {})}>Stop Mining</Button>
            {:else if m.state === 'paused'}
              <div class="grow"><HoldButton label="Hold to Resume" holdingLabel="Resuming…" icon="play" tone="accent" full busy={busy === 'resume'} onconfirm={() => control('resume').catch(() => {})} /></div>
              <Button variant="destructive" size="lg" icon="power" loading={busy === 'stop'} onclick={() => control('stop').catch(() => {})}>Stop</Button>
            {:else if m.state === 'cooling' || m.state === 'retrying'}
              <Button variant="destructive" size="lg" icon="power" full loading={busy === 'stop'} onclick={() => control('stop').catch(() => {})}>Stop Mining</Button>
            {:else if m.can_start}
              <HoldButton label={m.state === 'failed' ? 'Hold to Try Again' : 'Hold to Start Mining'} holdingLabel="Starting…" icon="play" tone="accent" full busy={busy === 'start'} onconfirm={() => control('start').catch(() => {})} />
            {:else if m.state === 'stopped'}
              <Button variant="tinted" size="lg" icon="settings" full to="miner/config">Set Up a Coin</Button>
            {/if}
          </div>
          {#if m.state === 'paused' && m.rules.hold_reason}
            <p class="hint">Resumes on its own once your rules allow it.</p>
          {/if}
          {#if m.state === 'cooling' || m.state === 'retrying'}
            <p class="hint">{m.state === 'cooling' ? 'Resumes automatically once the GPU cools down.' : `Restart ${coin.restarts} of ${cfg?.restart.limit ?? 5} — retries with backoff.`}</p>
          {/if}
        {:else}
          <div class="hero-skel">
            <Skeleton w="96px" h="24px" r="12px" />
            <Skeleton w="184px" h="184px" r="50%" />
            <Skeleton w="70%" h="14px" />
            <Skeleton w="100%" h="50px" r="14px" />
          </div>
        {/if}
      </Card>

      <!-- ===================================================== banners -->
      {#if m}
        {#if m.binary_ok === false}
          <div class="banner bad" role="alert">
            <Icon name="error" size={20} />
            <div class="bt"><b>BzMiner not found</b><span>Check the BzMiner path in Miner Settings.</span></div>
            <Button size="sm" variant="tinted" to="miner/config">Fix</Button>
          </div>
        {/if}
        {#if coin?.external}
          <div class="banner cool">
            <Icon name="link" size={20} />
            <div class="bt"><b>Adopted external session</b><span>A BzMiner AlwaysOn didn't launch (like the old pearl script). It's controlled through its API — logs and restarts aren't available.</span></div>
          </div>
        {/if}
        {#if held && m.state !== 'stopped'}
          <div class="banner warn">
            <Icon name="clock" size={20} />
            <div class="bt"><b>Rules are holding the miner</b><span>{m.rules.hold_reason}</span></div>
            <Button size="sm" variant="tinted" to="miner/config" haptic="light">Rules</Button>
          </div>
        {/if}
        {#if m.state === 'failed' && coin?.error}
          <div class="banner bad" role="alert">
            <Icon name="error" size={20} />
            <div class="bt"><b>Gave up after {coin.restarts || 'repeated'} restarts</b><span>The AI Log Doctor can read the crash output and suggest a fix.</span></div>
            <Button size="sm" variant="tinted" onclick={() => nav.push('miner/log', { doctor: '1' })}>Diagnose</Button>
          </div>
        {/if}
        {#if recentDrop || coin?.hashrate_drop}
          <div class="banner warn">
            <Icon name="trending-up" size={20} class="flip" />
            <div class="bt">
              {#if recentDrop}
                <b>Hashrate dipped {Math.round(recentDrop.depth * 100)}% at {timeOfDay(recentDrop.start)}</b>
                <span>{recentDrop.minutes} min · {recentDrop.kind === 'thermal' ? `GPU reached ${Math.round(recentDrop.gpuPeak ?? 0)}°` : 'temperatures normal'}</span>
              {:else}
                <b>Hashrate is dropping</b><span>Well below its recent average.</span>
              {/if}
            </div>
            {#if recentDrop && (!caps.known || caps.has('ai'))}<Button size="sm" variant="tinted" icon="sparkle" onclick={() => diagnose(recentDrop!)}>Why?</Button>{/if}
          </div>
        {/if}
      {/if}

      <!-- ===================================================== hashrate chart -->
      <Card title="Hashrate" icon="chart" tint="warn" to="miner/history" params={{ range: histRange }} stale={t.stale} meta={chart && chart.anomalies.length ? `${chart.anomalies.length} drop${chart.anomalies.length > 1 ? 's' : ''}` : undefined}>
        <div class="seg"><Segmented options={RANGES} value={prefs.range} onchange={(v) => (prefs.range = v)} size="sm" label="Chart range" /></div>
        {#if stats}
          <div class="hstats num">
            <div><span class="k">Average</span><span class="v">{fmtH(stats.avg)}</span></div>
            <div><span class="k">Peak</span><span class="v">{fmtH(stats.peak)}</span></div>
            <div><span class="k">Low</span><span class="v">{fmtH(stats.low)}</span></div>
            <div><span class="k">Mining</span><span class="v">{Math.round(stats.up * 100)}%</span></div>
          </div>
        {/if}
        {#if chart && chart.values.length > 2}
          <div class="chart" class:loading={histLoading}>
            <HashChart values={chart.values} times={chart.times} {unit} {bands} height={172} />
          </div>
          {#if chart.anomalies.length}
            <div class="legend">
              {#each [...new Set(chart.anomalies.map((a) => a.kind))] as k}
                <span><i style="background:var(--{ANOMALY_TONE[k]})"></i>{ANOMALY_LABEL[k]}</span>
              {/each}
            </div>
          {/if}
        {:else if histErr && prefs.range !== 'live'}
          <EmptyState compact icon="warning" title="Couldn't load history" body={histErr}>
            {#snippet action()}<Button size="sm" variant="tinted" onclick={() => loadHist(prefs.range)}>Retry</Button>{/snippet}
          </EmptyState>
        {:else if prefs.range === 'live'}
          <div class="collect"><Skeleton h="150px" r="12px" /><span>Collecting live samples…</span></div>
        {:else}
          <Skeleton h="172px" r="12px" />
        {/if}
      </Card>

      <!-- ===================================================== tiles -->
      {#if m && coin}
        <div class="stats">
          <Card padding="tight" label="Shares" onclick={() => nav.push('miner/log')} stale={t.stale}>
            <div class="stat">
              <div class="tile-h"><span class="tk">Shares</span><Ring value={rejPct == null ? null : 1 - rejPct / 100} size={30} stroke={4} color="var(--good)" label="Accept rate" /></div>
              <span class="tv metric">{num(coin.accepted)}</span>
              <span class="ts">{coin.rejected ?? 0} rejected{rejPct != null ? ` · ${rejPct.toFixed(2)}%` : ''}</span>
            </div>
          </Card>
          <Card padding="tight" label="Pool" onclick={() => openCoin(coin.id)} stale={t.stale}>
            <div class="stat">
              <div class="tile-h"><span class="tk">Pool</span><Badge tone={coin.connected ? 'good' : coin.connected === false ? 'bad' : 'neutral'}>{coin.connected ? 'Online' : coin.connected === false ? 'Offline' : 'Idle'}</Badge></div>
              <span class="tv metric">{coin.latency_ms != null ? coin.latency_ms : '–'}<small>ms</small></span>
              <span class="ts ell">{coin.pool}</span>
            </div>
          </Card>
          <Card padding="tight" label="Power" onclick={() => document.getElementById('thermal')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} stale={t.stale}>
            <div class="stat">
              <div class="tile-h"><span class="tk">Power</span><Icon name="bolt" size={16} /></div>
              <span class="tv metric">{m.power_w != null ? Math.round(m.power_w) : '–'}<small>W</small></span>
              <span class="ts">{coin.efficiency_text ?? 'Not mining'}</span>
            </div>
          </Card>
          <Card padding="tight" label="Session" to="miner/history" stale={t.stale}>
            <div class="stat">
              <div class="tile-h"><span class="tk">Session</span><Icon name="clock" size={16} /></div>
              <span class="tv metric">{m.uptime_s != null ? duration(m.uptime_s) : '–'}</span>
              <span class="ts">{coin.restarts ? `${coin.restarts} restart${coin.restarts > 1 ? 's' : ''}` : 'No restarts'}</span>
            </div>
          </Card>
        </div>
      {/if}

      <!-- ===================================================== earnings -->
      {#if m && E}
        <Card title="Earnings" icon="dollar" tint="good" to="miner/earnings" stale={t.stale} meta={E.price_updated_ms ? `Prices ${new Date(E.price_updated_ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : undefined}>
          <div class="earn3">
            <div>
              <span class="k">Today</span>
              <span class="usd metric">{money(E.today_usd)}</span>
              <span class="cn">{Object.entries(E.today).filter(([, v]) => v != null).map(([id, v]) => coinAmt(v, m!.coins.find((c) => c.id === id)?.symbol ?? id.toUpperCase())).join(' + ') || '–'}</span>
            </div>
            <div>
              <span class="k">Per Day</span>
              <span class="usd metric">{money(E.daily_usd_estimate)}</span>
              <span class="cn">{coin ? coinAmt(coinsPer(coin.est_daily_usd, coin.id), coin.symbol) : '–'}</span>
            </div>
            <div>
              <span class="k">Per Month</span>
              <span class="usd metric">{money(E.daily_usd_estimate * 30)}</span>
              <span class="cn">{coin ? coinAmt(coinsPer((coin.est_daily_usd ?? 0) * 30, coin.id), coin.symbol) : '–'}</span>
            </div>
          </div>
          <div class="netline num">
            <span>Electricity <b class="neg">−{money(E.electricity_daily_usd)}</b>/day</span>
            <span class="sp"></span>
            <span>Net <b class:pos={E.net_daily_usd > 0} class:neg={E.net_daily_usd < 0}>{money(E.net_daily_usd)}</b>/day · {money(E.net_daily_usd * 30)}/mo</span>
          </div>
          {#if payout}
            <div class="payout">
              <div class="pl num">
                <span>Unpaid <b>{coinAmt(payout.unpaid, payout.symbol)}</b> · {money(payout.usd)}</span>
                <span class="pr">{Math.round(payout.f * 100)}% of {coinAmt(payout.min, payout.symbol)}</span>
              </div>
              <div class="pbar"><span style="transform:scaleX({payout.f})"></span></div>
              {#if payout.days != null}<span class="peta">{payout.f >= 1 ? 'Payout pending' : `Next payout in about ${payout.days < 1 ? `${Math.max(1, Math.round(payout.days * 24))} h` : `${payout.days.toFixed(1)} days`}`}</span>{/if}
            </div>
          {/if}
          {#if E.error}<p class="err-line"><Icon name="warning" size={14} />{E.error}</p>{/if}
        </Card>
      {/if}

      <!-- ===================================================== thermal guard -->
      {#if m}
        <div id="thermal">
          <Card title="Thermal Guard" icon="thermometer" tint="cool" stale={t.stale} ai={{ topic: 'miner.thermal', title: 'Thermal Guard', data: { gpu: m.gpu, thermal_gpu: m.thermal_gpu, thermal_cpu: m.thermal_cpu, config: cfg?.thermal } }}>
            {#snippet accessory()}
              <Badge tone={TH_TONE[m!.thermal.state]} live={m!.thermal.state !== 'normal'}>{TH_LABEL[m!.thermal.state]}{m!.thermal.state === 'reducing' ? ` · L${m!.thermal.level}` : ''}</Badge>
            {/snippet}
            {#if m.thermal.message}<p class="th-msg">{m.thermal.message}</p>{/if}
            <div class="bars">
              <ThermalBar label="GPU" icon="gpu" value={m.gpu.temp_c} warnAt={m.thermal_gpu.reduce_c} badAt={m.thermal_gpu.stop_c} detail={m.gpu.name ?? undefined} />
              <ThermalBar label="Hotspot" icon="thermometer" value={m.gpu.hotspot_c} warnAt={m.thermal_gpu.reduce_c + 10} badAt={m.thermal_gpu.stop_c + 12} max={m.thermal_gpu.stop_c + 16} />
              <ThermalBar label="CPU" icon="cpu" value={m.cpu.temp_c} warnAt={m.thermal_cpu.reduce_c} badAt={m.thermal_cpu.stop_c} />
              {#if m.gpu.power_limit_w}
                <ThermalBar label="GPU Power" icon="bolt" value={m.gpu.power_w} warnAt={m.gpu.power_limit_w * 0.85} badAt={m.gpu.power_limit_w} min={0} max={m.gpu.power_limit_w * 1.08} format={(v) => `${Math.round(v)} W`} badLabel="{Math.round(m.gpu.power_limit_w)} W limit" warnLabel="" />
              {/if}
            </div>
            <div class="gpu-facts num">
              <span><Icon name="fan" size={14} />{m.gpu.fan_pct != null ? `${m.gpu.fan_pct}%` : '–'}</span>
              <span>{m.gpu.core_mhz ?? '–'} MHz</span>
              <span>VRAM {m.gpu.vram_used_mib != null && m.gpu.vram_total_mib ? `${(m.gpu.vram_used_mib / 1024).toFixed(1)}/${(m.gpu.vram_total_mib / 1024).toFixed(0)} GB` : '–'}</span>
              {#if memTemp != null}<span>Mem {Math.round(memTemp)}°</span>{/if}
            </div>
            <p class="foot">
              Eases off at {m.thermal_gpu.reduce_c}° and stops at {m.thermal_gpu.stop_c}°{cfg ? ` after ${cfg.thermal.sustain_seconds} s, resuming ${cfg.thermal.resume_margin_c}° lower` : ''}.
              <button class="link" onclick={() => nav.push('miner/config', { section: 'thermal' })}>Change limits</button>
            </p>
          </Card>
        </div>
      {/if}

      <!-- ===================================================== coins -->
      {#if m}
        <ListGroup header="Coins">
          {#snippet action()}
            <Button size="sm" variant="plain" onclick={() => (chooseOpen = true)}>Choose</Button>
          {/snippet}
          {#each m.coins as c (c.id)}
            <ListRow title={c.name} subtitle="{c.algo} · {c.device.toUpperCase()}{c.enabled ? (c.wallet_configured ? '' : ' · no wallet') : ' · disabled'}" value={c.hashrate_text ?? (c.state === 'stopped' ? undefined : STATE_LABEL[c.state])} onclick={() => openCoin(c.id)} chevron>
              {#snippet leading()}
                <span class="sym-chip" class:off={!c.enabled} style="--c:{coinColor(c.id)}">{c.symbol}</span>
              {/snippet}
              {#snippet accessory()}
                {#if c.state !== 'stopped' && !c.hashrate_text}<Badge tone={stateTone(c.state)} live={c.state === 'starting'}>{STATE_LABEL[c.state]}</Badge>{:else if c.state === 'mining'}<span class="live-dot" aria-label="Mining"></span>{/if}
              {/snippet}
            </ListRow>
          {/each}
        </ListGroup>
      {/if}

      <!-- ===================================================== when to mine -->
      {#if m}
        <ListGroup header="When to Mine" footer={m.rules.enabled ? (m.rules.allowed ? 'Rules allow mining right now.' : `On hold: ${m.rules.hold_reason}`) : 'Rules are off — the miner runs whenever you start it.'}>
          <ListRow title="Start with Windows" subtitle="Resume mining when AlwaysOn starts" icon="power" iconTint="good">
            {#snippet accessory()}<Switch checked={cfg?.auto_start ?? false} disabled={!cfg} label="Start with Windows" onchange={(v) => saveCfg((c) => (c.auto_start = v))} />{/snippet}
          </ListRow>
          <ListRow title="Follow Rules" subtitle="Schedule, battery and apps below" icon="shield" iconTint="accent">
            {#snippet accessory()}<Switch checked={cfg?.rules.enabled ?? m!.rules.enabled} disabled={!cfg} label="Follow rules" onchange={(v) => saveCfg((c) => (c.rules.enabled = v))} />{/snippet}
          </ListRow>
          {#if cfg?.rules.enabled ?? m.rules.enabled}
            <ListRow title="Schedule" value={scheduleText} subtitle={cfg?.rules.windows.length === 1 ? daysText(cfg.rules.windows[0].days) : undefined} icon="calendar" iconTint="bad" to="miner/config" params={{ section: 'rules' }} />
            <ListRow title="Only When Idle" value={cfg ? (cfg.rules.require_idle ? `${cfg.rules.idle_minutes} min` : 'Off') : '–'} icon="moon" iconTint="cool" to="miner/config" params={{ section: 'rules' }} />
            <ListRow title="Plugged In Only" value={cfg ? (cfg.rules.require_ac_power ? 'On' : 'Off') : '–'} icon="battery-charging" iconTint="good" to="miner/config" params={{ section: 'rules' }} />
            <ListRow title="Pause for Apps" value={cfg ? (cfg.rules.pause_processes.length ? `${cfg.rules.pause_processes.length} app${cfg.rules.pause_processes.length > 1 ? 's' : ''}` : 'None') : '–'} icon="apps" iconTint="warn" to="miner/config" params={{ section: 'rules' }} />
          {/if}
        </ListGroup>
      {/if}

      <!-- ===================================================== intelligence -->
      {#if m && (!caps.known || caps.has('ai'))}
        <ListGroup header="Intelligence">
          <ListRow title="Explain My Miner" subtitle="What it's doing, what it earns, anything odd" icon="sparkle" iconTint="accent" onclick={explain} chevron />
          <ListRow title="Optimize" subtitle="Profit vs heat and noise" icon="wand" iconTint="accent" to="miner/optimize" />
          <ListRow title="Hashrate Drops" subtitle="Spotted in the last 24 hours" value={day ? String(dayDrops.length) : '–'} icon="activity" iconTint={dayDrops.length ? 'warn' : 'good'} to="miner/history" params={{ range: '24h' }} />
          <ListRow title="Log Doctor" subtitle="Read the miner log and spot problems" icon="terminal" iconTint="neutral" to="miner/log" params={{ doctor: '1' }} />
        </ListGroup>
      {/if}

      <!-- ===================================================== log preview -->
      {#if m}
        <Card title="Live Log" icon="terminal" tint="neutral" to="miner/log" padding="tight">
          {#if tail.length}
            <div class="tail mono">
              {#each tail as l, i (l.ts + ':' + i)}
                <div class="tl" style="--k:{KIND_COLOR[classify(l)]}"><span class="tc">{l.coin}</span><span class="tx">{l.line}</span></div>
              {/each}
            </div>
          {:else}
            <p class="empty-log">{coin?.external ? 'Logs aren’t available for external sessions.' : 'No output yet — start the miner to see BzMiner’s log.'}</p>
          {/if}
        </Card>
      {/if}

      <!-- ===================================================== lifetime -->
      {#if m}
        <ListGroup header="Lifetime" footer={cfg?.legacy.imported ? `Includes ${legacy?.mining_seconds ? duration(legacy.mining_seconds) : 'time'} imported from the old pearl setup.` : undefined}>
          <ListRow title="Time Mining" value={duration(m.total_mining_seconds, 2)} icon="history" iconTint="neutral" />
          <ListRow title="Lifetime Earnings" value={money(m.earnings.lifetime_usd)} icon="coin" iconTint="good" to="miner/earnings" />
          {#if coin?.earnings?.lifetime != null}
            <ListRow title="Mined {coin.name}" value={coinAmt(coin.earnings.lifetime, coin.symbol)} icon="miner" iconTint="warn" />
          {/if}
        </ListGroup>
        <ListGroup>
          <ListRow title="Miner Settings" icon="settings" iconTint="neutral" to="miner/config" />
          <ListRow title="History" icon="timeline" iconTint="neutral" to="miner/history" />
        </ListGroup>
      {/if}
    </div>
  {/if}
</Page>

<CoinSheet bind:open={coinOpen} coin={sheetCoin} onstatus={(r) => t.patch(() => r)} />

<Sheet bind:open={chooseOpen} title="Choose Coins" subtitle="Mine one coin per device — GPU and CPU can run together" detents={['auto']} closeButton>
  {#if m}
    <div class="choose">
      <ListGroup>
        {#each m.coins as c (c.id)}
          {@const ok = c.enabled && c.wallet_configured}
          <ListRow
            title={c.name}
            subtitle={ok ? `${c.device.toUpperCase()} · ${c.algo}${c.est_daily_usd != null ? ` · ${money(c.est_daily_usd)}/day` : ''}` : !c.enabled ? 'Disabled in settings' : 'No wallet configured'}
            disabled={!ok}
            checked={picked.includes(c.id)}
            haptic="select"
            onclick={() => {
              if (!ok) return;
              const same = m!.coins.filter((x) => x.device === c.device && x.id !== c.id).map((x) => x.id);
              picked = picked.includes(c.id) ? picked.filter((x) => x !== c.id) : [...picked.filter((x) => !same.includes(x)), c.id];
            }}
          >
            {#snippet leading()}<span class="sym-chip" class:off={!ok} style="--c:{coinColor(c.id)}">{c.symbol}</span>{/snippet}
          </ListRow>
        {/each}
      </ListGroup>
      <HoldButton label={picked.length ? `Hold to Mine ${picked.length === 1 ? (m.coins.find((c) => c.id === picked[0])?.name ?? '') : `${picked.length} Coins`}` : 'Hold to Stop All'} holdingLabel="Applying…" icon={picked.length ? 'play' : 'power'} tone={picked.length ? 'accent' : 'bad'} full busy={applying} onconfirm={applyCoins} />
    </div>
  {/if}
</Sheet>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
  }
  /* ----- hero */
  .hero-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  :global(.coin-pill) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    margin: -8px -6px -8px 0;
    padding: 0 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .cdot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .sym {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  :global(.coin-pill) :global(svg) {
    color: var(--label-3);
  }
  .orb-wrap {
    display: grid;
    place-items: center;
    padding: var(--sp-4) 0 var(--sp-2);
  }
  .subline {
    margin: 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    min-height: 1.3em;
  }
  .stepper-wrap {
    margin-top: var(--sp-4);
    animation: ao-fade-in 300ms var(--ease-out);
  }
  .controls {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    gap: var(--sp-2);
    margin-top: var(--sp-4);
  }
  .controls > :global(*) {
    min-width: 0;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .hint {
    margin: var(--sp-2) 0 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .hero-skel {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-4);
  }
  /* ----- banners */
  .banner {
    --b: var(--accent);
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    border-radius: var(--r-card);
    background: color-mix(in srgb, var(--b) 12%, var(--surface));
    color: var(--b);
    animation: ao-fade-in 300ms var(--ease-out);
  }
  .banner.warn {
    --b: var(--warn);
  }
  .banner.bad {
    --b: var(--bad);
  }
  .banner.cool {
    --b: var(--cool);
  }
  .banner > :global(svg) {
    flex: none;
  }
  .banner :global(.flip) {
    transform: scaleY(-1);
  }
  .bt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .bt b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .bt span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }
  /* ----- chart */
  .seg {
    margin-bottom: var(--sp-3);
  }
  .hstats {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
  }
  .hstats div {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .k {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }
  .hstats .v {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .chart {
    margin-right: calc(-1 * var(--card-pad) + 6px);
    transition: opacity 200ms;
  }
  .chart.loading {
    opacity: 0.6;
  }
  .legend {
    display: flex;
    gap: var(--sp-3);
    margin-top: var(--sp-2);
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .legend i {
    width: 10px;
    height: 10px;
    border-radius: 3px;
    opacity: 0.6;
  }
  .collect {
    position: relative;
    display: grid;
  }
  .collect > span {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  /* ----- tiles */
  .stats {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--gap);
  }
  .stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    padding: 2px 2px 0;
  }
  .tile-h {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 30px;
    color: var(--label-3);
  }
  .tk {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .tv {
    font-size: var(--fs-title2);
    line-height: 1.1;
    font-weight: var(--w-bold);
  }
  .tv small {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    margin-left: 2px;
  }
  .ts {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .ell {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* ----- earnings */
  .earn3 {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .earn3 > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .usd {
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
  }
  .cn {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .netline {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 8px;
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .netline b {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .netline .pos {
    color: var(--good);
  }
  .netline .neg {
    color: var(--bad);
  }
  .sp {
    flex: 1;
  }
  .payout {
    margin-top: var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .pl {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .pl b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .pr {
    color: var(--label-3);
  }
  .pbar {
    height: 6px;
    border-radius: 3px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .pbar span {
    display: block;
    height: 100%;
    background: var(--good);
    border-radius: 3px;
    transform-origin: left;
    transition: transform 800ms var(--ease-out);
  }
  .peta {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .err-line {
    display: flex;
    gap: 6px;
    align-items: center;
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--warn);
  }
  /* ----- thermal */
  #thermal {
    scroll-margin-top: 80px;
  }
  .th-msg {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .bars {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .gpu-facts {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    margin-top: var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .gpu-facts span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .gpu-facts span:last-child {
    color: var(--label-3);
  }
  .foot {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
  .link {
    all: unset;
    cursor: pointer;
    color: var(--accent);
    font-weight: var(--w-semibold);
    padding: 10px 0;
    margin: -10px 0;
  }
  /* ----- coins */
  .sym-chip {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    display: grid;
    place-items: center;
    font-size: 11px;
    font-weight: var(--w-bold);
    letter-spacing: 0.02em;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 16%, transparent);
  }
  .sym-chip.off {
    color: var(--label-3);
    background: var(--fill-2);
  }
  .live-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--good);
    box-shadow: 0 0 0 3px var(--good-bg);
  }
  /* ----- log preview */
  .tail {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 11.5px;
    line-height: 1.45;
  }
  .tl {
    display: flex;
    gap: 8px;
    min-width: 0;
  }
  .tc {
    flex: none;
    color: var(--label-3);
    text-transform: uppercase;
  }
  .tx {
    color: var(--k);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .empty-log {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  /* ----- chooser */
  .choose {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
</style>
