<!--
  The miner's state machine as one object: a ring whose motion tells you what the miner is doing.
    stopped  → grey track, "Ready"           starting → spinning arc + step progress
    mining   → full green ring, orbiting glint, breathing glow, live hashrate inside
    stopping → ring drains                    paused   → amber, dimmed
    cooling / retrying → countdown ring       failed   → red, static
-->
<script lang="ts">
  import { scale, fade } from 'svelte/transition';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';
  import type { MinerState } from '$lib/types/miner';
  import { clock } from '$lib/core/format';
  import { settings } from '$lib/core/settings.svelte.js';
  import { stateTone, toneVar, STATE_LABEL } from './shared';

  interface Props {
    state: MinerState;
    /** hashrate already scaled to `unit` */
    value: number | null;
    unit: string;
    /** 0..3 while starting */
    step?: number;
    /** countdown end (cooling / retrying) */
    until?: number | null;
    /** countdown total length in ms (for the ring fraction) */
    total?: number;
    held?: boolean;
    /** sub-reason glyph while held by rules (gamepad / battery / clock / moon) */
    holdIcon?: IconName;
    /** app icon (installed game) shown instead of the glyph while held by an app rule */
    holdImg?: string | null;
    size?: number;
  }
  let { state: st, value, unit, step = 0, until = null, total = 60000, held = false, holdIcon = 'clock', holdImg = null, size = 184 }: Props = $props();

  // ring morph on every state change: the ring dips and springs back while the colour crossfades;
  // starting → mining also sends one soft pulse outward (transform/opacity only)
  let ringEl = $state<HTMLDivElement>();
  let pulseEl = $state<HTMLDivElement>();
  let prevSt: MinerState | null = null;
  $effect(() => {
    const s = st;
    if (prevSt !== null && prevSt !== s && animate && ringEl?.animate) {
      ringEl.animate([{ transform: 'scale(1)' }, { transform: 'scale(0.92)', offset: 0.35 }, { transform: 'scale(1)' }], { duration: 620, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1.25)' });
      if (prevSt === 'starting' && s === 'mining')
        pulseEl?.animate(
          [
            { transform: 'scale(0.96)', opacity: 0.55 },
            { transform: 'scale(1.32)', opacity: 0 },
          ],
          { duration: 900, delay: 180, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'backwards' },
        );
    }
    prevSt = s;
  });

  let now = $state(Date.now());
  $effect(() => {
    if (!until) return;
    const t = setInterval(() => (now = Date.now()), 500);
    return () => clearInterval(t);
  });

  const R = 45;
  const C = 2 * Math.PI * R;
  const color = $derived(st === 'paused' || (held && st === 'stopped') ? 'var(--orb-orange)' : toneVar(stateTone(st)));
  const left = $derived(until ? Math.max(0, until - now) : 0);
  const frac = $derived.by(() => {
    switch (st) {
      case 'mining':
      case 'failed':
      case 'paused':
        return 1;
      case 'starting':
        return Math.min(1, (step + 1) / 4);
      case 'cooling':
      case 'retrying':
        return until ? Math.max(0.02, Math.min(1, left / total)) : 1;
      default:
        return 0;
    }
  });
  const STEP_LABEL = ['Launching', 'Connecting', 'First Share', 'Mining'];
  const mode = $derived(
    st === 'mining' ? 'hash' : st === 'cooling' || st === 'retrying' ? (until ? 'count' : 'icon') : 'icon',
  );
  const icon = $derived<IconName>(
    (
      {
        stopped: held ? holdIcon : 'miner',
        starting: 'bolt',
        stopping: 'pause',
        paused: held ? holdIcon : 'pause',
        retrying: 'refresh',
        cooling: 'thermometer',
        failed: 'error',
        unavailable: 'warning',
        offline: 'warning',
        mining: 'miner',
      } as Record<MinerState, IconName>
    )[st],
  );
  const caption = $derived(
    st === 'starting' ? STEP_LABEL[Math.min(3, step)] : held && (st === 'stopped' || st === 'paused') ? 'On Hold' : st === 'stopped' ? 'Ready' : STATE_LABEL[st],
  );
  const animate = $derived(!settings.reducedMotion);

  // the infinite glow / glint / seek loops pause while the orb is scrolled offscreen or the tab is
  // hidden (animation-play-state, so they resume mid-cycle without a jump)
  let rootEl = $state<HTMLDivElement>();
  let onscreen = $state(true);
  let tabVisible = $state(typeof document === 'undefined' ? true : !document.hidden);
  $effect(() => {
    const el = rootEl;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => (onscreen = es[es.length - 1]?.isIntersecting ?? true));
    io.observe(el);
    return () => io.disconnect();
  });
  $effect(() => {
    const vis = () => (tabVisible = !document.hidden);
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  });
  const frozen = $derived(!onscreen || !tabVisible);
</script>

<div
  bind:this={rootEl}
  class="orb"
  class:frozen
  class:mining={st === 'mining'}
  class:starting={st === 'starting'}
  class:stopping={st === 'stopping'}
  class:paused={st === 'paused'}
  class:held={held && (st === 'stopped' || st === 'paused')}
  class:still={!animate}
  style="--c:{color}; --size:{size}px"
  role="img"
  aria-label="Miner {STATE_LABEL[st]}{st === 'mining' && value != null ? `, ${value.toFixed(1)} ${unit}` : ''}"
>
  <div class="pulse" bind:this={pulseEl} aria-hidden="true"></div>
  {#key color}
    <div class="glow" aria-hidden="true" in:fade={{ duration: animate ? 500 : 0 }} out:fade={{ duration: animate ? 500 : 0 }}></div>
  {/key}
  <div class="ringbox" bind:this={ringEl}>
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <circle class="track" cx="50" cy="50" r={R} />
      <circle class="arc" cx="50" cy="50" r={R} stroke-dasharray={C} stroke-dashoffset={C * (1 - frac)} />
      {#if st === 'mining' && animate}
        <!-- the orbiting glint only exists while it moves: in a still frame it read as a rendering artifact -->
        <g class="spin slow"><circle class="glint" cx="50" cy="50" r={R} stroke-dasharray="14 {C}" /></g>
      {:else if st === 'starting' || st === 'stopping'}
        <g class="spin"><circle class="seek" cx="50" cy="50" r={R} stroke-dasharray="{C * 0.18} {C}" /></g>
      {/if}
    </svg>
  </div>

  <div class="center">
    {#key mode + (mode === 'icon' ? st + caption : '')}
      <div class="face" in:scale={{ start: 0.86, duration: animate ? 320 : 0, opacity: 0 }} out:fade={{ duration: animate ? 140 : 0 }}>
        {#if mode === 'hash'}
          <NumberRoll {value} format={(n) => (n >= 100 ? n.toFixed(0) : n.toFixed(1))} class="metric big" label="Hashrate" />
          <span class="unit">{unit}</span>
        {:else if mode === 'count'}
          <span class="metric big count">{clock(left / 1000)}</span>
          <span class="unit">{st === 'cooling' ? 'Cooling' : 'Retry In'}</span>
        {:else}
          {#if holdImg && held && (st === 'stopped' || st === 'paused')}
            <img class="app" src={holdImg} alt="" width="36" height="36" />
          {:else}
            <span class="ic"><Icon name={icon} size={30} /></span>
          {/if}
          <span class="cap">{caption}</span>
        {/if}
      </div>
    {/key}
  </div>
</div>

<style>
  .orb {
    position: relative;
    width: var(--size);
    height: var(--size);
    flex: none;
    display: grid;
    place-items: center;
  }
  .glow {
    position: absolute;
    inset: 10%;
    border-radius: 50%;
    background: radial-gradient(circle, color-mix(in srgb, var(--c) 26%, transparent) 0%, transparent 70%);
    opacity: 0;
    transform: scale(0.9);
    transition:
      opacity 600ms var(--ease-out),
      transform 600ms var(--ease-out);
  }
  .mining .glow {
    opacity: 1;
    transform: scale(1.12);
    animation: breathe 3.6s ease-in-out infinite;
  }
  .still .glow {
    animation: none;
  }
  .ringbox {
    position: absolute;
    inset: 0;
  }
  svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    transform: rotate(-90deg);
    overflow: visible;
  }
  circle {
    fill: none;
    stroke-width: 6;
    stroke-linecap: round;
  }
  .track {
    stroke: var(--fill-2);
  }
  .arc {
    stroke: var(--c);
    transition:
      stroke-dashoffset 900ms var(--ease-out),
      stroke 400ms var(--ease-out),
      opacity 400ms;
  }
  .stopping .arc {
    transition-duration: 1800ms;
  }
  .paused:not(.held) .arc {
    opacity: 0.55;
  }
  /* held by rules: system orange at full saturation for the ring (the token amber reads muddy on
     white once darkened) and a 12 % tint filling the disc */
  .orb {
    --orb-orange: #ff9f0a;
  }
  :global([data-theme='light']) .orb {
    --orb-orange: #ff9500;
  }
  .held .ringbox::before {
    content: '';
    position: absolute;
    inset: 3%;
    border-radius: 50%;
    background: color-mix(in srgb, var(--c) 12%, transparent);
  }
  .pulse {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 3px solid var(--good);
    opacity: 0;
    pointer-events: none;
  }
  .app {
    width: 36px;
    height: 36px;
    border-radius: 9px;
    margin-bottom: 4px;
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.18);
  }
  .glint {
    stroke: #fff;
    stroke-width: 3;
    opacity: 0;
    mix-blend-mode: overlay;
    animation: glint-in 800ms 600ms var(--ease-out) forwards;
  }
  @keyframes glint-in {
    to {
      opacity: 0.55;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .glint {
      display: none;
    }
  }
  .seek {
    stroke: var(--c);
    opacity: 0.45;
  }
  .spin {
    transform-origin: 50px 50px;
    animation: spin 1.1s linear infinite;
  }
  .spin.slow {
    animation-duration: 4.8s;
  }
  .still .spin {
    animation: none;
  }
  .center {
    position: relative;
    display: grid;
    place-items: center;
    width: 76%;
    height: 76%;
  }
  .face {
    grid-area: 1 / 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    text-align: center;
  }
  .face :global(.big) {
    font-size: calc(var(--size) * 0.24);
    line-height: 1;
    letter-spacing: -0.03em;
    font-weight: var(--w-bold);
  }
  .count {
    color: var(--c);
  }
  .unit {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .ic {
    color: var(--c);
    display: grid;
    place-items: center;
    margin-bottom: 4px;
  }
  .cap {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .frozen .glow,
  .frozen .spin,
  .frozen .glint {
    animation-play-state: paused;
  }
  @keyframes breathe {
    0%,
    100% {
      opacity: 0.75;
      transform: scale(1.06);
    }
    50% {
      opacity: 1;
      transform: scale(1.16);
    }
  }
</style>
