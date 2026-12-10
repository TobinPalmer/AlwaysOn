<!--
  Miner history: hashrate (with tappable drop bands), temperatures vs the thermal guard, power and
  earnings rate over Live/1H/24H/7D/30D — the same range set and the same persisted pref
  (`prefs.range`) as the Miner tab's chart. Live = the last hour from /miner/history with the
  `miner` topic samples stitched on (aggregated to the history step, so the newest point moves
  every few seconds). The four charts share one x grid, the same grey "Paused" spans and one
  crosshair: drag any of them and all four show the crosshair + their value at the same instant,
  with a selection tick per sample step and a pinned readout pill (time + all four values).
  Each drop opens a DropSheet with when, how long, temperatures and the likely cause.

  Deep links: ?range=live|1h|24h|7d|30d (also '6h', '3d', 'week'… → the nearest covering range),
  ?drop=0|live (open a drop), ?scrub=0..1 (show the shared crosshair, e.g. for screenshots).
-->
<script lang="ts" module>
  import type { MinerHistoryPoint as Pt } from '$lib/types/miner';
  // live `miner` samples (≤ 1 h) kept across visits so Live has a tail the moment it opens
  const liveBuf: Pt[] = [];
  let liveLast = 0;
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { getTimeline } from '$lib/core/timeline';
  import { dayDate, duration, money, num, timeOfDay } from '$lib/core/format';
  import type { PageProps } from '$lib/router/routes';
  import type { TimelineEntry } from '$lib/types/core';
  import type { MinerConfig, MinerHistory, MinerHistoryPoint, MinerStatus } from '$lib/types/miner';
  import type { IconName } from '$lib/ui/icons';
  import HashChart from './HashChart.svelte';
  import MinerChart, { whenText } from './MinerChart.svelte';
  import DropSheet, { dropFromInfo } from './DropSheet.svelte';
  import { bucketize, bucketValues, regionsOf, type XRegion } from './chartdata';
  import { CHART_RANGES, chartRangeOf, historyRangeOf, prefs, type ChartRange } from './prefs.svelte.js';
  import { ANOMALY_LABEL, ANOMALY_TONE, coinColor, detectAnomalies, hashNum, holdText, joinMeta, primaryCoin, totalHash, unitScale, type Anomaly, type AnomalyKind, type Band } from './shared';

  let { params }: PageProps = $props();

  // one range set + one persisted pref, shared with the Miner tab's chart; ?range= deep links map
  // loose values ('6h', '3d') to the nearest covering range
  let rangeParamDone: string | undefined;
  $effect(() => {
    const p = params.range;
    if (!p || p === rangeParamDone) return;
    rangeParamDone = p;
    const r = chartRangeOf(p);
    if (r) untrack(() => (prefs.range = r));
  });
  const range = $derived<ChartRange>(prefs.range);
  const rangeLabel = $derived(CHART_RANGES.find((r) => r.value === range)?.label ?? '');
  function pickRange(v: ChartRange) {
    prefs.range = v;
  }

  const st = topic<MinerStatus>('miner');
  const pc = $derived(primaryCoin(st.value));
  const unit = $derived(pc?.display_unit ?? 'MH/s');

  let reduceCfg = $state<number | null>(null);
  $effect(() => {
    api
      .get<MinerConfig>('/miner/config')
      .then((c) => (reduceCfg = c.thermal.gpu_reduce_c))
      .catch(() => {});
  });
  const reduceC = $derived(st.value?.thermal_gpu.reduce_c ?? reduceCfg ?? 85);

  let hist = $state<MinerHistory | null>(null);
  let err = $state<string | null>(null);
  let loading = $state(false);
  let reqId = 0;
  async function load(r: ChartRange) {
    const id = ++reqId;
    loading = true;
    err = null;
    try {
      const h = await api.get<MinerHistory>('/miner/history', { query: { range: historyRangeOf(r) } });
      if (id === reqId) hist = h;
    } catch (e) {
      if (id === reqId) err = (e as Error).message;
    } finally {
      if (id === reqId) loading = false;
    }
  }
  $effect(() => {
    const r = range;
    untrack(() => load(r));
    const every = r === 'live' || r === '1h' ? 30e3 : r === '24h' ? 120e3 : 0;
    if (!every) return;
    const iv = setInterval(() => load(r), every);
    return () => clearInterval(iv);
  });

  // ----- live tail: every `miner` topic update becomes a raw sample (kept for an hour, across visits)
  let live = $state<MinerHistoryPoint[]>([...liveBuf]);
  $effect(() => {
    const s = st.value;
    if (!s || s.updated_ms === liveLast) return;
    liveLast = s.updated_ms;
    const mining = s.state === 'mining';
    const hashrate: Record<string, number> = {};
    const accepted: Record<string, number> = {};
    for (const c of s.coins) {
      if (mining && c.hashrate != null) hashrate[c.id] = c.hashrate;
      if (c.accepted != null) accepted[c.id] = c.accepted;
    }
    liveBuf.push({
      ts: s.updated_ms,
      hashrate,
      accepted,
      gpu_temp_c: s.gpu.temp_c ?? undefined,
      cpu_temp_c: s.cpu.temp_c ?? undefined,
      power_w: s.power_w ?? undefined,
      est_daily_usd: mining ? s.earnings.daily_usd_estimate : 0,
      net_daily_usd: mining ? s.earnings.net_daily_usd : 0,
    });
    while (liveBuf.length && liveBuf[0].ts < s.updated_ms - 3600e3) liveBuf.shift();
    untrack(() => (live = [...liveBuf]));
  });

  /** Live: history + the live samples after it, averaged into history-step buckets, last hour only. */
  const pts = $derived.by<MinerHistoryPoint[]>(() => {
    const base = hist?.points ?? [];
    if (range !== 'live' || !hist) return base;
    const stepMs = hist.step_s * 1000;
    const from = base.length ? base[base.length - 1].ts + stepMs : hist.from_ms;
    const groups = new Map<number, MinerHistoryPoint[]>();
    for (const p of live) {
      if (p.ts < from) continue;
      const k = Math.floor((p.ts - from) / stepMs);
      const g = groups.get(k);
      if (g) g.push(p);
      else groups.set(k, [p]);
    }
    const extra = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([k, g]) => mergeSamples(from + k * stepMs, g));
    const all = extra.length ? base.concat(extra) : base;
    const end = all.length ? all[all.length - 1].ts : 0;
    const cut = all.findIndex((p) => p.ts >= end - 3600e3 + stepMs);
    return cut > 0 ? all.slice(cut) : all;
  });
  function mergeSamples(ts: number, g: MinerHistoryPoint[]): MinerHistoryPoint {
    const avg = (f: (p: MinerHistoryPoint) => number | undefined) => {
      const vs = g.map(f).filter((v): v is number => v != null);
      return vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : undefined;
    };
    const ids = [...new Set(g.flatMap((p) => Object.keys(p.hashrate ?? {})))];
    // a coin missing from a sample wasn't hashing then → counts as 0 in the average
    const hashrate = Object.fromEntries(ids.map((id) => [id, g.reduce((s, p) => s + (p.hashrate?.[id] ?? 0), 0) / g.length]));
    return {
      ts,
      hashrate,
      accepted: { ...g[g.length - 1].accepted },
      gpu_temp_c: avg((p) => p.gpu_temp_c),
      cpu_temp_c: avg((p) => p.cpu_temp_c),
      power_w: avg((p) => p.power_w),
      est_daily_usd: avg((p) => p.est_daily_usd),
      net_daily_usd: avg((p) => p.net_daily_usd),
    };
  }

  // "Mining paused: …" timeline entries → labels for the grey spans
  let holds = $state<TimelineEntry[]>([]);
  $effect(() => {
    const from = hist?.from_ms;
    if (from == null) return;
    const c = new AbortController();
    getTimeline({ source: 'miner', since: from, limit: 500 }, c.signal)
      .then((es) => (holds = es.filter((e) => e.source === 'miner' && e.ts >= from && /mining paused/i.test(e.title))))
      .catch(() => {});
    return () => c.abort();
  });

  // ----- shared x grid: every chart is bucketed the same way with the same mining mask -----
  const N = 180;
  const stepS = $derived(hist?.step_s ?? 30);
  const n = $derived(pts.length);
  const tsAll = $derived(pts.map((p) => p.ts));
  const hashV = $derived(pts.map((p) => totalHash(p)));
  const scale = $derived(unitScale(unit));
  const spanMs = $derived(n > 1 ? pts[n - 1].ts - pts[0].ts : hist ? hist.to_ms - hist.from_ms : 0);

  const anomalies = $derived(hist ? detectAnomalies(pts, hist.step_s, reduceC) : []);
  const when = (a: Anomaly) => (spanMs > 36 * 3600e3 ? `${dayDate(a.start)}, ${timeOfDay(a.start)}` : timeOfDay(a.start));
  const bands = $derived<Band[]>(
    n > 1
      ? anomalies.map((a) => ({
          f0: a.i0 / (n - 1),
          f1: Math.min(1, (a.i1 + 1) / (n - 1)),
          tone: ANOMALY_TONE[a.kind],
          label: `${ANOMALY_LABEL[a.kind]}, ${when(a)}, ${a.minutes} min, ${a.kind === 'outage' ? 'stopped' : `−${Math.round(a.depth * 100)}%`}`,
        }))
      : [],
  );
  // same band membership rule as HashChart, so its buckets match ours
  const inBand = $derived.by(() => {
    const m = new Uint8Array(n);
    if (n < 2) return m;
    for (const b of bands) {
      const a = Math.max(0, Math.floor(b.f0 * (n - 1)));
      const z = Math.min(n - 1, Math.ceil(b.f1 * (n - 1)));
      for (let i = a; i <= z; i++) m[i] = 1;
    }
    return m;
  });
  const on = (i: number) => hashV[i] > 0 || inBand[i] === 1;
  const bs = $derived(bucketize(tsAll, on, N));
  const ts = $derived(bs.map((b) => b.t));
  const regions = $derived.by<XRegion[]>(() => {
    const rs = regionsOf(
      bs.map((b) => !b.on),
      ts,
      'Paused',
    );
    if (!holds.length || ts.length < 2) return rs;
    const t0 = ts[0];
    const sp = ts[ts.length - 1] - t0;
    return rs.map((r) => {
      const a = t0 + r.f0 * sp - 2 * stepS * 1000;
      const z = t0 + r.f1 * sp;
      const h = holds.find((e) => e.ts >= a && e.ts <= z);
      return h ? { ...r, label: holdText(h.title.replace(/^.*paused:?\s*/i, '')) } : r;
    });
  });
  let scrub = $state<number | null>(null);

  // pinned range bar: "stuck" once its top reaches the nav bar (drives the material + hairline)
  let rangeEl = $state<HTMLElement>();
  let rangeStuck = $state(false);
  $effect(() => {
    const el = rangeEl;
    const sc = el?.closest<HTMLElement>('[data-page-scroller]');
    if (!el || !sc) return;
    const check = () => {
      const nav = sc.querySelector<HTMLElement>('.nav');
      const navBottom = (nav?.getBoundingClientRect().bottom ?? 0) + 0.5;
      rangeStuck = sc.scrollTop > 4 && el.getBoundingClientRect().top <= navBottom;
    };
    check();
    sc.addEventListener('scroll', check, { passive: true });
    return () => sc.removeEventListener('scroll', check);
  });

  const hashB = $derived(bucketValues(bs, (i) => hashV[i] / scale, on));
  const gpuT = $derived(bucketValues(bs, (i) => pts[i].gpu_temp_c, on, false));
  const cpuT = $derived(bucketValues(bs, (i) => pts[i].cpu_temp_c, on, false));
  const powerV = $derived(bucketValues(bs, (i) => pts[i].power_w, on));
  const netV = $derived(bucketValues(bs, (i) => pts[i].net_daily_usd, on));
  const grossV = $derived(bucketValues(bs, (i) => pts[i].est_daily_usd, on));
  const hasCpu = $derived(cpuT.some((v) => v != null));
  const coinsIn = $derived([...new Set(pts.flatMap((p) => Object.keys(p.hashrate ?? {})))]);

  // ----- shared scrub readout: one pinned pill with the instant + every chart's value at it
  const readout = $derived.by(() => {
    if (scrub == null || ts.length < 2) return null;
    const t0 = ts[0];
    const sp = ts[ts.length - 1] - t0;
    const t = t0 + scrub * sp;
    let i = 0;
    for (let k = 1; k < ts.length; k++) if (Math.abs(ts[k] - t) < Math.abs(ts[i] - t)) i = k;
    const off = !bs[i]?.on;
    return {
      when: whenText(ts[i], sp),
      off,
      items: [
        { c: 'var(--good)', v: hashB[i] != null ? `${hashNum((hashB[i] as number) * scale, unit)} ${unit}` : null },
        { c: 'var(--bad)', v: gpuT[i] != null ? fmtT(gpuT[i] as number) : null },
        { c: 'var(--warn)', v: powerV[i] != null ? fmtW(powerV[i] as number) : null },
        { c: 'var(--good)', v: netV[i] != null ? fmtUsd(netV[i] as number) : null },
      ].filter((x) => x.v != null),
    };
  });
  /** the pill, spoken: every chart announces / reports this while scrubbed (the pill is aria-hidden) */
  const readoutText = $derived(readout ? [readout.when, readout.off && 'Paused', ...readout.items.map((it) => it.v)].filter(Boolean).join(', ') : null);
  // one y-label gutter for the four stacked charts so their x grids and crosshair line up; each chart
  // raises it to what its ticks need, a fresh load starts over
  let gutter = $state(0);
  $effect(() => {
    void hist;
    untrack(() => (gutter = 0));
  });
  // ?scrub=0..1 shows the shared crosshair (screenshots, "look at this moment" links)
  let scrubParamDone = false;
  $effect(() => {
    const p = params.scrub;
    if (p == null || scrubParamDone || ts.length < 2) return;
    scrubParamDone = true;
    const f = Math.max(0, Math.min(1, Number(p)));
    if (Number.isFinite(f)) untrack(() => (scrub = f));
  });

  function sharesIn(points: MinerHistoryPoint[], coin: string) {
    // accepted is cumulative per process session: sum the increases, restart = new run
    let total = 0;
    let prev: number | null = null;
    for (const p of points) {
      const v = p.accepted?.[coin];
      if (v == null) continue;
      if (prev == null || v < prev) total += prev == null ? 0 : v;
      else total += v - prev;
      prev = v;
    }
    return total;
  }

  const summary = $derived.by(() => {
    if (!hist || !pts.length) return null;
    const step = hist.step_s;
    const onP = pts.filter((p) => totalHash(p) > 0);
    const avg = onP.length ? onP.reduce((s, p) => s + totalHash(p), 0) / onP.length : 0;
    let peak = 0;
    for (const v of hashB) if (v != null && v > peak) peak = v;
    const miningS = onP.length * step;
    const gross = onP.reduce((s, p) => s + ((p.est_daily_usd ?? 0) * step) / 86400, 0);
    const net = onP.reduce((s, p) => s + ((p.net_daily_usd ?? 0) * step) / 86400, 0);
    const kwh = onP.reduce((s, p) => s + ((p.power_w ?? 0) * step) / 3.6e6, 0);
    const shares = coinsIn.reduce((s, c) => s + sharesIn(pts, c), 0);
    const temps = onP.map((p) => p.gpu_temp_c).filter((v): v is number => v != null);
    const peakT = temps.length ? Math.max(...temps) : null;
    const avgT = temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null;
    const hot = onP.filter((p) => (p.gpu_temp_c ?? 0) >= reduceC - 2).length * step;
    const watts = onP.map((p) => p.power_w).filter((v): v is number => v != null);
    const avgW = watts.length ? watts.reduce((a, b) => a + b, 0) / watts.length : null;
    return { avg, peak: peak * scale, miningS, up: onP.length / pts.length, gross, net, kwh, shares, peakT, avgT, hot, avgW };
  });

  const byCoin = $derived(
    coinsIn.map((id) => {
      const onP = pts.filter((p) => (p.hashrate?.[id] ?? 0) > 0);
      const c = st.value?.coins.find((x) => x.id === id);
      return { id, name: c?.name ?? id.toUpperCase(), unit: c?.display_unit ?? unit, avg: onP.length ? onP.reduce((s, p) => s + (p.hashrate?.[id] ?? 0), 0) / onP.length : 0, mins: Math.round((onP.length * stepS) / 60) };
    }),
  );

  // ----- drops + sheet -----
  const KIND_ICON: Record<AnomalyKind, IconName> = { thermal: 'thermometer', dip: 'trending-down', outage: 'error' };
  const KIND_TINT = { thermal: 'warn', dip: 'warn', outage: 'bad' } as const;

  /** ongoing drop the agent reports right now (coin.hashrate_drop_info) */
  const liveDrop = $derived.by(() => {
    const info = pc?.hashrate_drop_info;
    return info && hist ? dropFromInfo(info, pts, hist.step_s, reduceC, undefined) : null;
  });
  const pastDrops = $derived([...anomalies].reverse().filter((a) => !liveDrop || a.end < liveDrop.start - stepS * 1000));

  let sheetOpen = $state(false);
  let sheetDrop = $state<Anomaly | null>(null);
  let sheetLive = $state(false);
  function openDrop(a: Anomaly, live = false) {
    haptic('select');
    sheetDrop = a;
    sheetLive = live;
    sheetOpen = true;
  }
  // deep link: #/miner/history?drop=0 opens the newest drop (used by screenshots + notifications)
  let dropParamDone = false;
  $effect(() => {
    const d = params.drop;
    const list = pastDrops;
    if (d == null || dropParamDone || !list.length) return;
    dropParamDone = true;
    untrack(() => {
      if (d === 'live' && liveDrop) openDrop(liveDrop, true);
      else {
        const a = list[Math.max(0, Math.min(list.length - 1, Number(d) || 0))];
        if (a) openDrop(a);
      }
    });
  });

  const aiData = $derived(
    summary
      ? {
          range,
          avg_hashrate: `${hashNum(summary.avg, unit)} ${unit}`,
          peak_hashrate: `${hashNum(summary.peak, unit)} ${unit}`,
          mining_pct: Math.round(summary.up * 100),
          gpu_avg_c: summary.avgT && Math.round(summary.avgT),
          gpu_peak_c: summary.peakT,
          reduce_c: reduceC,
          minutes_near_limit: Math.round(summary.hot / 60),
          earned_usd: +summary.gross.toFixed(2),
          net_usd: +summary.net.toFixed(2),
          drops: anomalies.map((a) => ({ kind: a.kind, at: when(a), minutes: a.minutes, depth_pct: Math.round(a.depth * 100) })),
        }
      : null,
  );
  const unsupported = $derived(caps.known && !caps.has('miner'));
  function askAI() {
    if (!aiData) return;
    haptic('light');
    overlays.openExplain({ topic: 'miner.history', title: 'Miner History', data: aiData }, 'Summarize how my miner did over this period');
  }
  const fmtT = (v: number) => `${Math.round(v)}°C`;
  const fmtW = (v: number) => `${Math.round(v)} W`;
  // the earnings axis starts at $0 like Hashrate and Power (a 24 % dip shouldn't look like a collapse);
  // only a net loss lets it go below zero
  const usdMin = $derived(netV.some((v) => v != null && v < 0) ? undefined : 0);
  const fmtUsd = (v: number) => `${v < 0 ? '−' : ''}$${Math.abs(v).toFixed(2)}/day`;
  const dropCount = $derived(anomalies.length + (liveDrop && !anomalies.some((a) => a.end >= liveDrop.start - stepS * 1000) ? 1 : 0));
</script>

<Page title="Miner History" onrefresh={() => load(range)}>
  {#snippet actions()}
    {#if aiData && (caps.has('ai') || !caps.known)}
      <Button round variant="plain" icon="sparkle" label="Summarize with AI" onclick={askAI} />
    {/if}
  {/snippet}
  <!-- the range control pins under the compact nav bar (on the bar material) once the large title
       has gone, so changing range from the Power/Earnings charts doesn't mean scrolling back up -->
  {#if !unsupported}
    <div class="rangebar" class:stuck={rangeStuck} bind:this={rangeEl}>
      <div class="rb-bg chrome-material" aria-hidden="true"></div>
      <div class="rb-in"><Segmented options={CHART_RANGES} value={range} onchange={pickRange} label="Range" /></div>
    </div>
  {/if}

  {#if unsupported}
    <EmptyState icon="miner" title="No Miner on This PC" body="The agent on this PC doesn't include the miner module." />
  {:else if err && !hist}
    <EmptyState icon="warning" tone="bad" title="Couldn't Load History" body={err}>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={() => load(range)}>Try Again</Button>{/snippet}
    </EmptyState>
  {:else if !hist}
    <div class="stack">
      <Skeleton h="136px" r="var(--r-card)" />
      <Skeleton h="260px" r="var(--r-card)" />
      <Skeleton h="200px" r="var(--r-card)" />
    </div>
  {:else if !summary || summary.miningS === 0}
    <div class="stack">
      <EmptyState icon="history" title="No Mining in This Period" body="Nothing was mined in the selected range. Pick a longer range or start the miner." />
    </div>
  {:else}
    <div class="stack" class:loading>
      <!-- shared crosshair readout, pinned under the nav bar while any chart is scrubbed -->
      <div class="scrubbar" aria-hidden="true">
        <div class="pill material" class:show={!!readout}>
          {#if readout}
            <span class="pw num">{readout.when}{#if readout.off}<em>Paused</em>{/if}</span>
            <span class="pv">
              {#each readout.items as it, k (k)}<span class="num"><i style="background:{it.c}"></i>{it.v}</span>{/each}
            </span>
          {/if}
        </div>
      </div>
      <!-- summary -->
      <div class="sum">
        <div class="cell">
          <span class="k">Avg Hashrate</span>
          <span class="v num">{hashNum(summary.avg, unit)}<small>{unit}</small></span>
          <span class="s num">Peak {hashNum(summary.peak, unit)}</span>
        </div>
        <div class="cell">
          <span class="k">Mining Time</span>
          <span class="v num">{duration(summary.miningS, 2)}</span>
          <span class="s num">{Math.round(summary.up * 100)}% of period</span>
        </div>
        <div class="cell">
          <span class="k">Earned</span>
          <span class="v num">{money(summary.gross)}</span>
          <span class="s num" class:neg={summary.net < 0}>{money(summary.net)} after power</span>
        </div>
        <div class="cell">
          <span class="k">Shares</span>
          <span class="v num">{num(summary.shares)}</span>
          <span class="s num">{num(summary.kwh, 1)} kWh used</span>
        </div>
      </div>

      <!-- hashrate -->
      <Card title="Hashrate" icon="chart" tint="good" meta={joinMeta(dropCount ? `${dropCount} drop${dropCount > 1 ? 's' : ''}` : 'Steady', range === 'live' ? 'Live' : rangeLabel)}>
        <div class="chart">
          <HashChart values={hashV} times={tsAll} {unit} {bands} height={190} points={N} paused={regions} onband={(_b, i) => openDrop(anomalies[i])} bind:scrub bind:gutter readout={readoutText} label="Hashrate" />
        </div>
        <div class="legend">
          <span>{@render sw('var(--good)', 'area')}Hashrate</span>
          <span>{@render sw('var(--label-3)', 'dash')}Average</span>
          {#if anomalies.some((a) => a.kind !== 'outage')}<span><i style="background:var(--warn)"></i>Drop</span>{/if}
          {#if anomalies.some((a) => a.kind === 'outage')}<span><i style="background:var(--bad)"></i>Outage</span>{/if}
          {#if regions.length}<span><i class="hatch"></i>Paused</span>{/if}
        </div>
        {#if bands.length}<p class="hint">Tap a highlighted drop for details.</p>{/if}
        {#if byCoin.length > 1}
          <div class="coins">
            {#each byCoin as c (c.id)}
              <div class="coin">
                <i style="background:{coinColor(c.id)}"></i>
                <span class="cn">{c.name}</span>
                <span class="num">{hashNum(c.avg, c.unit)} {c.unit}</span>
                <span class="num dim">{duration(c.mins * 60, 1)}</span>
              </div>
            {/each}
          </div>
        {/if}
      </Card>

      <!-- temperatures -->
      <Card title="Temperatures" icon="thermometer" tint="bad" meta={summary.peakT != null ? `Peak ${Math.round(summary.peakT)}°C` : undefined}>
        <div class="chart">
          <MinerChart
            height={160}
            times={ts}
            unit="°C"
            format={fmtT}
            paused={regions}
            pausedCaption={false}
            refs={[{ value: reduceC, color: 'var(--warn)', label: 'Guard', dashed: true }]}
            bind:scrub
            bind:gutter
            readout={readoutText}
            label="GPU and CPU temperature"
            series={[{ values: gpuT, color: 'var(--bad)', label: 'GPU', fill: true }, ...(hasCpu ? [{ values: cpuT, color: 'var(--cool)', label: 'CPU', fill: false }] : [])]}
          />
        </div>
        <div class="legend">
          <span>{@render sw('var(--bad)', 'area')}GPU</span>
          {#if hasCpu}<span>{@render sw('var(--cool)', 'line')}CPU</span>{/if}
          <span>{@render sw('var(--warn)', 'dash')}Guard eases off at {reduceC}°C</span>
        </div>
        <p class="note">
          {#if summary.hot > 0}
            The GPU spent <b>{duration(summary.hot, 1)}</b> within 2° of the guard limit. Averaging <b class="num">{summary.avgT != null ? Math.round(summary.avgT) : '–'}°C</b> while mining.
          {:else}
            Comfortably below the guard the whole time, averaging <b class="num">{summary.avgT != null ? Math.round(summary.avgT) : '–'}°C</b> while mining.
          {/if}
        </p>
      </Card>

      <!-- power -->
      <Card title="Power" icon="bolt" tint="warn" meta={`${num(summary.kwh, 2)} kWh`}>
        <div class="chart">
          <MinerChart height={128} times={ts} unit="W" min={0} format={fmtW} paused={regions} pausedCaption={false} bind:scrub bind:gutter readout={readoutText} label="Miner power draw" series={[{ values: powerV, color: 'var(--warn)', label: 'Power', fill: true }]} />
        </div>
        {#if summary.avgW != null}<p class="note">Averaging <b class="num">{Math.round(summary.avgW)} W</b> while mining.</p>{/if}
      </Card>

      <!-- earnings rate -->
      <Card title="Earnings Rate" icon="dollar" tint="good" meta="per day">
        <div class="chart">
          <MinerChart
            height={128}
            times={ts}
            prefix="$"
            min={usdMin}
            format={fmtUsd}
            paused={regions}
            pausedCaption={false}
            bind:scrub
            bind:gutter
            readout={readoutText}
            label="Projected earnings per day"
            series={[
              { values: netV, color: 'var(--good)', label: 'After power', fill: true },
              { values: grossV, color: 'var(--good)', label: 'Gross', fill: false, dashed: true, width: 1.5 },
            ]}
          />
        </div>
        <div class="legend">
          <span>{@render sw('var(--good)', 'area')}After electricity</span>
          <span>{@render sw('var(--good)', 'dash')}Gross</span>
        </div>
      </Card>

      <!-- drops -->
      <ListGroup header="Hashrate Drops" footer="Compared with the healthy minutes before each drop.">
        {#if liveDrop}
          <ListRow
            title="Hashrate Low Now"
            subtitle={joinMeta(`Since ${timeOfDay(liveDrop.start)}`, `${liveDrop.minutes} min`, 'ongoing')}
            value={`−${Math.round(liveDrop.depth * 100)}%`}
            icon="trending-down"
            iconTint="warn"
            chevron
            onclick={() => liveDrop && openDrop(liveDrop, true)}
          />
        {/if}
        {#if pastDrops.length}
          {#each pastDrops as a (a.start)}
            <ListRow
              title={ANOMALY_LABEL[a.kind]}
              subtitle={joinMeta(when(a), `${a.minutes} min`, a.gpuPeak != null && a.kind === 'thermal' && `GPU ${Math.round(a.gpuPeak)}°C`)}
              value={a.kind === 'outage' ? 'Stopped' : `−${Math.round(a.depth * 100)}%`}
              icon={KIND_ICON[a.kind]}
              iconTint={KIND_TINT[a.kind]}
              chevron
              onclick={() => openDrop(a)}
            />
          {/each}
        {:else if !liveDrop}
          <ListRow title="No Drops" subtitle="Hashrate held steady through this period" icon="check-circle" iconTint="good" chevron={false} />
        {/if}
      </ListGroup>
    </div>
  {/if}
</Page>

<DropSheet bind:open={sheetOpen} drop={sheetDrop} points={pts} {stepS} {unit} coin={pc?.id ?? 'prl'} {reduceC} live={sheetLive} hotspotC={sheetLive ? (st.value?.gpu.hotspot_c ?? null) : null} />

<!-- legend swatch drawn like the series it names: solid line over its fill, plain line, or dashed line -->
{#snippet sw(color: string, kind: 'area' | 'line' | 'dash')}
  <svg class="sw" width="20" height="10" viewBox="0 0 20 10" aria-hidden="true">
    {#if kind === 'area'}<rect x="1" y="5" width="18" height="5" rx="1" style="fill:{color}" opacity="0.24" />{/if}
    <line x1={kind === 'dash' ? 1 : 2} y1="5" x2={kind === 'dash' ? 19 : 18} y2="5" style="stroke:{color}" stroke-width={kind === 'dash' ? 1.75 : 2.25} stroke-linecap={kind === 'dash' ? 'butt' : 'round'} stroke-dasharray={kind === 'dash' ? '4 3' : undefined} />
  </svg>
{/snippet}

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-bottom: var(--sp-6);
    transition: opacity 200ms var(--ease-out);
  }
  .stack.loading {
    opacity: 0.7;
  }
  .rangebar {
    position: sticky;
    top: calc(var(--safe-top) + var(--nav-h));
    z-index: 6;
    margin: -4px calc(-1 * var(--margin-r)) var(--sp-3) calc(-1 * var(--margin));
    padding: 4px var(--margin-r) 8px var(--margin);
  }
  .rb-bg {
    position: absolute;
    inset: 0;
    opacity: 0;
    box-shadow: 0 0.5px 0 var(--separator);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .rangebar.stuck .rb-bg {
    opacity: 1;
  }
  .rb-in {
    position: relative;
  }
  .scrubbar {
    position: sticky;
    /* below the pinned range bar */
    top: calc(var(--safe-top) + var(--nav-h) + 52px);
    z-index: 5;
    height: 0;
    margin-bottom: calc(-1 * var(--gap));
    display: flex;
    justify-content: center;
    align-items: flex-start;
    pointer-events: none;
  }
  .pill {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    max-width: 100%;
    padding: 6px 14px 7px;
    border-radius: 16px;
    border: 0.5px solid var(--separator);
    box-shadow: var(--shadow-pop);
    opacity: 0;
    transform: translateY(-6px) scale(0.97);
    transition:
      opacity 160ms var(--ease-out),
      transform 220ms var(--ease-out);
  }
  .pill.show {
    opacity: 1;
    transform: none;
  }
  .pw {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
  }
  .pw em {
    font-style: normal;
    color: var(--label-3);
    margin-left: 6px;
  }
  .pv {
    display: flex;
    gap: 10px;
    font-size: var(--fs-caption1);
    color: var(--label-2);
    white-space: nowrap;
  }
  .pv span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .pv i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
  }
  :global([data-motion='reduce']) .pill {
    transition: opacity 120ms linear;
    transform: none;
  }
  .sum {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1px;
    background: var(--separator);
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .cell {
    background: var(--surface);
    padding: var(--sp-3) var(--card-pad);
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .k {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .v {
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    color: var(--label);
    line-height: 1.15;
  }
  .v small {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    margin-left: 4px;
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .s.neg {
    color: var(--bad);
  }
  .chart {
    /* the chart's y labels sit inside the plot, right-aligned to the content inset */
    margin-top: var(--sp-1);
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2) var(--sp-3);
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
  .sw {
    flex: none;
    display: block;
  }
  .legend i.hatch {
    opacity: 1;
    background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--label-3) 55%, transparent) 0 1.5px, transparent 1.5px 4px), color-mix(in srgb, var(--label-3) 12%, transparent);
  }
  .hint {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .coins {
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    font-size: var(--fs-subhead);
  }
  .coin {
    display: grid;
    grid-template-columns: 10px 1fr auto auto;
    align-items: center;
    gap: var(--sp-2);
  }
  .coin i {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .cn {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .dim {
    color: var(--label-3);
    min-width: 52px;
    text-align: right;
  }
  .note {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .note b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
</style>
