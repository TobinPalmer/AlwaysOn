<!--
  Long-press context menu (iOS style): the pressed element lifts, the rest of the screen dims and
  blurs, a menu appears anchored to it.
    <ContextMenu items={[{ label: 'Copy IP', icon: 'copy', run: copy }, { label: 'Kill', icon: 'trash', destructive: true, run: kill }]}>
      <ListRow title="chrome.exe" ... />
    </ContextMenu>
  Also opens on right-click (desktop) and via `open()` from a parent with bind:this.
  Group items iOS-style with `{ separator: true }` (a thick section gap), optionally titled:
    items={[{ label: 'Copy', run }, { separator: true, label: 'Sort By' }, { label: 'Name', checked: true, run }]}
  or with first-class sections: { section: 'Sort By', items: [{ label: 'Name', checked: true, run }] }
-->
<script lang="ts" module>
  import type { IconName } from './icons';
  export interface MenuItem {
    label: string;
    icon?: IconName;
    destructive?: boolean;
    disabled?: boolean;
    /** checkmark state for option menus (sort order, view mode); `undefined` = not a checkable item */
    checked?: boolean;
    run: () => void;
  }
  /** Section break between groups of items; `label` adds a small section title under the gap. */
  export interface MenuSeparator {
    separator: true;
    label?: string;
  }
  export type MenuEntry = MenuItem | MenuSeparator;
  /** First-class section: its items as one group, with an optional small title.
   *  items={[{ label: 'Copy', run }, { section: 'Sort By', items: [{ label: 'Name', checked: true, run }] }]} */
  export interface MenuSection {
    section?: string;
    items: MenuItem[];
  }
  export const isSection = (e: MenuEntry | MenuSection): e is MenuSection => 'items' in e && Array.isArray(e.items);
  export const isSeparator = (e: MenuEntry | MenuSection): e is MenuSeparator => 'separator' in e && e.separator === true;
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { tick } from 'svelte';
  import { portal } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';
  import Icon from './Icon.svelte';

  interface Props {
    items: (MenuEntry | MenuSection)[];
    title?: string;
    disabled?: boolean;
    children: Snippet;
  }
  let { items, title, disabled = false, children }: Props = $props();
  const flat = $derived(items.flatMap((i) => (isSection(i) ? i.items : isSeparator(i) ? [] : [i])));
  const hasChecks = $derived(flat.some((i) => i.checked !== undefined));
  /** items split into sections at separators / sections (empty sections dropped: no leading/doubled gaps) */
  const sections = $derived.by(() => {
    const out: { label?: string; items: MenuItem[] }[] = [{ items: [] }];
    for (const e of items) {
      if (isSection(e)) {
        out.push({ label: e.section, items: [...e.items] }, { items: [] });
      } else if (isSeparator(e)) out.push({ label: e.label, items: [] });
      else out[out.length - 1].items.push(e);
    }
    return out.filter((sec) => sec.items.length);
  });

  let host = $state<HTMLDivElement>();
  let menuEl = $state<HTMLDivElement>();
  let open = $state(false);
  let rect = $state<DOMRect | null>(null);
  let pos = $state({ top: 0, left: 0, up: false });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sx = 0;
  let sy = 0;
  let suppressClick = false;

  export async function show() {
    if (disabled || !host) return;
    rect = host.getBoundingClientRect();
    open = true;
    haptic('medium');
    await tick();
    const mh = menuEl?.offsetHeight ?? 200;
    const mw = menuEl?.offsetWidth ?? 240;
    const vh = innerHeight;
    const below = rect.bottom + 8 + mh < vh - 24;
    pos = {
      top: below ? rect.bottom + 8 : Math.max(60, rect.top - 8 - mh),
      left: Math.min(Math.max(12, rect.left), innerWidth - mw - 12),
      up: !below,
    };
    menuEl?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }
  function close() {
    open = false;
  }

  function down(e: PointerEvent) {
    if (disabled || e.button > 0) return;
    sx = e.clientX;
    sy = e.clientY;
    suppressClick = false;
    clearTimeout(timer);
    timer = setTimeout(() => {
      suppressClick = true;
      show();
    }, 450);
  }
  function move(e: PointerEvent) {
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 8) clearTimeout(timer);
  }
  function cancel() {
    clearTimeout(timer);
  }
  function click(e: MouseEvent) {
    if (suppressClick) {
      e.preventDefault();
      e.stopPropagation();
      suppressClick = false;
    }
  }
  function ctx(e: MouseEvent) {
    e.preventDefault();
    clearTimeout(timer);
    show();
  }
  function pick(it: MenuItem) {
    if (it.disabled) return;
    haptic(it.destructive ? 'warning' : 'tick');
    close();
    it.run();
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') close();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const bs = [...(menuEl?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
      const i = bs.indexOf(document.activeElement as HTMLButtonElement);
      bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]?.focus();
    }
  }
</script>

<div
  bind:this={host}
  class="cm-host"
  class:lifted={open}
  role="presentation"
  onpointerdown={down}
  onpointermove={move}
  onpointerup={cancel}
  onpointercancel={cancel}
  onclickcapture={click}
  oncontextmenu={ctx}
>
  {@render children()}
</div>

{#if open && rect}
  <div class="cm-layer" use:portal role="presentation" onkeydown={key}>
    <button class="scrim" aria-label="Close menu" onclick={close}></button>
    <div class="lift" style="top:{rect.top}px;left:{rect.left}px;width:{rect.width}px;height:{rect.height}px" aria-hidden="true">
      <div class="lift-inner">{@render children()}</div>
    </div>
    <div class="menu material" class:up={pos.up} bind:this={menuEl} style="top:{pos.top}px;left:{pos.left}px" role="menu" aria-label={title}>
      {#if title}<div class="mtitle">{title}</div>{/if}
      {#each sections as sec, si (si)}
        <div class="sec" role="group" aria-label={sec.label}>
          {#if sec.label}<div class="slabel">{sec.label}</div>{/if}
          {#each sec.items as it}
            <button
              class="item"
              class:destructive={it.destructive}
              class:checkable={hasChecks}
              disabled={it.disabled}
              role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={it.checked}
              onclick={() => pick(it)}
            >
              {#if hasChecks}<span class="ck">{#if it.checked}<Icon name="check" size={16} stroke={2.4} />{/if}</span>{/if}
              <span class="il">{it.label}</span>
              {#if it.icon}<Icon name={it.icon} size={18} stroke={1.9} />{/if}
            </button>
          {/each}
        </div>
      {/each}
    </div>
  </div>
{/if}

<style>
  .cm-host {
    -webkit-touch-callout: none;
    user-select: none;
    -webkit-user-select: none;
    transition: transform 450ms var(--ease-out);
  }
  .cm-host:active {
    transform: scale(0.985);
  }
  /* the lifted copy fills the pressed element's box (square Home widgets, cards) */
  .lift-inner > :global(*) {
    height: 100%;
  }
  .cm-host.lifted {
    visibility: hidden;
  }
  .cm-layer {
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
  }
  .lift-inner {
    height: 100%;
    border-radius: var(--r-card);
    box-shadow: var(--shadow-pop);
    background: var(--surface);
    overflow: hidden;
    animation: lift var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  @keyframes lift {
    from {
      transform: scale(0.97);
    }
    to {
      transform: scale(1.02);
    }
  }
  .lift-inner {
    transform: scale(1.02);
  }
  .menu {
    position: fixed;
    min-width: 240px;
    max-width: 290px;
    border-radius: 14px;
    box-shadow: var(--shadow-pop);
    overflow: hidden;
    transform-origin: top left;
    animation: menu-in var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  .menu.up {
    transform-origin: bottom left;
  }
  @keyframes menu-in {
    from {
      opacity: 0;
      transform: scale(calc(1 - 0.3 * var(--dur-move)));
    }
  }
  .mtitle {
    padding: 10px 16px 8px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    border-bottom: 1px solid var(--separator);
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
    border-top: 1px solid var(--separator);
  }
  /* iOS section break: a thick translucent gap between groups */
  .sec + .sec {
    border-top: 8px solid var(--fill-3);
  }
  .slabel {
    padding: 8px 16px 6px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    border-bottom: 1px solid var(--separator);
  }
  .item:active,
  .item:focus-visible {
    background: var(--fill);
    outline: none;
  }
  .item.checkable {
    padding-left: 10px;
  }
  .ck {
    flex: none;
    width: 18px;
    margin-right: -4px;
    display: grid;
    place-items: center;
    color: var(--label);
  }
  .il {
    flex: 1;
  }
  .item.destructive {
    color: var(--bad);
  }
  .item:disabled {
    color: var(--label-4);
  }
</style>
