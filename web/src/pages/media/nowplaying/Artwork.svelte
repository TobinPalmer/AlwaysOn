<!--
  Now Playing cover. Swipe left/right to skip (the cover follows the finger, flies out, and the next
  one slides in from the other side); tap-and-hold for a context menu. Shrinks when paused (Apple
  Music). Parent can also call `skip(dir)` (bound via bind:this) so the transport buttons animate
  the same way.
-->
<script lang="ts">
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { spring, rubber, VelocityTracker, SPRINGS } from '$lib/core/motion';

  type Dir = 'next' | 'previous';
  interface Props {
    src: string | null;
    alt: string;
    /** changes when the track changes (title) — the cue to slide the new cover in */
    track: string;
    playing: boolean;
    canNext?: boolean;
    canPrevious?: boolean;
    menu: MenuItem[];
    onskip: (dir: Dir) => void;
  }
  let { src, alt, track, playing, canNext = true, canPrevious = true, menu, onskip }: Props = $props();

  let box = $state<HTMLDivElement>();
  let x = $state(0);
  let shownSrc = $state<string | null>(null);
  let loaded = $state(false);
  let anim: { cancel: () => { value: number; velocity: number } } | null = null;
  /** set while the old cover is flying out and we're waiting for the new track */
  let pending: { dir: Dir; track: string; out: boolean; timer: ReturnType<typeof setTimeout> } | null = null;

  // follow src when we're not mid-transition
  $effect(() => {
    const s = src;
    if (!pending && s !== shownSrc) {
      shownSrc = s;
    }
  });
  // the track changed underneath us: finish the slide (or start an enter for button presses)
  $effect(() => {
    const t = track;
    if (pending && pending.track !== t && pending.out) enter();
  });

  const width = () => box?.offsetWidth || 320;
  const go = (to: number, velocity = 0, done?: () => void, k: { stiffness: number; damping: number } = SPRINGS.snappy) => {
    anim?.cancel();
    anim = spring({ from: x, to, velocity, ...k, restDelta: 0.5, onUpdate: (v) => (x = v), onDone: () => ((anim = null), done?.()) });
  };

  /** Fly the cover out towards `dir`, tell the parent to skip, then slide the new one in. */
  export function skip(dir: Dir, velocity = 0) {
    if ((dir === 'next' && !canNext) || (dir === 'previous' && !canPrevious)) return;
    if (pending) clearTimeout(pending.timer);
    const p = { dir, track, out: false, timer: setTimeout(() => enter(), 1200) };
    pending = p;
    const off = (dir === 'next' ? -1 : 1) * (width() + 48);
    go(off, velocity, () => {
      p.out = true;
      if (track !== p.track) enter();
    });
    onskip(dir);
  }

  function enter() {
    const p = pending;
    if (!p) return;
    clearTimeout(p.timer);
    pending = null;
    loaded = shownSrc === src ? loaded : false;
    shownSrc = src;
    anim?.cancel();
    x = (p.dir === 'next' ? 1 : -1) * (width() + 48);
    go(0, 0, undefined, SPRINGS.smooth);
  }

  // ------------------------------------------------------------------ gesture
  const vt = new VelocityTracker();
  let sx = 0;
  let sy = 0;
  let x0 = 0;
  let mode: 'idle' | 'maybe' | 'drag' | 'scroll' = 'idle';
  let pid = -1;

  function down(e: PointerEvent) {
    if (e.button > 0 || pending) return;
    sx = e.clientX;
    sy = e.clientY;
    mode = 'maybe';
    pid = e.pointerId;
    vt.reset();
    vt.add(e.clientX, e.clientY);
  }
  function move(e: PointerEvent) {
    if (e.pointerId !== pid || mode === 'idle' || mode === 'scroll') return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    vt.add(e.clientX, e.clientY);
    if (mode === 'maybe') {
      if (Math.hypot(dx, dy) < 10) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        mode = 'scroll';
        return;
      }
      mode = 'drag';
      x0 = anim ? anim.cancel().value : x;
      anim = null;
      box?.setPointerCapture(e.pointerId);
    }
    const w = width();
    let nx = x0 + dx;
    // can't go that way: rubber-band instead of following 1:1
    if ((nx < 0 && !canNext) || (nx > 0 && !canPrevious)) nx = rubber(nx, w, 0.3);
    x = nx;
  }
  function up(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    pid = -1;
    const was = mode;
    mode = 'idle';
    if (was !== 'drag') return;
    const v = vt.velocity.x;
    const w = width();
    const dir: Dir | null = x < 0 ? 'next' : x > 0 ? 'previous' : null;
    const allowed = dir === 'next' ? canNext : dir === 'previous' ? canPrevious : false;
    const flung = Math.abs(v) > 500 && Math.sign(v) === Math.sign(x);
    if (dir && allowed && e.type === 'pointerup' && (Math.abs(x) > w * 0.3 || flung)) {
      haptic('tick');
      skip(dir, v);
    } else go(0, v, undefined, SPRINGS.bouncy);
  }

  const dragFrac = $derived(Math.min(1, Math.abs(x) / 360));
</script>

<div class="art-wrap" bind:this={box}>
  <div
    class="mover"
    style="transform:translate3d({x}px,0,0) rotate({x * 0.012}deg);opacity:{1 - dragFrac * 0.35}"
    role="presentation"
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
  >
    <div class="art" class:paused={!playing}>
      <ContextMenu items={menu} title={alt}>
        <div class="cover" class:loaded={loaded || !shownSrc}>
          {#if shownSrc}
            <img src={shownSrc} {alt} onload={() => (loaded = true)} draggable="false" />
          {:else}
            <span class="noart"><Icon name="music" size={72} stroke={1.25} /></span>
          {/if}
        </div>
      </ContextMenu>
    </div>
  </div>
</div>

<style>
  .art-wrap {
    /* --np-art-max: set by the page so the hero fits above the tab bar on short screens */
    width: min(100%, 360px, var(--np-art-max, 360px));
    aspect-ratio: 1;
    margin: 0 auto;
    touch-action: pan-y;
    user-select: none;
    -webkit-user-select: none;
  }
  .mover {
    width: 100%;
    height: 100%;
    will-change: transform;
  }
  .art {
    width: 100%;
    height: 100%;
    transform: scale(1);
    transition: transform var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  .art.paused {
    transform: scale(0.84);
  }
  .art :global(.cm-host) {
    width: 100%;
    height: 100%;
  }
  .cover {
    width: 100%;
    height: 100%;
    aspect-ratio: 1;
    border-radius: var(--r-card);
    overflow: hidden;
    background: var(--fill-2);
    box-shadow: 0 18px 48px -12px rgb(0 0 0 / 0.45), 0 2px 8px rgb(0 0 0 / 0.12);
    opacity: 0;
    transition:
      opacity 300ms var(--ease-out),
      box-shadow 520ms var(--ease-out);
  }
  .paused .cover {
    box-shadow: 0 8px 24px -10px rgb(0 0 0 / 0.35);
  }
  .cover.loaded {
    opacity: 1;
  }
  .cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    pointer-events: none;
    -webkit-touch-callout: none;
  }
  .noart {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    color: var(--label-3);
  }
  :global([data-motion='reduce']) .art {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .art {
      transition: none;
    }
  }
</style>
