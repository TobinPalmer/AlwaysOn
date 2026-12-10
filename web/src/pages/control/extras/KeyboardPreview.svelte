<!--
  Live keyboard preview: a small SVG of the Zephyrus deck whose backlight plays the selected Aura
  effect. The light shows through key edges and legends (a mask), with a soft blurred halo under
  the caps. Animations are opacity / transform only, pause when off-screen or the tab is hidden,
  and become a still frame under Reduce Motion.
    <KeyboardPreview mode="breathing" color="#ff7a1a" brightness={2} speed="medium" />
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { settings } from '$lib/core/settings.svelte.js';
  import { AURA_META, LEVEL_LABEL, colorName, hueToHex, type AuraLevel, type AuraMode, type AuraSpeed } from './types';

  interface Props {
    mode: AuraMode;
    color: string;
    brightness: AuraLevel;
    speed: AuraSpeed;
    /** compact: smaller, no deck border (AI proposal preview) */
    compact?: boolean;
  }
  let { mode, color, brightness, speed, compact = false }: Props = $props();

  const uid = Math.random().toString(36).slice(2, 8);
  const U = 20;
  const G = 2.2;
  type K = { w: number; l?: string };
  const k = (l: string, w = 1): K => ({ w, l });
  const letters = (s: string) => s.split('').map((c) => k(c));
  const ROWS: { h: number; keys: K[] }[] = [
    { h: 0.62, keys: [k('esc'), ...Array.from({ length: 12 }, (_, i) => k(`F${i + 1}`)), k('del'), k('pwr')] },
    { h: 1, keys: [k('`'), ...letters('1234567890-='), k('⌫', 2)] },
    { h: 1, keys: [k('tab', 1.5), ...letters('QWERTYUIOP[]'), k('\\', 1.5)] },
    { h: 1, keys: [k('caps', 1.75), ...letters("ASDFGHJKL;'"), k('enter', 2.25)] },
    { h: 1, keys: [k('shift', 2.25), ...letters('ZXCVBNM,./'), k('shift', 2.75)] },
    { h: 1, keys: [k('ctrl'), k('fn'), k('win'), k('alt'), k('', 6.6), k('alt'), k('ctrl'), k('←', 0.8), k('↑↓', 0.8), k('→', 0.8)] },
  ];
  const keys = (() => {
    const out: { x: number; y: number; w: number; h: number; l: string }[] = [];
    let y = 0;
    for (const row of ROWS) {
      let x = 0;
      for (const key of row.keys) {
        out.push({ x: x + G / 2, y: y + G / 2, w: key.w * U - G, h: row.h * U - G, l: key.l ?? '' });
        x += key.w * U;
      }
      y += row.h * U;
    }
    return out;
  })();
  const W = 15 * U;
  const H = ROWS.reduce((s, r) => s + r.h * U, 0);
  const PAD = 10;

  const DUR: Record<AuraSpeed, Record<'breathing' | 'strobe' | 'cycle' | 'rainbow', number>> = {
    slow: { breathing: 4.2, strobe: 1.3, cycle: 14, rainbow: 6 },
    medium: { breathing: 2.8, strobe: 0.75, cycle: 8, rainbow: 3.6 },
    fast: { breathing: 1.6, strobe: 0.38, cycle: 4.5, rainbow: 2 },
  };
  const CYCLE = [0, 40, 120, 190, 230, 290].map(hueToHex);
  const RAINBOW = [0, 35, 60, 130, 190, 230, 300, 360].map(hueToHex);
  const LEVEL = [0, 0.42, 0.72, 1];

  const lit = $derived(mode !== 'off' && brightness > 0);
  const dur = $derived(mode === 'static' || mode === 'off' ? 0 : DUR[speed][mode]);

  // ------------------------------------------------------------------ pause off-screen / hidden
  let el = $state<SVGSVGElement>();
  let visible = $state(true);
  let hidden = $state(false);
  onMount(() => {
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting), { threshold: 0 });
    if (el) io.observe(el);
    const vis = () => (hidden = document.hidden);
    document.addEventListener('visibilitychange', vis);
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', vis);
    };
  });
  const still = $derived(settings.reducedMotion);
  const paused = $derived(!visible || hidden);

  const label = $derived(
    !lit ? 'Keyboard preview: backlight off' : `Keyboard preview: ${AURA_META[mode].label}${AURA_META[mode].colored ? `, ${colorName(color)}` : ''}, ${LEVEL_LABEL[brightness]} brightness`,
  );
</script>

<svg
  bind:this={el}
  class="kb"
  class:compact
  class:still
  class:paused
  viewBox="{-PAD} {-PAD} {W + PAD * 2} {H + PAD * 2}"
  role="img"
  aria-label={label}
  style="--dur:{dur}s"
>
  <defs>
    <mask id="edge-{uid}" maskUnits="userSpaceOnUse" x={-PAD} y={-PAD} width={W + PAD * 2} height={H + PAD * 2}>
      <rect x={-PAD} y={-PAD} width={W + PAD * 2} height={H + PAD * 2} fill="black" />
      {#each keys as key, i (i)}
        <rect x={key.x} y={key.y} width={key.w} height={key.h} rx="2.6" fill="none" stroke="white" stroke-width="1.1" stroke-opacity="0.85" />
        {#if key.l}
          <text x={key.x + key.w / 2} y={key.y + key.h / 2 + 2} text-anchor="middle" fill="white" font-size={key.l.length > 2 ? 4.6 : 6.2} font-weight="600">{key.l}</text>
        {/if}
      {/each}
    </mask>
    <mask id="fill-{uid}" maskUnits="userSpaceOnUse" x={-PAD} y={-PAD} width={W + PAD * 2} height={H + PAD * 2}>
      <rect x={-PAD} y={-PAD} width={W + PAD * 2} height={H + PAD * 2} fill="black" />
      {#each keys as key, i (i)}
        <rect x={key.x - 1.5} y={key.y - 1.5} width={key.w + 3} height={key.h + 3} rx="4" fill="white" />
      {/each}
    </mask>
    <linearGradient id="rb-{uid}" x1="0" x2="1" y1="0" y2="0">
      {#each [...RAINBOW, ...RAINBOW.slice(1)] as c, i (i)}
        <stop offset={i / (RAINBOW.length * 2 - 2)} stop-color={c} />
      {/each}
    </linearGradient>
    <filter id="blur-{uid}" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="3.2" /></filter>
  </defs>

  {#snippet light()}
    {#if mode === 'rainbow'}
      <rect class="wave" x={-PAD} y={-PAD} width={(W + PAD * 2) * 2} height={H + PAD * 2} fill="url(#rb-{uid})" />
    {:else if mode === 'cycle'}
      {#each CYCLE as c, i (i)}
        <rect class="hue" x={-PAD} y={-PAD} width={W + PAD * 2} height={H + PAD * 2} fill={c} style="--i:{i};--n:{CYCLE.length}" />
      {/each}
    {:else}
      <rect class="solid {mode}" x={-PAD} y={-PAD} width={W + PAD * 2} height={H + PAD * 2} fill={color} />
    {/if}
  {/snippet}

  <rect class="deck" x={-PAD} y={-PAD} width={W + PAD * 2} height={H + PAD * 2} rx="12" />
  {#if lit}
    <g class="glow" mask="url(#fill-{uid})" filter="url(#blur-{uid})" style="opacity:{LEVEL[brightness] * 0.55}">{@render light()}</g>
  {/if}
  {#each keys as key, i (i)}
    <rect class="cap" x={key.x} y={key.y} width={key.w} height={key.h} rx="2.6" />
  {/each}
  {#if lit}
    <g class="edge" mask="url(#edge-{uid})" style="opacity:{LEVEL[brightness]}">{@render light()}</g>
  {:else}
    <g class="edge" mask="url(#edge-{uid})"><rect x={-PAD} y={-PAD} width={W + PAD * 2} height={H + PAD * 2} class="unlit" /></g>
  {/if}
</svg>

<style>
  /* The deck is always the dark Zephyrus "Eclipse Gray" so the backlight reads in both themes;
     in light mode it sits a step lighter with a hairline so it doesn't feel like a hole. */
  .kb {
    display: block;
    width: 100%;
    height: auto;
    --deck: oklch(0.25 0.004 260);
    --cap: oklch(0.17 0.004 260);
    --unlit: oklch(0.42 0.005 260);
  }
  :global([data-theme='light']) .kb {
    --deck: oklch(0.3 0.004 260);
  }
  .deck {
    fill: var(--deck);
    stroke: color-mix(in oklch, var(--separator) 70%, transparent);
    stroke-width: 0.6;
  }
  .compact .deck {
    stroke: none;
  }
  .cap {
    fill: var(--cap);
  }
  text {
    font-family: var(--font-rounded);
  }
  .unlit {
    fill: var(--unlit);
  }
  .glow,
  .edge {
    transition: opacity 400ms var(--ease-out);
  }

  .breathing {
    animation: breathe var(--dur) ease-in-out infinite;
  }
  .strobe {
    animation: strobe var(--dur) steps(1, end) infinite;
  }
  .hue {
    opacity: 0;
    animation: hue var(--dur) linear infinite;
    animation-delay: calc(var(--dur) / var(--n) * var(--i) - var(--dur));
  }
  .wave {
    transform-box: fill-box;
    animation: wave var(--dur) linear infinite;
  }
  .paused .breathing,
  .paused .strobe,
  .paused .hue,
  .paused .wave {
    animation-play-state: paused;
  }
  /* Reduce Motion: one representative still frame */
  .still .breathing,
  .still .strobe,
  .still .wave {
    animation: none;
  }
  .still .hue {
    animation: none;
    opacity: 0;
  }
  .still .hue:first-child {
    opacity: 1;
  }

  @keyframes breathe {
    0%,
    100% {
      opacity: 0.08;
    }
    50% {
      opacity: 1;
    }
  }
  @keyframes strobe {
    0% {
      opacity: 1;
    }
    50% {
      opacity: 0.04;
    }
  }
  /* each colour holds for 1/n of the loop and cross-fades into the next */
  @keyframes hue {
    0% {
      opacity: 0;
    }
    4% {
      opacity: 1;
    }
    16.7% {
      opacity: 1;
    }
    21% {
      opacity: 0;
    }
    100% {
      opacity: 0;
    }
  }
  @keyframes wave {
    from {
      transform: translateX(0);
    }
    to {
      transform: translateX(-50%);
    }
  }
</style>
