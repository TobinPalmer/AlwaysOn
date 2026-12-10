<!--
  GlazeWM workspace chips: number, name and the icons of the apps on it. Tap to switch; long-press
  for "Move <focused window> Here"; drop a dragged window row onto a chip to move it. Horizontally
  scrolling with snap points and a fade on whichever edge has more content.
-->
<script lang="ts">
  import type { GlazeWorkspace, WindowInfo } from '$lib/types/desktop';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { cleanTitle } from './WindowRow.svelte';
  import { iconSrc } from './util';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    spaces: GlazeWorkspace[];
    windows: WindowInfo[];
    /** workspace under a dragged window */
    over?: string | null;
    dragging?: boolean;
    onfocus: (name: string) => void;
    onmovehere: (w: WindowInfo, name: string) => void;
  }
  let { spaces, windows, over = null, dragging = false, onfocus, onmovehere }: Props = $props();

  const focusedWin = $derived(windows.find((w) => w.focused) ?? null);
  const appsOn = (name: string) => [...new Map(windows.filter((w) => w.workspace === name).map((w) => [w.app, w])).values()];
  const short = (t: string, n = 22) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

  let el = $state<HTMLElement>();
  let fadeL = $state(false);
  let fadeR = $state(false);
  function edges() {
    if (!el) return;
    fadeL = el.scrollLeft > 4;
    fadeR = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
  }
  $effect(() => {
    void spaces.length;
    if (!el) return;
    edges();
    const ro = new ResizeObserver(edges);
    ro.observe(el);
    return () => ro.disconnect();
  });
  // keep the focused workspace in view
  $effect(() => {
    const f = spaces.find((s) => s.focused)?.name;
    if (!el || !f) return;
    const chip = el.querySelector<HTMLElement>(`[data-drop-ws="${CSS.escape(f)}"]`);
    if (!chip) return;
    const l = chip.offsetLeft - el.offsetLeft;
    if (l < el.scrollLeft || l + chip.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollTo({ left: l - 16, behavior: 'smooth' });
  });
</script>

<div
  class="spaces"
  class:fl={fadeL}
  class:fr={fadeR}
  class:rm={settings.reducedMotion}
  class:dragging
  bind:this={el}
  onscroll={edges}
  role="listbox"
  aria-label="Workspaces"
  aria-orientation="horizontal"
>
  {#each spaces as s (s.name)}
    {@const apps = appsOn(s.name)}
    {@const label = s.display_name ?? (s.window_count ? `${s.window_count} windows` : 'Empty')}
    <ContextMenu
      title="Workspace {s.name}{s.display_name ? ` · ${s.display_name}` : ''}"
      items={[
        {
          label: focusedWin ? `Move “${short(cleanTitle(focusedWin.title) || focusedWin.app)}” Here` : 'Move Focused Window Here',
          icon: 'window',
          disabled: !focusedWin || focusedWin.workspace === s.name,
          run: () => focusedWin && onmovehere(focusedWin, s.name),
        },
        { label: s.focused ? 'Current Workspace' : 'Switch to Workspace', icon: 'sidebar', disabled: s.focused, run: () => onfocus(s.name) },
      ]}
    >
      <div class="slot" data-drop-ws={s.name} class:over={over === s.name}>
        <Pressable
          class="space {s.focused ? 'on' : ''} {s.displayed && !s.focused ? 'shown' : ''}"
          role="option"
          selected={s.focused}
          haptic="select"
          label="Workspace {s.name}, {label}{s.displayed && !s.focused ? ', on screen' : ''}"
          onclick={() => onfocus(s.name)}
        >
          <span class="top">
            <span class="n num">{s.name}</span>
            {#if s.displayed && !s.focused}<i class="vis" aria-hidden="true"></i>{/if}
          </span>
          <span class="l">{label}</span>
          <span class="ics" aria-hidden="true">
            {#each apps.slice(0, 3) as w (w.app)}<img src={iconSrc(w.icon_url, 48)} alt="" draggable="false" />{/each}
            {#if apps.length > 3}<span class="more num">+{apps.length - 3}</span>{/if}
            {#if !apps.length}<span class="none"></span>{/if}
          </span>
        </Pressable>
      </div>
    </ContextMenu>
  {/each}
</div>

<style>
  .spaces {
    --fade: 28px;
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--sp-4));
    padding: 4px var(--sp-4) 8px;
    scroll-snap-type: x mandatory;
    scroll-padding-inline: var(--sp-4) calc(var(--sp-4) + var(--fade));
    overscroll-behavior-x: contain;
    --l: 0px;
    /* the trailing fade is always on: at the very end it only covers the spacer + padding */
    --r: var(--fade);
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--l), #000 calc(100% - var(--r)), transparent 100%);
    mask-image: linear-gradient(to right, transparent 0, #000 var(--l), #000 calc(100% - var(--r)), transparent 100%);
  }
  .spaces.fl {
    --l: var(--fade);
  }
  .spaces::-webkit-scrollbar {
    display: none;
  }
  /* trailing spacer: the last chip scrolls fully clear of the edge fade */
  .spaces::after {
    content: '';
    flex: none;
    width: calc(var(--fade) - var(--sp-2) + 8px);
  }
  .spaces > :global(.cm-host) {
    flex: none;
    scroll-snap-align: start;
  }
  .slot {
    border-radius: var(--r-control);
    transition: transform 260ms var(--spring-snappy);
  }
  .dragging .slot {
    box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .slot.over {
    transform: scale(1.06);
  }
  /* Reduce Motion: the drop target is marked by its ring only, no grow */
  .spaces.rm .slot {
    transition: none;
  }
  .spaces.rm .slot.over {
    transform: none;
  }
  .slot :global(.space) {
    width: 96px;
    height: 88px;
    display: flex !important;
    flex-direction: column;
    align-items: stretch;
    gap: 1px;
    padding: 9px 10px 10px;
    border-radius: var(--r-control);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    text-align: left;
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out),
      box-shadow var(--dur-ui) var(--ease-out);
  }
  .slot.over :global(.space) {
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 2px var(--accent);
  }
  .slot :global(.space.on) {
    background: color-mix(in srgb, var(--accent) 20%, var(--surface));
    color: var(--accent);
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 1.5px var(--accent);
  }
  .slot :global(.space.on .l) {
    opacity: 1;
  }
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .n {
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    line-height: 1.1;
  }
  .vis {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
  }
  .l {
    font-size: var(--fs-caption1);
    font-weight: var(--w-medium);
    opacity: 0.72;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-transform: capitalize;
  }
  .ics {
    display: flex;
    align-items: center;
    gap: 3px;
    margin-top: auto;
    min-height: 18px;
  }
  .ics img {
    width: 18px;
    height: 18px;
    border-radius: 4.5px;
  }
  :global(.space.on) .ics img {
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 30%, transparent);
  }
  .more {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    opacity: 0.7;
  }
  .none {
    width: 18px;
    height: 18px;
    border-radius: 4.5px;
    box-shadow: inset 0 0 0 1px currentColor;
    opacity: 0.25;
  }
</style>
