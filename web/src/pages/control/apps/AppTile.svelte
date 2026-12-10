<!--
  Launcher tile: app icon, name, a 5px accent dot when it has a window open (iPad dock style).
  While launching, a progress ring runs on the icon until the app's window actually shows up in
  the `windows` topic (parent decides); if nothing appears in time it shows a warning badge and
  the next tap retries.
-->
<script lang="ts" module>
  export type LaunchState = 'launching' | 'done' | 'timeout';
</script>

<script lang="ts">
  import type { App } from '$lib/types/desktop';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { iconSrc, tileName } from './util';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    app: App;
    running: boolean;
    pinned?: boolean;
    launch?: LaunchState;
    menu: MenuItem[];
    /** one-line reason under the name (Suggested list) */
    note?: string;
    /** 'row': list row (icon · name + note · Open pill) for Suggested; default grid tile */
    layout?: 'tile' | 'row';
    onlaunch: () => void;
  }
  let { app, running, pinned = false, launch, menu, note, layout = 'tile', onlaunch }: Props = $props();

  let broken = $state(false);
  const src = $derived(iconSrc(app.icon_url, 128));
  const label = $derived(
    [app.name, launch === 'launching' ? 'opening' : launch === 'timeout' ? 'didn’t open, tap to try again' : running ? 'running' : null, pinned ? 'pinned' : null].filter(Boolean).join(', '),
  );
  // A tiny inline glyph instead of letters when the agent has no icon for this app
  const tint = $derived(`oklch(0.62 0.13 ${[...app.name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)})`);
</script>

<ContextMenu items={menu} title={app.name}>
  <Pressable class="tile {layout === 'row' ? 'trow' : ''}" label={note && layout === 'row' ? `${label}. ${note}` : label} haptic={false} onclick={onlaunch}>
    <span class="ic" class:busy={launch === 'launching'} class:fail={launch === 'timeout'} class:rm={settings.reducedMotion}>
      {#if !broken}
        <img src={src} alt="" width="58" height="58" loading="lazy" draggable="false" onerror={() => (broken = true)} />
      {:else}
        <span class="ph" style="--t:{tint}"><Icon name="apps" size={26} stroke={2} /></span>
      {/if}
      {#if launch === 'launching' || launch === 'done'}
        <svg class="ring" class:done={launch === 'done'} viewBox="0 0 36 36" aria-hidden="true">
          <circle class="trk" cx="18" cy="18" r="11" />
          <circle class="bar" cx="18" cy="18" r="11" pathLength="100" />
        </svg>
      {:else if launch === 'timeout'}
        <span class="warn" aria-hidden="true"><Icon name="warning" size={13} stroke={2.6} /></span>
      {/if}
      {#if pinned}<span class="pin" aria-hidden="true"><Icon name="pin" size={10} stroke={2.6} /></span>{/if}
    </span>
    {#if layout === 'row'}
      <span class="tx">
        <span class="rn">{app.name}{#if running}<i class="run on" class:rm={settings.reducedMotion} aria-hidden="true"></i>{/if}</span>
        {#if note}<span class="note">{note}</span>{/if}
      </span>
      <span class="cta" class:dim={launch === 'launching'} aria-hidden="true">{launch === 'launching' ? 'Opening' : launch === 'timeout' ? 'Retry' : 'Open'}</span>
    {:else}
      <span class="nm">{tileName(app.name)}</span>
      {#if note}<span class="note">{note}</span>{/if}
      <i class="run" class:on={running} class:rm={settings.reducedMotion} role={running ? 'img' : 'presentation'} aria-label={running ? 'running' : undefined}></i>
    {/if}
  </Pressable>
</ContextMenu>

<style>
  :global(.cm-host) > :global(.tile) {
    display: block;
  }
  :global(.tile) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    min-width: 0;
    width: 100%;
    padding: 6px 0 2px;
    position: relative;
  }
  .ic {
    position: relative;
    display: grid;
    width: 58px;
    height: 58px;
    border-radius: 13px;
    box-shadow: var(--shadow-card);
    transition: transform var(--dur-spring-snappy, 420ms) var(--spring-snappy);
  }
  .ic img,
  .ph {
    width: 58px;
    height: 58px;
    border-radius: 13px;
    display: block;
  }
  .ph {
    display: grid;
    place-items: center;
    background: var(--t);
    color: var(--on-accent);
  }
  .ic.busy img {
    filter: brightness(0.62) saturate(0.8);
    transition: filter 200ms;
  }
  .ic.busy {
    transform: scale(0.94);
  }
  .ic.fail img {
    opacity: 0.6;
  }
  .ring {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    transform: rotate(-90deg);
    animation: ao-fade-in 160ms var(--ease-out) both;
  }
  .ring circle {
    fill: none;
    stroke-width: 3.2;
  }
  .trk {
    stroke: rgb(255 255 255 / 0.28);
  }
  .bar {
    stroke: #fff;
    stroke-linecap: round;
    stroke-dasharray: 100;
    stroke-dashoffset: 100;
    /* eases toward ~90% while we wait; the real window appearing completes it */
    animation: grow 9s cubic-bezier(0.1, 0.7, 0.2, 1) forwards;
  }
  .ring.done .bar {
    animation: none;
    stroke-dashoffset: 0;
    transition: stroke-dashoffset 260ms var(--ease-out);
  }
  .ring.done {
    animation: out 260ms 240ms var(--ease-out) forwards;
  }
  @keyframes grow {
    from {
      stroke-dashoffset: 96;
    }
    to {
      stroke-dashoffset: 10;
    }
  }
  @keyframes out {
    to {
      opacity: 0;
    }
  }
  .warn,
  .pin {
    position: absolute;
    display: grid;
    place-items: center;
    border-radius: 50%;
    box-shadow: 0 0 0 2px var(--surface);
  }
  .warn {
    top: -5px;
    right: -5px;
    width: 20px;
    height: 20px;
    background: var(--warn);
    color: #000;
    animation: ao-rise-in 300ms var(--ease-out) both;
  }
  .pin {
    top: -4px;
    left: -4px;
    width: 17px;
    height: 17px;
    background: var(--label-2);
    color: var(--surface);
  }
  /* one line, fixed height: long names (“Armoury Crate”) ellipsize instead of making rows uneven */
  .nm {
    display: block;
    max-width: 100%;
    height: 1.25em;
    font-size: var(--fs-caption1);
    color: var(--label);
    text-align: center;
    line-height: 1.25;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 0 2px;
  }
  .note {
    margin-top: -3px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    line-height: 1.1;
  }
  /* Suggested list row: 40px icon, name + one-line reason, trailing Open pill */
  :global(.tile.trow) {
    flex-direction: row;
    gap: var(--sp-3);
    min-height: 60px;
    padding: 8px var(--sp-4);
    text-align: left;
  }
  :global(.trow) .ic,
  :global(.trow) .ic img,
  :global(.trow) .ph {
    width: 40px;
    height: 40px;
    border-radius: 9px;
    flex: none;
  }
  :global(.trow) .ic {
    box-shadow: none;
  }
  :global(.trow) .warn {
    width: 17px;
    height: 17px;
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .rn {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: var(--fs-body);
    color: var(--label);
    line-height: 1.25;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rn .run {
    flex: none;
    width: 6px;
    height: 6px;
  }
  :global(.trow) .note {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cta {
    flex: none;
    min-width: 64px;
    height: 30px;
    display: grid;
    place-items: center;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .cta.dim {
    opacity: 0.5;
  }
  .run {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--accent);
    opacity: 0;
    transform: scale(0.4);
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform 300ms var(--spring-snappy);
  }
  .run.on {
    opacity: 1;
    transform: none;
  }
  /* Reduce Motion: no shrink while launching, the running dot and warning badge just fade */
  .ic.rm,
  .ic.rm.busy {
    transform: none;
    transition: none;
  }
  .ic.rm .warn {
    animation-name: ao-fade-in;
  }
  .run.rm {
    transform: none;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
</style>
