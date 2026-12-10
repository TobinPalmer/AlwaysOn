<!--
  Before → after preview of a Gemini window plan, one row per workspace it changes. Each side is a
  tiny 16:10 "screen" with the windows tiled the way GlazeWM lays them out (app icon per tile):
  closing windows are struck red on the left, new or moved-in ones are ringed in accent on the
  right, minimized ones drop to a small shelf under the screen. Recomputed live as plan rows are
  toggled, so what you see is exactly what "Do It" will apply.
-->
<script lang="ts" module>
  import type { ProposedAction } from '$lib/core/ai';
  import type { App, GlazeWorkspace, WindowInfo } from '$lib/types/desktop';

  export interface DiffTile {
    key: string;
    app: string;
    icon: string;
    minimized: boolean;
    mark?: 'close' | 'out' | 'new' | 'min' | 'up';
  }
  export interface DiffRow {
    ws: string;
    before: DiffTile[];
    after: DiffTile[];
    focusBefore: boolean;
    focusAfter: boolean;
  }

  /** Workspaces a plan touches, with their windows before and after (selected actions only). */
  export function planDiff(windows: WindowInfo[], spaces: GlazeWorkspace[] | null, actions: ProposedAction[], apps: App[] | null): DiffRow[] {
    const focused = spaces?.find((s) => s.focused)?.name ?? null;
    let focusAfter = focused;
    const byId = new Map(windows.map((w) => [w.id, w]));
    const after = new Map<number, { ws: string | null; minimized: boolean; closed: boolean }>();
    for (const w of windows) after.set(w.id, { ws: w.workspace ?? null, minimized: w.minimized, closed: false });
    const launches: { name: string; ws: string }[] = [];
    const touched = new Set<string>();
    for (const a of actions) {
      const id = Number(a.args?.id);
      const w = byId.get(id);
      const st = after.get(id);
      if (a.action === 'windows.close' && w && st) {
        st.closed = true;
        if (w.workspace) touched.add(w.workspace);
      } else if (a.action === 'windows.minimize' && w && st) {
        st.minimized = true;
        if (w.workspace) touched.add(w.workspace);
      } else if (a.action === 'windows.move' && w && st && a.args?.workspace) {
        st.ws = String(a.args.workspace);
        if (w.workspace) touched.add(w.workspace);
        touched.add(st.ws);
      } else if ((a.action === 'windows.focus' || a.action === 'windows.restore') && w && st) {
        // bring up: no longer minimized, and its workspace gets focus (until a later switch)
        st.minimized = false;
        if (st.ws) {
          touched.add(st.ws);
          focusAfter = st.ws;
        }
      } else if (a.action === 'apps.launch') {
        const name = String(a.args?.name ?? apps?.find((x) => x.id === a.args?.id)?.name ?? a.title.replace(/^Open\s+/, ''));
        const ws = String(a.args?.workspace ?? focused ?? '');
        if (ws) {
          launches.push({ name, ws });
          touched.add(ws);
        }
      } else if (a.action === 'glazewm.focus_workspace' && a.args?.name) {
        focusAfter = String(a.args.name);
        touched.add(focusAfter);
      }
    }
    const appIcon = (name: string) => apps?.find((x) => x.name.toLowerCase() === name.toLowerCase())?.icon_url ?? '';
    const order = (n: string) => spaces?.findIndex((s) => s.name === n) ?? 0;
    return [...touched]
      .sort((a, b) => order(a) - order(b) || a.localeCompare(b, undefined, { numeric: true }))
      .map((ws) => {
        const before: DiffTile[] = windows
          .filter((w) => w.workspace === ws)
          .map((w) => {
            const st = after.get(w.id)!;
            return { key: `w${w.id}`, app: w.app, icon: w.icon_url, minimized: w.minimized, mark: st.closed ? 'close' : st.ws !== ws ? 'out' : undefined };
          });
        const aft: DiffTile[] = windows
          .filter((w) => {
            const st = after.get(w.id)!;
            return !st.closed && st.ws === ws;
          })
          .map((w) => {
            const st = after.get(w.id)!;
            return { key: `w${w.id}`, app: w.app, icon: w.icon_url, minimized: st.minimized, mark: w.workspace !== ws ? 'new' : st.minimized && !w.minimized ? 'min' : !st.minimized && w.minimized ? 'up' : undefined };
          });
        for (const [i, l] of launches.entries()) if (l.ws === ws) aft.push({ key: `l${i}`, app: l.name, icon: appIcon(l.name), minimized: false, mark: 'new' });
        return { ws, before, after: aft, focusBefore: ws === focused, focusAfter: ws === focusAfter };
      });
  }
</script>

<script lang="ts">
  import { flip } from 'svelte/animate';
  import Icon from '$lib/ui/Icon.svelte';
  import { iconSrc, shortApp } from './util';
  import { flipMs, tileIn, tileOut } from './transitions';
  import type { Display } from './displays.svelte.js';

  interface Props {
    rows: DiffRow[];
    spaces: GlazeWorkspace[] | null;
    /** the PC's displays: each row says which display shows that workspace */
    displays?: Display[];
  }
  let { rows, spaces, displays = [] }: Props = $props();
  const dispOf = (ws: string) => (displays.length > 1 ? displays.find((d) => d.workspace === ws)?.index : undefined);
</script>

{#snippet screen(tiles: DiffTile[], focus: boolean, side: 'before' | 'after')}
  {@const up = tiles.filter((t) => !t.minimized)}
  {@const down = tiles.filter((t) => t.minimized)}
  <span class="col">
    <span class="scr" class:focus>
      {#if !up.length}
        <span class="empty">Empty</span>
      {:else}
        {#each up as t (t.key)}
          <span class="tile {t.mark ?? ''}" title={shortApp(t.app)} in:tileIn out:tileOut animate:flip={{ duration: flipMs(260) }}>
            {#if t.icon}<img src={iconSrc(t.icon, 48)} alt="" />{:else}<Icon name="apps" size={13} stroke={2} />{/if}
            {#if t.mark === 'close'}<i class="mk bad"><Icon name="minus" size={8} stroke={3.4} /></i>{:else if t.mark === 'new' && side === 'after'}<i class="mk add"><Icon name="plus" size={8} stroke={3.4} /></i>{/if}
          </span>
        {/each}
      {/if}
    </span>
    <span class="shelf" aria-hidden={!down.length}>
      {#each down as t (t.key)}
        <span class="mini {t.mark ?? ''}" in:tileIn out:tileOut animate:flip={{ duration: flipMs(260) }}><img src={iconSrc(t.icon, 32)} alt="" /></span>
      {/each}
      {#if down.length}<span class="cap">Minimized: {down.map((t) => shortApp(t.app)).join(', ')}</span>{/if}
    </span>
  </span>
{/snippet}

<div class="diff" role="group" aria-label="Before and after">
  <div class="legend" aria-hidden="true"><span>Now</span><span></span><span>After</span></div>
  {#each rows as r (r.ws)}
    {@const desc = `Workspace ${r.ws}: ${r.before.filter((t) => !t.minimized).map((t) => shortApp(t.app)).join(', ') || 'empty'} becomes ${r.after.filter((t) => !t.minimized).map((t) => shortApp(t.app)).join(', ') || 'empty'}`}
    {@const nm = spaces?.find((s) => s.name === r.ws)?.display_name}
    <div class="row" role="img" aria-label={desc}>
      <span class="ws">
        <b class="num">Workspace {r.ws}</b>
        {#if nm}<span class="nm">{nm}</span>{/if}
        {#if dispOf(r.ws) != null}<span class="dp">Display {dispOf(r.ws)! + 1}</span>{/if}
      </span>
      {@render screen(r.before, r.focusBefore, 'before')}
      <span class="arrow" aria-hidden="true"><Icon name="chevron-right" size={14} stroke={2.6} /></span>
      {@render screen(r.after, r.focusAfter, 'after')}
    </div>
  {/each}
</div>

<style>
  .diff {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 12px;
    padding: 10px 10px 8px;
    border-radius: 14px;
    background: var(--fill-4, var(--fill-3));
  }
  /* workspace label sits on its own line above the pair, so it never truncates ("Displa…") */
  .legend,
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 16px minmax(0, 1fr);
    align-items: start;
    column-gap: 6px;
    row-gap: 5px;
  }
  .row + .row {
    padding-top: 8px;
    border-top: 0.5px solid var(--separator);
  }
  .legend {
    font-size: var(--fs-caption2, 11px);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .legend span:first-child {
    grid-column: 1;
  }
  .legend span:last-child {
    grid-column: 3;
  }
  .legend span:nth-child(2) {
    display: none;
  }
  .ws {
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
    min-width: 0;
  }
  .ws b {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ws .nm,
  .ws .dp {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .ws .dp {
    color: var(--label-2);
    font-weight: var(--w-medium);
  }
  .ws .dp::before,
  .ws .nm::before {
    content: '·';
    margin-right: 8px;
    color: var(--label-4, var(--label-3));
  }
  .col {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .scr {
    position: relative;
    aspect-ratio: 16 / 9;
    display: flex;
    gap: 2px;
    padding: 3px;
    border-radius: 6px;
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--separator);
  }
  .scr.focus {
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .empty {
    margin: auto;
    font-size: 10px;
    color: var(--label-3);
  }
  .tile {
    position: relative;
    flex: 1;
    min-width: 0;
    display: grid;
    place-items: center;
    border-radius: 3px;
    background: var(--fill-2);
    color: var(--label-2);
  }
  /* icons scale with their tile (a 1-up tile is the whole screen, not a strip with a dot) */
  .tile {
    container-type: size;
  }
  .tile img {
    width: clamp(12px, min(46cqw, 46cqh), 34px);
    height: auto;
    aspect-ratio: 1;
    border-radius: 4px;
  }
  .tile.close {
    background: color-mix(in srgb, var(--bad) 22%, transparent);
  }
  .tile.close img {
    opacity: 0.55;
  }
  .tile.out {
    opacity: 0.4;
  }
  .tile.new,
  .tile.up {
    background: color-mix(in srgb, var(--accent) 20%, transparent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .mk {
    position: absolute;
    top: 2px;
    right: 2px;
    width: 11px;
    height: 11px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: #fff;
  }
  .mk.bad {
    background: var(--bad);
  }
  .mk.add {
    background: var(--accent);
    color: var(--on-accent);
  }
  .shelf {
    position: relative;
    display: flex;
    align-items: center;
    gap: 3px;
    min-height: 14px;
    padding-left: 2px;
    min-width: 0;
  }
  .cap {
    flex: 1;
    min-width: 0;
    margin-left: 2px;
    font-size: 10px;
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mini img {
    width: 12px;
    height: 12px;
    border-radius: 3px;
    opacity: 0.55;
    display: block;
  }
  .mini.min img {
    opacity: 0.9;
    box-shadow: 0 0 0 1px var(--accent);
  }
  .arrow {
    align-self: center;
    margin-top: -14px;
    display: grid;
    place-items: center;
    color: var(--label-3);
  }
</style>
