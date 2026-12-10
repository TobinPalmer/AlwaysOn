<!--
  iOS pull-down menu anchored to a button (UIMenu from a bar button): grouped sections with
  thick separators, checkmarks for option state, springs out of the anchor's corner. No lifted
  copy of the anchor (unlike the long-press ContextMenu). Esc / tap outside closes.
    <PullDownMenu bind:open anchor={btn} sections={[{ title: 'Sort by', items: [...] }]} />
-->
<script lang="ts" module>
  import type { MenuItem } from '$lib/ui/ContextMenu.svelte';
  export interface MenuSection {
    title?: string;
    items: MenuItem[];
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { portal } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';
  import Icon from '$lib/ui/Icon.svelte';

  interface Props {
    open?: boolean;
    anchor: HTMLElement | null | undefined;
    sections: MenuSection[];
    label?: string;
    /** keep the menu up after picking a checkable item (iOS keeps it for toggles inline) */
    stayOnCheck?: boolean;
  }
  let { open = $bindable(false), anchor, sections, label = 'Menu', stayOnCheck = false }: Props = $props();

  let menuEl = $state<HTMLDivElement>();
  let pos = $state({ top: 0, right: 12, up: false, alignLeft: false, left: 12 });

  $effect(() => {
    if (!open || !anchor) return;
    const r = anchor.getBoundingClientRect();
    void tick().then(() => {
      const mh = menuEl?.offsetHeight ?? 300;
      const mw = menuEl?.offsetWidth ?? 250;
      const below = r.bottom + 6 + mh < innerHeight - 16;
      const alignLeft = r.left + r.width / 2 < innerWidth / 2;
      pos = {
        top: below ? r.bottom + 6 : Math.max(12, r.top - 6 - mh),
        right: Math.max(10, innerWidth - r.right),
        left: Math.max(10, Math.min(r.left, innerWidth - mw - 10)),
        up: !below,
        alignLeft,
      };
      menuEl?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    });
  });

  function close() {
    open = false;
    anchor?.focus({ preventScroll: true });
  }
  function pick(it: MenuItem) {
    if (it.disabled) return;
    haptic(it.destructive ? 'warning' : it.checked !== undefined ? 'select' : 'tick');
    if (!(stayOnCheck && it.checked !== undefined)) close();
    it.run();
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const bs = [...(menuEl?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
      const i = bs.indexOf(document.activeElement as HTMLButtonElement);
      bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]?.focus();
    }
  }
</script>

<!-- capture phase so an Escape meant for this layer never also closes the sheet underneath -->
<svelte:window onkeydowncapture={open ? key : undefined} />

{#if open}
  <div class="pd-layer" use:portal role="presentation">
    <button class="pd-scrim" aria-label="Close menu" onclick={close}></button>
    <div
      class="pd material"
      class:up={pos.up}
      class:left={pos.alignLeft}
      bind:this={menuEl}
      style="top:{pos.top}px;{pos.alignLeft ? `left:${pos.left}px` : `right:${pos.right}px`}"
      role="menu"
      aria-label={label}
    >
      {#each sections as s, si (si)}
        <div class="sec" role="group" aria-label={s.title}>
          {#if s.title}<div class="stitle">{s.title}</div>{/if}
          {#each s.items as it (it.label)}
            <button
              class="item"
              class:destructive={it.destructive}
              disabled={it.disabled}
              role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={it.checked}
              onclick={() => pick(it)}
            >
              <span class="ck" aria-hidden="true">{#if it.checked}<Icon name="check" size={16} stroke={2.6} />{/if}</span>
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
  .pd-layer {
    position: fixed;
    inset: 0;
    z-index: var(--z-menu);
  }
  .pd-scrim {
    position: absolute;
    inset: 0;
    width: 100%;
    background: transparent;
  }
  .pd {
    position: fixed;
    /* wide enough that "Show system processes" stays on one line */
    width: min(280px, calc(100vw - 32px));
    max-height: calc(100dvh - 32px);
    overflow-y: auto;
    border-radius: 14px;
    box-shadow: var(--shadow-pop);
    transform-origin: top right;
    animation: pd-in var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  /* a touch thicker than the shared material so the live list never reads through */
  .pd.material {
    background: color-mix(in oklch, var(--surface) 88%, transparent);
    -webkit-backdrop-filter: blur(30px) saturate(1.8);
    backdrop-filter: blur(30px) saturate(1.8);
  }
  .pd.left {
    transform-origin: top left;
  }
  .pd.up {
    transform-origin: bottom right;
  }
  .pd.up.left {
    transform-origin: bottom left;
  }
  @keyframes pd-in {
    from {
      opacity: 0;
      transform: scale(calc(1 - 0.75 * var(--dur-move)));
    }
  }
  .sec + .sec {
    border-top: 7px solid color-mix(in oklch, var(--label) 7%, transparent);
  }
  .stitle {
    padding: 9px 16px 6px 38px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 16px 0 12px;
    font-size: var(--fs-body);
    color: var(--label);
    text-align: left;
  }
  .stitle + .item,
  .item + .item {
    border-top: 0.5px solid var(--separator);
  }
  .item:active,
  .item:focus-visible {
    background: var(--fill);
    outline: none;
  }
  .ck {
    flex: none;
    width: 18px;
    display: grid;
    place-items: center;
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
