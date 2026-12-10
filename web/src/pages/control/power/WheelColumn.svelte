<!--
  One scroll-snapping column of an iOS-style picker wheel (used by TimeWheel).
  Keyboard: ↑/↓ (spinbutton semantics). `index` is controlled; `onpick` fires when a *user* scroll settles
  (layout-driven scroll events, e.g. while a sheet animates in, never change the value).
  `cyclic` repeats the items so the wheel spins endlessly (12 → 1, 55 → 00) like iOS; it silently
  re-centres on the middle copy after each settle so the user never reaches an end.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { haptic } from '$lib/core/haptics';

  interface Props {
    items: string[];
    index: number;
    label: string;
    onpick: (i: number) => void;
    align?: 'start' | 'center' | 'end';
    width?: string;
    cyclic?: boolean;
  }
  let { items, index, label, onpick, align = 'center', width = '64px', cyclic = false }: Props = $props();

  const H = 34;
  const COPIES = 7;
  const len = $derived(items.length);
  const copies = $derived(cyclic && items.length > 2 ? COPIES : 1);
  const mid = $derived(Math.floor(copies / 2));
  const rows = $derived(Array.from({ length: copies * len }, (_, k) => items[k % len]));

  let el = $state<HTMLDivElement>();
  let pos = $state(0);
  let userScrolling = false;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let lastTick = -1;
  let raf = 0;

  const mod = (n: number, m: number) => ((n % m) + m) % m;
  /** virtual row for `i` nearest to the current scroll position (so a smooth scroll takes the short way round) */
  function nearest(i: number, from: number): number {
    if (copies === 1) return i;
    const v = Math.round((from - i) / len) * len + i;
    return Math.max(0, Math.min(copies * len - 1, v));
  }
  function centred(i: number) {
    return mid * len + i;
  }

  function place(behavior: ScrollBehavior) {
    const c = el;
    if (!c || !c.clientHeight) return false;
    const target = behavior === 'instant' ? centred(index) : nearest(index, c.scrollTop / H);
    if (Math.abs(c.scrollTop - target * H) < 1) return true;
    c.scrollTo({ top: target * H, behavior });
    if (behavior === 'instant') pos = target;
    return true;
  }

  // follow external index changes (and position on mount) unless the user is mid-scroll
  let placed = false;
  $effect(() => {
    void index;
    void copies;
    if (!el) return;
    untrack(() => {
      if (userScrolling) return;
      if (place(placed ? 'smooth' : 'instant')) placed = true;
    });
  });

  // a column mounted inside a closed/animating sheet has no height yet — re-place once it lays out
  $effect(() => {
    const c = el;
    if (!c || typeof ResizeObserver === 'undefined') return;
    let h = c.clientHeight;
    const ro = new ResizeObserver(() => {
      if (c.clientHeight === h) return;
      h = c.clientHeight;
      if (!userScrolling && place('instant')) placed = true;
    });
    ro.observe(c);
    return () => ro.disconnect();
  });

  function release() {
    clearTimeout(settle);
    settle = setTimeout(done, 160);
  }

  function onscroll() {
    if (!el) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      if (!el) return;
      pos = el.scrollTop / H;
      const i = Math.round(pos);
      if (i !== lastTick && userScrolling) {
        lastTick = i;
        haptic('tick');
      }
    });
    clearTimeout(settle);
    settle = setTimeout(done, 110);
  }
  function done() {
    if (!el) return;
    const raw = Math.max(0, Math.min(rows.length - 1, Math.round(el.scrollTop / H)));
    const i = mod(raw, len);
    const user = userScrolling;
    userScrolling = false;
    // a layout-driven scroll (the sheet portalling/animating in can reset scrollTop) never changes the
    // value: snap back to the controlled index instead of re-centring on whatever row is showing
    if (!user) {
      place('instant');
      return;
    }
    // silently jump back to the middle copy so there is always room to keep spinning
    if (copies > 1 && Math.floor(raw / len) !== mid) {
      el.scrollTo({ top: centred(i) * H, behavior: 'instant' });
      pos = centred(i);
    }
    if (user && i !== index) onpick(i);
  }
  function key(e: KeyboardEvent) {
    const d = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : e.key === 'PageUp' ? -3 : e.key === 'PageDown' ? 3 : 0;
    if (!d) return;
    e.preventDefault();
    const i = copies > 1 ? mod(index + d, len) : Math.max(0, Math.min(len - 1, index + d));
    if (i !== index) {
      haptic('tick');
      onpick(i);
    }
  }
  function tapItem(k: number) {
    const i = k % len;
    if (i === index) return;
    haptic('tick');
    onpick(i);
  }
</script>

<div
  class="col"
  bind:this={el}
  style="width:{width}"
  role="spinbutton"
  tabindex="0"
  aria-label={label}
  aria-valuenow={index}
  aria-valuemin={0}
  aria-valuemax={len - 1}
  aria-valuetext={items[index]}
  onscroll={onscroll}
  onpointerdown={() => (userScrolling = true)}
  ontouchstart={() => (userScrolling = true)}
  onpointerup={release}
  ontouchend={release}
  onwheel={() => (userScrolling = true)}
  onkeydown={key}
>
  <div class="pad" aria-hidden="true"></div>
  {#each rows as it, k (k)}
    {@const d = Math.min(2.6, Math.abs(k - pos))}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="it {align}" class:sel={k % len === index && d < 0.5} aria-hidden="true" style="opacity:{1 - d * 0.3};transform:scale({1 - d * 0.06})" onclick={() => tapItem(k)}>{it}</div>
  {/each}
  <div class="pad" aria-hidden="true"></div>
</div>

<style>
  .col {
    height: calc(34px * 5);
    overflow-y: auto;
    scroll-snap-type: y mandatory;
    scrollbar-width: none;
    overscroll-behavior: contain;
    -webkit-mask-image: linear-gradient(transparent, #000 30%, #000 70%, transparent);
    mask-image: linear-gradient(transparent, #000 30%, #000 70%, transparent);
    outline: none;
    position: relative;
    z-index: 1;
    touch-action: pan-y;
  }
  .col::-webkit-scrollbar {
    display: none;
  }
  .col:focus-visible {
    box-shadow: inset 0 0 0 2px var(--accent);
    border-radius: var(--r-control);
  }
  .pad {
    height: calc(34px * 2);
  }
  .it {
    height: 34px;
    line-height: 34px;
    scroll-snap-align: center;
    font-size: 21px;
    font-variant-numeric: tabular-nums;
    color: var(--label);
    padding: 0 10px;
    cursor: pointer;
    user-select: none;
  }
  .it.center {
    text-align: center;
  }
  .it.end {
    text-align: right;
  }
  .it.start {
    text-align: left;
  }
  .it.sel {
    font-weight: var(--w-medium, 500);
  }
</style>
