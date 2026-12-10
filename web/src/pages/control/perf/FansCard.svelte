<!--
  Live fans: per fan a spinning glyph (speed ∝ RPM, paused offscreen / reduced motion), the current
  RPM as a large tabular numeral over one sparkline of the last ~3 minutes of RPM, then the matching
  chip's package power and clock (topic `perf.sensors`, falling back to the system sample). The header
  button opens the AI curve designer.
  The sparkline is seeded on mount from GET /system/history (the same 2 s ring Home's trend uses).
  History points carry temperatures but no fan speed yet, so each point's RPM is estimated through
  the active curve + RPM table and scaled so the newest estimate meets the live reading; a future
  per-point `cpu_fan_rpm` / `gpu_fan_rpm` is used as-is when present. Live samples append after.
  `temps` (shared with the curve editor's "now" marker) keeps both views on one sensor value.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import FanGlyph from './FanGlyph.svelte';
  import { api } from '$lib/core/api';
  import { FAN_LABEL, curveAt, rpmAt, type RpmTable } from '../curve';
  import type { CurvePoint, FanId, GpuMode, HistPoint, SystemSample } from '$lib/types/system';
  import type { PerfSensors } from './types';

  interface Props {
    sys: SystemSample | null;
    sensors: PerfSensors | null;
    stale?: boolean;
    gpuMode?: GpuMode | null;
    rpm: Record<FanId, RpmTable>;
    /** active fan curves, used to estimate RPM for the seeded history */
    curves?: Partial<Record<FanId, CurvePoint[] | null>>;
    /** live temperature per fan's sensor (same value the curve editor marks as "now") */
    temps?: Partial<Record<FanId, number | null>>;
    /** opens the AI fan-curve designer (header button hidden when absent) */
    ondesign?: () => void;
    designDisabled?: boolean;
  }
  let { sys, sensors, stale = false, gpuMode = null, rpm, curves = {}, temps, ondesign, designDisabled = false }: Props = $props();

  const KEEP = 90; // 3 min at the 2 s cadence
  const MIN_POINTS = 8;
  const fanRpm = (id: FanId) => sys?.fans.find((f) => f.name.toLowerCase().includes(id))?.rpm ?? null;
  const maxRpm = (id: FanId) => rpm[id]?.[rpm[id].length - 1]?.[1] || 6400;

  type Pt = { ts: number; v: number };
  let live = $state.raw<Record<FanId, Pt[]>>({ cpu: [], gpu: [] });
  let seed = $state.raw<Record<FanId, Pt[]>>({ cpu: [], gpu: [] });
  let seedRaw = $state.raw<HistPoint[] | null>(null);
  let lastTs = 0;
  $effect(() => {
    const s = sys;
    if (!s || s.ts === lastTs) return;
    lastTs = s.ts;
    const c = fanRpm('cpu');
    const g = fanRpm('gpu');
    live = {
      cpu: c == null ? live.cpu : [...live.cpu, { ts: s.ts, v: c }].slice(-KEEP),
      gpu: g == null ? live.gpu : [...live.gpu, { ts: s.ts, v: g }].slice(-KEEP),
    };
  });

  // seed once from the system history ring (same source as Home's trend)
  $effect(() => {
    let gone = false;
    api
      .get<{ points?: HistPoint[] }>('/system/history', { query: { window_ms: 180_000, points: KEEP } })
      .then((r) => {
        if (gone) return;
        const pts = (r?.points ?? []).filter((p) => p && typeof p.ts === 'number');
        if (pts.length) seedRaw = pts;
      })
      .catch(() => {});
    return () => (gone = true);
  });

  /** estimated RPM for a history point: reported fan speed if the agent sends it, else temp → curve → RPM */
  function estimate(p: HistPoint, id: FanId): number | null {
    const reported = (p as unknown as Record<string, unknown>)[`${id}_fan_rpm`];
    if (typeof reported === 'number') return reported;
    const t = id === 'cpu' ? p.cpu_temp : p.gpu_temp;
    if (t == null) return null;
    const c = curves[id];
    // without a curve, fall back to a linear ramp from 40 °C (silent) to 95 °C (max)
    const pct = c?.length ? curveAt(c, t) : Math.max(0, Math.min(100, ((t - 40) / 55) * 100));
    return rpmAt(rpm[id], pct);
  }
  // build the seeded series once a live reading is in, scaling estimates to meet it
  const anchorCpu = $derived(live.cpu[0]?.v ?? null);
  const anchorGpu = $derived(live.gpu[0]?.v ?? null);
  $effect(() => {
    const pts = seedRaw;
    if (!pts) return;
    const anchor = { cpu: anchorCpu, gpu: anchorGpu };
    const out: Record<FanId, Pt[]> = { cpu: [], gpu: [] };
    for (const id of ['cpu', 'gpu'] as const) {
      const est = pts.map((p) => ({ ts: p.ts, v: estimate(p, id) })).filter((x): x is Pt => x.v != null);
      if (!est.length) continue;
      const now = anchor[id];
      const lastEst = est[est.length - 1].v;
      const k = now != null && lastEst > 0 ? Math.max(0.5, Math.min(2, now / lastEst)) : 1;
      const cap = maxRpm(id);
      out[id] = est.map((x) => ({ ts: x.ts, v: Math.max(0, Math.min(cap, Math.round(x.v * k))) }));
    }
    seed = out;
  });

  const series = (id: FanId) => {
    const l = live[id];
    const first = l[0]?.ts ?? Infinity;
    const merged = [...seed[id].filter((p) => p.ts < first), ...l].slice(-KEEP).map((p) => p.v);
    // very first paint with no history at all: hold the line at the first reading
    return merged.length >= MIN_POINTS || !merged.length ? merged : [...Array(MIN_POINTS - merged.length).fill(merged[0]), ...merged];
  };

  const temp = (id: FanId) => temps?.[id] ?? (id === 'cpu' ? (sys?.cpu.temp_c ?? null) : (sys?.gpu?.[0]?.temp_c ?? null));
  const watts = (id: FanId) => (id === 'cpu' ? (sensors?.cpu_w ?? null) : (sensors?.gpu_w ?? sys?.gpu?.[0]?.power_w ?? null));
  const mhz = (id: FanId) => (id === 'cpu' ? (sensors?.cpu_mhz ?? sys?.cpu.freq_mhz ?? null) : (sensors?.gpu_mhz ?? sys?.gpu?.[0]?.clock_mhz ?? null));
  const gpuOff = $derived(gpuMode === 'eco');
  const ghz = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(2)}` : `${Math.round(n)}`);
</script>

<Card title="Fans" icon="fan" tint="cool" {stale}>
  {#snippet accessory()}
    {#if ondesign}
      <Button size="sm" variant="tinted" icon="fan" onclick={ondesign} disabled={designDisabled}>Design Curve</Button>
    {/if}
  {/snippet}
  <div class="fans">
    {#each ['cpu', 'gpu'] as const as id (id)}
      {@const r = fanRpm(id)}
      {@const t = temp(id)}
      {@const w = watts(id)}
      {@const f = mhz(id)}
      <div class="fan">
        <div class="f-top">
          <FanGlyph rpm={r} size={22} class="glyph {id}" />
          <span class="f-name">{FAN_LABEL[id]}</span>
          {#if t != null}<span class="f-temp num">{Math.round(t)}°</span>{/if}
        </div>
        {#if sys}
          <div class="f-rpm metric">
            <NumberRoll value={r} format={(n) => Math.round(n).toLocaleString()} placeholder="—" /><small>RPM</small>
          </div>
          <div class="spark" aria-hidden="true">
            <Sparkline data={series(id)} color={id === 'cpu' ? 'var(--accent)' : 'var(--cool)'} height={36} min={0} max={maxRpm(id)} fill />
          </div>
          <dl class="chip">
            {#if id === 'gpu' && gpuOff}
              <div class="off"><dt>Discrete GPU</dt><dd>Off in Eco</dd></div>
            {:else}
              <div>
                <dt>Package</dt>
                <dd class="num">{#if w != null}<NumberRoll value={w} format={(n) => (n < 10 ? n.toFixed(1) : Math.round(n).toString())} /><small>W</small>{:else}—{/if}</dd>
              </div>
              <div>
                <dt>Clock</dt>
                <dd class="num">{#if f}<NumberRoll value={f} format={ghz} /><small>{f >= 1000 ? 'GHz' : 'MHz'}</small>{:else}—{/if}</dd>
              </div>
            {/if}
          </dl>
        {:else}
          <Skeleton w="70%" h={38} r="8px" />
          <Skeleton h={34} r="6px" />
          <Skeleton h={36} r="8px" />
        {/if}
      </div>
    {/each}
  </div>
</Card>

<style>
  .fans {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-5);
  }
  .fan {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .f-top {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .f-top :global(.glyph.cpu) {
    color: var(--accent);
  }
  .f-top :global(.glyph.gpu) {
    color: var(--cool);
  }
  .f-temp {
    margin-left: auto;
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .f-rpm {
    font-size: var(--fs-large);
    line-height: 1.05;
    font-variant-numeric: tabular-nums;
    display: flex;
    align-items: baseline;
    gap: 5px;
  }
  .f-rpm small,
  .chip small {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    font-family: var(--font-ui);
    letter-spacing: 0;
    font-weight: var(--w-semibold);
  }
  .spark {
    margin: 2px 0 0;
  }
  .chip {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-2);
    margin: 6px 0 0;
    padding-top: 8px;
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .chip > div {
    min-width: 0;
  }
  .chip .off {
    grid-column: 1 / -1;
  }
  .chip dt {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .chip dd {
    margin: 0;
    display: flex;
    align-items: baseline;
    gap: 3px;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .chip small {
    font-size: var(--fs-caption1);
  }
  .chip .off dd {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
</style>
