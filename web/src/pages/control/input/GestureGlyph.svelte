<!--
  Illustrated gesture glyph: a tiny finger-dot diagram in a rounded tile, with a short looping animation
  (tap pulses, scroll/swipe slides, pinch spreads, hold-then-drag). Static under reduced motion.

  <GestureGlyph kind="pinch" />          kinds: tap1 tap2 tap3 tap4 scroll2 pinch drag swipe-up swipe-down
                                                swipe-lr dtap dhold dpinch
  `delay` staggers the loop so a list doesn't pulse in lock-step; `play` bumps a replay (key it to restart).
-->
<script lang="ts" module>
  export type GestureKind =
    | 'tap1'
    | 'tap2'
    | 'tap3'
    | 'tap4'
    | 'scroll2'
    | 'pinch'
    | 'drag'
    | 'swipe-up'
    | 'swipe-down'
    | 'swipe-lr'
    | 'dtap'
    | 'dhold'
    | 'dpinch';
</script>

<script lang="ts">
  interface Props {
    kind: GestureKind;
    /** seconds to offset the loop by */
    delay?: number;
    dim?: boolean;
  }
  let { kind, delay = 0, dim = false }: Props = $props();

  const taps = $derived(kind === 'tap1' ? 1 : kind === 'tap2' ? 2 : kind === 'tap3' ? 3 : kind === 'tap4' ? 4 : 0);
  // finger positions for n-finger taps, centred in the 32×32 box
  const TAP_POS: Record<number, [number, number][]> = {
    1: [[16, 16]],
    2: [
      [11.5, 16],
      [20.5, 16],
    ],
    3: [
      [8, 17],
      [16, 13],
      [24, 17],
    ],
    4: [
      [6, 18],
      [12.5, 13],
      [19.5, 13],
      [26, 18],
    ],
  };
  const direct = $derived(kind === 'dtap' || kind === 'dhold' || kind === 'dpinch');
</script>

<span class="gg {kind}" class:dim class:direct style:--d="{-delay}s" aria-hidden="true">
  <svg viewBox="0 0 32 32" width="30" height="30" fill="none">
    {#if direct}
      <!-- the PC screen the finger lands on -->
      <rect class="scr" x="3" y="6" width="26" height="18" rx="2.5" />
      <path class="stand" d="M12 28h8M16 24v4" />
    {/if}

    {#if taps}
      {#each TAP_POS[taps] as [x, y], i (i)}
        <g class="tapg" style:--i={i}>
          <circle class="ring" cx={x} cy={y} r={taps > 2 ? 4.2 : 5} />
          <circle class="dot tap" cx={x} cy={y} r={taps > 2 ? 2.9 : 3.4} />
        </g>
      {/each}
    {:else if kind === 'scroll2'}
      <path class="guide" d="M16 5v22" />
      <path class="guide arrow" d="M13 8l3-3 3 3M13 24l3 3 3-3" />
      <g class="slide-y">
        <circle class="dot" cx="11.5" cy="16" r="3.2" />
        <circle class="dot" cx="20.5" cy="16" r="3.2" />
      </g>
    {:else if kind === 'pinch' || kind === 'dpinch'}
      {#if kind === 'pinch'}<path class="guide" d="M7 25L25 7" />{/if}
      <circle class="dot pa" cx={kind === 'pinch' ? 12 : 12.5} cy={kind === 'pinch' ? 20 : 18.5} r="3" />
      <circle class="dot pb" cx={kind === 'pinch' ? 20 : 19.5} cy={kind === 'pinch' ? 12 : 11.5} r="3" />
    {:else if kind === 'drag'}
      <path class="guide" d="M8 16h17" />
      <path class="guide arrow" d="M22 13l3 3-3 3" />
      <g class="drag">
        <circle class="ring hold" cx="9" cy="16" r="5.5" />
        <circle class="dot" cx="9" cy="16" r="3.4" />
      </g>
    {:else if kind === 'swipe-up' || kind === 'swipe-down'}
      <g class={kind === 'swipe-up' ? 'sw-up' : 'sw-down'}>
        <circle class="dot" cx="8.5" cy="17" r="2.8" />
        <circle class="dot" cx="16" cy="14" r="2.8" />
        <circle class="dot" cx="23.5" cy="17" r="2.8" />
      </g>
      <path class="guide arrow" d={kind === 'swipe-up' ? 'M12 6l4-3 4 3' : 'M12 26l4 3 4-3'} />
    {:else if kind === 'swipe-lr'}
      <path class="guide arrow" d="M5 12l-3 4 3 4M27 12l3 4-3 4" />
      <g class="sw-lr">
        <circle class="dot" cx="10" cy="18" r="2.8" />
        <circle class="dot" cx="16" cy="14" r="2.8" />
        <circle class="dot" cx="22" cy="18" r="2.8" />
      </g>
    {:else if kind === 'dtap'}
      <g class="tapg">
        <circle class="ring" cx="16" cy="15" r="4.6" />
        <circle class="dot tap" cx="16" cy="15" r="3" />
      </g>
    {:else if kind === 'dhold'}
      <circle class="ring grow" cx="16" cy="15" r="6" />
      <circle class="dot press" cx="16" cy="15" r="3" />
    {/if}
  </svg>
</span>

<style>
  .gg {
    --loop: 2.4s;
    display: grid;
    place-items: center;
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: 9px;
    background: var(--accent-soft);
    color: var(--accent);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .gg.dim {
    opacity: 0.45;
  }
  svg {
    overflow: visible;
  }
  svg * {
    transform-box: fill-box;
    transform-origin: center;
  }
  .dot {
    fill: currentColor;
  }
  .ring {
    stroke: currentColor;
    stroke-width: 1.4;
    opacity: 0;
  }
  .guide {
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.28;
  }
  .scr {
    stroke: currentColor;
    stroke-width: 1.5;
    opacity: 0.45;
  }
  .stand {
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
    opacity: 0.45;
  }

  /* ---------------------------------------------------------------- loops */
  .tap {
    animation: tap var(--loop) var(--ease-out) var(--d) infinite;
  }
  .tapg .ring {
    animation: ring var(--loop) var(--ease-out) var(--d) infinite;
  }
  @keyframes tap {
    0%,
    100% {
      transform: scale(1);
    }
    8% {
      transform: scale(0.72);
    }
    20% {
      transform: scale(1);
    }
  }
  @keyframes ring {
    0%,
    6% {
      opacity: 0;
      transform: scale(0.7);
    }
    12% {
      opacity: 0.75;
    }
    48%,
    100% {
      opacity: 0;
      transform: scale(1.7);
    }
  }

  .slide-y {
    animation: slide-y var(--loop) var(--ease-in-out) var(--d) infinite;
  }
  @keyframes slide-y {
    0%,
    100% {
      transform: translateY(5px);
    }
    50% {
      transform: translateY(-5px);
    }
  }

  .pa {
    animation: pa var(--loop) var(--ease-in-out) var(--d) infinite;
  }
  .pb {
    animation: pb var(--loop) var(--ease-in-out) var(--d) infinite;
  }
  @keyframes pa {
    0%,
    100% {
      transform: translate(2px, -2px);
    }
    50% {
      transform: translate(-3px, 3px);
    }
  }
  @keyframes pb {
    0%,
    100% {
      transform: translate(-2px, 2px);
    }
    50% {
      transform: translate(3px, -3px);
    }
  }

  .drag {
    animation: drag var(--loop) var(--ease-in-out) var(--d) infinite;
  }
  .hold {
    animation: hold var(--loop) var(--ease-out) var(--d) infinite;
  }
  @keyframes drag {
    0%,
    30% {
      transform: translateX(0);
      opacity: 1;
    }
    78% {
      transform: translateX(13px);
      opacity: 1;
    }
    92% {
      transform: translateX(13px);
      opacity: 0;
    }
    100% {
      transform: translateX(0);
      opacity: 0;
    }
  }
  @keyframes hold {
    0% {
      opacity: 0;
      transform: scale(0.6);
    }
    25% {
      opacity: 0.7;
      transform: scale(1);
    }
    100% {
      opacity: 0.7;
      transform: scale(1);
    }
  }

  .sw-up {
    animation: sw-up var(--loop) var(--ease-in-out) var(--d) infinite;
  }
  .sw-down {
    animation: sw-down var(--loop) var(--ease-in-out) var(--d) infinite;
  }
  .sw-lr {
    animation: sw-lr var(--loop) var(--ease-in-out) var(--d) infinite;
  }
  @keyframes sw-up {
    0% {
      transform: translateY(6px);
      opacity: 0;
    }
    18%,
    66% {
      opacity: 1;
    }
    90%,
    100% {
      transform: translateY(-6px);
      opacity: 0;
    }
  }
  @keyframes sw-down {
    0% {
      transform: translateY(-6px);
      opacity: 0;
    }
    18%,
    66% {
      opacity: 1;
    }
    90%,
    100% {
      transform: translateY(6px);
      opacity: 0;
    }
  }
  @keyframes sw-lr {
    0%,
    100% {
      transform: translateX(-5px);
    }
    50% {
      transform: translateX(5px);
    }
  }

  .grow {
    animation: grow var(--loop) linear var(--d) infinite;
  }
  .press {
    animation: press var(--loop) var(--ease-out) var(--d) infinite;
  }
  @keyframes grow {
    0% {
      opacity: 0;
      transform: scale(0.5);
    }
    15% {
      opacity: 0.8;
    }
    70% {
      opacity: 0.8;
      transform: scale(1.15);
    }
    85%,
    100% {
      opacity: 0;
      transform: scale(1.15);
    }
  }
  @keyframes press {
    0%,
    100% {
      transform: scale(1);
    }
    10%,
    75% {
      transform: scale(0.82);
    }
  }

  /* multi-finger taps land together, rings stagger very slightly so they read as separate fingers */
  .tapg .ring {
    animation-delay: calc(var(--d) + var(--i, 0) * 40ms);
  }

  /* ---------------------------------------------------------------- reduced motion: a still diagram */
  @media (prefers-reduced-motion: reduce) {
    .gg * {
      animation: none !important;
    }
    .ring {
      opacity: 0.45;
    }
  }
  :global([data-motion='reduce']) .gg * {
    animation: none !important;
  }
  :global([data-motion='reduce']) .ring {
    opacity: 0.45;
  }
</style>
