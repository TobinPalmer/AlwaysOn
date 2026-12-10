<!--
  The pairing success moment. The pairing glyph flies from where it sat on the form to the centre
  (FLIP), its halo bursts once while the chip fills green and the check draws itself, the PC's
  identity rises in, then the whole screen dissolves into Home (whose widgets stagger in on first
  mount). Reduced motion: a still frame and a plain fade. The moment owns the whole screen: the
  glyph + copy sit at the optical centre, and the bottom edge carries either "Opening Home…" or, when
  held (design review / reached while already paired), an explicit action button.
    <PairSuccess from={glyphRect} device="iPhone" info={session.info} ondone={() => session.boot()} />
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { Info } from '$lib/types/core';

  interface Props {
    from?: DOMRect | null;
    device: string;
    info: Info | null;
    /** network label for the hero ("Local network", "Tailscale") */
    via?: string | null;
    /** keep the frame on screen (screenshots / design review) */
    hold?: boolean;
    ondone?: () => void;
    /** bottom button shown instead of "Opening Home…" (only while `hold`) */
    action?: { label: string; onclick: () => void } | null;
  }
  let { from = null, device, info, via = null, hold = false, ondone, action = null }: Props = $props();

  let glyph = $state<HTMLElement>();
  let morph = $state(false);
  let leaving = $state(false);

  const OS: Record<string, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };

  onMount(() => {
    const reduce = settings.reducedMotion;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const at = (ms: number, f: () => void) => timers.push(setTimeout(f, ms));

    if (!reduce && from && glyph) {
      const r = glyph.getBoundingClientRect();
      const dx = from.left + from.width / 2 - (r.left + r.width / 2);
      const dy = from.top + from.height / 2 - (r.top + r.height / 2);
      glyph.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], {
        duration: 640,
        easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
      });
    }
    at(reduce ? 0 : 260, () => {
      morph = true;
      haptic('success');
    });
    if (!hold) {
      at(reduce ? 1300 : 2300, () => (leaving = true));
      at(reduce ? 1500 : 2680, () => ondone?.());
    }
    return () => timers.forEach(clearTimeout);
  });

  const pc = $derived(info?.hostname ?? info?.name ?? 'your PC');
  const sub = $derived([info?.os ? OS[info.os] ?? info.os : null, info?.version ? `AlwaysOn ${info.version}` : null].filter(Boolean).join(' · '));
</script>

<div class="success" class:morph class:leaving role="status" aria-live="assertive">
  <div class="stage">
    <div class="glyph" bind:this={glyph} aria-hidden="true">
      <span class="burst"></span>
      <span class="chip">
        <span class="fill"></span>
        <span class="laptop"><Icon name="laptop" size={44} /></span>
        <svg class="check" viewBox="0 0 24 24" width="54" height="54">
          <path d="M5.5 12.75 10 17.25 18.75 7.5" pathLength="1" />
        </svg>
      </span>
    </div>

    <h1 class="rise" style="--d: 0">You’re Paired</h1>
    <p class="lede rise" style="--d: 1">This {device} can now control {info?.name ?? 'your PC'}.</p>

    <div class="hero surface rise" style="--d: 2">
      <span class="pc"><Icon name="laptop" size={24} /></span>
      <span class="who">
        <strong>{pc}</strong>
        {#if sub || via}<span>{[sub, via].filter(Boolean).join(' · ')}</span>{/if}
      </span>
      <span class="live"><i></i>Connected</span>
    </div>
  </div>
  <div class="foot rise" style="--d: 3">
    {#if hold && action}
      <Button size="lg" full onclick={action.onclick}>{action.label}</Button>
    {:else}
      <p>Opening Home…</p>
    {/if}
  </div>
</div>

<style>
  .success {
    position: fixed;
    inset: 0;
    z-index: 5;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: calc(var(--safe-top) + var(--sp-8)) var(--margin) calc(var(--safe-bottom) + var(--sp-6));
    background: var(--bg-grouped);
    animation: bg-in 240ms var(--ease-out) both;
    transition:
      opacity 360ms var(--ease-exit),
      transform 380ms var(--ease-exit);
  }
  .success.leaving {
    opacity: 0;
    transform: scale(1.04);
  }
  @keyframes bg-in {
    from {
      opacity: 0;
    }
  }
  .stage {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp-3);
    width: 100%;
    max-width: 380px;
    /* optical centre: a touch above the geometric middle */
    padding-bottom: 6vh;
    text-align: center;
  }

  .glyph {
    position: relative;
    width: 132px;
    height: 132px;
    display: grid;
    place-items: center;
    margin-bottom: var(--sp-5);
  }
  .chip {
    position: relative;
    width: 116px;
    height: 116px;
    border-radius: 32px;
    display: grid;
    place-items: center;
    overflow: hidden;
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: var(--shadow-card);
    transition:
      border-radius 520ms var(--spring-snappy),
      transform 520ms var(--spring-bouncy);
  }
  .morph .chip {
    border-radius: 58px; /* squircle → circle as it becomes the check */
    transform: scale(1.1);
  }
  .fill {
    position: absolute;
    inset: -10%;
    border-radius: 50%;
    background: var(--good);
    transform: scale(0);
    transition: transform 460ms var(--ease-out);
  }
  .morph .fill {
    transform: scale(1);
  }
  .laptop {
    position: relative;
    display: grid;
    transition:
      opacity 180ms var(--ease-out),
      transform 260ms var(--ease-out);
  }
  .morph .laptop {
    opacity: 0;
    transform: scale(0.5);
  }
  .check {
    position: absolute;
    inset: 0;
    margin: auto;
    fill: none;
    stroke: #fff;
    stroke-width: 2.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-dasharray: 1;
    stroke-dashoffset: 1;
    transition: stroke-dashoffset 420ms var(--ease-out) 180ms;
  }
  .morph .check {
    stroke-dashoffset: 0;
  }
  .burst {
    position: absolute;
    inset: 6px;
    border-radius: 50%;
    border: 2px solid var(--good);
    opacity: 0;
  }
  .morph .burst {
    animation: burst 900ms var(--ease-out) 120ms both;
  }
  @keyframes burst {
    0% {
      transform: scale(0.9);
      opacity: 0.9;
    }
    100% {
      transform: scale(2.1);
      opacity: 0;
    }
  }

  h1 {
    margin: 0;
    font-size: var(--fs-large);
    font-weight: var(--w-bold);
    letter-spacing: -0.022em;
    color: var(--label);
  }
  .lede {
    margin: 0 0 var(--sp-5);
    font-size: var(--fs-body);
    line-height: 1.4;
    color: var(--label-2);
    text-wrap: balance;
  }
  .hero {
    width: 100%;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    text-align: left;
  }
  .pc {
    flex: none;
    width: 48px;
    height: 48px;
    border-radius: 14px;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .who {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .who strong {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
    letter-spacing: 0.01em;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .who span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .live {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--good);
  }
  .live i {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--good);
    box-shadow: 0 0 0 3px var(--good-bg);
  }
  .foot {
    width: 100%;
    max-width: 380px;
    min-height: 50px;
    display: grid;
    place-items: center;
  }
  .foot p {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }

  .rise {
    opacity: 0;
    transform: translateY(14px);
  }
  .morph .rise {
    animation: rise var(--dur-spring-smooth) var(--spring-smooth) both;
    animation-delay: calc(220ms + var(--d) * 80ms);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(14px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  :global([data-motion='reduce']) .success,
  :global([data-motion='reduce']) .success * {
    animation-duration: 1ms !important;
    animation-delay: 0ms !important;
    transition-duration: 1ms !important;
    transition-delay: 0ms !important;
  }
  :global([data-motion='reduce']) .success.leaving {
    transform: none;
    transition: opacity 200ms linear !important;
  }
  @media (prefers-reduced-motion: reduce) {
    .success,
    .success * {
      animation-duration: 1ms !important;
      animation-delay: 0ms !important;
      transition-duration: 1ms !important;
      transition-delay: 0ms !important;
    }
    .success.leaving {
      transform: none;
      transition: opacity 200ms linear !important;
    }
  }
</style>
