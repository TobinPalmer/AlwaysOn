<!--
  The mixer row's output chip ("Speakers ⌄"): tap (or hold) for a menu of outputs. Accent-tinted when
  the app is routed away from the system default. Self-contained (its own menu ref), because the row
  around it is itself a ContextMenu whose lifted copy renders a second instance of this chip; a
  press here never arms the row's long-press menu.
    <OutputChip text="AirPods" routed items={menuFor(s)} title="Play Spotify on" label="…" />
-->
<script lang="ts">
  import ContextMenu, { type MenuEntry } from '$lib/ui/ContextMenu.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';

  interface Props {
    text: string;
    label: string;
    title: string;
    items: MenuEntry[];
    routed?: boolean;
  }
  let { text, label, title, items, routed = false }: Props = $props();
  let menu = $state<ReturnType<typeof ContextMenu>>();
  const own = (e: Event) => e.stopPropagation();
</script>

<div class="oc" role="presentation" onpointerdown={own} oncontextmenu={own}>
  <ContextMenu bind:this={menu} {items} {title}>
    <Pressable class="oc-btn" {label} haptic="tick" onclick={() => menu?.show()}>
      <span class="chip" class:routed>
        <span class="t">{text}</span>
        <Icon name="chevron-down" size={11} stroke={2.8} />
      </span>
    </Pressable>
  </ContextMenu>
</div>

<style>
  .oc {
    flex: none;
    display: flex;
  }
  .oc :global(.cm-host) {
    border-radius: var(--r-pill);
  }
  .oc :global(.oc-btn) {
    display: grid !important;
    place-items: center;
    min-height: 44px;
    max-width: 116px;
    padding: 0 2px 0 4px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    height: 28px;
    padding: 0 9px 0 11px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .chip :global(svg) {
    flex: none;
    opacity: 0.75;
  }
  .t {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chip.routed {
    background: var(--accent-soft);
    color: var(--accent);
  }
</style>
