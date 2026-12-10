<!--
  One shortcut tile, the same component in the grid and in the editor's live preview.
  Face: glyph (cross-fades with a small 0.9 → 1 pop when it changes) · name · meta line
  (shield + "3 actions", or the live "Dimming the screen…" while running) · per-step progress bar.
  Flat like iOS: a neutral shadow in light mode, none in dark. Amber carries dark ink.
  Pass `onpress` to make the face a button; `overlay` renders the ⋯ / − corner controls.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { scale, fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import type { IconName } from '$lib/ui/icons';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { settings } from '$lib/core/settings.svelte.js';
  import { swatchFor } from './catalog';

  interface Props {
    name: string;
    icon: IconName;
    color: string;
    count: number;
    dangerous?: boolean;
    /** last run failed → small warning triangle after the count */
    failed?: boolean;
    pinned?: boolean;
    phase?: 'run' | 'ok' | 'fail' | null;
    /** 0..1, completed steps / total */
    progress?: number;
    /** replaces the meta line (e.g. "Dimming the screen…") */
    meta?: string;
    /** grey placeholder (editor preview before the first action) */
    muted?: boolean;
    /** the name is a placeholder ("New Shortcut") */
    placeholder?: boolean;
    size?: 'grid' | 'preview';
    selected?: boolean;
    onpress?: () => void;
    pressLabel?: string;
    /** last run failed: the warning badge becomes its own button (bottom-right, 44pt) that opens the failed run */
    onfailed?: () => void;
    class?: string;
    overlay?: Snippet;
  }
  let {
    name,
    icon,
    color,
    count,
    dangerous = false,
    failed = false,
    pinned = false,
    phase = null,
    progress = 0,
    meta,
    muted = false,
    placeholder = false,
    size = 'grid',
    selected = false,
    onpress,
    pressLabel,
    onfailed,
    class: cls = '',
    overlay,
  }: Props = $props();

  const sw = $derived(swatchFor(color));
  const countText = $derived(count === 0 ? 'No actions' : `${count} ${count === 1 ? 'action' : 'actions'}`);
  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
  /** the failed badge is a separate button (never nested inside the face's button) */
  const failBtn = $derived(failed && !!onfailed && !phase && !meta);
  const a11y = $derived(
    [pressLabel ?? name, countText, dangerous && !/protected/i.test(pressLabel ?? '') ? 'Includes protected actions, hold to confirm' : '', failed ? 'Last run failed' : '', pinned ? 'Pinned' : ''].filter(Boolean).join('. '),
  );
</script>

{#snippet face()}
  <span class="top">
    <span class="ic">
      {#if phase === 'ok'}
        <span class="glyph" in:scale={{ start: 0.6, duration: dur(240), easing: cubicOut }}><Icon name="check-circle" size={26} stroke={2.2} /></span>
      {:else if phase === 'fail'}
        <span class="glyph" in:scale={{ start: 0.6, duration: dur(240), easing: cubicOut }}><Icon name="warning" size={26} stroke={2.2} /></span>
      {:else}
        {#key icon}
          <span class="glyph" in:scale={{ start: 0.9, duration: dur(260), easing: cubicOut }} out:fade={{ duration: dur(140) }}><Icon name={icon} size={26} stroke={2} /></span>
        {/key}
      {/if}
    </span>
    {#if pinned}<span class="pin" aria-hidden="true"><Icon name="pin" size={12} stroke={2.4} /></span>{/if}
  </span>
  <span class="bot">
    <span class="nm" class:ph={placeholder}>{name}</span>
    <span class="meta">
      {#if meta}
        <span class="mt">{meta}</span>
      {:else}
        {#if dangerous}<span class="shield"><Icon name="shield" size={13} stroke={2.4} /></span>{/if}
        <span class="mt">{countText}</span>
        {#if failed && !failBtn}<span class="fail" aria-hidden="true"><Icon name="warning" size={13} stroke={2.4} /></span>{/if}
      {/if}
    </span>
  </span>
{/snippet}

<div class="tile {size} {cls}" class:ink={sw.ink && !muted} class:muted class:running={phase === 'run'} class:selected class:has-fail={failBtn} style="--sw: {sw.hex}">
  <!-- color changes cross-fade (opacity only): the new swatch fades in over the old one -->
  {#key muted ? 'muted' : sw.hex}
    <span class="bg" style="--sw: {sw.hex}" in:fade={{ duration: dur(320) }} out:fade={{ duration: dur(120), delay: dur(320) }} aria-hidden="true"></span>
  {/key}
  {#if onpress}
    <Pressable class="tap" label={a11y} haptic={false} onclick={onpress}>{@render face()}</Pressable>
  {:else}
    <div class="tap" role="img" aria-label={a11y}>{@render face()}</div>
  {/if}

  {@render overlay?.()}

  {#if failBtn}
    <button
      type="button"
      class="failb"
      aria-label="{name}: last run failed. Show what went wrong"
      onpointerdown={(e) => e.stopPropagation()}
      onclick={(e) => {
        e.stopPropagation();
        onfailed?.();
      }}
      in:scale={{ start: 0.6, duration: dur(200), easing: cubicOut }}
    >
      <Icon name="warning" size={14} stroke={2.4} />
    </button>
  {/if}

  {#if phase}
    <span class="bar" class:done={phase !== 'run'} aria-hidden="true">
      <span class="fill" style="transform: scaleX({Math.max(0, Math.min(1, progress))})"></span>
    </span>
  {/if}
</div>

<style>
  .tile {
    position: relative;
    height: 112px;
    border-radius: 20px;
    color: #fff;
    overflow: hidden;
    isolation: isolate;
    /* AppTile.svelte leaks a global `.tile { padding; display: flex !important }`; keep ours intact */
    padding: 0;
    transition: transform 0.2s var(--ease-out);
  }
  .bg {
    position: absolute;
    inset: 0;
    z-index: -1;
    background: var(--sw);
  }
  .tile.muted .bg {
    background: var(--fill-2);
  }
  .tile.preview {
    width: 168px;
    height: 104px;
  }
  /* flat like iOS: a soft neutral lift in light mode, nothing in dark */
  :global([data-theme='light']) .tile {
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.06),
      0 4px 12px -6px rgb(0 0 0 / 0.16);
  }
  :global([data-theme='light']) .tile.muted {
    box-shadow: none;
  }
  .tile.ink {
    color: #1d1503;
  }
  .tile.muted {
    color: var(--label-2);
  }
  .tile.running {
    transform: scale(0.98);
  }
  .tile.selected {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }
  .tile :global(.tap) {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    width: 100%;
    height: 100%;
    padding: 13px 14px 13px;
    text-align: left;
    color: inherit;
  }
  .top {
    display: flex;
    align-items: flex-start;
    gap: 6px;
  }
  .ic {
    display: grid;
    height: 26px;
  }
  .glyph {
    grid-area: 1 / 1;
    display: grid;
  }
  .pin {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    margin-top: 3px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.22);
  }
  .tile.ink .pin {
    background: rgb(0 0 0 / 0.1);
  }
  .bot {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .nm {
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.015em;
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* placeholder name ("New Shortcut"): plain white at 80% (dark ink at 75% on amber), never a tint of the swatch or
     accent; dim enough to read as a hint, strong enough to stay legible on every swatch */
  .nm.ph {
    color: rgb(255 255 255 / 0.8);
  }
  .tile.ink .nm.ph {
    color: rgb(29 21 3 / 0.75);
  }
  .tile.muted .nm.ph {
    opacity: 1;
    color: var(--label-3);
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 17px;
    font-size: 13px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .mt {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .shield {
    display: grid;
    flex: none;
  }
  /* failed last run: a small warning triangle after the count (the tile's ink, so it reads on every swatch) */
  .fail {
    display: grid;
    flex: none;
    margin-left: 3px;
  }
  /* tappable failed badge: a 26pt disc in the bottom-right corner, 44×44 hit area (the button itself) */
  .tile.has-fail .bot {
    padding-right: 28px;
  }
  .failb {
    position: absolute;
    right: 0;
    bottom: 0;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--bad);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .failb::before {
    content: '';
    position: absolute;
    inset: 9px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
    transition: transform 0.16s var(--ease-out);
  }
  .failb:active::before {
    transform: scale(0.88);
  }
  .failb :global(svg) {
    position: relative;
  }
  .failb:focus-visible {
    outline: none;
  }
  .failb:focus-visible::before {
    box-shadow: 0 0 0 3px var(--accent);
  }

  /* per-step progress */
  .bar {
    position: absolute;
    left: 14px;
    right: 14px;
    bottom: 6px;
    height: 3px;
    border-radius: 2px;
    background: rgb(255 255 255 / 0.28);
    overflow: hidden;
    transition: opacity 0.4s 0.7s;
  }
  .tile.ink .bar {
    background: rgb(0 0 0 / 0.14);
  }
  .bar.done {
    opacity: 0;
  }
  .fill {
    display: block;
    height: 100%;
    background: currentColor;
    transform-origin: left center;
    transition: transform 0.32s var(--ease-out);
  }
  :global([data-motion='reduce']) .tile,
  :global([data-motion='reduce']) .failb::before,
  :global([data-motion='reduce']) .fill {
    transition: none;
  }
</style>
