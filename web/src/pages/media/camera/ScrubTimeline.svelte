<!--
  24-hour scrubber under the live view (Ring / Nest style). Drag the strip under a fixed playhead
  pinned ~85% from the left, so recorded history fills the strip and only a sliver of future shows;
  the right end is Live. Recorded spans are a bar along the
  bottom (gaps = not recorded), events are coloured ticks you can tap to jump to.
    <ScrubTimeline segments={footage.segments} events={ev.list} value={scrubTs} onchange={(ts) => (scrubTs = ts)} />
  `value` null = live. Programmatic changes to `value` (e.g. "Show on Timeline") scroll the strip.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { haptic } from '$lib/core/haptics';
  import { timeOfDay } from '$lib/core/format';
  import Icon from '$lib/ui/Icon.svelte';
  import type { CameraEvent, RecordingSpan } from './types';

  interface Props {
    segments: RecordingSpan[] | null;
    events: CameraEvent[];
    /** epoch ms being viewed, or null for live */
    value: number | null;
    onchange: (ts: number | null) => void;
    /** recording isn't available → the strip is shown but marked unavailable */
    unavailable?: boolean;
  }
  let { segments, events, value, onchange, unavailable = false }: Props = $props();

  const H = 3_600_000;
  const PX = 64; // px per hour
  const SPAN = 24;
  const W = PX * SPAN;
  /** within this many ms of now counts as Live */
  const LIVE_SNAP = 90_000;

  /** where the playhead sits, as a fraction of the strip's width from the left */
  const HEAD = 0.85;

  let now = $state(Date.now());
  const start = $derived(now - SPAN * H);
  let el = $state<HTMLDivElement>();
  let cw = $state(0);
  let dragging = $state(false);
  let current = $state<number | null>(null); // ts under the playhead while scrolling (null = live)
  let prog = false; // ignore scroll events caused by our own scrollTo
  let progT: ReturnType<typeof setTimeout> | undefined;
  let lastTs = 0;

  const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const x = (ts: number) => ((ts - start) / H) * PX;
  const shown = $derived(events.filter((e) => e.ts >= start && e.ts <= now));
  /** viewport left / right of the playhead, in hours: how much pre-24 h / future (right of Live) is on screen */
  const leftH = $derived((cw * HEAD) / PX);
  const rightH = $derived((cw * (1 - HEAD)) / PX);
  const hourLabel = (t: number) => {
    const h = new Date(t).getHours();
    return h === 0 ? 'Midnight' : h === 12 ? 'Noon' : timeOfDay(t).replace(':00', '');
  };
  // every hour gets a label (64 px apart fits "10 PM"); hours past Live are drawn dimmed over the hatch
  const hours = $derived.by(() => {
    const out: { x: number; label: string; future: boolean }[] = [];
    const first = new Date(start - leftH * H);
    first.setMinutes(0, 0, 0);
    const end = now + rightH * H - (28 / PX) * H; // keep the last label inside the strip
    for (let t = first.getTime() + H; t <= end; t += H) {
      if (x(t) < -cw * HEAD + 28) continue;
      out.push({ x: x(t), label: hourLabel(t), future: t > now });
    }
    return out;
  });
  // hour labels: clamped inside the visible strip at both ends (so the first / last never clip to
  // "M") and faded out as the playhead passes over them, so the two never overlap
  let sl = $state(0); // scrollLeft = playhead position in lane coords
  const EDGE = 14; // matches the strip's mask fade
  const labels = $derived(
    hours.map((h) => {
      const hw = h.label.length * 3.1 + 1; // ~half the label's width at caption2
      const lo = sl - cw * HEAD + EDGE + hw;
      const hi = sl + cw * (1 - HEAD) - EDGE - hw;
      const lx = Math.min(Math.max(h.x, lo), hi);
      const shift = Math.abs(lx - h.x);
      const edge = 1 - shift / (hw * 0.8);
      const head = (Math.abs(lx - sl) - hw - 6) / 18; // clear by ~24 px past the label's edge
      return { ...h, lx, o: Math.max(0, Math.min(1, edge, head)) };
    }),
  );
  const recorded = $derived((segments ?? []).map((s) => ({ l: x(Math.max(s.start_ms, start)), r: x(Math.min(s.end_ms, now)) })).filter((s) => s.r > s.l));
  const viewing = $derived(dragging ? current : value);
  const isRec = $derived(viewing == null || !!segments?.some((s) => viewing >= s.start_ms && viewing <= s.end_ms));

  function tsAt(left: number) {
    const ts = start + (left / PX) * H;
    return now - ts < LIVE_SNAP ? null : Math.round(ts);
  }

  function scrollTo(ts: number | null, smooth = false) {
    if (!el) return;
    const left = ts == null ? W : x(ts);
    if (Math.abs(el.scrollLeft - left) < 1) return;
    prog = true;
    clearTimeout(progT);
    el.scrollTo({ left, behavior: smooth && !reduce ? 'smooth' : 'instant' });
    // released on scrollend (or a fallback) so a smooth scroll never reads back as a user scrub
    progT = setTimeout(() => (prog = false), smooth && !reduce ? 1500 : 120);
  }
  function scrollend() {
    if (!prog) return;
    clearTimeout(progT);
    progT = setTimeout(() => (prog = false), 30);
  }

  function onscroll() {
    if (el) sl = el.scrollLeft;
    if (!el || prog) return;
    const ts = tsAt(el.scrollLeft);
    const t = ts ?? now;
    // a light tick each time the playhead crosses an event
    if (lastTs && shown.some((e) => (e.ts - lastTs) * (e.ts - t) < 0)) haptic('select');
    lastTs = t;
    current = ts;
    if (ts !== value) onchange(ts);
  }

  // follow programmatic value changes (jump from a clip, "Live" button)
  let prevValue: number | null | undefined;
  let prevCw = 0;
  $effect(() => {
    const v = value;
    const w = cw;
    if (!el || dragging) return;
    const first = prevValue === undefined;
    const changed = v !== prevValue;
    const resized = w !== prevCw;
    prevValue = v;
    prevCw = w;
    const here = tsAt(el.scrollLeft);
    if (resized || (changed && (v == null ? here != null : here == null || Math.abs(here - v) > 30_000))) scrollTo(v, changed && !resized && !first);
  });

  // mouse drag (touch / trackpad scroll natively)
  let drag: { x: number; left: number } | null = null;
  function down(e: PointerEvent) {
    if (e.pointerType !== 'mouse' || e.button !== 0 || !el) return;
    if ((e.target as HTMLElement).closest('button')) return;
    drag = { x: e.clientX, left: el.scrollLeft };
    el.setPointerCapture(e.pointerId);
    dragging = true;
  }
  function move(e: PointerEvent) {
    if (!drag || !el) return;
    el.scrollLeft = drag.left - (e.clientX - drag.x);
  }
  function up() {
    drag = null;
    dragging = false;
  }

  function key(e: KeyboardEvent) {
    const step = (e.shiftKey ? 10 : 1) * 60_000;
    const cur = value ?? now;
    let next: number | null | undefined;
    if (e.key === 'ArrowLeft') next = Math.max(start, cur - step);
    else if (e.key === 'ArrowRight') next = cur + step >= now - LIVE_SNAP ? null : cur + step;
    else if (e.key === 'End') next = null;
    else if (e.key === 'Home') next = start;
    if (next === undefined) return;
    e.preventDefault();
    onchange(next);
  }

  function jump(e: CameraEvent) {
    haptic('select');
    onchange(e.ts);
  }

  onMount(() => {
    scrollTo(value);
    if (el) sl = el.scrollLeft;
    const t = setInterval(() => {
      now = Date.now();
      // keep the strip pinned to whatever is being viewed as time moves on
      requestAnimationFrame(() => scrollTo(value));
    }, 30_000);
    return () => {
      clearInterval(t);
      clearTimeout(progT);
    };
  });
</script>

<div class="scrub" class:off={unavailable}>
  <div class="head">
    <span class="when" class:live={viewing == null}>
      {#if viewing == null}
        <span class="dot" aria-hidden="true"></span>Live
      {:else}
        {timeOfDay(viewing)}{#if !isRec}<span class="nr"> · Not recorded</span>{/if}
      {/if}
    </span>
    {#if value != null}
      <button class="live-btn" onclick={() => (haptic('light'), onchange(null))}>
        Live <Icon name="chevron-right" size={13} stroke={2.6} />
      </button>
    {:else if unavailable}
      <span class="hint">Recording is off on this PC</span>
    {:else}
      <span class="hint">Drag to look back</span>
    {/if}
  </div>
  <div class="wrap" bind:clientWidth={cw}>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      class="strip"
      bind:this={el}
      {onscroll}
      onscrollend={scrollend}
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      ontouchstart={() => (dragging = true)}
      ontouchend={() => (dragging = false)}
      onkeydown={key}
      tabindex="0"
      role="slider"
      aria-label="Recorded footage, last 24 hours"
      aria-valuemin={start}
      aria-valuemax={now}
      aria-valuenow={value ?? now}
      aria-valuetext={value == null ? 'Live' : timeOfDay(value)}
    >
      <div class="track" style="width: {W}px; --head: {HEAD * 100}%; --tail: {(1 - HEAD) * 100}%">
        <div class="lane">
          <!-- past the 24 h window and the future: hatched, nothing to scrub -->
          {#if cw}
            <span class="void" style="left: {-cw * HEAD}px; width: {cw * HEAD}px"></span>
            <span class="void future" style="left: {W}px; width: {cw * (1 - HEAD)}px"></span>
          {/if}
          {#each labels as h (h.x)}
            <span class="hr" class:fut={h.future} style="left: {h.x}px"></span>
            <span class="hl" class:fut={h.future} style="left: {h.lx}px; opacity: {h.o}" aria-hidden={h.o === 0}>{h.label}</span>
          {/each}
          <!-- recorded coverage: a tinted band (gaps = PC off / not recording) -->
          {#each recorded as s, i (i)}
            <span class="rec" style="left: {s.l}px; width: {s.r - s.l}px"></span>
          {/each}
          {#each shown as e (e.id)}
            <button
              class="tick k-{e.kind}"
              style="left: {x(e.ts)}px"
              aria-label="{e.label ?? e.kind} at {timeOfDay(e.ts)}"
              onclick={() => jump(e)}
            ><span></span></button>
          {/each}
          <span class="now" style="left: {W}px">LIVE</span>
        </div>
      </div>
    </div>
    <span class="head-line" class:live={viewing == null} style="left: {HEAD * 100}%" aria-hidden="true"></span>
  </div>
</div>

<style>
  .scrub {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 28px;
    padding: 0 4px;
  }
  .when {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    font-variant-numeric: tabular-nums;
  }
  .nr {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--bad);
  }
  .hint {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .live-btn {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-height: 32px;
    padding: 0 10px 0 12px;
    border: 0;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .live-btn:active {
    opacity: 0.6;
  }

  .wrap {
    position: relative;
    border-radius: var(--r-control);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    overflow: hidden;
  }
  .strip {
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    overscroll-behavior-x: contain;
    cursor: grab;
    -webkit-mask-image: linear-gradient(90deg, transparent, #000 14px, #000 calc(100% - 14px), transparent);
    mask-image: linear-gradient(90deg, transparent, #000 14px, #000 calc(100% - 14px), transparent);
    outline: none;
  }
  .strip::-webkit-scrollbar {
    display: none;
  }
  .strip:active {
    cursor: grabbing;
  }
  .strip:focus-visible + .head-line {
    box-shadow: 0 0 0 3px color-mix(in oklab, var(--accent) 40%, transparent);
  }
  .track {
    position: relative;
    height: 64px;
    /* room before the start / after the end so both can sit under the playhead (85% from the left) */
    padding-left: var(--head);
    padding-right: var(--tail);
    box-sizing: content-box;
    -webkit-user-select: none;
    user-select: none;
  }
  .lane {
    position: relative;
    height: 100%;
  }
  .void {
    position: absolute;
    top: 0;
    bottom: 0;
    background: repeating-linear-gradient(-45deg, color-mix(in oklab, var(--label) 9%, transparent) 0 1.5px, transparent 1.5px 7px);
  }
  .void.future {
    background-color: color-mix(in oklab, var(--label) 3%, transparent);
  }
  .hr {
    position: absolute;
    top: 22px;
    bottom: 8px;
    width: 1px;
    background: var(--separator);
  }
  .hr.fut {
    opacity: 0.5;
  }
  .hl {
    position: absolute;
    top: 5px;
    translate: -50% 0;
    font-size: var(--fs-caption2);
    font-weight: var(--w-medium, 500);
    color: var(--label-3);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .hl.fut {
    color: var(--label-4);
  }
  .rec {
    position: absolute;
    top: 22px;
    bottom: 8px;
    border-radius: 6px;
    background: color-mix(in oklab, var(--accent) 13%, transparent);
    box-shadow: inset 0 -3px 0 color-mix(in oklab, var(--accent) 60%, transparent);
  }
  .off .rec {
    display: none;
  }
  .tick {
    position: absolute;
    top: 24px;
    width: 22px;
    height: 30px;
    margin-left: -11px;
    padding: 0;
    border: 0;
    background: none;
    cursor: pointer;
    display: grid;
    place-items: center;
    -webkit-tap-highlight-color: transparent;
  }
  .tick span {
    width: 4px;
    height: 20px;
    border-radius: 2px;
    background: var(--label-3);
    transition: transform 120ms var(--ease-out);
  }
  .tick:active span {
    transform: scaleY(1.2);
  }
  .k-person span {
    background: var(--accent);
  }
  .k-pet span {
    background: var(--warn);
  }
  .now {
    position: absolute;
    top: 30px;
    margin-left: 6px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--surface);
    box-shadow: 0 0 0 0.5px color-mix(in oklab, var(--bad) 35%, transparent);
    font-size: 10px;
    font-weight: var(--w-bold);
    letter-spacing: 0.06em;
    color: var(--bad);
  }
  .head-line {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--label);
    pointer-events: none;
  }
  .head-line::before {
    content: '';
    position: absolute;
    top: 0;
    left: 50%;
    translate: -50% 0;
    border: 5px solid transparent;
    border-top-color: var(--label);
  }
  .head-line.live {
    background: var(--bad);
  }
  .head-line.live::before {
    border-top-color: var(--bad);
  }
</style>
