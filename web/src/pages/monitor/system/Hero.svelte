<!--
  "Right now": a ring per resource (CPU · GPU · Memory · NPU), each in its own app-wide colour.
  Tap a ring → the history chart switches to it and scrolls into view; hold → top consumers sheet.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { bytes, duration } from '$lib/core/format';
  import { ghz } from '../util';
  import type { AskContext } from '$lib/core/ai';
  import { snap } from './snapshot.svelte';
  import { COLOR, RES_LABEL, tone, toneColor, type Res } from './metrics';

  interface Props {
    /** metric the chart shows (gets the selection dot) */
    selected?: string;
    onpick: (r: Res) => void;
    onopen: (r: Res) => void;
    ai?: AskContext;
  }
  let { selected, onpick, onopen, ai }: Props = $props();

  const s = $derived(snap.s);
  interface R {
    id: Res;
    value: number;
    sub: string;
    subColor?: string;
    hint: string;
  }
  const rings = $derived.by((): R[] => {
    if (!s) return [];
    const out: R[] = [];
    const ct = snap.cpuTemp;
    out.push({ id: 'cpu', value: snap.cpu ?? 0, sub: ct != null ? `${ct}°` : ghz(s.cpu.freq_mhz), subColor: toneColor(tone(ct)), hint: ct != null ? `${ct} degrees` : '' });
    if (s.gpu.length) {
      const gt = snap.gpuTemp;
      out.push({ id: 'gpu', value: snap.gpu ?? 0, sub: gt != null ? `${gt}°` : '–', subColor: toneColor(tone(gt)), hint: gt != null ? `${gt} degrees` : '' });
    }
    out.push({ id: 'mem', value: snap.mem ?? 0, sub: bytes(s.mem.used, 1), subColor: toneColor(tone(snap.mem, 85, 95)), hint: `${bytes(s.mem.used, 1)} used` });
    if (s.npu) out.push({ id: 'npu', value: snap.npu ?? 0, sub: s.npu.tops ? `${s.npu.tops} TOPS` : ghz(s.npu.clock_mhz), hint: s.npu.name });
    return out;
  });
  const size = $derived(rings.length > 3 ? 70 : 84);
</script>

<Card title="Right now" icon="activity" stale={snap.stale} {ai}>
  {#if s}
    <div class="rings" style="--n:{rings.length}">
      {#each rings as r (r.id)}
        <Pressable
          class="ringbtn"
          haptic="select"
          pressed={selected === r.id}
          label="{RES_LABEL[r.id]} {r.value}%{r.hint ? `, ${r.hint}` : ''}. Tap to chart, hold for top processes."
          onclick={() => onpick(r.id)}
          onlongpress={() => onopen(r.id)}
        >
          <Ring value={r.value / 100} {size} stroke={size > 80 ? 9 : 8} color={COLOR[r.id]}>
            <span class="val metric" style="font-size:{size > 80 ? 'var(--fs-title3)' : 'var(--fs-headline)'}"><NumberRoll value={r.value} />%</span>
          </Ring>
          <span class="lbl">{RES_LABEL[r.id]}</span>
          <span class="sub num" style={r.subColor ? `color:${r.subColor}` : undefined}>{r.sub}</span>
          <span class="sel" class:on={selected === r.id} style="background:{COLOR[r.id]}" aria-hidden="true"></span>
        </Pressable>
      {/each}
    </div>
    <div class="strip">
      <div><span class="t-caption t-tertiary">Uptime</span><span class="num">{duration(s.uptime_s, 2)}</span></div>
      <div><span class="t-caption t-tertiary">Processes</span><span class="num">{s.process_count}</span></div>
      {#if s.load}
        <div><span class="t-caption t-tertiary">Load</span><span class="num">{s.load.one.toFixed(2)}</span></div>
      {:else}
        <div><span class="t-caption t-tertiary">Clock</span><span class="num">{ghz(s.cpu.freq_mhz)}</span></div>
      {/if}
    </div>
  {:else}
    <div class="rings" style="--n:4">
      {#each [0, 1, 2, 3] as i (i)}<div class="skel"><Skeleton w="70px" h="70px" r="50%" /><Skeleton w="40px" h="12px" /></div>{/each}
    </div>
    <div class="strip"><Skeleton h="34px" /></div>
  {/if}
</Card>

<style>
  .rings {
    display: grid;
    grid-template-columns: repeat(var(--n), 1fr);
    gap: var(--sp-1);
    padding: var(--sp-1) 0 0;
  }
  .rings :global(.ringbtn) {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    min-width: 0;
    padding: var(--sp-1) 0 6px;
    border-radius: 14px;
  }
  .skel {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: var(--sp-1) 0;
  }
  .val {
    display: inline-flex;
    align-items: baseline;
  }
  .lbl {
    margin-top: 4px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
    transition: color 300ms;
  }
  .sel {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    margin-top: 2px;
    opacity: 0;
    transform: scale(0.4);
    transition:
      opacity 200ms,
      transform 260ms var(--ease-out);
  }
  .sel.on {
    opacity: 1;
    transform: none;
  }
  .strip {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .strip > div {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    font-size: var(--fs-subhead);
    font-weight: 500;
  }
  .strip > :global(:only-child) {
    grid-column: 1 / -1;
  }
  @media (prefers-reduced-motion: reduce) {
    .sel {
      transition: none;
    }
  }
</style>
