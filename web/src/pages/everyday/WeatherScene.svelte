<!-- Animated sky behind the Weather hero: gradient + sun/moon/stars + drifting clouds + rain/snow/lightning/fog.
     Pure CSS/SVG (transform/opacity animations only), honours Reduce Motion. Raw colours are scene art.
     Sun/moon/clouds stay in the outer thirds (the centre column belongs to the hero text, which also gets a
     soft radial scrim), and every loop pauses while the hero is offscreen or the app is hidden. -->
<script lang="ts">
  import { skyGradient, skyOf, type Sky } from './wx';

  interface Props {
    code: number | null | undefined;
    day: boolean;
  }
  let { code, day }: Props = $props();

  let el = $state<HTMLDivElement>();
  let onscreen = $state(true);
  let hidden = $state(false);
  $effect(() => {
    if (!el) return;
    const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver(([e]) => (onscreen = e.isIntersecting)) : null;
    io?.observe(el);
    const vis = () => (hidden = document.hidden);
    vis();
    document.addEventListener('visibilitychange', vis);
    return () => {
      io?.disconnect();
      document.removeEventListener('visibilitychange', vis);
    };
  });

  const sky: Sky = $derived(skyOf(code));
  const grad = $derived(skyGradient(sky, day));
  const showSun = $derived(day && (sky === 'clear' || sky === 'mostly-clear' || sky === 'partly'));
  const showMoon = $derived(!day && (sky === 'clear' || sky === 'mostly-clear' || sky === 'partly'));
  const stars = $derived(!day && sky !== 'storm' && sky !== 'rain' && sky !== 'fog' && sky !== 'snow');
  const wet = $derived(sky === 'rain' || sky === 'drizzle' || sky === 'storm');
  const heavy = $derived(sky === 'rain' || sky === 'storm' || sky === 'cloudy' || sky === 'drizzle' || sky === 'snow');

  // deterministic pseudo-random so layout doesn't jump between renders
  const r = (i: number, s: number) => {
    const x = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  const DROPS = Array.from({ length: 46 }, (_, i) => ({ x: r(i, 1) * 100, d: r(i, 2) * 1.6, t: 0.62 + r(i, 3) * 0.4, h: 12 + r(i, 4) * 14, o: 0.35 + r(i, 5) * 0.45 }));
  const FLAKES = Array.from({ length: 36 }, (_, i) => ({ x: r(i, 6) * 100, d: r(i, 7) * 9, t: 6 + r(i, 8) * 6, s: 2 + r(i, 9) * 3.5, o: 0.5 + r(i, 10) * 0.5, w: (r(i, 11) - 0.5) * 40 }));
  const STARS = Array.from({ length: 34 }, (_, i) => ({ x: r(i, 12) * 100, y: r(i, 13) * 62, s: 1 + r(i, 14) * 1.6, d: r(i, 15) * 4, t: 2.5 + r(i, 16) * 3 }));

  type Cloud = { x: number; y: number; w: number; o: number; t: number; d: number };
  const clouds: Cloud[] = $derived.by(() => {
    switch (sky) {
      case 'mostly-clear':
        return [{ x: 68, y: 58, w: 128, o: 0.7, t: 70, d: -20 }];
      case 'partly':
        return [
          { x: 63, y: 25, w: 150, o: 0.92, t: 60, d: -12 },
          { x: -20, y: 60, w: 158, o: 0.62, t: 80, d: -40 },
        ];
      case 'clear':
        return [];
      default:
        // overcast / wet skies: a cloud deck hugging the top corners and the lower edges
        return [
          { x: -24, y: -12, w: 230, o: 0.5, t: 90, d: -10 },
          { x: 60, y: -16, w: 250, o: 0.6, t: 70, d: -30 },
          { x: -22, y: 62, w: 190, o: 0.55, t: 60, d: -50 },
          { x: 72, y: 56, w: 170, o: 0.5, t: 75, d: -5 },
        ];
    }
  });
  const CLOUD = 'M27 75a27 27 0 0 1-3-53.9A42 42 0 0 1 104 12a32 32 0 1 1 6 63z';
</script>

<div bind:this={el} class="scene" class:paused={!onscreen || hidden} class:night={!day} class:heavy class:storm={sky === 'storm'} style="--top:{grad[0]};--bot:{grad[1]}" aria-hidden="true">
  {#if stars}
    {#each STARS as s, i (i)}
      <span class="star" style="left:{s.x}%;top:{s.y}%;width:{s.s}px;height:{s.s}px;animation-duration:{s.t}s;animation-delay:-{s.d}s"></span>
    {/each}
  {/if}

  {#if showSun}
    <div class="sun" class:low={sky === 'partly'}>
      <span class="halo"></span>
      <span class="disc"></span>
    </div>
  {/if}
  {#if showMoon}
    <div class="moon"><span class="halo"></span><span class="crescent"></span></div>
  {/if}

  {#each clouds as c, i (i)}
    <svg class="cloud" viewBox="0 0 140 80" style="left:{c.x}%;top:{c.y}%;width:{c.w}px;--o:{c.o};animation-duration:{c.t}s;animation-delay:{c.d}s">
      <path d={CLOUD} />
    </svg>
  {/each}

  {#if sky === 'fog'}
    {#each [18, 38, 58, 76] as y, i (y)}
      <span class="fog" style="top:{y}%;animation-duration:{26 + i * 7}s;animation-delay:-{i * 5}s"></span>
    {/each}
  {/if}

  {#if wet}
    <div class="rain" class:drizzle={sky === 'drizzle'}>
      {#each sky === 'drizzle' ? DROPS.slice(0, 22) : DROPS as d, i (i)}
        <span style="left:{d.x}%;height:{d.h}px;opacity:{d.o};animation-duration:{d.t}s;animation-delay:-{d.d}s"></span>
      {/each}
    </div>
  {/if}
  {#if sky === 'snow'}
    <div class="snow">
      {#each FLAKES as f, i (i)}
        <span style="left:{f.x}%;width:{f.s}px;height:{f.s}px;opacity:{f.o};--w:{f.w}px;animation-duration:{f.t}s;animation-delay:-{f.d}s"></span>
      {/each}
    </div>
  {/if}
  {#if sky === 'storm'}
    <span class="flash"></span>
  {/if}
  <span class="scrim"></span>
  <span class="shade"></span>
</div>

<style>
  .scene {
    position: absolute;
    inset: 0;
    overflow: hidden;
    background: linear-gradient(180deg, var(--top), var(--bot));
    contain: strict;
    pointer-events: none;
  }
  .paused,
  .paused * {
    animation-play-state: paused !important;
  }
  /* soft radial scrim behind the centred hero text */
  .scrim {
    position: absolute;
    inset: 0;
    background: radial-gradient(ellipse 44% 50% at 50% 42%, rgba(8, 18, 38, 0.2), rgba(8, 18, 38, 0.08) 55%, transparent 78%);
  }
  .night .scrim {
    background: radial-gradient(ellipse 44% 50% at 50% 42%, rgba(4, 8, 18, 0.32), transparent 76%);
  }
  /* bottom shade keeps white text legible over light skies */
  .shade {
    position: absolute;
    inset: auto 0 0;
    height: 55%;
    background: linear-gradient(180deg, transparent, rgba(0, 0, 0, 0.18));
  }

  .star {
    position: absolute;
    border-radius: 50%;
    background: #fff;
    animation: twinkle 3s ease-in-out infinite alternate;
  }
  @keyframes twinkle {
    from { opacity: 0.25; transform: scale(0.8); }
    to { opacity: 0.95; transform: scale(1); }
  }

  .sun {
    position: absolute;
    top: 9%;
    right: 6%;
    width: 68px;
    height: 68px;
  }
  .sun.low {
    top: 8%;
    right: 9%;
  }
  .sun .disc {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background: radial-gradient(circle at 40% 38%, #fffbe6 0%, #ffe48a 46%, #ffc93c 100%);
    box-shadow: 0 0 40px 8px rgba(255, 214, 110, 0.55);
  }
  .halo {
    position: absolute;
    inset: -70px;
    border-radius: 50%;
    background: radial-gradient(circle, rgba(255, 236, 170, 0.45) 0%, rgba(255, 236, 170, 0.12) 40%, transparent 68%);
    animation: breathe 7s ease-in-out infinite alternate;
  }
  @keyframes breathe {
    from { transform: scale(0.92); opacity: 0.8; }
    to { transform: scale(1.08); opacity: 1; }
  }

  .moon {
    position: absolute;
    top: 10%;
    right: 9%;
    width: 46px;
    height: 46px;
  }
  .moon .halo {
    inset: -54px;
    background: radial-gradient(circle, rgba(220, 230, 255, 0.22) 0%, transparent 62%);
  }
  .crescent {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    box-shadow: inset -11px 6px 0 0 #f4eed7;
    transform: rotate(-18deg);
    filter: drop-shadow(0 0 12px rgba(244, 238, 215, 0.45));
  }

  .cloud {
    position: absolute;
    overflow: visible;
    fill: rgba(255, 255, 255, var(--o));
    filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.08));
    animation: drift 60s ease-in-out infinite alternate;
  }
  .heavy .cloud {
    fill: rgba(232, 237, 245, calc(var(--o) * 0.78));
  }
  .storm .cloud {
    fill: rgba(150, 160, 178, calc(var(--o) * 0.8));
  }
  .night .cloud {
    fill: rgba(170, 182, 206, calc(var(--o) * 0.38));
  }
  @keyframes drift {
    from { transform: translateX(-16px); }
    to { transform: translateX(18px); }
  }

  .fog {
    position: absolute;
    left: -30%;
    width: 160%;
    height: 54px;
    border-radius: 50%;
    background: radial-gradient(ellipse at center, rgba(255, 255, 255, 0.42), transparent 70%);
    animation: drift 30s ease-in-out infinite alternate;
  }

  .rain span {
    position: absolute;
    top: -30px;
    width: 1.6px;
    border-radius: 1px;
    background: linear-gradient(180deg, rgba(220, 238, 255, 0), rgba(220, 238, 255, 0.95));
    transform: rotate(12deg);
    animation: fall 0.8s linear infinite;
  }
  .rain.drizzle span {
    width: 1.2px;
  }
  @keyframes fall {
    from { transform: translate3d(0, 0, 0) rotate(12deg); }
    to { transform: translate3d(-80px, 420px, 0) rotate(12deg); }
  }
  .snow span {
    position: absolute;
    top: -10px;
    border-radius: 50%;
    background: #fff;
    animation: flake 8s linear infinite;
  }
  @keyframes flake {
    from { transform: translate3d(0, 0, 0); }
    50% { transform: translate3d(var(--w), 210px, 0); }
    to { transform: translate3d(0, 420px, 0); }
  }
  .flash {
    position: absolute;
    inset: 0;
    background: rgba(235, 240, 255, 0.9);
    opacity: 0;
    animation: flash 9s linear infinite;
  }
  @keyframes flash {
    0%, 88%, 90.5%, 92.5%, 100% { opacity: 0; }
    89% { opacity: 0.55; }
    91.5% { opacity: 0.32; }
  }

  :global([data-motion='reduce']) .scene * {
    animation: none !important;
  }
  :global([data-motion='reduce']) .flash {
    display: none;
  }
</style>
