<!--
  "Right now": a ring per resource (CPU · GPU · Memory · NPU), each in its own app-wide colour.
  Tap a ring → the history chart switches to it and scrolls into view. Hold → a menu titled with the
  top consumers: Last hour / Last 24 hours (sets the range + metric and scrolls to the chart) or the
  top-consumers sheet. The NPU has no history series, so holding it opens its sheet directly.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import type { RangeKey } from '../history.svelte.js';
  import { friendlyName } from '../processes/signatures';
  import { bytes, duration } from '$lib/core/format';
  import { ghz } from '../util';
  import type { AskContext } from '$lib/core/ai';
  import { snap } from './snapshot.svelte.js';
  import { COLOR, RES_LABEL, tone, toneColor, type Res } from './metrics';

  interface Props {
    /** metric the chart shows (gets the selection dot) */
    selected?: string;
    onpick: (r: Res) => void;
    onopen: (r: Res) => void;
    /** chart this resource over a range (hold menu) */
    onrange: (r: Res, range: RangeKey) => void;
    ai?: AskContext;
  }
  let { selected, onpick, onopen, onrange, ai }: Props = $props();

  /** "Chrome 12% · VS Code 8%": the hold menu's title, so the peek already answers "what's using it?" */
  function topLine(id: Res): string | undefined {
    if (!s) return undefined;
    const n = (x: string) => friendlyName(x, { short: true });
    if (id === 'cpu') return s.top.cpu.slice(0, 3).map((p) => `${n(p.name)} ${Math.round(p.cpu)}%`).join(' · ');
    if (id === 'mem') return s.top.mem.slice(0, 3).map((p) => `${n(p.name)} ${bytes(p.mem, 1)}`).join(' · ');
    if (id === 'gpu') return (s.top.gpu ?? []).slice(0, 3).map((p) => `${n(p.name)} ${Math.round(p.gpu)}%`).join(' · ') || undefined;
    return undefined;
  }
  const menu = (id: Res): MenuItem[] => [
    { label: 'Last hour', icon: 'history', run: () => onrange(id, '1h') },
    { label: 'Last 24 hours', icon: 'chart', run: () => onrange(id, '24h') },
    { label: 'Top consumers', icon: 'apps', run: () => onopen(id) },
  ];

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
        {#snippet ring()}
          <Pressable
            class="ringbtn"
            haptic="select"
            pressed={selected === r.id}
            label="{RES_LABEL[r.id]} {r.value}%{r.hint ? `, ${r.hint}` : ''}. {r.id === 'npu' ? 'Tap or hold for details.' : 'Tap to chart, hold for the last hour and top processes.'}"
            onclick={() => onpick(r.id)}
            onlongpress={r.id === 'npu' ? () => onopen(r.id) : undefined}
          >
            <Ring value={r.value / 100} {size} stroke={size > 80 ? 9 : 8} color={COLOR[r.id]}>
              <span class="val metric" style="font-size:{size > 80 ? 'var(--fs-title3)' : 'var(--fs-headline)'}"><NumberRoll value={r.value} />%</span>
            </Ring>
            <span class="lbl">{RES_LABEL[r.id]}</span>
            <span class="sub num" style={r.subColor ? `color:${r.subColor}` : undefined}>{r.sub}</span>
            <span class="sel" class:on={selected === r.id} style="background:{COLOR[r.id]}" aria-hidden="true"></span>
          </Pressable>
        {/snippet}
        {#if r.id === 'npu'}
          {@render ring()}
        {:else}
          <ContextMenu items={menu(r.id)} title={topLine(r.id)}>{@render ring()}</ContextMenu>
        {/if}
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
  .rings > :global(.cm-host) {
    min-width: 0;
  }
  .rings :global(label.ringbtn) {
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
