<!--
  Horizontal gauge with the thermal guard's zones: normal → ease off (amber) → stop (red).
  Thresholds are tick marks on the bar with one merged caption ("Eases 85° · stops 89°").
  With `onlimits`, the two ticks become draggable handles (44 px hit areas, arrow keys too) and the
  caption shows the live value while dragging. Without thresholds (e.g. hotspot) it's a plain meter.
  The fill grows with transform: scaleX so live updates stay cheap.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';

  interface Props {
    label: string;
    value: number | null | undefined;
    /** amber zone starts here (omit for a plain meter) */
    warnAt?: number | null;
    /** red zone starts here */
    badAt?: number | null;
    min?: number;
    max?: number;
    icon?: IconName;
    format?: (v: number) => string;
    /** caption words for the two thresholds */
    warnWord?: string;
    badWord?: string;
    detail?: string;
    /** makes the threshold ticks draggable; called on release with the new limits */
    onlimits?: (warn: number, bad: number) => void;
    /** show the one-time "Drag to adjust" hint (the parent decides it's the first visit) */
    hint?: boolean;
    /** called the first time the user grabs a handle (so the parent can retire the hint) */
    ondragstart?: () => void;
  }
  let { label, value, warnAt = null, badAt = null, min = 30, max, icon, format = (v) => `${Math.round(v)}°`, warnWord = 'eases', badWord = 'stops', detail, onlimits, hint = false, ondragstart }: Props = $props();

  // live drag values (null = use props)
  let dWarn = $state<number | null>(null);
  let dBad = $state<number | null>(null);
  let dragging = $state<'warn' | 'bad' | null>(null);
  const w = $derived(dWarn ?? warnAt);
  const b = $derived(dBad ?? badAt);
  const has = $derived(w != null && b != null);

  const hi = $derived(max ?? (badAt != null && warnAt != null ? badAt + Math.max(6, (badAt - warnAt) * 1.4) : Math.max(100, (value ?? 0) + 10)));
  const pos = (v: number) => Math.max(0, Math.min(1, (v - min) / (hi - min || 1)));
  const tone = $derived(value == null ? 'none' : b != null && value >= b ? 'bad' : w != null && value >= w ? 'warn' : 'good');

  let rail = $state<HTMLDivElement>();
  function valAt(x: number) {
    const r = rail!.getBoundingClientRect();
    return Math.round(min + ((x - r.left) / r.width) * (hi - min));
  }
  function clampFor(which: 'warn' | 'bad', v: number) {
    if (which === 'warn') return Math.max(min + 5, Math.min(v, (b ?? hi) - 1));
    return Math.max((w ?? min) + 1, Math.min(v, Math.floor(hi) - 1));
  }
  function set(which: 'warn' | 'bad', v: number) {
    const c = clampFor(which, v);
    const prev = which === 'warn' ? w : b;
    if (prev != null && c !== prev) {
      // a stronger bump when the limit crosses the current reading ("this would act right now"),
      // a selection tick at every other 1° detent
      const cur = value;
      const crossed = cur != null && (prev < cur) !== (c < cur);
      haptic(crossed ? 'medium' : 'select');
    }
    if (which === 'warn') dWarn = c;
    else dBad = c;
  }
  function down(which: 'warn' | 'bad', e: PointerEvent) {
    if (!onlimits) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragging = which;
    dWarn = warnAt;
    dBad = badAt;
    haptic('light');
    ondragstart?.();
  }
  function move(which: 'warn' | 'bad', e: PointerEvent) {
    if (dragging !== which || !rail) return;
    set(which, valAt(e.clientX));
  }
  function up() {
    if (!dragging) return;
    dragging = null;
    commit();
  }
  function commit() {
    const nw = dWarn ?? warnAt;
    const nb = dBad ?? badAt;
    if (nw != null && nb != null && (nw !== warnAt || nb !== badAt)) onlimits?.(nw, nb);
    // keep the dragged values until the new props arrive
    setTimeout(() => {
      dWarn = null;
      dBad = null;
    }, 1200);
  }
  function key(which: 'warn' | 'bad', e: KeyboardEvent) {
    if (!onlimits) return;
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    if (dWarn == null) dWarn = warnAt;
    if (dBad == null) dBad = badAt;
    set(which, (which === 'warn' ? w! : b!) + d);
    clearTimeout(kt);
    kt = setTimeout(commit, 700);
  }
  let kt: ReturnType<typeof setTimeout> | undefined;
</script>

<div class="tb" data-tone={tone} class:dragging={!!dragging}>
  <div class="head">
    <span class="lbl">{#if icon}<Icon name={icon} size={15} />{/if}{label}</span>
    {#if detail}<span class="detail">{detail}</span>{/if}
    <span class="val num">{value == null ? '–' : format(value)}</span>
  </div>
  <div class="rail" bind:this={rail}>
    <div class="track" role="meter" aria-label={label} aria-valuemin={min} aria-valuemax={hi} aria-valuenow={value ?? undefined}>
      {#if has}
        <span class="zone warn" style="left:{pos(w!) * 100}%; width:{(pos(b!) - pos(w!)) * 100}%"></span>
        <span class="zone bad" style="left:{pos(b!) * 100}%; right:0"></span>
      {/if}
      <span class="fill" style="transform:scaleX({value == null ? 0 : pos(value)})"></span>
    </div>
    {#if has}
      {#each [['warn', w!], ['bad', b!]] as const as [which, v] (which)}
        {#if onlimits}
          <button
            class="handle {which}"
            class:active={dragging === which}
            style="left:{pos(v) * 100}%"
            role="slider"
            aria-label="{label} {which === 'warn' ? 'ease-off' : 'stop'} limit"
            aria-valuemin={min}
            aria-valuemax={Math.round(hi)}
            aria-valuenow={v}
            aria-valuetext={format(v)}
            onpointerdown={(e) => down(which, e)}
            onpointermove={(e) => move(which, e)}
            onpointerup={up}
            onpointercancel={up}
            onkeydown={(e) => key(which, e)}
          >
            <span class="knob"></span>
            {#if dragging === which}<span class="bubble num">{format(v)}</span>{/if}
          </button>
        {:else}
          <span class="tick {which}" style="left:{pos(v) * 100}%" aria-hidden="true"></span>
        {/if}
      {/each}
    {/if}
  </div>
  {#if has}
    <div class="cap num">
      <i class="sw warn"></i>{warnWord} {format(w!)}<span class="dot">·</span><i class="sw bad"></i>{badWord} {format(b!)}
      {#if onlimits && dragging}<span class="drag-hint">Release to save</span>{:else if onlimits && hint}<span class="drag-hint">Drag the marks to adjust</span>{/if}
    </div>
  {/if}
</div>

<style>
  .tb {
    --tone: var(--good);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .tb[data-tone='warn'] {
    --tone: var(--warn);
  }
  .tb[data-tone='bad'] {
    --tone: var(--bad);
  }
  .tb[data-tone='none'] {
    --tone: var(--label-3);
  }
  .head {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .lbl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .lbl :global(svg) {
    color: var(--label-3);
    align-self: center;
  }
  .detail {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .val {
    margin-left: auto;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--tone);
    transition: color 300ms var(--ease-out);
  }
  .rail {
    position: relative;
  }
  .track {
    position: relative;
    height: 8px;
    border-radius: 4px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .zone {
    position: absolute;
    top: 0;
    bottom: 0;
  }
  .zone.warn {
    background: color-mix(in srgb, var(--warn) 24%, transparent);
  }
  .zone.bad {
    background: color-mix(in srgb, var(--bad) 24%, transparent);
  }
  .fill {
    position: absolute;
    inset: 0;
    border-radius: 4px;
    background: var(--tone);
    transform-origin: left center;
    transition:
      transform 700ms var(--ease-out),
      background-color 300ms var(--ease-out);
  }
  .tick {
    position: absolute;
    top: -3px;
    height: 14px;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
  }
  .tick.warn,
  .handle.warn {
    --k: var(--warn);
  }
  .tick.bad,
  .handle.bad {
    --k: var(--bad);
  }
  .tick {
    background: var(--k);
    box-shadow: 0 0 0 1.5px var(--surface);
  }
  .handle {
    all: unset;
    position: absolute;
    top: 50%;
    width: 44px;
    height: 44px;
    margin: -22px 0 0 -22px;
    display: grid;
    place-items: center;
    cursor: ew-resize;
    touch-action: none;
    -webkit-tap-highlight-color: transparent;
  }
  .knob {
    width: 4px;
    height: 16px;
    border-radius: 2px;
    background: var(--k);
    box-shadow: 0 0 0 1.5px var(--surface);
    transition: transform 160ms var(--ease-out);
  }
  .handle:focus-visible .knob,
  .handle.active .knob {
    transform: scale(1.35, 1.25);
  }
  .handle:focus-visible {
    outline: none;
  }
  .handle:focus-visible::after {
    content: '';
    position: absolute;
    inset: 10px;
    border-radius: 8px;
    outline: 2px solid var(--accent);
  }
  .bubble {
    position: absolute;
    bottom: 38px;
    padding: 2px 7px;
    border-radius: 7px;
    background: var(--k);
    color: #fff;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    pointer-events: none;
  }
  .cap {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .sw {
    width: 2px;
    height: 10px;
    border-radius: 1px;
  }
  .sw.warn {
    background: var(--warn);
  }
  .sw.bad {
    background: var(--bad);
  }
  .dot {
    margin: 0 2px;
  }
  .drag-hint {
    margin-left: auto;
    color: var(--label-4);
  }
</style>
