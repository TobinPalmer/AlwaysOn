<!--
  Hashrate-drop detail sheet (History + home). Shows when it happened, how long and how deep it
  was, the hashrate + GPU temperature around it (two stacked charts sharing one crosshair) and a
  deterministic "likely cause" from the signals the agent already has:
    thermal guard  — GPU within 2 °C of the reduce threshold / "GPU hot" timeline entry
    driver reset   — CUDA / TDR / device-lost lines in the miner log
    rules / game   — "Mining paused: …" timeline entry
    miner restart  — exited / unresponsive / config-change restart
    pool reconnect — "pool disconnected" timeline entry or stratum reconnect lines in the log
  Only when none of those line up does it offer "Ask AI Why" (streams POST /ai/ask, topic
  miner.anomaly, with confirmable action chips).

  Props
    open      bindable — show/hide
    drop      Anomaly from shared.detectAnomalies (or dropFromInfo() for an ongoing drop)
    points    the MinerHistoryPoint[] the anomaly indexes into (i0/i1)
    stepS     seconds per point
    unit      display unit, e.g. 'MH/s'
    coin      coin id for the log query (default 'prl')
    reduceC   thermal guard "eases off" threshold (default 85)
    live      the drop is still ongoing (coin.hashrate_drop_info)
    hotspotC  live GPU hotspot °C (history points carry no hotspot, so only shown when live)

  Usage
    <HashChart … {bands} onband={(_, i) => { drop = anomalies[i]; open = true; }} />
    <DropSheet bind:open {drop} {points} stepS={hist.step_s} {unit} {reduceC} />
-->
<script lang="ts" module>
  import type { MinerHistoryPoint, MinerLogLine } from '$lib/types/miner';
  import type { TimelineEntry } from '$lib/types/core';
  import type { IconName } from '$lib/ui/icons';
  import { api } from '$lib/core/api';
  import { getTimeline } from '$lib/core/timeline';
  import { totalHash, type Anomaly, type Tone } from './shared';

  export type CauseKind = 'thermal' | 'driver' | 'game' | 'rules' | 'restart' | 'pool' | 'unknown';
  export interface Evidence {
    ts: number;
    text: string;
    src: 'log' | 'timeline' | 'sensor';
  }
  export interface Cause {
    kind: CauseKind;
    title: string;
    body: string;
    icon: IconName;
    tone: Tone;
    evidence: Evidence[];
  }

  const RX = {
    driver: /cuda error|cuda_error|driver (reset|crash|stopped|timeout|timed out)|\bTDR\b|device (lost|removed|hung)|illegal memory|nvlddmkm|xid \d+/i,
    pool: /(connection|socket)[^|]*(lost|closed|reset|refused|timed? ?out)|reconnect|disconnected|pool[^|]*(unreachable|timeout|down)|latency spike/i,
    restart: /process exited|exited with code|crash(ed)?|segfault|unresponsive|restart(ing|ed)?|relaunch/i,
    gameHint: /game|\.exe|steam|epic|launcher/i,
  };

  /**
   * Correlate a drop with the agent's own signals. Deterministic: the first matching rule wins,
   * in order of how directly it causes a drop. `log`/`timeline` should already be windowed.
   */
  export function diagnose(drop: Anomaly, o: { reduceC: number; timeline: TimelineEntry[]; log: MinerLogLine[]; gpuPeak: number | null }): Cause {
    const tl = o.timeline;
    const hot = tl.filter((e) => /gpu hot|cooling level|thermal/i.test(e.title));
    if ((o.gpuPeak != null && o.gpuPeak >= o.reduceC - 2) || hot.length) {
      const peak = o.gpuPeak != null ? Math.round(o.gpuPeak) : null;
      return {
        kind: 'thermal',
        title: 'Thermal Guard Eased Off',
        body:
          peak != null
            ? `The GPU reached ${peak}°C${peak >= o.reduceC ? `, past` : `, within ${o.reduceC - peak}° of`} the ${o.reduceC}°C guard, so AlwaysOn slowed the miner until it cooled. This is the guard doing its job.`
            : `The thermal guard slowed the miner while the GPU was hot.`,
        icon: 'thermometer',
        tone: 'warn',
        evidence: [...(peak != null ? [{ ts: drop.start, text: `GPU peaked at ${peak}°C (guard ${o.reduceC}°C)`, src: 'sensor' as const }] : []), ...hot.map(tlEv)],
      };
    }
    const drv = o.log.filter((l) => RX.driver.test(l.line));
    if (drv.length)
      return {
        kind: 'driver',
        title: 'GPU Driver Reset',
        body: 'The graphics driver reset mid-run (a TDR), so the miner lost the GPU and had to start CUDA again. Frequent resets usually mean an unstable overclock or an outdated driver.',
        icon: 'gpu',
        tone: 'bad',
        evidence: drv.map(logEv),
      };
    const held = tl.filter((e) => /mining paused|paused:/i.test(e.title));
    if (held.length) {
      const reason = held[0].title.replace(/^.*paused:?\s*/i, '').trim();
      const game = RX.gameHint.test(reason);
      return {
        kind: game ? 'game' : 'rules',
        title: game ? 'A Game Launched' : 'Mining Rules Paused It',
        body: game
          ? `Your mining rules stepped the miner aside${reason ? ` for ${reason.replace(/^game running:\s*/i, '')}` : ''} so the game got the GPU. It resumed on its own when the rules were satisfied.`
          : `Your mining rules held the miner${reason ? ` (${reason})` : ''}. It resumed on its own when the rules were satisfied.`,
        icon: game ? 'gamepad' : 'pause',
        tone: 'neutral',
        evidence: held.map(tlEv),
      };
    }
    const rs = [...tl.filter((e) => RX.restart.test(e.title)).map(tlEv), ...o.log.filter((l) => RX.restart.test(l.line) || /config changed/i.test(l.line)).map(logEv)];
    if (rs.length) {
      const cfg = rs.some((e) => /config changed|settings/i.test(e.text));
      return {
        kind: 'restart',
        title: cfg ? 'Restarted for New Settings' : 'Miner Restarted',
        body: cfg
          ? 'You changed miner settings, so AlwaysOn restarted the miner. Hashrate dips while it reconnects and warms up.'
          : 'The miner process stopped responding or exited, and AlwaysOn restarted it. Hashrate is low while it reconnects and warms up.',
        icon: 'restart',
        tone: 'warn',
        evidence: rs.sort((a, b) => a.ts - b.ts),
      };
    }
    const pool = [...tl.filter((e) => /pool|disconnect/i.test(e.title)).map(tlEv), ...o.log.filter((l) => RX.pool.test(l.line)).map(logEv)];
    if (pool.length)
      return {
        kind: 'pool',
        title: 'Pool Reconnect',
        body: 'The connection to the mining pool dropped and the miner reconnected. Shares submitted during the gap were lost, so the pool-side hashrate dipped. Not a problem with your PC.',
        icon: 'wifi-off',
        tone: 'cool',
        evidence: pool.sort((a, b) => a.ts - b.ts),
      };
    return {
      kind: 'unknown',
      title: 'No Clear Cause',
      body: 'Nothing in the miner log, the timeline or the sensors lines up with this drop. The GPU stayed under the guard, the pool stayed connected and no rules paused the miner.',
      icon: 'info',
      tone: 'neutral',
      evidence: [],
    };
  }
  /**
   * The same evidence + rules as the sheet, fetched up front so the home banner can name the likely
   * cause in its subtitle ("Game launched", "GPU hit 86° · Thermal Guard eased off").
   */
  export async function dropCause(drop: Anomaly, o: { coin?: string; reduceC: number; signal?: AbortSignal }): Promise<Cause> {
    const w0 = drop.start - 60e3;
    const w1 = drop.end + 30e3;
    const coin = o.coin ?? 'prl';
    const [timeline, log] = await Promise.all([
      getTimeline({ source: 'miner', since: w0, before: w1, limit: 100 }, o.signal)
        .then((es) => es.filter((e) => e.source === 'miner' && e.ts >= w0 && e.ts <= w1))
        .catch(() => [] as TimelineEntry[]),
      api
        .get<{ lines: MinerLogLine[] }>('/miner/log', { query: { lines: 2000, coin }, signal: o.signal })
        .then((r) => r.lines.filter((l) => l.ts >= w0 && l.ts <= w1 && (!l.coin || l.coin === coin)))
        .catch(() => [] as MinerLogLine[]),
    ]);
    return diagnose(drop, { reduceC: o.reduceC, timeline, log, gpuPeak: drop.gpuPeak ?? null });
  }
  const tlEv = (e: TimelineEntry): Evidence => ({ ts: e.ts, text: e.title, src: 'timeline' });
  const logEv = (l: MinerLogLine): Evidence => ({ ts: l.ts, text: l.line, src: 'log' });

  /** Synthetic Anomaly for an ongoing drop reported by the agent (`coin.hashrate_drop_info`). */
  export function dropFromInfo(info: { since_ms: number; baseline: number; pct: number }, points: MinerHistoryPoint[], stepS: number, reduceC = 85, coin?: string, now = Date.now()): Anomaly {
    const n = points.length;
    let i0 = points.findIndex((p) => p.ts + stepS * 1000 > info.since_ms);
    if (i0 < 0) i0 = Math.max(0, n - 1);
    const i1 = Math.max(i0, n - 1);
    let gpuPeak: number | null = null;
    let low = Infinity;
    for (let i = i0; i <= i1 && i < n; i++) {
      const g = points[i].gpu_temp_c;
      if (g != null && (gpuPeak == null || g > gpuPeak)) gpuPeak = g;
      const h = totalHash(points[i], coin);
      if (h > 0 && h < low) low = h;
    }
    const depth = Math.max(0, Math.min(1, info.pct / 100));
    return {
      i0,
      i1,
      start: info.since_ms,
      end: now,
      depth,
      baseline: info.baseline,
      low: Number.isFinite(low) ? Math.min(low, info.baseline * (1 - depth)) : info.baseline * (1 - depth),
      kind: gpuPeak != null && gpuPeak >= reduceC - 2 ? 'thermal' : 'dip',
      gpuPeak,
      minutes: Math.max(1, Math.round((now - info.since_ms) / 60000)),
    };
  }
</script>

<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { ask, type ProposedAction } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { ago, duration, timeOfDay } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import HashChart from './HashChart.svelte';
  import MinerChart, { dayWord } from './MinerChart.svelte';
  import { ANOMALY_LABEL, ANOMALY_TONE, hashNum, toneVar } from './shared';

  interface Props {
    open?: boolean;
    drop: Anomaly | null;
    points: MinerHistoryPoint[];
    stepS: number;
    unit: string;
    coin?: string;
    reduceC?: number;
    live?: boolean;
    hotspotC?: number | null;
    onclose?: () => void;
  }
  let { open = $bindable(false), drop, points, stepS, unit, coin = 'prl', reduceC = 85, live = false, hotspotC = null, onclose }: Props = $props();

  // ----- window around the drop -----
  const win = $derived.by(() => {
    if (!drop || !points.length) return null;
    const n = points.length;
    const len = drop.i1 - drop.i0 + 1;
    const pad = Math.max(8, len * 2);
    const a = Math.max(0, drop.i0 - pad);
    const z = Math.min(n - 1, drop.i1 + pad);
    const slice = points.slice(a, z + 1);
    const m = Math.max(1, slice.length - 1);
    return {
      slice,
      times: slice.map((p) => p.ts),
      hash: slice.map((p) => totalHash(p)),
      gpu: slice.map((p) => p.gpu_temp_c ?? null),
      band: { f0: (drop.i0 - a) / m, f1: Math.min(1, (drop.i1 + 1 - a) / m), tone: ANOMALY_TONE[drop.kind] },
    };
  });
  let scrub = $state<number | null>(null);

  const during = $derived.by(() => {
    if (!drop) return { avg: null as number | null, peak: null as number | null };
    let s = 0;
    let k = 0;
    let peak: number | null = null;
    for (let i = drop.i0; i <= drop.i1 && i < points.length; i++) {
      const g = points[i]?.gpu_temp_c;
      if (g == null) continue;
      s += g;
      k++;
      if (peak == null || g > peak) peak = g;
    }
    return { avg: k ? s / k : null, peak: peak ?? drop.gpuPeak };
  });

  // ----- evidence (timeline + miner log around the drop) -----
  let tl = $state<TimelineEntry[] | null>(null);
  let log = $state<MinerLogLine[] | null>(null);
  let logFrom = $state<number | null>(null);
  let evErr = $state(false);
  let ctrl: AbortController | null = null;

  $effect(() => {
    const d = drop;
    if (!open || !d) return;
    const c = new AbortController();
    tl = null;
    log = null;
    logFrom = null;
    evErr = false;
    const w0 = d.start - 60e3;
    const w1 = d.end + 30e3;
    getTimeline({ source: 'miner', since: w0, before: w1, limit: 100 }, c.signal)
      .then((es) => (tl = es.filter((e) => e.source === 'miner' && e.ts >= w0 && e.ts <= w1)))
      .catch(() => {
        if (!c.signal.aborted) tl = [];
      });
    api
      .get<{ lines: MinerLogLine[] }>('/miner/log', { query: { lines: 2000, coin }, signal: c.signal })
      .then((r) => {
        logFrom = r.lines[0]?.ts ?? null;
        log = r.lines.filter((l) => l.ts >= w0 && l.ts <= w1 && (!l.coin || l.coin === coin));
      })
      .catch(() => {
        if (c.signal.aborted) return;
        evErr = true;
        log = [];
      });
    return () => c.abort();
  });

  const ready = $derived(tl != null && log != null);
  const cause = $derived(drop && ready ? diagnose(drop, { reduceC, timeline: tl ?? [], log: log ?? [], gpuPeak: during.peak }) : null);
  /** the log ring doesn't reach back to the drop, so absence of log lines proves nothing */
  const logShort = $derived(!!drop && logFrom != null && logFrom > drop.start - 60e3);

  // ----- AI (ambiguous only) -----
  let tw = $state<Typewriter | null>(null);
  let aiErr = $state<string | null>(null);
  let actions = $state<ProposedAction[]>([]);
  $effect(() => {
    void drop;
    if (!open) {
      ctrl?.abort();
      return;
    }
    tw = null;
    aiErr = null;
    actions = [];
  });

  async function askWhy() {
    if (!drop) return;
    haptic('light');
    ctrl?.abort();
    ctrl = new AbortController();
    const t = new Typewriter();
    tw = t;
    aiErr = null;
    actions = [];
    const d = drop;
    try {
      const data = {
        kind: d.kind,
        when: whenLong,
        minutes: d.minutes,
        ongoing: live,
        depth_pct: Math.round(d.depth * 100),
        baseline: `${hashNum(d.baseline, unit)} ${unit}`,
        low: `${hashNum(d.low, unit)} ${unit}`,
        gpu_peak_c: during.peak != null ? Math.round(during.peak) : null,
        gpu_avg_c: during.avg != null ? Math.round(during.avg) : null,
        hotspot_c: live ? hotspotC : null,
        reduce_c: reduceC,
        checked: ['thermal guard', 'driver errors in log', 'mining rules', 'miner restarts', 'pool reconnects'],
        evidence_found: false,
        log_covers_window: !logShort,
      };
      const q = `Why did my hashrate drop ${Math.round(d.depth * 100)}% ${live ? 'just now' : `at ${whenLong}`}? Nothing obvious shows in the log or timeline.`;
      for await (const piece of ask(q, { topic: 'miner.anomaly', title: ANOMALY_LABEL[d.kind], data }, ctrl.signal, { onActions: (a) => (actions = a) })) t.push(piece);
    } catch (e) {
      if ((e as Error).name !== 'AbortError' && !ctrl?.signal.aborted) {
        aiErr = (e as Error).message || 'The assistant is unavailable right now.';
        haptic('error');
      }
    } finally {
      t.end();
    }
  }

  // ----- text -----
  const span = $derived(drop ? drop.end - drop.start : 0);
  const at = (t: number) => {
    const w = dayWord(t);
    return w ? `${w} ${timeOfDay(t)}` : timeOfDay(t);
  };
  const whenLong = $derived(drop ? at(drop.start) : '');
  const subtitle = $derived(drop ? (live ? `Since ${at(drop.start)} · ongoing` : `${at(drop.start)} – ${timeOfDay(drop.end)}`) : '');
  const depthPct = $derived(drop ? Math.round(drop.depth * 100) : 0);
  const hFmt = (v: number) => `${hashNum(v, unit)}`;
  const tFmt = (v: number) => `${Math.round(v)}°C`;

  function go(path: string) {
    haptic('tick');
    open = false;
    nav.push(path);
  }
</script>

<Sheet bind:open title={drop ? ANOMALY_LABEL[drop.kind] : 'Hashrate Drop'} {subtitle} detents={['medium', 'large']} {onclose} class="dropsheet">
  {#if drop}
    <!-- hero -->
    <div class="hero">
      <div class="big num" style="color:{toneVar(ANOMALY_TONE[drop.kind])}">{drop.kind === 'outage' ? 'Stopped' : `−${depthPct}%`}</div>
      <div class="hs num">
        {hFmt(drop.baseline)} → <b>{hFmt(drop.low)}</b>
        {unit}
      </div>
      <div class="hm">{live ? `Ongoing for ${duration(span / 1000, 1)}` : `${duration(Math.max(60, span / 1000), 2)} · ${ago(drop.end)}`}</div>
    </div>

    <!-- charts around the drop (shared crosshair) -->
    {#if win && win.slice.length > 2}
      <section class="card">
        <h3 class="ct">Hashrate</h3>
        <HashChart values={win.hash} times={win.times} {unit} bands={[win.band]} height={128} bind:scrub label="Hashrate around the drop" />
        {#if win.gpu.some((v) => v != null)}
          <h3 class="ct gap">GPU Temperature</h3>
          <MinerChart
            series={[{ values: win.gpu, color: 'var(--bad)', label: 'GPU', fill: true }]}
            times={win.times}
            height={104}
            unit="°C"
            format={tFmt}
            refs={[{ value: reduceC, color: 'var(--warn)', label: 'Guard', dashed: true }]}
            bands={[win.band]}
            bind:scrub
            label="GPU temperature around the drop"
          />
        {/if}
      </section>
    {/if}

    <!-- facts -->
    <div class="grid">
      <div class="cell">
        <span class="k">Started</span>
        <span class="v num">{timeOfDay(drop.start)}</span>
        <span class="s">{dayWord(drop.start) || ago(drop.start)}</span>
      </div>
      <div class="cell">
        <span class="k">Lasted</span>
        <span class="v num">{duration(Math.max(60, span / 1000), 1)}</span>
        <span class="s">{live ? 'Still low' : `Recovered ${timeOfDay(drop.end)}`}</span>
      </div>
      <div class="cell">
        <span class="k">Depth</span>
        <span class="v num">−{depthPct}%</span>
        <span class="s num">vs {hFmt(drop.baseline)} {unit} baseline</span>
      </div>
      <div class="cell">
        <span class="k">GPU Peak</span>
        <span class="v num" class:hot={during.peak != null && during.peak >= reduceC - 2}>{during.peak != null ? `${Math.round(during.peak)}°C` : '–'}</span>
        <span class="s num">
          {#if live && hotspotC != null}Hotspot {Math.round(hotspotC)}°C · guard {reduceC}°{:else if during.avg != null}Avg {Math.round(during.avg)}° · guard {reduceC}°{:else}Guard {reduceC}°C{/if}
        </span>
      </div>
    </div>

    <!-- likely cause -->
    <section class="card cause" aria-live="polite">
      <h3 class="ct">Likely Cause</h3>
      {#if !cause}
        <div class="row">
          <Skeleton w="36px" h="36px" r="50%" />
          <div class="grow"><Skeleton h="16px" w="55%" /><Skeleton h="12px" lines={2} /></div>
        </div>
      {:else}
        <div class="row">
          <span class="ic" style="--t:{toneVar(cause.tone)}"><Icon name={cause.icon} size={18} stroke={2} /></span>
          <div class="grow">
            <div class="cn">{cause.title}</div>
            <p class="cb">{cause.body}</p>
          </div>
        </div>
        {#if cause.evidence.length}
          <ul class="ev" aria-label="Evidence">
            {#each cause.evidence.slice(0, 4) as e, i (i)}
              <li>
                <span class="et num">{e.src === 'sensor' ? 'sensor' : timeOfDay(e.ts)}</span>
                <span class="el" class:mono={e.src === 'log'}>{e.text}</span>
              </li>
            {/each}
          </ul>
        {/if}
        {#if cause.kind === 'unknown'}
          {#if logShort || evErr}
            <p class="fine">{evErr ? "Couldn't read the miner log, so only the timeline and sensors were checked." : `The miner log only goes back to ${at(logFrom ?? 0)}, so it can't be checked for this drop.`}</p>
          {/if}
          {#if !tw}
            <div class="askrow"><Button variant="tinted" icon="sparkle" onclick={askWhy}>Ask AI Why</Button></div>
          {:else}
            <div class="ai">
              <div class="aih"><Icon name="sparkle" size={14} stroke={2} /> AI explanation</div>
              {#if aiErr}
                <p class="err"><Icon name="warning" size={15} stroke={2} /> {aiErr}</p>
                <div class="askrow"><Button variant="gray" size="sm" icon="refresh" onclick={askWhy}>Try Again</Button></div>
              {:else if !tw.shown}
                <div aria-label="Thinking"><Skeleton h="12px" lines={3} delay={0} /></div>
              {:else}
                <div class="answer" class:typing={!tw.done}>{@html md(tw.shown)}</div>
                {#if tw.done && actions.length}<ProposalChips {actions} />{/if}
              {/if}
            </div>
          {/if}
        {/if}
      {/if}
    </section>

    <ListGroup>
      <ListRow title="Open Miner Log" subtitle={`Lines around ${timeOfDay(drop.start)}`} icon="terminal" iconTint="neutral" onclick={() => go('miner/log')} />
      {#if cause?.kind === 'thermal'}
        <ListRow title="Run Cooler" subtitle="Find a quieter, cooler setting in Optimize" icon="wand" iconTint="accent" onclick={() => go('miner/optimize')} />
        <ListRow title="Thermal Guard" subtitle={`Eases off at ${reduceC}°C`} icon="thermometer" iconTint="warn" onclick={() => go('miner/config')} />
      {:else if cause?.kind === 'game' || cause?.kind === 'rules'}
        <ListRow title="Mining Rules" subtitle="When the miner steps aside" icon="settings" iconTint="neutral" onclick={() => go('miner/config')} />
      {:else if cause?.kind === 'pool'}
        <ListRow title="Pool Settings" subtitle="Try the pool's nearest region" icon="wifi" iconTint="cool" onclick={() => go('miner/config')} />
      {/if}
    </ListGroup>
  {/if}
</Sheet>

<style>
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 2px;
    padding: var(--sp-2) 0 var(--sp-4);
  }
  .big {
    font-size: var(--fs-large);
    font-weight: var(--w-bold);
    line-height: 1.1;
    letter-spacing: -0.01em;
  }
  .hs {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .hs b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .hm {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .card {
    background: var(--surface);
    border-radius: var(--r-card);
    padding: var(--sp-3) var(--card-pad);
    margin-bottom: var(--gap);
  }
  .ct {
    margin: 0 0 var(--sp-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .ct.gap {
    margin-top: var(--sp-3);
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1px;
    background: var(--separator);
    border-radius: var(--r-card);
    overflow: hidden;
    margin-bottom: var(--gap);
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
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    color: var(--label);
    line-height: 1.2;
  }
  .v.hot {
    color: var(--warn);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .row {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
  }
  .grow {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ic {
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--t);
    background: color-mix(in srgb, var(--t) 16%, transparent);
  }
  .cn {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .cb {
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.4;
    text-wrap: pretty;
  }
  .ev {
    list-style: none;
    margin: var(--sp-3) 0 0;
    padding: var(--sp-2) 0 0;
    border-top: 0.5px solid var(--separator);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ev li {
    display: grid;
    grid-template-columns: 64px 1fr;
    gap: var(--sp-2);
    font-size: var(--fs-footnote);
    line-height: 1.35;
  }
  .et {
    color: var(--label-3);
  }
  .el {
    color: var(--label);
    overflow-wrap: anywhere;
  }
  .el.mono {
    font-family: var(--font-mono);
    font-size: 0.92em;
  }
  .fine {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .askrow {
    margin-top: var(--sp-3);
    display: flex;
  }
  .ai {
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .aih {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--accent);
    margin-bottom: var(--sp-2);
  }
  .answer {
    font-size: var(--fs-subhead);
    line-height: 1.5;
    color: var(--label);
    text-wrap: pretty;
  }
  .answer :global(p + p) {
    margin-top: 0.7em;
  }
  .answer :global(strong) {
    font-weight: var(--w-semibold);
  }
  .err {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--bad);
    font-size: var(--fs-subhead);
  }
</style>
