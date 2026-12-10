<!--
  Miner history: hashrate (with detected drops), temperatures vs the thermal guard, power and
  earnings rate over 1H–30D, plus a list of every hashrate drop with an AI "why".
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import AreaChart from '$lib/ui/AreaChart.svelte';
  import AIButton from '$lib/ui/AIButton.svelte';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte';
  import { overlays } from '$lib/core/overlays.svelte';
  import { caps } from '$lib/core/session.svelte';
  import { dayDate, duration, money, num, timeOfDay } from '$lib/core/format';
  import type { PageProps } from '$lib/router/routes';
  import type { MinerConfig, MinerHistory, MinerHistoryPoint, MinerHistoryRange, MinerStatus } from '$lib/types/miner';
  import type { IconName } from '$lib/ui/icons';
  import HashChart from './HashChart.svelte';
  import { prefs } from './prefs.svelte';
  import { ANOMALY_LABEL, ANOMALY_TONE, coinColor, detectAnomalies, downsample, hashNum, primaryCoin, totalHash, type Anomaly, type AnomalyKind, type Band } from './shared';

  let { params }: PageProps = $props();

  const RANGES: { value: MinerHistoryRange; label: string }[] = [
    { value: '1h', label: '1H' },
    { value: '6h', label: '6H' },
    { value: '24h', label: '24H' },
    { value: '7d', label: '7D' },
    { value: '30d', label: '30D' },
  ];
  const isRange = (r: string | undefined): r is MinerHistoryRange => !!r && RANGES.some((x) => x.value === r);
  $effect(() => {
    if (isRange(params.range)) prefs.historyRange = params.range;
  });
  const range = $derived(prefs.historyRange);

  const st = topic<MinerStatus>('miner');
  const unit = $derived(primaryCoin(st.value)?.display_unit ?? 'MH/s');

  let reduceCfg = $state<number | null>(null);
  $effect(() => {
    api
      .get<MinerConfig>('/miner/config')
      .then((c) => (reduceCfg = c.thermal.gpu_reduce_c))
      .catch(() => {});
  });
  const reduceC = $derived(st.value?.thermal_gpu.reduce_c ?? reduceCfg ?? 85);
  const stopC = $derived(st.value?.thermal_gpu.stop_c ?? null);

  let hist = $state<MinerHistory | null>(null);
  let err = $state<string | null>(null);
  let loading = $state(false);
  let reqId = 0;
  async function load(r: MinerHistoryRange) {
    const id = ++reqId;
    loading = true;
    err = null;
    try {
      const h = await api.get<MinerHistory>('/miner/history', { query: { range: r } });
      if (id === reqId) hist = h;
    } catch (e) {
      if (id === reqId) err = (e as Error).message;
    } finally {
      if (id === reqId) loading = false;
    }
  }
  $effect(() => {
    const r = range;
    load(r);
    const every = r === '1h' || r === '6h' ? 30e3 : r === '24h' ? 120e3 : 0;
    if (!every) return;
    const iv = setInterval(() => load(r), every);
    return () => clearInterval(iv);
  });

  const pts = $derived(hist?.points ?? []);
  const N = 220;
  const xs = $derived(downsample(pts, N, (p) => p.ts));
  const xLabel = $derived.by(() => {
    const span = hist ? hist.to_ms - hist.from_ms : 0;
    const t = xs.map((x) => x.v);
    return (i: number) => {
      const ts = t[Math.min(t.length - 1, Math.max(0, i))];
      if (ts == null) return '';
      return span > 36 * 3600e3 ? `${dayDate(ts)} ${timeOfDay(ts)}` : timeOfDay(ts);
    };
  });
  const series = (pick: (p: MinerHistoryPoint) => number | undefined) => {
    // carry the last known value through gaps so lines don't dive to zero
    let last = 0;
    return downsample(pts, N, (p) => {
      const v = pick(p);
      if (v != null) last = v;
      return v ?? last;
    }).map((x) => x.v);
  };

  const anomalies = $derived(hist ? detectAnomalies(pts, hist.step_s, reduceC) : []);
  const bands = $derived<Band[]>(
    pts.length > 1 ? anomalies.map((a) => ({ f0: a.i0 / (pts.length - 1), f1: (a.i1 + 1) / (pts.length - 1), tone: ANOMALY_TONE[a.kind] })) : [],
  );

  const hashV = $derived(pts.map((p) => totalHash(p)));
  const coinsIn = $derived([...new Set(pts.flatMap((p) => Object.keys(p.hashrate ?? {})))]);
  const gpuT = $derived(series((p) => p.gpu_temp_c));
  const cpuT = $derived(series((p) => p.cpu_temp_c));
  const powerV = $derived(series((p) => (totalHash(p) > 0 ? p.power_w : 0)));
  const netV = $derived(series((p) => (totalHash(p) > 0 ? p.net_daily_usd : 0)));
  const grossV = $derived(series((p) => (totalHash(p) > 0 ? p.est_daily_usd : 0)));
  const hasCpu = $derived(pts.some((p) => p.cpu_temp_c != null));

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
    const stepS = hist.step_s;
    const on = pts.filter((p) => totalHash(p) > 0);
    const avg = on.length ? on.reduce((s, p) => s + totalHash(p), 0) / on.length : 0;
    const miningS = on.length * stepS;
    const gross = on.reduce((s, p) => s + ((p.est_daily_usd ?? 0) * stepS) / 86400, 0);
    const net = on.reduce((s, p) => s + ((p.net_daily_usd ?? 0) * stepS) / 86400, 0);
    const kwh = on.reduce((s, p) => s + ((p.power_w ?? 0) * stepS) / 3.6e6, 0);
    const shares = coinsIn.reduce((s, c) => s + sharesIn(pts, c), 0);
    const temps = on.map((p) => p.gpu_temp_c).filter((v): v is number => v != null);
    const peakT = temps.length ? Math.max(...temps) : null;
    const avgT = temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null;
    const hot = on.filter((p) => (p.gpu_temp_c ?? 0) >= reduceC - 2).length * stepS;
    return { avg, miningS, up: on.length / pts.length, gross, net, kwh, shares, peakT, avgT, hot };
  });

  const byCoin = $derived(
    coinsIn.map((id) => {
      const on = pts.filter((p) => (p.hashrate?.[id] ?? 0) > 0);
      const c = st.value?.coins.find((x) => x.id === id);
      return { id, name: c?.name ?? id.toUpperCase(), unit: c?.display_unit ?? unit, avg: on.length ? on.reduce((s, p) => s + (p.hashrate?.[id] ?? 0), 0) / on.length : 0, mins: Math.round((on.length * (hist?.step_s ?? 30)) / 60), shares: sharesIn(pts, id) };
    }),
  );

  const KIND_ICON: Record<AnomalyKind, IconName> = { thermal: 'thermometer', dip: 'activity', outage: 'error' };
  const KIND_TINT = { thermal: 'warn', dip: 'accent', outage: 'bad' } as const;
  const when = (a: Anomaly) => (hist && hist.to_ms - hist.from_ms > 36 * 3600e3 ? `${dayDate(a.start)}, ${timeOfDay(a.start)}` : timeOfDay(a.start));
  function why(a: Anomaly) {
    overlays.openExplain(
      {
        topic: 'miner.anomaly',
        title: ANOMALY_LABEL[a.kind],
        data: { kind: a.kind, when: when(a), minutes: a.minutes, depth_pct: Math.round(a.depth * 100), gpu_peak_c: a.gpuPeak, reduce_c: reduceC, baseline: `${hashNum(a.baseline, unit)} ${unit}`, low: `${hashNum(a.low, unit)} ${unit}` },
      },
      `Why did my hashrate drop at ${when(a)}?`,
    );
  }

  const aiData = $derived(
    summary
      ? {
          range,
          avg_hashrate: `${hashNum(summary.avg, unit)} ${unit}`,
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
  const fmtT = (v: number) => `${Math.round(v)}°`;
  const fmtW = (v: number) => `${Math.round(v)} W`;
  const fmtUsd = (v: number) => `$${v.toFixed(v >= 10 ? 0 : 2)}`;
</script>

<Page title="History" onrefresh={() => load(range)}>
  {#snippet actions()}
    {#if aiData}<AIButton context={{ topic: 'miner.history', title: 'Miner History', data: aiData }} question="Summarize how my miner did over this period" />{/if}
  {/snippet}
  {#snippet header()}
    <Segmented options={RANGES} value={range} onchange={(v) => (prefs.historyRange = v)} label="Range" />
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="No Miner on This PC" body="The agent on this PC doesn't include the miner module." />
  {:else if err && !hist}
    <EmptyState icon="warning" tone="bad" title="Couldn't Load History" body={err}>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={() => load(range)}>Try Again</Button>{/snippet}
    </EmptyState>
  {:else if !hist}
    <div class="stack">
      <Skeleton h="112px" r="var(--r-card)" />
      <Skeleton h="240px" r="var(--r-card)" />
      <Skeleton h="200px" r="var(--r-card)" />
    </div>
  {:else if !summary || summary.miningS === 0}
    <div class="stack">
      <EmptyState icon="history" title="No Mining in This Period" body="Nothing was mined in the selected range. Pick a longer range or start the miner." />
    </div>
  {:else}
    <div class="stack" class:loading>
      <!-- summary -->
      <div class="sum">
        <div class="cell">
          <span class="k">Avg Hashrate</span>
          <span class="v num">{hashNum(summary.avg, unit)}<small>{unit}</small></span>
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
      <Card title="Hashrate" icon="chart" tint="warn" meta={anomalies.length ? `${anomalies.length} drop${anomalies.length > 1 ? 's' : ''}` : 'Steady'}>
        <div class="chart">
          <HashChart values={hashV} times={pts.map((p) => p.ts)} {unit} {bands} height={190} />
        </div>
        <div class="legend">
          <span><i class="line" style="background:var(--warn)"></i>Hashrate</span>
          <span><i class="line dash"></i>Average</span>
          {#each [...new Set(anomalies.map((a) => a.kind))] as k (k)}
            <span><i style="background:var(--{ANOMALY_TONE[k]})"></i>{ANOMALY_LABEL[k]}</span>
          {/each}
        </div>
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
      <Card title="Temperatures" icon="thermometer" tint="bad" meta={summary.peakT != null ? `Peak ${Math.round(summary.peakT)}°` : undefined}>
        <div class="chart">
          <AreaChart
            height={150}
            min={30}
            max={Math.max(stopC ?? reduceC + 5, ...gpuT) + 2}
            format={fmtT}
            xLabel={xLabel}
            label="GPU and CPU temperature"
            series={[
              { values: gpuT, color: 'var(--bad)', label: 'GPU' },
              ...(hasCpu ? [{ values: cpuT, color: 'var(--cool)', label: 'CPU', fill: false }] : []),
              { values: gpuT.map(() => reduceC), color: 'var(--warn)', label: 'Eases off', dashed: true, fill: false },
            ]}
          />
        </div>
        <div class="legend">
          <span><i class="line" style="background:var(--bad)"></i>GPU</span>
          {#if hasCpu}<span><i class="line" style="background:var(--cool)"></i>CPU</span>{/if}
          <span><i class="line dash warn"></i>Guard eases off at {reduceC}°</span>
        </div>
        <p class="note">
          {#if summary.hot > 0}
            The GPU spent <b>{duration(summary.hot, 1)}</b> within 2° of the guard limit. Averaging <b class="num">{summary.avgT != null ? Math.round(summary.avgT) : '–'}°</b> while mining.
          {:else}
            Comfortably below the guard the whole time, averaging <b class="num">{summary.avgT != null ? Math.round(summary.avgT) : '–'}°</b> while mining.
          {/if}
        </p>
      </Card>

      <!-- power -->
      <Card title="Power" icon="bolt" tint="warn" meta={`${num(summary.kwh, 2)} kWh`}>
        <div class="chart">
          <AreaChart height={120} format={fmtW} {xLabel} label="Miner power draw" series={[{ values: powerV, color: 'var(--warn)', label: 'Power' }]} />
        </div>
      </Card>

      <!-- earnings rate -->
      <Card title="Earnings Rate" icon="dollar" tint="good" meta="per day">
        <div class="chart">
          <AreaChart
            height={120}
            format={fmtUsd}
            {xLabel}
            label="Projected earnings per day"
            series={[
              { values: grossV, color: 'var(--good)', label: 'Gross', fill: false, dashed: true },
              { values: netV, color: 'var(--good)', label: 'After power', fill: true },
            ]}
          />
        </div>
        <div class="legend">
          <span><i class="line" style="background:var(--good)"></i>After electricity</span>
          <span><i class="line dash good"></i>Gross</span>
        </div>
      </Card>

      <!-- drops -->
      <ListGroup header="Hashrate Drops" footer="Drops are found by comparing each sample against the median of the healthy minutes before it. Tap one to ask why it happened.">
        {#if anomalies.length}
          {#each [...anomalies].reverse() as a (a.start)}
            <ListRow
              title={ANOMALY_LABEL[a.kind]}
              subtitle={`${when(a)} · ${a.minutes} min${a.gpuPeak != null && a.kind === 'thermal' ? ` · GPU ${Math.round(a.gpuPeak)}°` : ''}`}
              value={a.kind === 'outage' ? 'Stopped' : `−${Math.round(a.depth * 100)}%`}
              icon={KIND_ICON[a.kind]}
              iconTint={KIND_TINT[a.kind]}
              onclick={() => why(a)}
            />
          {/each}
        {:else}
          <ListRow title="No Drops" subtitle="Hashrate held steady through this period" icon="check-circle" iconTint="good" chevron={false} />
        {/if}
      </ListGroup>
    </div>
  {/if}
</Page>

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
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.03em;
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
  }
  .s.neg {
    color: var(--bad);
  }
  .chart {
    margin-right: calc(-1 * var(--card-pad) + 6px);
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
  .legend i.line {
    height: 3px;
    width: 12px;
    border-radius: 2px;
    opacity: 1;
  }
  .legend i.dash {
    height: 0;
    width: 12px;
    border-radius: 0;
    background: none;
    border-top: 2px dashed var(--label-3);
    opacity: 1;
  }
  .legend i.dash.warn {
    border-color: var(--warn);
  }
  .legend i.dash.good {
    border-color: var(--good);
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
