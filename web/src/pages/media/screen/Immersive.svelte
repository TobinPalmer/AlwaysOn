<!--
  Full-screen ("immersive") PC viewer: a fixed full-viewport layer (portalled to <body>, above the
  tab bar, below sheets) with the picture locked to the screen's aspect ratio. Tries real fullscreen +
  landscape orientation lock; where that isn't available (iPhone Safari) and the phone is upright it can
  turn the picture sideways with CSS. A floating toolbar (keys, keyboard, mode, zoom, rotate, exit)
  hides itself after a few seconds; tap the picture (view mode) or the handle to bring it back.
  Two-finger double-tap or Esc leaves.
-->
<script lang="ts">
  import { portal } from '$lib/core/motion';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';
  import type { InputMsg } from '$lib/types/desktop';
  import Viewer from './Viewer.svelte';
  import KeyStrip from './KeyStrip.svelte';
  import type { WinRect } from './types';

  interface Props {
    open?: boolean;
    src: string | null;
    aspect: number;
    control?: boolean;
    canControl?: boolean;
    /** turn the picture sideways when the phone is upright */
    rotate?: boolean;
    windows?: WinRect[];
    /** start zoomed to the active window */
    fitWindow?: boolean;
    live?: boolean;
    paused?: boolean;
    connecting?: boolean;
    fps?: number;
    send: (m: InputMsg) => void;
    onkey: (key: string, mods: string[]) => void;
    onkeyboard?: () => void;
    onresume?: () => void;
    /** PC sound toggle (shown when set) */
    sound?: boolean;
    onsound?: () => void;
  }

  let {
    open = $bindable(false),
    src,
    aspect,
    control = $bindable(false),
    canControl = true,
    rotate = $bindable(true),
    windows = [],
    fitWindow = false,
    live = false,
    paused = false,
    connecting = false,
    fps = 0,
    send,
    onkey,
    onkeyboard,
    onresume,
    sound = false,
    onsound,
  }: Props = $props();

  let vw = $state(typeof window === 'undefined' ? 393 : window.innerWidth);
  let vh = $state(typeof window === 'undefined' ? 852 : window.innerHeight);
  let locked = $state(false);
  let viewer = $state<ReturnType<typeof Viewer>>();
  let zoom = $state(1);
  let keys = $state(false);
  let bar = $state(true);
  let hideT: ReturnType<typeof setTimeout> | undefined;

  const portrait = $derived(vh > vw);
  const rot = $derived(rotate && portrait && !locked);
  const sw = $derived(rot ? vh : vw);
  const sh = $derived(rot ? vw : vh);
  const pw = $derived(Math.min(sw, sh * aspect));
  const ph = $derived(pw / aspect);

  function poke(ms = 3000) {
    bar = true;
    hint = false;
    clearTimeout(hideT);
    hideT = setTimeout(hideBar, ms);
  }
  // first time in full screen: controls stay a little longer, then a one-time "Tap to show controls"
  const HINT_KEY = 'ao.screen.immHint';
  let hint = $state(false);
  let hintT: ReturnType<typeof setTimeout> | undefined;
  function hintSeen() {
    try {
      return localStorage.getItem(HINT_KEY) === '1';
    } catch {
      return true;
    }
  }
  function hideBar() {
    if (keys) return;
    bar = false;
    if (hintSeen()) return;
    try {
      localStorage.setItem(HINT_KEY, '1');
    } catch {
      /* private mode */
    }
    hint = true;
    clearTimeout(hintT);
    hintT = setTimeout(() => (hint = false), 3500);
  }

  // enter / leave: real fullscreen + orientation lock where the browser allows it
  let wentFull = false;
  $effect(() => {
    if (!open) return;
    const resize = () => {
      vw = window.innerWidth;
      vh = window.innerHeight;
    };
    resize();
    poke(hintSeen() ? 3000 : 6000);
    window.addEventListener('resize', resize);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', key);
    const fs = () => {
      if (document.fullscreenElement) wentFull = true;
      else if (wentFull) {
        wentFull = false;
        locked = false;
        open = false;
      }
    };
    document.addEventListener('fullscreenchange', fs);
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) {
      el.requestFullscreen({ navigationUI: 'hide' })
        .then(() => {
          const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
          return o?.lock?.('landscape').then(() => (locked = true));
        })
        .catch(() => {});
    }
    // fit the active window on entry if that's the preferred zoom
    const t = setTimeout(() => fitWindow && viewer?.fitActive(false), 60);
    return () => {
      clearTimeout(t);
      clearTimeout(hideT);
      clearTimeout(hintT);
      hint = false;
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', key);
      document.removeEventListener('fullscreenchange', fs);
      locked = false;
      keys = false;
      const o = screen.orientation as ScreenOrientation & { unlock?: () => void };
      try {
        o?.unlock?.();
      } catch {
        /* not locked */
      }
      if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
      wentFull = false;
    };
  });

  // re-fit after the stage changes size (rotation / resize) so pan limits stay valid
  $effect(() => {
    void pw;
    void ph;
    viewer?.reset(false);
  });

  function close() {
    haptic('light');
    open = false;
  }

  interface Tool {
    id: string;
    label: string;
    icon: IconName;
    on?: boolean;
    run: () => void;
  }
  const tools = $derived<Tool[]>(
    [
      canControl && {
        id: 'keys',
        label: 'Keys',
        icon: 'command' as IconName,
        on: keys,
        run: () => {
          keys = !keys;
          haptic('select');
        },
      },
      canControl && { id: 'kb', label: 'Type', icon: 'keyboard' as IconName, run: () => onkeyboard?.() },
      canControl && {
        id: 'mode',
        label: control ? 'Control' : 'View',
        icon: (control ? 'cursor' : 'eye') as IconName,
        on: control,
        run: () => {
          control = !control;
          haptic(control ? 'medium' : 'light');
        },
      },
      !!onsound && {
        id: 'snd',
        label: 'Sound',
        icon: (sound ? 'speaker-wave' : 'volume-mute') as IconName,
        on: sound,
        run: () => onsound?.(),
      },
      {
        id: 'zoom',
        label: zoom > 1.01 ? `${zoom.toFixed(1)}×` : 'Window',
        icon: 'maximize' as IconName,
        on: zoom > 1.01,
        run: () => {
          haptic('select');
          if (zoom > 1.01) viewer?.reset();
          else viewer?.fitActive();
        },
      },
      (portrait || rot) && {
        id: 'rot',
        label: 'Rotate',
        icon: 'phone' as IconName,
        on: rot,
        run: () => {
          rotate = !rotate;
          haptic('select');
        },
      },
    ].filter(Boolean) as Tool[],
  );
</script>

{#if open}
  <div class="imm" use:portal role="dialog" aria-modal="true" aria-label="Full-screen PC view">
    <div class="stage" class:rot style="width:{sw}px;height:{sh}px">
      <div class="pic" style="width:{pw}px;height:{ph}px">
        <Viewer
          bind:this={viewer}
          bind:zoom
          {src}
          {control}
          rotated={rot}
          {windows}
          {send}
          pill={false}
          onfullscreen={close}
          ontap={() => (bar ? ((bar = false), clearTimeout(hideT)) : poke())}
        >
          {#if paused || !src}
            <div class="veil">
              {#if paused}
                <span class="veil-ic"><Icon name="pause" size={22} /></span>
                <span class="veil-t">Paused</span>
                <button class="veil-b" onclick={() => onresume?.()} onpointerdown={(e) => e.stopPropagation()}><Icon name="play" size={15} />Resume</button>
              {:else}
                <Spinner size={22} /><span class="veil-t">Connecting…</span>
              {/if}
            </div>
          {/if}
        </Viewer>
      </div>

      <div class="top" class:hide={!bar}>
        {#if live && !paused}
          <span class="pill"><span class="dot"></span>LIVE{#if fps > 0}<span class="sep"></span><span class="num">{fps} fps</span>{/if}</span>
        {:else if paused}
          <span class="pill paused"><Icon name="pause" size={11} stroke={2.6} />Paused</span>
        {:else if connecting}
          <span class="pill"><Spinner size={11} />Connecting</span>
        {/if}
        {#if control}<span class="pill ctl"><Icon name="cursor" size={12} stroke={2.4} />Control</span>{/if}
      </div>

      {#if keys}
        <div class="keys" class:hide={!bar}>
          <KeyStrip dark {onkey} />
        </div>
      {/if}

      <div class="bar" class:hide={!bar} role="toolbar" tabindex="-1" aria-label="Viewer controls" onpointerdown={() => poke()}>
        {#each tools as t (t.id)}
          <button class="tool" class:on={t.on} aria-pressed={t.on ?? undefined} aria-label={t.label} onclick={() => (t.run(), poke())}>
            <Icon name={t.icon} size={19} stroke={2.1} />
            <span class="tl num">{t.label}</span>
          </button>
        {/each}
        <span class="div" aria-hidden="true"></span>
        <button class="tool exit" aria-label="Exit full screen" onclick={close}>
          <Icon name="minimize" size={19} stroke={2.1} />
          <span class="tl">Exit</span>
        </button>
      </div>

      {#if !bar}
        <button class="handle" aria-label="Show controls" onclick={() => poke()}><span></span></button>
      {/if}
      {#if hint && !bar}
        <div class="hint" role="status"><Icon name="hand" size={16} stroke={2.1} />Tap to show controls</div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .imm {
    position: fixed;
    inset: 0;
    z-index: 50; /* above the tab bar (30), below sheets (60) so the keyboard sheet still opens on top */
    background: #000;
    overflow: hidden;
    touch-action: none;
    animation: imm-in 220ms var(--ease-out) both;
  }
  @keyframes imm-in {
    from {
      opacity: 0;
    }
  }
  .stage {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    display: grid;
    place-items: center;
  }
  .stage.rot {
    transform: translate(-50%, -50%) rotate(90deg);
  }
  .pic {
    position: relative;
  }

  .top {
    position: absolute;
    top: max(10px, env(safe-area-inset-top));
    left: 12px;
    display: flex;
    gap: 6px;
    pointer-events: none;
    transition: opacity 260ms var(--ease-out), transform 260ms var(--ease-out);
  }
  .stage.rot .top {
    top: 10px;
    left: max(12px, env(safe-area-inset-top));
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 9px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.55);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    letter-spacing: 0.02em;
  }
  .pill .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--bad);
    animation: ao-pulse 1.6s ease-in-out infinite;
  }
  .pill .sep {
    width: 1px;
    height: 10px;
    background: rgb(255 255 255 / 0.3);
  }
  .pill.paused {
    background: var(--warn);
    color: #1a1200;
  }
  .pill.ctl {
    background: var(--accent);
    color: var(--on-accent);
  }

  .bar {
    position: absolute;
    left: 50%;
    bottom: max(12px, env(safe-area-inset-bottom));
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px;
    border-radius: 22px;
    background: rgb(28 28 30 / 0.78);
    -webkit-backdrop-filter: blur(20px) saturate(1.6);
    backdrop-filter: blur(20px) saturate(1.6);
    box-shadow: 0 8px 30px rgb(0 0 0 / 0.45), inset 0 0 0 0.5px rgb(255 255 255 / 0.12);
    transition: opacity 260ms var(--ease-out), transform 260ms var(--ease-out);
  }
  .stage.rot .bar {
    bottom: 12px;
  }
  .hide {
    opacity: 0;
    pointer-events: none;
  }
  .bar.hide {
    transform: translateX(-50%) translateY(16px);
  }
  .top.hide {
    transform: translateY(-8px);
  }
  .tool {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-width: 52px;
    height: 50px;
    padding: 0 6px;
    border: 0;
    border-radius: 18px;
    background: none;
    color: rgb(255 255 255 / 0.92);
    font: inherit;
    cursor: pointer;
    transition: transform var(--dur-spring-press) var(--spring-press), background var(--dur-fast) var(--ease-out);
  }
  .tool:active {
    transform: scale(0.92);
  }
  .tool.on {
    background: rgb(255 255 255 / 0.16);
    color: #fff;
  }
  .tool.on :global(svg) {
    color: var(--accent);
  }
  .tool:focus-visible {
    outline: 2px solid #fff;
    outline-offset: -2px;
  }
  .tl {
    font-size: 10.5px;
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
    white-space: nowrap;
  }
  .div {
    width: 1px;
    height: 28px;
    margin: 0 2px;
    background: rgb(255 255 255 / 0.16);
  }
  .exit {
    color: #ff9f95;
  }

  .keys {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: calc(max(12px, env(safe-area-inset-bottom)) + 66px);
    padding: 6px;
    border-radius: 18px;
    background: rgb(28 28 30 / 0.78);
    -webkit-backdrop-filter: blur(20px);
    backdrop-filter: blur(20px);
    max-width: 640px;
    margin: 0 auto;
    transition: opacity 260ms var(--ease-out);
  }
  .stage.rot .keys {
    bottom: 78px;
  }

  .handle {
    position: absolute;
    left: 50%;
    bottom: max(4px, env(safe-area-inset-bottom));
    transform: translateX(-50%);
    width: 88px;
    height: 44px;
    border: 0;
    background: none;
    display: grid;
    place-items: center;
    cursor: pointer;
  }
  .stage.rot .handle {
    bottom: 4px;
  }
  .handle span {
    width: 44px;
    height: 5px;
    border-radius: 3px;
    background: rgb(255 255 255 / 0.4);
  }

  .hint {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 40px;
    padding: 0 16px;
    border-radius: var(--r-pill);
    background: rgb(20 20 22 / 0.72);
    -webkit-backdrop-filter: blur(16px);
    backdrop-filter: blur(16px);
    color: #fff;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    pointer-events: none;
    animation: imm-hint 3500ms var(--ease-out) both;
  }
  @keyframes imm-hint {
    0% {
      opacity: 0;
    }
    10%,
    80% {
      opacity: 1;
    }
    100% {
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
    gap: 8px;
    background: rgb(0 0 0 / 0.55);
    color: #fff;
  }
  .veil-ic {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.16);
  }
  .veil-t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .veil-b {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 44px;
    padding: 0 18px;
    border: 0;
    border-radius: var(--r-pill);
    background: #fff;
    color: #000;
    font: inherit;
    font-weight: var(--w-semibold);
    cursor: pointer;
  }

  @media (prefers-reduced-motion: reduce) {
    .imm,
    .bar,
    .top,
    .keys,
    .tool,
    .hint,
    .pill .dot {
      animation: none;
      transition: none;
    }
  }
</style>
