<!--
  Mini "now listening" pill that floats above the tab bar while the PC mic is open and the main
  status card is scrolled away (or, once there is an app-level listen service, on other pages).
  Shows the live dot, elapsed time, a tiny waveform and Stop. Tapping the body scrolls back.
    <ListenPill {mic} visible={!statusInView} onstop={stop} onopen={scrollToStatus} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { clock } from '$lib/core/format';
  import type { MicListener } from '../listen.svelte.js';
  import Waveform from './Waveform.svelte';

  interface Props {
    mic: MicListener;
    visible: boolean;
    /** talking right now (pill turns red) */
    talking?: boolean;
    /** latest caption line, shown under the state while listening */
    caption?: string | null;
    onstop: () => void;
    onopen?: () => void;
  }
  let { mic, visible, talking = false, caption = null, onstop, onopen }: Props = $props();

  let now = $state(Date.now());
  $effect(() => {
    if (!visible) return;
    now = Date.now();
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });
  const elapsed = $derived(mic.since ? Math.max(0, Math.floor((now - mic.since) / 1000)) : 0);
  const show = $derived(visible && mic.on);
</script>

<div class="pill-wrap" class:show aria-hidden={!show} inert={!show}>
  <div class="pill material" class:talking>
    <Pressable class="tb-pill-main" label="Back to listening controls" onclick={() => onopen?.()} feedback="none">
      <span class="dot" aria-hidden="true"></span>
      <span class="txt">
        <strong>{talking ? 'Talking' : 'Listening'}<span class="num">{mic.status === 'live' ? clock(elapsed) : 'Connecting…'}</span></strong>
        {#if caption}<span class="cap">{caption}</span>{/if}
      </span>
      <span class="wave" class:narrow={!!caption}><Waveform data={mic.history} slots={caption ? 10 : 18} height={24} color={talking ? 'var(--bad)' : 'var(--warn)'} floor={0.12} label="Sound level at the PC" /></span>
    </Pressable>
    <button class="stop" aria-label="Stop listening" onclick={onstop}><Icon name="stop" size={16} stroke={2.2} /></button>
  </div>
</div>

<style>
  .pill-wrap {
    position: fixed;
    left: 0;
    right: 0;
    bottom: calc(var(--tabbar-space, 0px) + var(--sp-3));
    z-index: 40;
    display: flex;
    justify-content: center;
    padding: 0 var(--sp-4);
    pointer-events: none;
    opacity: 0;
    transform: translateY(12px) scale(0.96);
    transition:
      opacity 180ms var(--ease-out),
      transform 260ms var(--spring-press, var(--ease-out));
  }
  .pill-wrap.show {
    opacity: 1;
    transform: none;
  }
  .pill {
    display: flex;
    align-items: center;
    gap: 4px;
    width: min(360px, 100%);
    padding: 6px 6px 6px 14px;
    border-radius: var(--r-pill);
    box-shadow: var(--shadow-float);
    pointer-events: auto;
  }
  .show .pill {
    pointer-events: auto;
  }
  .pill-wrap:not(.show) .pill {
    pointer-events: none;
  }
  :global(.tb-pill-main) {
    flex: 1;
    min-width: 0;
    display: flex !important;
    align-items: center;
    gap: 10px;
    min-height: 44px;
  }
  .dot {
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--warn);
    box-shadow: 0 0 0 4px var(--warn-bg);
    animation: ao-pulse 1.4s ease-in-out infinite;
  }
  .talking .dot {
    background: var(--bad);
    box-shadow: 0 0 0 4px var(--bad-bg);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.2;
  }
  .txt strong {
    display: flex;
    align-items: baseline;
    gap: 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .txt .num {
    font-size: var(--fs-caption1);
    font-weight: var(--w-regular);
    font-variant-numeric: tabular-nums;
    color: var(--label-2);
  }
  .cap {
    font-size: var(--fs-caption1);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .wave {
    flex: none;
    width: 96px;
    padding: 0 var(--sp-2);
  }
  .wave.narrow {
    width: 64px;
  }
  .stop {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label);
    cursor: pointer;
    transition: transform var(--dur-press, 100ms) var(--ease-out);
  }
  .stop:active {
    transform: scale(0.92);
  }
  @media (prefers-reduced-motion: reduce) {
    .pill-wrap {
      transition: opacity 120ms linear;
      transform: none;
    }
    .dot {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .pill-wrap {
    transition: opacity 120ms linear;
    transform: none;
  }
  :global([data-motion='reduce']) .dot {
    animation: none;
  }
</style>
