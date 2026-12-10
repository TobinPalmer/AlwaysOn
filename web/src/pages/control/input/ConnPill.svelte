<!--
  The Input page's connection pill + its tap popover: signal bars and the round-trip latency, with a
  plain-English quality rating (Good / Some lag / High latency), a sparkline of recent pings and what to
  do about it.

  <ConnPill {link} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { haptic } from '$lib/core/haptics';
  import SignalBars from './SignalBars.svelte';
  import type { InputLink } from '../inputLink.svelte.js';

  interface Props {
    link: InputLink | null;
  }
  let { link }: Props = $props();

  type Band = 'good' | 'fair' | 'poor';
  const bandOf = (ms: number): Band => (ms < 60 ? 'good' : ms < 150 ? 'fair' : 'poor');

  const status = $derived(link?.status ?? 'connecting');
  const rtt = $derived(status === 'live' ? (link?.rtt ?? null) : null);
  const band = $derived(rtt == null ? null : bandOf(rtt));
  const level = $derived(status !== 'live' ? 0 : band === 'good' ? 4 : band === 'fair' ? 3 : band === 'poor' ? 1 : 2);
  const tone = $derived(status === 'offline' ? 'bad' : band === 'good' ? 'good' : band === 'fair' ? 'warn' : band === 'poor' ? 'bad' : 'idle');
  const quality = $derived(
    status === 'connecting' ? 'Connecting…' : status === 'offline' ? 'Not connected' : band === 'good' ? 'Good' : band === 'fair' ? 'Some lag' : band === 'poor' ? 'High latency' : 'Measuring…',
  );

  const advice = $derived(
    status === 'connecting'
      ? 'Opening a low-latency link to your PC. Taps you make now are sent as soon as it’s up.'
      : status === 'offline'
        ? 'The live link to your PC dropped. Taps and keys still go through over HTTPS, just a little slower.'
        : band === 'good'
          ? 'The pointer and keys feel instant — nothing to do.'
          : band === 'fair'
            ? 'You may notice a slight delay when dragging. Moving closer to your Wi-Fi router or using a 5 GHz network helps.'
            : band === 'poor'
              ? 'The pointer will trail behind your finger. Make sure the phone and PC are on the same network, and pause big downloads or streams on either.'
              : 'Measuring the round trip to your PC…',
  );

  let open = $state(false);
  let root = $state<HTMLDivElement>();
  function toggle() {
    open = !open;
    haptic('light');
    if (open) link?.probe();
  }
  function outside(e: PointerEvent) {
    if (open && root && !root.contains(e.target as Node)) open = false;
  }

  // sparkline of recent pings, scaled so 150 ms (the "high latency" line) sits at 75 % height
  const hist = $derived(link?.history ?? []);
  const scale = $derived(Math.max(200, ...hist));
</script>

<svelte:window onpointerdown={outside} onkeydown={(e) => e.key === 'Escape' && (open = false)} />

<div class="conn" bind:this={root}>
  <button
    type="button"
    class="pill {status}"
    aria-expanded={open}
    aria-haspopup="dialog"
    aria-label={rtt != null ? `Latency ${rtt} milliseconds, ${quality}. Connection details` : `${quality} Connection details`}
    onclick={toggle}
  >
    <SignalBars {level} {tone} busy={status === 'connecting' || (status === 'live' && rtt == null)} />
    {#if rtt != null}
      <span class="q">{quality}</span>
      <span class="ms metric {band}">{rtt} ms</span>
    {:else}
      <span class="q">{quality}</span>
    {/if}
  </button>

  {#if open}
    <div class="pop" role="dialog" aria-label="Connection to your PC">
      <div class="head">
        <SignalBars {level} {tone} size={22} busy={status === 'connecting'} />
        <div class="ht">
          <strong>{quality}</strong>
          <span>{status === 'live' ? 'Latency · round trip to your PC' : status === 'offline' ? 'Using HTTPS fallback' : 'Live input link'}</span>
        </div>
        {#if rtt != null}<span class="big metric {band}">{rtt}<small> ms</small></span>{/if}
      </div>

      {#if status === 'live' && hist.length > 1}
        <div class="spark" aria-hidden="true">
          <i class="line" style:bottom="{(150 / scale) * 100}%"></i>
          <i class="line g" style:bottom="{(60 / scale) * 100}%"></i>
          {#each hist as h, i (i)}
            <span class="b {bandOf(h)}" style:height="{Math.max(6, (h / scale) * 100)}%"></span>
          {/each}
        </div>
        <div class="legend" aria-hidden="true">
          <span><i class="good"></i>Good &lt; 60 ms</span>
          <span><i class="fair"></i>Some lag</span>
          <span><i class="poor"></i>High &gt; 150 ms</span>
        </div>
      {/if}

      <p class="adv">{advice}</p>

      {#if status === 'offline'}
        <Button variant="tinted" full icon="refresh" label="Reconnect" onclick={() => (link?.reconnect(), haptic('light'))}>Reconnect</Button>
      {:else}
        <p class="fine"><Icon name="info" size={13} /> Measured every 8 s while this page is open.</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .conn {
    position: relative;
  }
  /* 32 pt visual pill (::before) inside a 44 pt hit target */
  .pill {
    appearance: none;
    border: 0;
    font: inherit;
    position: relative;
    isolation: isolate;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    margin: -6px 0;
    padding: 0 14px 0 12px;
    background: none;
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform var(--dur-press) var(--ease-out);
  }
  .pill::before {
    content: '';
    position: absolute;
    inset: 6px 0;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    z-index: -1;
  }
  .pill:active {
    transform: scale(0.97);
  }
  .pill:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
    border-radius: var(--r-pill);
  }
  .pill.offline .q {
    color: var(--bad);
  }
  .ms {
    color: var(--label-2);
    font-weight: var(--w-regular);
  }
  .ms.fair,
  .big.fair {
    color: var(--warn);
  }
  .ms.poor,
  .big.poor {
    color: var(--bad);
  }
  .ms.good,
  .big.good {
    color: var(--good);
  }

  .pop {
    position: absolute;
    z-index: 20;
    top: calc(100% + 10px);
    left: 0;
    width: min(320px, calc(100vw - 2 * var(--sp-4)));
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--material);
    -webkit-backdrop-filter: blur(24px) saturate(1.6);
    backdrop-filter: blur(24px) saturate(1.6);
    box-shadow: var(--shadow-pop);
    transform-origin: 24px 0;
    animation: pop var(--dur-spring-snappy) var(--spring-snappy);
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.85);
    }
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .ht {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  }
  .ht strong {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ht span {
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .big {
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    line-height: 1;
  }
  .big small {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .spark {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 3px;
    height: 44px;
    padding-top: 2px;
  }
  .spark .b {
    flex: 1;
    min-width: 0;
    border-radius: 2px;
    background: var(--good);
    opacity: 0.85;
  }
  .spark .b.fair {
    background: var(--warn);
  }
  .spark .b.poor {
    background: var(--bad);
  }
  .line {
    position: absolute;
    left: 0;
    right: 0;
    height: 0;
    border-top: 1px dashed var(--separator);
  }
  .legend {
    display: flex;
    gap: var(--sp-3);
    font-size: var(--fs-caption2);
    color: var(--label-2);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .legend i {
    width: 7px;
    height: 7px;
    border-radius: 2px;
    background: var(--good);
  }
  .legend i.fair {
    background: var(--warn);
  }
  .legend i.poor {
    background: var(--bad);
  }
  .adv {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label);
  }
  .fine {
    display: flex;
    align-items: center;
    gap: 5px;
    margin: 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  :global([data-motion='reduce']) .pop {
    animation: none;
  }
</style>
