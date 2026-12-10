<!--
  iOS Messages-style long-press menu for your chat bubbles: the bubble lifts in place (scale 1.02 +
  a shadow that follows its own shape), the rest of the screen dims and blurs, and the menu opens under
  it, aligned to the bubble's trailing edge. Medium haptic on open. Also opens on right-click, the
  context-menu key / Shift+F10, and Escape closes it.

    <BubbleMenu items={[{ label: 'Copy', icon: 'copy', run: copy }]} radius="21px 21px 7px 21px">
      <div class="bubble">…</div>
    </BubbleMenu>
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { tick } from 'svelte';
  import { portal } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';
  import Icon from '$lib/ui/Icon.svelte';
  import type { MenuItem } from '$lib/ui/ContextMenu.svelte';

  interface Props {
    items: MenuItem[];
    /** accessible name of the bubble ("Your message") */
    label?: string;
    /** the bubble's border-radius, so the lift shadow matches its shape */
    radius?: string;
    /** which edge the menu lines up with */
    align?: 'start' | 'end';
    children: Snippet;
  }
  let { items, label = 'Message', radius = '21px', align = 'end', children }: Props = $props();

  let host = $state<HTMLDivElement>();
  let menuEl = $state<HTMLDivElement>();
  let open = $state(false);
  let rect = $state<DOMRect | null>(null);
  let pos = $state({ top: 0, left: 0, up: false, shift: 0 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sx = 0;
  let sy = 0;
  let suppressClick = false;
  let pressing = $state(false);

  async function show() {
    if (!host || !items.length) return;
    pressing = false;
    rect = host.getBoundingClientRect();
    open = true;
    haptic('medium');
    await tick();
    const mh = menuEl?.offsetHeight ?? 150;
    const mw = menuEl?.offsetWidth ?? 220;
    const vh = innerHeight;
    const gap = 10;
    let shift = 0;
    let up = false;
    let top = rect.bottom + gap;
    if (top + mh > vh - 24) {
      // like Messages: slide the bubble up so the menu fits under it; above it if the bubble is tall
      const need = top + mh - (vh - 24);
      if (rect.top - need > 64) shift = -need;
      else up = true;
      top = up ? Math.max(56, rect.top - gap - mh) : top + shift;
    }
    const left = align === 'end' ? Math.min(innerWidth - mw - 12, Math.max(12, rect.right - mw)) : Math.min(innerWidth - mw - 12, Math.max(12, rect.left));
    pos = { top, left, up, shift };
    menuEl?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }

  function close() {
    if (!open) return;
    open = false;
    host?.focus({ preventScroll: true });
  }

  function down(e: PointerEvent) {
    if (e.button > 0) return;
    sx = e.clientX;
    sy = e.clientY;
    suppressClick = false;
    clearTimeout(timer);
    pressing = true;
    timer = setTimeout(() => {
      suppressClick = true;
      void show();
    }, 450);
  }
  function move(e: PointerEvent) {
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 8) cancel();
  }
  function cancel() {
    clearTimeout(timer);
    pressing = false;
  }
  function click(e: MouseEvent) {
    if (!suppressClick) return;
    e.preventDefault();
    e.stopPropagation();
    suppressClick = false;
  }
  function ctx(e: MouseEvent) {
    e.preventDefault();
    cancel();
    void show();
  }
  function hostKey(e: KeyboardEvent) {
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      void show();
    }
  }
  function pick(it: MenuItem) {
    if (it.disabled) return;
    haptic(it.destructive ? 'warning' : 'tick');
    open = false;
    it.run();
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const bs = [...(menuEl?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
      const i = bs.indexOf(document.activeElement as HTMLButtonElement);
      bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]?.focus();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  bind:this={host}
  class="bm-host"
  class:lifted={open}
  class:pressing
  role="group"
  tabindex="0"
  aria-label="{label}. Press Shift F10 for actions"
  onpointerdown={down}
  onpointermove={move}
  onpointerup={cancel}
  onpointercancel={cancel}
  onpointerleave={cancel}
  onclickcapture={click}
  oncontextmenu={ctx}
  onkeydown={hostKey}
>
  {@render children()}
</div>

{#if open && rect}
  <div class="bm-layer" use:portal role="presentation" onkeydown={key}>
    <button class="scrim" aria-label="Close menu" tabindex="-1" onclick={close}></button>
    <div
      class="lift"
      class:end={align === 'end'}
      style="top:{rect.top + pos.shift}px;left:{rect.left}px;width:{rect.width}px;height:{rect.height}px;--r:{radius}"
      aria-hidden="true"
    >
      <div class="lift-inner">{@render children()}</div>
    </div>
    <div class="menu material" class:up={pos.up} class:end={align === 'end'} bind:this={menuEl} style="top:{pos.top}px;left:{pos.left}px" role="menu" aria-label="{label} actions">
      {#each items as it (it.label)}
        <button class="item" class:destructive={it.destructive} disabled={it.disabled} role="menuitem" onclick={() => pick(it)}>
          <span class="il">{it.label}</span>
          {#if it.icon}<Icon name={it.icon} size={18} stroke={1.9} />{/if}
        </button>
      {/each}
    </div>
  </div>
{/if}

<style>
  .bm-host {
    max-width: 100%;
    border-radius: 21px;
    -webkit-touch-callout: none;
    transition: transform 450ms var(--ease-out);
  }
  .bm-host:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  /* the press "charges" toward the lift, like Messages */
  .bm-host.pressing {
    transform: scale(0.97);
  }
  @media (hover: none) {
    .bm-host {
      user-select: none;
      -webkit-user-select: none;
    }
  }
  .bm-host.lifted {
    visibility: hidden;
    transition: none;
    transform: none;
  }
  .bm-layer {
    position: fixed;
    inset: 0;
    z-index: var(--z-menu);
  }
  .scrim {
    position: absolute;
    inset: 0;
    width: 100%;
    background: var(--scrim);
    -webkit-backdrop-filter: blur(14px);
    backdrop-filter: blur(14px);
    animation: ao-fade-in var(--dur-ui) var(--ease-out);
  }
  .lift {
    position: fixed;
    pointer-events: none;
    display: flex;
    transition: top var(--dur-spring-smooth) var(--spring-smooth);
  }
  .lift.end {
    justify-content: flex-end;
  }
  .lift-inner {
    position: relative;
    max-width: 100%;
    border-radius: var(--r);
    transform: scale(1.02);
    transform-origin: right center;
    animation: bm-lift var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .lift:not(.end) .lift-inner {
    transform-origin: left center;
  }
  /* the shadow follows the bubble's shape and fades in (opacity only) */
  .lift-inner::after {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    box-shadow:
      0 10px 30px rgb(0 0 0 / 0.22),
      0 2px 8px rgb(0 0 0 / 0.12);
    animation: ao-fade-in var(--dur-ui) var(--ease-out) both;
  }
  .lift-inner > :global(*) {
    max-width: 100% !important;
  }
  @keyframes bm-lift {
    from {
      transform: scale(0.97);
    }
    to {
      transform: scale(1.02);
    }
  }
  .menu {
    position: fixed;
    min-width: 220px;
    max-width: 280px;
    border-radius: 14px;
    box-shadow: var(--shadow-pop);
    overflow: hidden;
    transform-origin: top left;
    animation: bm-menu var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  .menu.end {
    transform-origin: top right;
  }
  .menu.up {
    transform-origin: bottom left;
  }
  .menu.up.end {
    transform-origin: bottom right;
  }
  @keyframes bm-menu {
    from {
      opacity: 0;
      transform: scale(0.8);
    }
  }
  .item {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 44px;
    padding: 0 16px;
    font-size: var(--fs-body);
    color: var(--label);
    text-align: left;
  }
  .item + .item {
    border-top: 0.5px solid var(--separator);
  }
  .item:active,
  .item:focus-visible {
    background: var(--fill);
    outline: none;
  }
  .il {
    flex: 1;
  }
  .item.destructive {
    color: var(--bad);
  }
  .item:disabled {
    color: var(--label-4, var(--label-3));
  }

  :global([data-motion='reduce']) .bm-host,
  :global([data-motion='reduce']) .lift {
    transition: none;
  }
  :global([data-motion='reduce']) .bm-host.pressing {
    transform: none;
  }
  :global([data-motion='reduce']) .lift-inner,
  :global([data-motion='reduce']) .menu {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .bm-host,
    .lift {
      transition: none;
    }
    .bm-host.pressing {
      transform: none;
    }
    .lift-inner,
    .menu {
      animation: none;
    }
  }
</style>
