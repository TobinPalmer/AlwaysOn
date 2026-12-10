<!-- Hero shield: three stacked discs (off / busy / on) crossfade with opacity; the breathing halo and the
     spinner pause (animation-play-state) when the emblem is scrolled offscreen or the tab is hidden. -->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';

  interface Props {
    phase: 'on' | 'off' | 'connecting' | 'disconnecting';
    stale?: boolean;
    /** off with nothing else protecting the PC: a warm "exposed" disc instead of a grey one */
    exposed?: boolean;
    /** idle hero: a 72 px emblem so the checks and settings fit above the fold */
    compact?: boolean;
  }
  let { phase, stale = false, exposed = false, compact = false }: Props = $props();

  let el = $state<HTMLDivElement>();
  let onscreen = $state(true);
  let hidden = $state(typeof document !== 'undefined' && document.hidden);

  $effect(() => {
    if (!el) return;
    const io = new IntersectionObserver(([e]) => (onscreen = e.isIntersecting), { threshold: 0 });
    io.observe(el);
    const vis = () => (hidden = document.hidden);
    document.addEventListener('visibilitychange', vis);
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', vis);
    };
  });
  const busy = $derived(phase === 'connecting' || phase === 'disconnecting');
</script>

<div class="emb" class:paused={!onscreen || hidden} class:stale class:exposed class:compact data-phase={phase} bind:this={el} aria-hidden="true">
  <span class="halo"></span>
  <span class="spin"></span>
  <span class="discs" class:busy>
    <span class="disc d-off">
      <Icon name="shield" size={46} stroke={1.6} />
      <span class="tick bang"><Icon name={exposed ? 'unlock' : 'minus'} size={16} stroke={2.6} /></span>
    </span>
    <span class="disc d-busy"><Icon name="shield" size={46} stroke={1.6} /></span>
    <span class="disc d-on">
      <Icon name="shield" size={46} stroke={1.6} />
      <span class="tick"><Icon name="check" size={18} stroke={3} /></span>
    </span>
  </span>
</div>

<style>
  .emb {
    position: relative;
    width: 116px;
    height: 116px;
    display: grid;
    place-items: center;
    margin-bottom: var(--sp-3);
  }
  /* same artwork, scaled — the box shrinks with it so the hero gets shorter, not just emptier */
  .compact {
    width: 72px;
    height: 72px;
    margin-bottom: var(--sp-1);
  }
  .halo {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background: radial-gradient(closest-side, color-mix(in oklch, var(--good) 34%, transparent), transparent);
    opacity: 0;
    transform: scale(0.8);
    transition:
      opacity var(--dur-move) var(--ease-out),
      transform var(--dur-move) var(--ease-out);
  }
  [data-phase='on'] .halo {
    opacity: 1;
    transform: scale(1.12);
    animation: breathe 4s var(--ease-in-out) infinite alternate;
  }
  @keyframes breathe {
    to {
      transform: scale(1.22);
      opacity: 0.6;
    }
  }
  .spin {
    position: absolute;
    inset: 4px;
    border-radius: 50%;
    border: 3px solid transparent;
    border-top-color: var(--accent);
    border-right-color: color-mix(in oklch, var(--accent) 40%, transparent);
    opacity: 0;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  [data-phase='connecting'] .spin,
  [data-phase='disconnecting'] .spin {
    opacity: 1;
    animation: rot 0.9s linear infinite;
  }
  @keyframes rot {
    to {
      transform: rotate(360deg);
    }
  }
  .paused .halo,
  .paused .spin {
    animation-play-state: paused;
  }

  .discs {
    position: relative;
    width: 96px;
    height: 96px;
    transition: transform var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  .discs.busy {
    transform: scale(0.9);
  }
  .compact .discs {
    position: absolute;
    left: calc(50% - 48px);
    top: calc(50% - 48px);
    transform: scale(0.72);
  }
  .compact .discs.busy {
    transform: scale(0.66);
  }
  .compact .spin {
    inset: -2px;
    border-width: 2.5px;
  }
  .disc {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    opacity: 0;
    transition: opacity var(--dur-move) var(--ease-out);
  }
  .d-off {
    background: var(--fill-2);
    color: var(--label-3);
  }
  .exposed .d-off {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .bang {
    padding-top: 3px;
  }
  .d-busy {
    background: var(--accent-softer);
    color: var(--accent);
  }
  .d-on {
    background: var(--good);
    color: var(--tile-on-bg);
    box-shadow: 0 10px 28px color-mix(in oklch, var(--good) 38%, transparent);
  }
  [data-phase='off'] .d-off,
  [data-phase='connecting'] .d-busy,
  [data-phase='disconnecting'] .d-busy,
  [data-phase='on'] .d-on {
    opacity: 1;
  }
  .tick {
    position: absolute;
    display: grid;
    place-items: center;
    inset: 0;
    padding-top: 2px;
    color: inherit;
    pointer-events: none;
  }
  .stale .discs {
    opacity: 0.6;
  }
  :global([data-motion='reduce']) .halo,
  :global([data-motion='reduce']) .spin {
    animation: none !important;
  }
</style>
