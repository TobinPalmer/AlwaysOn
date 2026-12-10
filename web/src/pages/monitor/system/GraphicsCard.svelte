<!--
  Graphics: load/temp/power/fan, VRAM and power draw, the media engines (NVENC / NVDEC), which GPU
  drives the screen (perf.gpu_mode: Eco / Optimus / Ultimate-MUX) and the attached displays.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Meter from '../Meter.svelte';
  import Stat from './Stat.svelte';
  import { bytes, pct } from '$lib/core/format';
  import { ghz } from '../util';
  import { snap } from './snapshot.svelte';
  import { COLOR, deg, tone, toneColor } from './metrics';
  import type { GpuX } from './types';

  interface Props {
    g: GpuX;
    multi?: boolean;
  }
  let { g, multi = false }: Props = $props();

  const nvidia = $derived(/nvidia|geforce|rtx|gtx/i.test(g.name));
  const enc = $derived(g.encoder_pct);
  const dec = $derived(g.decoder_pct);
  const displays = $derived(g.index === 0 ? (snap.s?.displays ?? []) : []);

  const MODE = {
    eco: { short: 'Eco', title: 'Eco · integrated only', body: 'The Radeon iGPU drives every screen; the dedicated GPU is powered off.' },
    standard: { short: 'Optimus', title: 'Standard · Optimus', body: 'The iGPU drives the built-in screen; the dedicated GPU wakes for games and the miner.' },
    ultimate: { short: 'MUX · dGPU', title: 'Ultimate · dGPU direct', body: 'The MUX switch wires the built-in screen straight to the dedicated GPU (lowest latency).' },
  } as const;
  const mode = $derived(g.index === 0 && snap.perf?.gpu_mode ? MODE[snap.perf.gpu_mode] : null);
  const name = $derived(g.name.replace(/^NVIDIA\s+/i, 'NVIDIA '));
  const vrr = (v: string | null) => (v === 'gsync' ? 'G-SYNC' : v === 'freesync' ? 'FreeSync' : v === 'vrr' ? 'VRR' : null);
</script>

<Card title={multi ? `Graphics ${g.index + 1}` : 'Graphics'} icon="gpu" tint="cool" meta={mode?.short} stale={snap.stale}>
  <p class="model">{name}</p>
  <div class="stats">
    <Stat label="Usage" value={pct(g.usage)} color={g.usage == null ? undefined : COLOR.gpu} />
    <Stat label="Temp" value={deg(g.temp_c)} color={toneColor(tone(g.temp_c))} />
    <Stat label="Power" value={g.power_w == null ? '–' : `${Math.round(g.power_w)} W`} />
    <Stat label="Fan" value={pct(g.fan_pct)} />
  </div>

  {#if g.mem_total}
    <div class="mrow">
      <div class="mhead"><span>Video memory</span><span class="num t-secondary">{bytes(g.mem_used ?? 0)} of {bytes(g.mem_total, 0)}</span></div>
      <Meter value={(g.mem_used ?? 0) / g.mem_total} color={COLOR.gpu} label="Video memory" />
    </div>
  {/if}
  {#if g.power_w != null && g.power_limit_w}
    <div class="mrow">
      <div class="mhead"><span>Power draw</span><span class="num t-secondary">{Math.round(g.power_w)} of {Math.round(g.power_limit_w)} W</span></div>
      <Meter value={g.power_w / g.power_limit_w} color={g.power_w / g.power_limit_w > 0.95 ? 'var(--warn)' : COLOR.gpu} label="Power draw" />
    </div>
  {/if}

  {#if enc != null || dec != null}
    <div class="engines">
      {#each [{ k: nvidia ? 'Encoder · NVENC' : 'Video encode', v: enc }, { k: nvidia ? 'Decoder · NVDEC' : 'Video decode', v: dec }] as e (e.k)}
        <div class="eng">
          <div class="mhead"><span>{e.k}</span><span class="num t-secondary">{pct(e.v)}</span></div>
          <Meter value={(e.v ?? 0) / 100} color={COLOR.gpu} height={4} label={e.k} />
        </div>
      {/each}
    </div>
  {/if}

  {#if g.clock_mhz || g.mem_clock_mhz}
    <p class="caption">Core <span class="num">{ghz(g.clock_mhz)}</span> · Memory <span class="num">{ghz(g.mem_clock_mhz)}</span> · via {g.source === 'nvml' ? 'NVML' : 'nvidia-smi'}</p>
  {/if}

  {#if mode || displays.length}
    <div class="rows">
      {#if mode}
        <Pressable class="row" feedback="highlight" to="performance" label="GPU mode: {mode.title}. Change in Performance">
          <span class="rchip"><Icon name="gauge" size={16} stroke={2} /></span>
          <span class="rmain"><span class="rtitle">{mode.title}</span><span class="rsub">{mode.body}</span></span>
          <span class="chev"><Icon name="chevron-right" size={14} stroke={2.4} /></span>
        </Pressable>
      {/if}
      {#each displays as d (d.name)}
        {@const tags = [`${d.width} × ${d.height}`, d.hdr ? 'HDR' : null, vrr(d.vrr), d.gpu ? (d.gpu === 'dgpu' ? 'on dGPU' : 'on iGPU') : null].filter(Boolean)}
        <div class="row">
          <span class="rchip"><Icon name={d.internal ? 'laptop' : 'desktop'} size={16} stroke={2} /></span>
          <span class="rmain"><span class="rtitle">{d.name}</span><span class="rsub num">{tags.join(' · ')}</span></span>
          <span class="hz num">{Math.round(d.refresh_hz)}<span class="hzu">&#8202;Hz</span></span>
        </div>
      {/each}
    </div>
  {/if}
</Card>

<style>
  .model {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: var(--sp-2);
  }
  .mrow {
    margin-top: var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .mhead {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-2);
    font-size: var(--fs-footnote);
    font-weight: 500;
    white-space: nowrap;
  }
  .engines {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-4);
    margin-top: var(--sp-4);
  }
  .eng {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .eng .mhead span:first-child {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .caption {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .rows {
    margin: var(--sp-3) calc(-1 * var(--card-pad)) calc(-1 * var(--card-pad) + 4px);
  }
  .rows > :global(.row),
  .rows > .row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 56px;
    padding: var(--sp-2) var(--card-pad);
    border-top: 0.5px solid var(--separator);
    text-align: left;
  }
  .rchip {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 8px;
    background: var(--fill);
    color: var(--label-2);
  }
  .rmain {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .rtitle {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rsub {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-wrap: pretty;
  }
  .hz {
    flex-shrink: 0;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .hzu {
    font-size: 0.72em;
    color: var(--label-2);
  }
  .chev {
    color: var(--label-4);
    display: grid;
  }
</style>
