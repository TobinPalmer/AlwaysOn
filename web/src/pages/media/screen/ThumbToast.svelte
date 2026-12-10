<!--
  The floating thumbnail after a screenshot / clip (like iOS): slides in at the bottom-left above
  the tab bar for a few seconds. Tap the picture to open it; Share sends it straight to the share
  sheet (Save Image) or downloads it where sharing files isn't available.
    <ThumbToast cap={thumb} onopen={openCapture} onshare={shareCapture} ondismiss={() => (thumb = null)} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import type { Capture } from './captures.svelte.js';

  interface Props {
    cap: Capture | null;
    onopen: (c: Capture) => void;
    onshare: (c: Capture) => void;
    ondismiss: () => void;
  }
  let { cap, onopen, onshare, ondismiss }: Props = $props();

  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

  // swipe left / down to dismiss
  let dx = $state(0);
  let dy = $state(0);
  let sx = 0;
  let sy = 0;
  let dragging = $state(false);
  function down(e: PointerEvent) {
    sx = e.clientX;
    sy = e.clientY;
    dragging = true;
  }
  function move(e: PointerEvent) {
    if (!dragging) return;
    dx = Math.min(0, e.clientX - sx);
    dy = Math.max(0, e.clientY - sy);
  }
  function up() {
    if (!dragging) return;
    dragging = false;
    if (dx < -60 || dy > 40) ondismiss();
    dx = 0;
    dy = 0;
  }
</script>

{#if cap}
  {#key cap.id}
    <div
      class="tt"
      class:dragging
      style="transform: translate3d({dx}px, {dy}px, 0)"
      role="group"
      aria-label={cap.kind === 'clip' ? 'Clip saved' : 'Screenshot saved'}
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
    >
      <button class="pic" aria-label={cap.kind === 'clip' ? 'Open clip' : 'Open screenshot'} onclick={() => Math.abs(dx) < 6 && onopen(cap)}>
        <img src={cap.kind === 'clip' ? (cap.poster ?? '') : cap.url} alt="" draggable="false" />
        {#if cap.kind === 'clip'}<span class="badge num"><Icon name="play" size={9} stroke={3} />{mmss(cap.duration ?? 0)}</span>{/if}
      </button>
      <span class="txt">
        <span class="t">{cap.kind === 'clip' ? 'Clip saved' : 'Screenshot saved'}</span>
        <span class="s">In Recent captures</span>
      </span>
      <button class="share" aria-label={canShare ? 'Share' : 'Download'} onclick={() => onshare(cap)}>
        <Icon name={canShare ? 'share' : 'download'} size={18} stroke={2.2} />
      </button>
    </div>
  {/key}
{/if}

<style>
  .tt {
    position: fixed;
    left: max(var(--margin), env(safe-area-inset-left));
    bottom: calc(var(--tabbar-h) + var(--tabbar-bottom) + 12px);
    z-index: var(--z-toast);
    display: flex;
    align-items: center;
    gap: 10px;
    width: min(calc(100vw - 2 * var(--margin)), 360px);
    padding: 6px 6px 6px 6px;
    border-radius: 18px;
    background: var(--material-thick);
    -webkit-backdrop-filter: blur(20px) saturate(1.6);
    backdrop-filter: blur(20px) saturate(1.6);
    box-shadow: var(--shadow-float);
    touch-action: none;
    animation: tt-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  .tt.dragging {
    transition: none;
  }
  @keyframes tt-in {
    from {
      opacity: 0;
      transform: translate3d(-24px, 12px, 0) scale(0.92);
    }
  }
  .pic {
    position: relative;
    flex: none;
    width: 76px;
    height: 48px;
    padding: 0;
    border: 0;
    border-radius: 10px;
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: 0 0 0 1px var(--hairline);
    cursor: pointer;
  }
  .pic img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .badge {
    position: absolute;
    left: 4px;
    bottom: 4px;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 1px 5px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.6);
    color: #fff;
    font-size: 10px;
    font-weight: var(--w-semibold);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.25;
  }
  .t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .s {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .share {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
    cursor: pointer;
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .share:active,
  .pic:active {
    transform: scale(0.94);
  }
  .share:focus-visible,
  .pic:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .tt {
      animation: none;
      transition: none;
    }
  }
</style>
