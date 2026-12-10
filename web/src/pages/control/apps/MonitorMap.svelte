<!--
  Display arrangement mini-map: the PC's monitors drawn to scale in their real arrangement
  (GET /screen/monitors), each with the GlazeWM workspace it shows and the app icons on it.
  Tap a display for Live View; while dragging a window, each display is a drop target
  (`data-drop-mon`) that moves the window there (POST /windows/{id}/move {monitor}).
-->
<script lang="ts">
  import type { WindowInfo } from '$lib/types/desktop';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { Display } from './displays.svelte.js';
  import { iconSrc, plural, shortApp } from './util';

  interface Props {
    displays: Display[];
    windows: WindowInfo[];
    /** monitor index under a dragged window */
    over?: number | null;
    dragging?: boolean;
    /** window being dragged (its current display is dimmed) */
    from?: string | null;
    onlive: (d: Display) => void;
  }
  let { displays, windows, over = null, dragging = false, from = null, onlive }: Props = $props();

  let width = $state(340);
  const MAXH = 112;
  const box = $derived.by(() => {
    const x0 = Math.min(...displays.map((d) => d.x));
    const y0 = Math.min(...displays.map((d) => d.y));
    const x1 = Math.max(...displays.map((d) => d.x + d.width));
    const y1 = Math.max(...displays.map((d) => d.y + d.height));
    const k = Math.min((width - 24) / (x1 - x0), MAXH / (y1 - y0));
    return { x0, y0, k, w: (x1 - x0) * k, h: (y1 - y0) * k };
  });
  const on = (d: Display) => windows.filter((w) => d.workspace && w.workspace === d.workspace && !w.minimized);
</script>

<div class="map surface" class:dragging class:rm={settings.reducedMotion} bind:clientWidth={width}>
  <div class="stage" style="width:{box.w}px;height:{box.h}px">
    {#each displays as d (d.index)}
      {@const ws = on(d)}
      <button
        class="mon"
        class:over={over === d.index && from !== d.workspace}
        class:cur={dragging && from != null && from === d.workspace}
        data-drop-mon={d.index}
        style="left:{(d.x - box.x0) * box.k}px;top:{(d.y - box.y0) * box.k}px;width:{d.width * box.k}px;height:{d.height * box.k}px"
        aria-label="{d.name}, Display {d.index + 1}{d.workspace ? `, showing workspace ${d.workspace}` : ''}, {plural(ws.length, 'window')}. Open Live View."
        onclick={() => {
          haptic('tick');
          onlive(d);
        }}
      >
        <span class="top">
          <b class="num">{d.index + 1}</b>
          <span class="nm">{d.name}</span>
          {#if d.workspace}<span class="ws num">WS {d.workspace}</span>{/if}
        </span>
        <span class="icons">
          {#each ws.slice(0, 4) as w (w.id)}<img src={iconSrc(w.icon_url, 32)} alt="" title={shortApp(w.app)} />{/each}
          {#if ws.length > 4}<span class="more num">+{ws.length - 4}</span>{/if}
        </span>
        <span class="live" aria-hidden="true"><Icon name={dragging ? 'plus' : 'eye'} size={11} stroke={2.4} /></span>
      </button>
    {/each}
  </div>
</div>

<style>
  .map {
    border-radius: var(--r-card);
    padding: 12px;
    display: grid;
    place-items: center;
  }
  .stage {
    position: relative;
  }
  .mon {
    position: absolute;
    padding: 2px;
    -webkit-tap-highlight-color: transparent;
  }
  .mon::before {
    content: '';
    position: absolute;
    inset: 2px;
    border-radius: 7px;
    background: var(--fill-3);
    box-shadow: inset 0 0 0 1px var(--separator);
    transition:
      background var(--dur-ui) var(--ease-out),
      box-shadow var(--dur-ui) var(--ease-out),
      transform 220ms var(--spring-snappy);
  }
  .mon:active::before {
    transform: scale(0.97);
  }
  .mon:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 0;
    border-radius: 9px;
  }
  .mon > span {
    position: relative;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 6px 8px 0;
    min-width: 0;
  }
  .top b {
    flex: none;
    width: 16px;
    height: 16px;
    display: grid;
    place-items: center;
    border-radius: 5px;
    background: var(--label);
    color: var(--surface);
    font-size: 10px;
    font-weight: var(--w-bold);
  }
  .nm {
    flex: 1;
    min-width: 0;
    text-align: left;
    font-size: var(--fs-caption2, 11px);
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ws {
    flex: none;
    font-size: 10px;
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .icons {
    position: absolute !important;
    left: 8px;
    bottom: 8px;
    display: flex;
    align-items: center;
    gap: 3px;
  }
  .icons img {
    width: 18px;
    height: 18px;
    border-radius: 5px;
  }
  .more {
    font-size: 10px;
    color: var(--label-3);
    padding-left: 2px;
  }
  .live {
    position: absolute !important;
    right: 8px;
    bottom: 8px;
    width: 20px;
    height: 20px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--surface);
    color: var(--label-2);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.15);
  }
  .dragging .mon::before {
    box-shadow: inset 0 0 0 1.5px var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, var(--fill-3));
  }
  .dragging .live {
    color: var(--accent);
  }
  .mon.over::before {
    background: color-mix(in srgb, var(--accent) 26%, var(--surface));
    transform: scale(1.04);
  }
  .mon.cur {
    opacity: 0.45;
  }
  /* Reduce Motion: press / drop-target states change colour only, no scaling */
  .rm .mon::before,
  .rm .mon:active::before,
  .rm .mon.over::before {
    transform: none;
  }
</style>
