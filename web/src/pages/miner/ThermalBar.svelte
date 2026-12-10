<!--
  Horizontal gauge with the thermal guard's zones: normal → ease off (amber) → stop (red).
  Thresholds are tick marks on the bar with one merged caption ("Eases 85° · stops 89°").
  With `onlimits`, the two ticks become draggable handles (44 px hit areas, arrow keys too) and the
  caption shows the live value while dragging. Without thresholds (e.g. hotspot) it's a plain meter.
  With `oncap` it's a power-limit slider instead: the fill is the live reading, a round thumb is the
  cap (dragged in `capStep` detents with a selection tick each, arrow keys / Home / End too), the
  region above the cap is shaded, and the caption reads "Limit 140 W" / "Default" with a Reset.
  The fill grows with transform: scaleX so live updates stay cheap. Everything that moves (cap thumb,
  shaded region, threshold handles, zones) is placed with transform, never left/width, so drags and
  snaps stay on the compositor: the rail is an inline-size container, so `100cqw` is its width.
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
    /** power-limit mode: the current cap (null = driver default = `capMax`) */
    cap?: number | null;
    capMin?: number;
    capMax?: number;
    capStep?: number;
    /** power-limit mode: called with the new cap (null = back to default) on release / per key step */
    oncap?: (w: number | null) => void;
  }
  let {
    label,
    value,
    warnAt = null,
    badAt = null,
    min = 30,
    max,
    icon,
    format = (v) => `${Math.round(v)}°`,
    warnWord = 'eases',
    badWord = 'stops',
    detail,
    onlimits,
    hint = false,
    ondragstart,
    cap = null,
    capMin = 60,
    capMax = 175,
    capStep = 5,
    oncap,
  }: Props = $props();

  // live drag values (null = use props)
  let dWarn = $state<number | null>(null);
  let dBad = $state<number | null>(null);
  let dragging = $state<'warn' | 'bad' | null>(null);
  const w = $derived(dWarn ?? warnAt);
  const b = $derived(dBad ?? badAt);
  const has = $derived(w != null && b != null);

  const hi = $derived(
    oncap ? (max ?? capMax) : (max ?? (badAt != null && warnAt != null ? badAt + Math.max(6, (badAt - warnAt) * 1.4) : Math.max(100, (value ?? 0) + 10))),
  );
  const pos = (v: number) => Math.max(0, Math.min(1, (v - min) / (hi - min || 1)));

  // ----- power-limit mode
  let dCap = $state<number | null>(null);
  let capDrag = $state(false);
  /** effective cap in W (default = capMax) */
  const effCap = $derived(dCap ?? cap ?? capMax);
  const isDefault = $derived(effCap >= capMax);
  const capText = (w: number) => (w >= capMax ? 'Default' : `Limit ${Math.round(w)} W`);
  const snapCap = (w: number) => Math.max(capMin, Math.min(capMax, Math.round(w / capStep) * capStep));
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  function setCap(w: number) {
    const c = snapCap(w);
    if (c !== effCap) haptic('select');
    dCap = c;
  }
  function commitCap() {
    const c = dCap;
    if (c == null) return;
    const next = c >= capMax ? null : c;
    if (next !== (cap ?? null)) oncap?.(next);
    clearTimeout(capTimer);
    // the store reflects it at once; drop the local value once the prop has caught up
    capTimer = setTimeout(() => (dCap = null), 600);
  }
  function capDown(e: PointerEvent) {
    if (!oncap || e.button > 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    capDrag = true;
    clearTimeout(capTimer);
    dCap = cap ?? capMax;
    haptic('light');
    // a tap on the rail jumps there
    if (rail && !(e.target as HTMLElement).closest('.thumb-hit')) setCap(capAt(e.clientX));
  }
  function capMove(e: PointerEvent) {
    if (!capDrag || !rail) return;
    setCap(capAt(e.clientX));
  }
  function capUp() {
    if (!capDrag) return;
    capDrag = false;
    commitCap();
  }
  const THUMB_R = 10;
  /** x offset of the cap thumb's centre: inset so the knob never overhangs the card's content edge.
   *  `basis` is the rail width: `100cqw` for the thumb, `100%` for the full-width shaded region. */
  const thumbX = (w: number, basis = '100cqw') => `calc(${THUMB_R}px + (${basis} - ${THUMB_R * 2}px) * ${pos(w)})`;
  function capAt(x: number) {
    const r = rail!.getBoundingClientRect();
    // the thumb travels inside the track (its centre is THUMB_R in from each end)
    return min + ((x - r.left - THUMB_R) / Math.max(1, r.width - THUMB_R * 2)) * (hi - min);
  }
  function capKey(e: KeyboardEvent) {
    if (!oncap) return;
    const k = e.key;
    const d = k === 'ArrowRight' || k === 'ArrowUp' ? capStep : k === 'ArrowLeft' || k === 'ArrowDown' ? -capStep : k === 'PageUp' ? capStep * 4 : k === 'PageDown' ? -capStep * 4 : 0;
    let nv: number | null = null;
    if (d) nv = effCap + d;
    else if (k === 'Home') nv = capMin;
    else if (k === 'End') nv = capMax;
    if (nv == null) return;
    e.preventDefault();
    setCap(nv);
    commitCap();
  }
  function resetCap() {
    haptic('medium');
    clearTimeout(capTimer);
    dCap = null;
    oncap?.(null);
  }

  const tone = $derived(
    value == null ? 'none' : oncap ? (value >= effCap - 2 ? 'warn' : 'good') : b != null && value >= b ? 'bad' : w != null && value >= w ? 'warn' : 'good',
  );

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

<div class="tb" data-tone={tone} class:dragging={!!dragging || capDrag} class:capmode={!!oncap}>
  <div class="head">
    {#if icon}<span class="ic"><Icon name={icon} size={15} /></span>{/if}
    <span class="lbl">{label}</span>
    {#if detail}<span class="detail">{detail}</span>{/if}
    <span class="val num">{value == null ? '–' : format(value)}</span>
  </div>
  {#if oncap}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="rail capr" bind:this={rail} onpointerdown={capDown} onpointermove={capMove} onpointerup={capUp} onpointercancel={capUp}>
      <div class="track" aria-hidden="true">
        <span class="zone over" style="transform:translateX({thumbX(effCap, '100%')})"></span>
        <span class="fill" style="transform:scaleX({value == null ? 0 : pos(Math.min(value, effCap))})"></span>
      </div>
      <span
        class="thumb-hit"
        class:active={capDrag}
        style="transform:translateX({thumbX(effCap)})"
        role="slider"
        tabindex="0"
        aria-label="{label} limit"
        aria-valuemin={capMin}
        aria-valuemax={capMax}
        aria-valuenow={effCap}
        aria-valuetext={isDefault ? `Default, ${capMax} W` : capText(effCap)}
        onkeydown={capKey}
      >
        <span class="thumb"></span>
        {#if capDrag}<span class="bubble num">{capText(effCap)}</span>{/if}
      </span>
    </div>
    <div class="cap num">
      <span class="capv" class:dflt={isDefault}>{isDefault ? `Default · ${capMax} W` : capText(effCap)}</span>
      {#if capDrag}
        <span class="drag-hint">Release to apply</span>
      {:else if !isDefault}
        <button class="reset" onclick={resetCap}>Reset to Default</button>
      {:else}
        <span class="drag-hint">Drag to cap power</span>
      {/if}
    </div>
  {:else}
  <div class="rail" bind:this={rail}>
    <div class="track" role="meter" aria-label={label} aria-valuemin={min} aria-valuemax={hi} aria-valuenow={value ?? undefined}>
      {#if has}
        <span class="zone warn" style="transform:translateX({pos(w!) * 100}%) scaleX({pos(b!) - pos(w!)})"></span>
        <span class="zone bad" style="transform:translateX({pos(b!) * 100}%)"></span>
      {/if}
      <span class="fill" style="transform:scaleX({value == null ? 0 : pos(value)})"></span>
    </div>
    {#if has}
      {#each [['warn', w!], ['bad', b!]] as const as [which, v] (which)}
        {#if onlimits}
          <button
            class="handle {which}"
            class:active={dragging === which}
            style="transform:translateX(calc(100cqw * {pos(v)}))"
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
          <span class="tick {which}" style="transform:translateX(calc(100cqw * {pos(v)}))" aria-hidden="true"></span>
        {/if}
      {/each}
    {/if}
  </div>
  {#if has}
    <div class="cap lim num">
      <i class="sw warn"></i>{warnWord} {format(w!)}<span class="dot">·</span><i class="sw bad"></i>{badWord} {format(b!)}
      {#if onlimits && dragging}<span class="drag-hint">Release to save</span>{:else if onlimits && hint}<span class="drag-hint">Drag the marks to adjust</span>{/if}
    </div>
  {/if}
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
    gap: 6px;
  }
  /* the glyph centres on the text; label, model name and value share one baseline */
  .ic {
    align-self: center;
    display: grid;
    color: var(--label-3);
  }
  .lbl {
    flex: none;
    margin-right: 2px;
    font-size: var(--fs-subhead);
    color: var(--label);
    font-weight: var(--w-semibold);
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
    /* children translate by fractions of 100cqw (= the rail width) instead of animating left */
    container-type: inline-size;
  }
  .track {
    position: relative;
    height: 8px;
    border-radius: 4px;
    background: var(--fill-2);
    overflow: hidden;
  }
  /* full-width layers moved / sized with transform (the track clips the overhang) */
  .zone {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 100%;
    transform-origin: left center;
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
    left: 0;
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
    left: 0;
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
  /* threshold legend: readable at a glance (15 pt labels, 3 px swatches that hold up in light mode) */
  .cap.lim {
    flex-wrap: wrap;
    row-gap: 2px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .cap.lim .drag-hint {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .sw {
    flex: none;
    width: 3px;
    height: 13px;
    border-radius: 1.5px;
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
  /* ----- power-limit slider */
  .capr {
    /* 44 px tall touch strip around the 8 px track */
    padding: 18px 0;
    margin: -18px 0;
    touch-action: none;
    cursor: pointer;
    /* Card bodies are pointer-events:none by default (whole card is the press target) */
    pointer-events: auto;
  }
  .thumb-hit,
  .reset {
    pointer-events: auto;
  }
  .zone.over {
    background: repeating-linear-gradient(-45deg, var(--fill-2) 0 3px, transparent 3px 6px);
    transition: transform 200ms var(--ease-out);
  }
  .dragging .zone.over {
    transition: none;
  }
  .thumb-hit {
    position: absolute;
    left: 0;
    top: 50%;
    width: 44px;
    height: 44px;
    margin: -22px 0 0 -22px;
    display: grid;
    place-items: center;
    cursor: ew-resize;
    touch-action: none;
    -webkit-tap-highlight-color: transparent;
    transition: transform 200ms var(--ease-out);
  }
  .dragging .thumb-hit {
    transition: none;
  }
  .thumb {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: #fff;
    box-shadow:
      0 0 0 0.5px rgb(0 0 0 / 0.12),
      0 2px 6px rgb(0 0 0 / 0.28);
    transition: transform 160ms var(--ease-out);
  }
  .thumb-hit.active .thumb,
  .thumb-hit:focus-visible .thumb {
    transform: scale(1.15);
  }
  .thumb-hit:focus-visible {
    outline: none;
  }
  .thumb-hit:focus-visible::after {
    content: '';
    position: absolute;
    inset: 8px;
    border-radius: 50%;
    outline: 2px solid var(--accent);
  }
  .thumb-hit .bubble {
    background: var(--label);
    color: var(--surface);
  }
  .capv {
    color: var(--label-2);
    font-weight: var(--w-semibold);
  }
  .capv.dflt {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .reset {
    all: unset;
    cursor: pointer;
    margin-left: auto;
    padding: 13px 2px;
    margin-block: -13px;
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .reset:focus-visible {
    outline: 2px solid var(--accent);
    border-radius: 6px;
  }
  @media (prefers-reduced-motion: reduce) {
    .thumb-hit,
    .zone.over {
      transition: none;
    }
  }
  :global([data-motion='reduce']) .thumb-hit,
  :global([data-motion='reduce']) .zone.over {
    transition: none;
  }
</style>
