<!--
  One scroll-snapping column of an iOS-style picker wheel (used by TimeWheel).
  Keyboard: ↑/↓ (spinbutton semantics). `index` is controlled; `onpick` fires when scrolling settles.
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
  }
  let { items, index, label, onpick, align = 'center', width = '64px' }: Props = $props();

  const H = 34;
  let el = $state<HTMLDivElement>();
  let pos = $state(0);
  let userScrolling = false;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let lastTick = -1;
  let raf = 0;

  // follow external index changes (and position on mount) unless the user is mid-scroll
  let placed = false;
  $effect(() => {
    const i = index;
    const c = el;
    if (!c) return;
    untrack(() => {
      if (userScrolling || Math.abs(c.scrollTop - i * H) < 1) return;
      c.scrollTo({ top: i * H, behavior: placed ? 'smooth' : 'instant' });
      if (!placed) pos = i;
      placed = true;
    });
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
    const i = Math.max(0, Math.min(items.length - 1, Math.round(el.scrollTop / H)));
    userScrolling = false;
    if (i !== index) onpick(i);
  }
  function key(e: KeyboardEvent) {
    const d = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : e.key === 'PageUp' ? -3 : e.key === 'PageDown' ? 3 : 0;
    if (!d) return;
    e.preventDefault();
    const i = Math.max(0, Math.min(items.length - 1, index + d));
    if (i !== index) {
      haptic('tick');
      onpick(i);
    }
  }
  function tapItem(i: number) {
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
  aria-valuemax={items.length - 1}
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
  {#each items as it, i (i)}
    {@const d = Math.min(2.6, Math.abs(i - pos))}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="it {align}" class:sel={i === index} aria-hidden="true" style="opacity:{1 - d * 0.3};transform:scale({1 - d * 0.06})" onclick={() => tapItem(i)}>{it}</div>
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
