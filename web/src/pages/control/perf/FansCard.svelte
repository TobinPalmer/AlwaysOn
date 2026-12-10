<!--
  Live fans: per fan a spinning glyph (speed ∝ RPM, paused offscreen / reduced motion), RPM, a
  sparkline that starts on the first sample (history is padded), and under it the matching chip's
  package power and clock (topic `perf.sensors`, falling back to the system sample).
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import FanGlyph from './FanGlyph.svelte';
  import { FAN_LABEL, type RpmTable } from '../curve';
  import type { FanId, GpuMode, SystemSample } from '$lib/types/system';
  import type { PerfSensors } from './types';

  interface Props {
    sys: SystemSample | null;
    sensors: PerfSensors | null;
    stale?: boolean;
    gpuMode?: GpuMode | null;
    rpm: Record<FanId, RpmTable>;
  }
  let { sys, sensors, stale = false, gpuMode = null, rpm }: Props = $props();

  const MIN_POINTS = 16;
  const fanRpm = (id: FanId) => sys?.fans.find((f) => f.name.toLowerCase().includes(id))?.rpm ?? null;
  const maxRpm = (id: FanId) => rpm[id]?.[rpm[id].length - 1]?.[1] || 6400;

  let hist = $state<Record<FanId, number[]>>({ cpu: [], gpu: [] });
  let lastTs = 0;
  $effect(() => {
    const s = sys;
    if (!s || s.ts === lastTs) return;
    lastTs = s.ts;
    const c = fanRpm('cpu');
    const g = fanRpm('gpu');
    hist = {
      cpu: c == null ? hist.cpu : [...hist.cpu, c].slice(-48),
      gpu: g == null ? hist.gpu : [...hist.gpu, g].slice(-48),
    };
  });
  // pad on the left with the first reading so the line is there from the very first sample
  const padded = (h: number[]) => (h.length >= MIN_POINTS ? h : [...Array(MIN_POINTS - h.length).fill(h[0] ?? 0), ...h]);

  const temp = (id: FanId) => (id === 'cpu' ? (sys?.cpu.temp_c ?? null) : (sys?.gpu?.[0]?.temp_c ?? null));
  const watts = (id: FanId) => (id === 'cpu' ? (sensors?.cpu_w ?? null) : (sensors?.gpu_w ?? sys?.gpu?.[0]?.power_w ?? null));
  const mhz = (id: FanId) => (id === 'cpu' ? (sensors?.cpu_mhz ?? sys?.cpu.freq_mhz ?? null) : (sensors?.gpu_mhz ?? sys?.gpu?.[0]?.clock_mhz ?? null));
  const gpuOff = $derived(gpuMode === 'eco');
  const ghz = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(2)}` : `${Math.round(n)}`);
  const aiCtx = $derived({
    topic: 'fans',
    title: 'Fans',
    data: { gpu_mode: gpuMode, ...Object.fromEntries((['cpu', 'gpu'] as const).map((id) => [id, { rpm: fanRpm(id), temp_c: temp(id), package_w: watts(id), clock_mhz: mhz(id) }])) },
    followups: ['Why are the fans this loud?', 'Is this temperature safe?', 'How can I make it quieter?'],
  });
</script>

<Card title="Fans" icon="fan" tint="cool" {stale} ai={aiCtx}>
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
            <Sparkline data={padded(hist[id])} color={id === 'cpu' ? 'var(--accent)' : 'var(--cool)'} height={30} min={0} max={maxRpm(id)} fill />
          </div>
          <div class="lvl {id}" aria-hidden="true"><i style="transform:scaleX({Math.min(1, (r ?? 0) / maxRpm(id))})"></i></div>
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
          <Skeleton w="70%" h={30} r="8px" />
          <Skeleton h={30} r="6px" />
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
    font-size: var(--fs-title1);
    line-height: 1.1;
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
  .lvl {
    height: 4px;
    border-radius: var(--r-pill);
    background: var(--fill-2);
    overflow: hidden;
  }
  .lvl i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
    transform-origin: left;
    transition: transform 900ms var(--ease-out);
  }
  .lvl.gpu i {
    background: var(--cool);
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
