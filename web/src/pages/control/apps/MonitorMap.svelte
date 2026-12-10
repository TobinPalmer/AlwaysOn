<!--
  Display arrangement mini-map: the PC's monitors drawn to scale in their real arrangement
  (GET /screen/monitors), each showing the windows of the GlazeWM workspace it displays at their
  true position and size — the window's own rect when the agent reports one (`rect`, desktop
  coordinates), otherwise GlazeWM's dwindle tiling of that workspace — with app icon and name.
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

  interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
  }
  /** `rect` = restored window rect in desktop coordinates (newer agents; backend gap otherwise) */
  type Win = WindowInfo & { rect?: Rect | null };

  interface Props {
    displays: Display[];
    windows: Win[];
    /** monitor index under a dragged window */
    over?: number | null;
    dragging?: boolean;
    /** window being dragged (its current display is dimmed) */
    from?: string | null;
    onlive: (d: Display) => void;
  }
  let { displays, windows, over = null, dragging = false, from = null, onlive }: Props = $props();

  let width = $state(340);
  const MAXH = 136;
  const CAP = 24;
  const box = $derived.by(() => {
    const x0 = Math.min(...displays.map((d) => d.x));
    const y0 = Math.min(...displays.map((d) => d.y));
    const x1 = Math.max(...displays.map((d) => d.x + d.width));
    const y1 = Math.max(...displays.map((d) => d.y + d.height));
    const k = Math.min((width - 24) / (x1 - x0), MAXH / (y1 - y0));
    return { x0, y0, k, w: (x1 - x0) * k, h: (y1 - y0) * k };
  });
  const on = (d: Display) => windows.filter((w) => d.workspace && w.workspace === d.workspace && !w.minimized);

  /**
   * Window rects as fractions of the display. Real rects are clipped to the display; without them
   * the workspace is tiled like GlazeWM's default dwindle layout (split the longer side, first
   * window takes one half, the rest recurse into the other). Focused first so it gets the big tile.
   */
  function tiles(d: Display, ws: Win[]): { w: Win; x: number; y: number; width: number; height: number }[] {
    if (!ws.length) return [];
    if (ws.every((w) => w.rect)) {
      return ws.map((w) => {
        const r = w.rect!;
        const x = Math.max(0, (r.x - d.x) / d.width);
        const y = Math.max(0, (r.y - d.y) / d.height);
        return { w, x, y, width: Math.min(1 - x, r.width / d.width), height: Math.min(1 - y, r.height / d.height) };
      });
    }
    const order = [...ws].sort((a, b) => Number(b.focused) - Number(a.focused));
    const out: { w: Win; x: number; y: number; width: number; height: number }[] = [];
    let r = { x: 0, y: 0, width: 1, height: 1 };
    order.forEach((w, i) => {
      if (i === order.length - 1) return out.push({ w, ...r });
      const wide = r.width * d.width >= r.height * d.height;
      if (wide) {
        out.push({ w, x: r.x, y: r.y, width: r.width / 2, height: r.height });
        r = { x: r.x + r.width / 2, y: r.y, width: r.width / 2, height: r.height };
      } else {
        out.push({ w, x: r.x, y: r.y, width: r.width, height: r.height / 2 });
        r = { x: r.x, y: r.y + r.height / 2, width: r.width, height: r.height / 2 };
      }
    });
    return out;
  }
</script>

<div class="map surface" class:dragging class:rm={settings.reducedMotion} bind:clientWidth={width}>
  <div class="stage" style="width:{box.w}px;height:{box.h + CAP}px">
    {#each displays as d (d.index)}
      {@const ws = on(d)}
      {@const ts = tiles(d, ws)}
      {@const pw = d.width * box.k}
      {@const ph = d.height * box.k}
      <button
        class="mon"
        class:over={over === d.index && from !== d.workspace}
        class:cur={dragging && from != null && from === d.workspace}
        data-drop-mon={d.index}
        style="left:{(d.x - box.x0) * box.k}px;top:{(d.y - box.y0) * box.k}px;width:{pw}px;height:{ph + CAP}px"
        aria-label="{d.name}, Display {d.index + 1}{d.workspace ? `, showing workspace ${d.workspace}` : ''}: {ws.length ? ws.map((w) => shortApp(w.app)).join(', ') : 'no windows'}. Open Live View."
        onclick={() => {
          haptic('tick');
          onlive(d);
        }}
      >
        <span class="screen" style="height:{ph}px">
          {#each ts as t (t.w.id)}
            {@const iw = pw - 6 - 8}
            {@const ih = ph - 8}
            {@const tw = t.width * iw - 2}
            {@const th = t.height * ih - 2}
            <span class="win" class:focused={t.w.focused} style="left:{5 + t.x * iw}px;top:{5 + t.y * ih}px;width:{tw}px;height:{th}px">
              <img src={iconSrc(t.w.icon_url, 32)} alt="" style="--s:{Math.max(12, Math.min(22, Math.min(tw, th) * 0.34))}px" />
              {#if tw >= 58 && th >= 34}<span class="wt">{shortApp(t.w.app)}</span>{/if}
            </span>
          {:else}
            <span class="empty">{d.workspace ? 'No windows' : 'Not managed'}</span>
          {/each}
        </span>
        <span class="cap">
          <b class="num">{d.index + 1}</b>
          <span class="nm">{d.name}</span>
          {#if d.workspace}<span class="ws num">WS {d.workspace}</span>{/if}
          <span class="live" aria-hidden="true"><Icon name={dragging ? 'plus' : 'eye'} size={11} stroke={2.4} /></span>
        </span>
      </button>
    {/each}
  </div>
  {#if !dragging}<p class="hint" aria-hidden="true">{plural(windows.filter((w) => !w.minimized && displays.some((d) => d.workspace === w.workspace)).length, 'window')} on screen · tap a display for Live View</p>{/if}
</div>

<style>
  .map {
    border-radius: var(--r-card);
    padding: 12px 12px 10px;
    display: grid;
    justify-items: center;
    gap: 6px;
  }
  .stage {
    position: relative;
  }
  .mon {
    position: absolute;
    padding: 0 3px;
    display: flex;
    flex-direction: column;
    -webkit-tap-highlight-color: transparent;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .screen {
    position: relative;
    display: block;
    width: 100%;
    border-radius: 7px;
    overflow: hidden;
    /* the desktop behind the windows */
    background: var(--fill-3);
    box-shadow: inset 0 0 0 1px var(--separator);
    transition:
      background var(--dur-ui) var(--ease-out),
      box-shadow var(--dur-ui) var(--ease-out),
      transform 220ms var(--spring-snappy);
  }
  .mon:active .screen {
    transform: scale(0.97);
  }
  .mon:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 9px;
  }
  .win {
    position: absolute;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    padding: 2px;
    border-radius: 4px;
    background: var(--surface);
    box-shadow:
      inset 0 0 0 0.5px var(--separator),
      0 1px 2px rgb(0 0 0 / 0.12);
    overflow: hidden;
    /* a 3px title-bar strip so tiles read as windows, not buttons */
    background-image: linear-gradient(var(--fill-2) 0 3px, transparent 3px);
  }
  .win.focused {
    box-shadow:
      inset 0 0 0 1.5px var(--accent),
      0 1px 3px rgb(0 0 0 / 0.18);
  }
  .win img {
    width: var(--s);
    height: var(--s);
    border-radius: 22%;
    flex: none;
  }
  .wt {
    max-width: 100%;
    padding: 0 3px;
    font-size: 10px;
    line-height: 1.15;
    font-weight: var(--w-semibold);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .win.focused .wt {
    color: var(--label);
  }
  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: 10px;
    color: var(--label-3);
  }
  .cap {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 1px;
    min-width: 0;
  }
  .cap b {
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
  .live {
    flex: none;
    width: 18px;
    height: 18px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--label-2);
  }
  .hint {
    margin: 0;
    font-size: var(--fs-caption2, 11px);
    color: var(--label-3);
  }
  .dragging .screen {
    box-shadow: inset 0 0 0 1.5px var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, var(--fill-3));
  }
  .dragging .live {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .mon.over .screen {
    background: color-mix(in srgb, var(--accent) 26%, var(--surface));
    transform: scale(1.04);
  }
  .mon.cur {
    opacity: 0.45;
  }
  /* Reduce Motion: press / drop-target states change colour only, no scaling */
  .rm .screen,
  .rm .mon:active .screen,
  .rm .mon.over .screen {
    transform: none;
  }
</style>
