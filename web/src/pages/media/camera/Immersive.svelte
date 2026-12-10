<!--
  Fullscreen live view: black, aspect-locked, chrome hidden. Floating controls (exit, LIVE, camera,
  night, listen, hold-to-talk, snapshot) fade out after a few seconds and come back on tap; they stay
  while you're talking. Asks for real fullscreen + landscape lock where the browser allows it.
    <Immersive bind:open src={frame} {aspect} … />
-->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { portal } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';
  import { clock } from '$lib/core/format';
  import type { PushToTalk } from '../talk.svelte.js';
  import ZoomView from './ZoomView.svelte';
  import TalkTile from './TalkTile.svelte';

  interface Props {
    open: boolean;
    src: string | null;
    alt: string;
    aspect: number;
    live: boolean;
    /** veil text when not live */
    status: string;
    since: number | null;
    now: number;
    device: string;
    night: boolean;
    filter: string;
    ptt: PushToTalk;
    canTalk: boolean;
    talkBusy: string | null;
    canMic: boolean;
    micOn: boolean;
    bars: number[];
    flash: number;
    onnight: () => void;
    onlisten: () => void;
    onsnapshot: () => void;
  }
  let {
    open = $bindable(),
    src,
    alt,
    aspect,
    live,
    status,
    since,
    now,
    device,
    night,
    filter,
    ptt,
    canTalk,
    talkBusy,
    canMic,
    micOn,
    bars,
    flash,
    onnight,
    onlisten,
    onsnapshot,
  }: Props = $props();

  let root = $state<HTMLDivElement>();
  let shown = $state(true);
  let scale = $state(1);
  let zoom = $state<ReturnType<typeof ZoomView>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wentFull = false;

  function poke() {
    shown = true;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!ptt.talking) shown = false;
    }, 3500);
  }
  function toggle() {
    if (shown && !ptt.talking) {
      clearTimeout(timer);
      shown = false;
    } else poke();
  }
  $effect(() => {
    // keep the controls up while talking; restart the hide timer after
    if (ptt.talking) {
      clearTimeout(timer);
      shown = true;
    } else if (shown) poke();
  });

  function exit() {
    haptic('light');
    open = false;
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') exit();
    else poke();
  }
  function fsChange() {
    if (wentFull && !document.fullscreenElement) open = false;
  }

  onMount(() => {
    poke();
    const el = root;
    if (el?.requestFullscreen && !document.fullscreenElement) {
      el.requestFullscreen({ navigationUI: 'hide' })
        .then(() => {
          wentFull = true;
          type Lockable = ScreenOrientation & { lock?: (o: string) => Promise<void> };
          const o = screen.orientation as Lockable | undefined;
          if (aspect > 1) return o?.lock?.('landscape');
        })
        .catch(() => {
          /* fullscreen / orientation lock refused (iOS, desktop) — the overlay still fills the window */
        });
    }
    document.addEventListener('fullscreenchange', fsChange);
  });
  onDestroy(() => {
    clearTimeout(timer);
    document.removeEventListener('fullscreenchange', fsChange);
    try {
      screen.orientation?.unlock?.();
    } catch {
      /* not locked */
    }
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  });
</script>

<svelte:window onkeydown={key} />

<div class="imm" class:hide={!shown} bind:this={root} use:portal role="dialog" aria-modal="true" aria-label="Fullscreen camera">
  <div class="stage" style="--ar:{aspect}">
    <ZoomView bind:this={zoom} {src} {alt} bind:scale {filter} dim={!live} fit="contain" capture ontap={toggle} />
    {#key flash}{#if flash}<span class="flash" aria-hidden="true"></span>{/if}{/key}
    {#if !live}
      <div class="veil">
        {#if status === 'connecting'}<Spinner size={22} />{:else}<Icon name="camera-off" size={24} />{/if}
        <span>{status === 'connecting' ? 'Turning on the camera…' : status}</span>
      </div>
    {/if}
  </div>

  <div class="top" role="toolbar" tabindex="-1" aria-label="Camera controls" onpointerdown={poke}>
    <button class="glass round" onclick={exit} aria-label="Exit fullscreen"><Icon name="minimize" size={20} stroke={2.2} /></button>
    {#if live}
      <span class="pill live"><span class="dot"></span>LIVE<span class="num">{clock(since ? (now - since) / 1000 : 0)}</span></span>
    {/if}
    <span class="grow"></span>
    {#if scale > 1.05}
      <button class="pill zoomchip num" onclick={() => zoom?.reset()} aria-label="Reset zoom">{scale.toFixed(1)}×</button>
    {/if}
    <span class="pill dev">{device}</span>
  </div>

  <div class="bottom" role="toolbar" tabindex="-1" aria-label="Camera actions" onpointerdown={poke}>
    <button class="glass" class:on={night} onclick={onnight} aria-pressed={night} aria-label="Night vision">
      <Icon name="moon" size={22} />
      <span class="lbl">Night</span>
    </button>
    {#if canMic}
      <button class="glass" class:on={micOn} onclick={onlisten} disabled={!live} aria-pressed={micOn} aria-label={micOn ? 'Stop listening' : 'Listen in'}>
        {#if micOn}
          <span class="bars" aria-hidden="true">{#each bars as b, i (i)}<i style="transform: scaleY({0.18 + b * 0.82})"></i>{/each}</span>
        {:else}
          <Icon name="headphones" size={22} />
        {/if}
        <span class="lbl">{micOn ? 'Listening' : 'Listen'}</span>
      </button>
    {/if}
    {#if canTalk}
      <TalkTile {ptt} variant="round" disabled={!live} busy={talkBusy} onactivity={poke} />
    {/if}
    <button class="glass" onclick={onsnapshot} disabled={!live} aria-label="Take snapshot">
      <Icon name="camera" size={22} />
      <span class="lbl">Snapshot</span>
    </button>
  </div>
</div>

<style>
  .imm {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: #000;
    display: grid;
    place-items: center;
    overflow: hidden;
    color: #fff;
    animation: ao-fade-in 220ms var(--ease-out) both;
    touch-action: none;
  }
  .stage {
    position: relative;
    width: min(100vw, calc(100dvh * var(--ar)));
    aspect-ratio: var(--ar);
    overflow: hidden;
  }
  .flash {
    position: absolute;
    inset: 0;
    background: #fff;
    pointer-events: none;
    animation: flash 420ms var(--ease-out) forwards;
  }
  @keyframes flash {
    from {
      opacity: 0.75;
    }
    to {
      opacity: 0;
    }
  }
  .veil {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    pointer-events: none;
  }

  .top,
  .bottom {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding-left: max(var(--sp-4), env(safe-area-inset-left));
    padding-right: max(var(--sp-4), env(safe-area-inset-right));
    transition:
      opacity 260ms var(--ease-out),
      transform 260ms var(--ease-out);
  }
  .top {
    top: 0;
    padding-top: max(var(--sp-3), env(safe-area-inset-top));
    padding-bottom: var(--sp-6);
    background: linear-gradient(rgb(0 0 0 / 0.5), transparent);
  }
  .bottom {
    bottom: 0;
    justify-content: center;
    gap: var(--sp-5);
    padding-bottom: max(var(--sp-5), env(safe-area-inset-bottom));
    padding-top: var(--sp-8);
    background: linear-gradient(transparent, rgb(0 0 0 / 0.55));
  }
  .imm.hide .top {
    opacity: 0;
    transform: translateY(-12px);
    pointer-events: none;
  }
  .imm.hide .bottom {
    opacity: 0;
    transform: translateY(12px);
    pointer-events: none;
  }
  .grow {
    flex: 1;
  }

  .glass {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    width: 64px;
    min-height: 64px;
    border: 0;
    border-radius: var(--r-control);
    background: rgb(255 255 255 / 0.14);
    -webkit-backdrop-filter: blur(16px);
    backdrop-filter: blur(16px);
    color: #fff;
    font: inherit;
    cursor: pointer;
    transition: transform 160ms var(--ease-out);
  }
  .glass:active:not(:disabled) {
    transform: scale(0.94);
  }
  .glass:disabled {
    opacity: 0.4;
  }
  .glass.on {
    background: #fff;
    color: #000;
  }
  .glass.round {
    width: 44px;
    min-height: 44px;
    height: 44px;
    border-radius: 50%;
  }
  .lbl {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.45);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: #fff;
    font: inherit;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .pill.dev {
    max-width: 50%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .zoomchip {
    cursor: pointer;
  }
  .pill.live {
    background: var(--bad);
    letter-spacing: 0.04em;
  }
  .pill.live .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #fff;
    animation: ao-pulse 1.6s ease-in-out infinite;
  }
  .pill.live .num {
    font-weight: var(--w-regular);
  }

  .bars {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 22px;
  }
  .bars i {
    width: 3px;
    height: 18px;
    border-radius: 2px;
    background: currentColor;
    transition: transform 120ms linear;
  }

  @media (prefers-reduced-motion: reduce) {
    .imm,
    .flash,
    .pill.live .dot {
      animation: none;
    }
    .top,
    .bottom {
      transition: opacity 120ms linear;
      transform: none !important;
    }
  }
</style>
