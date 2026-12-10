<!--
  "Recent captures": a horizontally scrolling strip of the screenshots and clips taken on this phone
  (newest first, edge fades) that always ends in a "See All" tile, so it never stops short. Tap opens
  one; long-press for Share / Save to Photos / Ask AI / Delete. The header has the clip recorder
  button; with nothing captured yet, a dashed tile takes the first screenshot.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import type { MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { ago } from '$lib/core/format';
  import type { Capture } from './captures.svelte.js';

  interface Props {
    list: Capture[];
    loaded: boolean;
    recording: boolean;
    elapsed: number;
    canRecord: boolean;
    /** stream is live (recording needs frames) */
    live: boolean;
    /** id of a capture that just landed (pops in) */
    fresh?: string | null;
    onopen: (c: Capture) => void;
    onshot: () => void;
    onrecord: () => void;
    /** "See All" tile: every capture */
    onall: () => void;
    menu: (c: Capture) => MenuItem[];
  }
  let { list, loaded, recording, elapsed, canRecord, live, fresh = null, onopen, onshot, onrecord, onall, menu }: Props = $props();

  /** compact badge time: now · 26m · 3h · 2d · 5w */
  function short(ts: number, at: number): string {
    const s = Math.max(0, (at - ts) / 1000);
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
    return `${Math.floor(s / (86400 * 7))}w`;
  }
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  let row = $state<HTMLDivElement>();
  let fadeL = $state(false);
  let fadeR = $state(false);
  function edges() {
    if (!row) return;
    fadeL = row.scrollLeft > 4;
    fadeR = row.scrollLeft + row.clientWidth < row.scrollWidth - 4;
  }
  $effect(() => {
    void list.length;
    if (!row) return;
    requestAnimationFrame(edges);
    const ro = new ResizeObserver(edges);
    ro.observe(row);
    return () => ro.disconnect();
  });
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });
</script>

<section class="caps" aria-label="Recent captures">
  <!-- same header metrics as ListGroup's, so the trailing action lines up with other groups -->
  <div class="gh">
    <h3 class="t-eyebrow">Recent captures</h3>
    {#if canRecord}
      <div class="ga">
        <Button
          variant="plain"
          size="sm"
          class="rec {recording ? 'on' : ''}"
          label={recording ? `Recording, ${mmss(elapsed)}. Stop` : 'Record a clip of the screen'}
          disabled={!live && !recording}
          haptic={false}
          onclick={onrecord}
        >
          {#if recording}
            <span class="rec-dot live" aria-hidden="true"></span><span class="num rec-t" aria-hidden="true">{mmss(elapsed)}</span><span class="rec-stop" aria-hidden="true">Stop</span>
          {:else}
            <span class="rec-dot" aria-hidden="true"></span>Record clip
          {/if}
        </Button>
      </div>
    {/if}
  </div>
  <div class="row" class:fl={fadeL} class:fr={fadeR} bind:this={row} onscroll={edges}>
    {#if loaded && !list.length}
      <Pressable class="cap blank" label="Take a screenshot" onclick={onshot}>
        <Icon name="image" size={20} stroke={1.9} />
        <span>Screenshots and clips you take appear here</span>
      </Pressable>
    {:else if !loaded}
      {#each [0, 1, 2] as i (i)}<span class="cap sk" aria-hidden="true"></span>{/each}
    {:else}
      {#each list as c (c.id)}
        <ContextMenu title={c.name.replace(/\.(jpg|mp4|webm)$/, '')} items={menu(c)}>
          <Pressable class="cap {fresh === c.id ? 'fresh' : ''}" label={`${c.kind === 'clip' ? 'Clip' : 'Screenshot'}, ${ago(c.ts, now)}`} onclick={() => onopen(c)}>
            <img class="thumb" src={c.kind === 'clip' ? (c.poster ?? '') : c.url} alt="" loading="lazy" draggable="false" />
            {#if c.kind === 'clip'}
              <span class="badge num"><Icon name="play" size={9} stroke={3} />{mmss(c.duration ?? 0)}</span>
            {/if}
            <span class="when num" aria-hidden="true">{short(c.ts, now)}</span>
          </Pressable>
        </ContextMenu>
      {/each}
      {#if list.length < 2}
        <Pressable class="cap add" label="Take a screenshot" onclick={onshot}>
          <Icon name="plus" size={18} stroke={2.2} /><span>Screenshot</span>
        </Pressable>
      {/if}
      <Pressable class="cap all" label={`See all ${list.length} capture${list.length === 1 ? '' : 's'}`} onclick={onall}>
        <span class="all-ic"><Icon name="chevron-right" size={15} stroke={2.6} /></span>
        <span class="all-l">See All</span>
        <span class="all-n num">{list.length}</span>
      </Pressable>
    {/if}
  </div>
</section>

<style>
  .caps {
    display: flex;
    flex-direction: column;
  }
  /* mirrors ListGroup .gh / .ga */
  .gh {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    min-height: 20px;
    padding: 0 var(--sp-4) 7px;
  }
  .gh h3 {
    margin: 0;
    min-width: 0;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .ga {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex-shrink: 0;
    margin: -10px -8px -6px 0;
  }
  .ga :global(.rec .text) {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .ga :global(.rec.on) {
    color: var(--bad);
  }
  .rec-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--bad);
  }
  .rec-dot.live {
    animation: ao-pulse 1.2s ease-in-out infinite;
  }
  .rec-t {
    min-width: 3.2ch;
  }
  .rec-stop {
    font-weight: var(--w-semibold);
  }
  .row {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin));
    padding: 2px var(--margin) 6px;
    scroll-snap-type: x proximity;
    scroll-padding: 0 var(--margin);
    --fl: 0px;
    --fr: 0px;
    -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
    mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
  }
  .row.fl {
    --fl: 28px;
  }
  .row.fr {
    --fr: 28px;
  }
  .row::-webkit-scrollbar {
    display: none;
  }
  .row > :global(.cm-host) {
    flex: none;
    scroll-snap-align: start;
  }
  .row :global(.cap) {
    position: relative;
    flex: none;
    width: 128px;
    height: 72px;
    border-radius: 12px;
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: var(--shadow-card), 0 0 0 0.5px var(--hairline);
    scroll-snap-align: start;
  }
  .row :global(.cap.fresh) {
    animation: cap-in 520ms var(--spring-press, var(--ease-out)) both;
  }
  @keyframes cap-in {
    from {
      transform: scale(0.6);
      opacity: 0;
    }
  }
  .row :global(.cap.sk) {
    background: var(--skeleton);
    box-shadow: none;
  }
  /* dashed "take one" tile while there are fewer than two */
  .row :global(.cap.add) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    background: none;
    box-shadow: none;
    border: 1.5px dashed var(--separator, var(--hairline));
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  /* trailing "See All": grows into whatever room is left, so the strip always reaches the edge */
  .row :global(.cap.all) {
    flex: 1 0 84px;
    min-width: 84px;
    display: flex !important;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    background: var(--fill-3);
    box-shadow: none;
    color: var(--accent);
  }
  .all-ic {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    background: var(--accent-soft);
  }
  .all-l {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .all-n {
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
  .row :global(.cap.blank) {
    display: flex !important;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 0 16px;
    background: none;
    box-shadow: none;
    border: 1.5px dashed var(--separator, var(--hairline));
    color: var(--label-3);
    font-size: var(--fs-footnote);
    text-align: left;
  }
  .thumb {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .badge {
    position: absolute;
    left: 6px;
    bottom: 6px;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 18px;
    padding: 0 6px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.62);
    color: #fff;
    font-size: 11px;
    font-weight: var(--w-semibold);
  }
  .when {
    position: absolute;
    right: 6px;
    top: 6px;
    height: 18px;
    padding: 0 6px;
    display: inline-flex;
    align-items: center;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.5);
    -webkit-backdrop-filter: blur(8px);
    backdrop-filter: blur(8px);
    color: #fff;
    font-size: 10.5px;
    font-weight: var(--w-semibold);
  }
  @media (prefers-reduced-motion: reduce) {
    .row :global(.cap.fresh),
    .rec-dot.live {
      animation: none;
    }
  }
</style>
