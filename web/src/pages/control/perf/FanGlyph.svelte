<!--
  Spinning fan glyph whose speed tracks the real RPM. Uses one Web Animation so speed changes are
  seamless (updatePlaybackRate keeps the blade's angle), stops at 0 RPM, pauses while offscreen
  (IntersectionObserver) or the tab is hidden, and is static under reduced motion (settings.reducedMotion
  covers the in-app toggle, html[data-motion=reduce] and the system prefers-reduced-motion).
  Transform only: playbackRate = RPM / 1000 (clamped 0.25–6), so 2 000 RPM turns twice as fast as 1 000.

    <FanGlyph rpm={3120} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    rpm: number | null | undefined;
    size?: number;
    class?: string;
  }
  let { rpm, size = 22, class: cls = '' }: Props = $props();

  let el = $state<HTMLSpanElement>();
  let inView = $state(true);
  let pageShown = $state(typeof document === 'undefined' || !document.hidden);
  const visible = $derived(inView && pageShown);
  let anim = $state.raw<Animation | null>(null);

  // 1 000 RPM ≈ one turn every 2.4 s; 6 000 RPM ≈ 0.4 s — readable, never a blur
  const rate = $derived(rpm && rpm > 0 ? Math.min(6, Math.max(0.25, rpm / 1000)) : 0);
  const running = $derived(rate > 0 && visible && !settings.reducedMotion);

  $effect(() => {
    if (!el) return;
    const a = el.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 2400, iterations: Infinity });
    a.pause();
    anim = a;
    const io = new IntersectionObserver(([e]) => (inView = e.isIntersecting));
    io.observe(el);
    const vis = () => (pageShown = !document.hidden);
    document.addEventListener('visibilitychange', vis);
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', vis);
      a.cancel();
      anim = null;
    };
  });

  $effect(() => {
    const a = anim;
    if (!a) return;
    if (running) {
      a.updatePlaybackRate(rate);
      if (a.playState !== 'running') a.play();
    } else a.pause();
  });
</script>

<span bind:this={el} class="fan-glyph {cls}" class:still={!rate} aria-hidden="true"><Icon name="fan" {size} stroke={1.9} /></span>

<style>
  .fan-glyph {
    display: inline-grid;
    place-items: center;
    color: var(--label-2);
    will-change: transform;
    transform-origin: 50% 50%;
    transform-box: fill-box;
    transition: color var(--dur-ui) var(--ease-out);
  }
  .still {
    color: var(--label-3);
  }
</style>
