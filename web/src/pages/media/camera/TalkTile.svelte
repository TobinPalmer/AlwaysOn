<!--
  Hold-to-talk control for the camera live view (Ring-style two-way talk). Press and hold to speak
  through the PC speakers; release to stop. A ring pulses with your voice level while talking.
  Uses the shared PushToTalk (heavy haptic on start, light on release, ducks Listen to avoid echo).
    <TalkTile {ptt} disabled={!live} busy={others[0]} />                     (tile in the control row)
    <TalkTile {ptt} variant="round" />                                        (immersive floating control)
    <TalkTile {ptt} variant="overlay" />                                      (glass disc over the live tile)
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import type { PushToTalk } from '../talk.svelte.js';

  interface Props {
    ptt: PushToTalk;
    disabled?: boolean;
    /** someone else is already talking (name) */
    busy?: string | null;
    variant?: 'tile' | 'round' | 'overlay';
    /** called on press so a parent can keep its controls visible */
    onactivity?: () => void;
  }
  let { ptt, disabled = false, busy = null, variant = 'tile', onactivity }: Props = $props();

  const off = $derived(disabled || !!busy || !ptt.supported);
  const label = $derived(
    !ptt.supported
      ? 'Needs HTTPS'
      : busy
        ? 'In use'
        : ptt.talking
          ? ptt.starting
            ? 'Starting…'
            : variant === 'overlay'
              ? 'Release to stop'
              : 'Talking'
          : variant === 'tile'
            ? 'Talk'
            : 'Hold to talk',
  );
  /** voice-level ring, same curve as the walkie-talkie button */
  const ringScale = $derived(variant === 'overlay' ? 1 + Math.min(1, ptt.level * 1.4) * 0.28 : 1 + ptt.level * 0.6);

  function start(e: PointerEvent) {
    if (off || (e.pointerType === 'mouse' && e.button !== 0)) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    onactivity?.();
    void ptt.start();
  }
  function stop() {
    ptt.stop();
    onactivity?.();
  }
</script>

<button
  class="talk {variant}"
  class:active={ptt.talking}
  disabled={off}
  aria-pressed={ptt.talking}
  aria-label={busy ? `${busy} is talking` : 'Hold to talk through your PC speakers'}
  onpointerdown={start}
  onpointerup={stop}
  onpointercancel={stop}
  onlostpointercapture={() => ptt.talking && stop()}
  onkeydown={(e) => !off && ptt.key(e, true)}
  onkeyup={(e) => ptt.key(e, false)}
  oncontextmenu={(e) => e.preventDefault()}
>
  <span class="ic">
    <span class="ring" style="transform: scale({ringScale})" aria-hidden="true"></span>
    <Icon name={ptt.supported ? 'mic' : 'mic-off'} size={variant === 'round' ? 28 : variant === 'overlay' ? 24 : 22} />
  </span>
  <span class="l">{label}</span>
</button>

<style>
  .talk {
    -webkit-tap-highlight-color: transparent;
    -webkit-user-select: none;
    user-select: none;
    -webkit-touch-callout: none;
    touch-action: none;
    border: 0;
    font: inherit;
    cursor: pointer;
    transition: transform 140ms var(--ease-out);
  }
  .talk:active:not(:disabled) {
    transform: scale(0.96);
  }
  .talk:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .ic {
    position: relative;
    display: grid;
    place-items: center;
  }
  .ring {
    position: absolute;
    border-radius: 50%;
    opacity: 0;
    pointer-events: none;
    transition:
      transform 90ms linear,
      opacity 160ms var(--ease-out);
  }
  .l {
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }

  /* tile: matches the page's control tiles */
  .tile {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 76px;
    border-radius: var(--r-control);
    background: var(--surface);
    color: var(--label);
    box-shadow: var(--shadow-card);
  }
  .tile .ic {
    height: 24px;
    width: 24px;
  }
  .tile .ring {
    inset: -9px;
    background: color-mix(in oklab, var(--on-accent) 26%, transparent);
  }
  .tile .l {
    font-size: var(--fs-caption1);
  }
  .tile.active {
    background: var(--accent);
    color: var(--on-accent);
  }
  .tile.active .ring {
    opacity: 1;
  }
  .tile:disabled {
    color: var(--label-4);
    cursor: default;
  }

  /* round: immersive floating control */
  .round {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    background: none;
    color: #fff;
  }
  .round .ic {
    width: 72px;
    height: 72px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.2);
    -webkit-backdrop-filter: blur(20px);
    backdrop-filter: blur(20px);
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.18);
  }
  .round .ring {
    inset: -6px;
    border: 3px solid var(--accent);
  }
  .round .l {
    font-size: var(--fs-caption1);
    text-shadow: 0 1px 3px rgb(0 0 0 / 0.6);
  }
  .round.active .ic {
    background: var(--accent);
    color: var(--on-accent);
  }
  .round.active .ring {
    opacity: 1;
  }
  .round:disabled {
    opacity: 0.45;
    cursor: default;
  }

  /* overlay: glass disc sitting on the live tile; the caption only appears while talking */
  .overlay {
    position: relative;
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    padding: 0;
    background: none;
    color: #fff;
  }
  .overlay .ic {
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: rgb(0 0 0 / 0.38);
    -webkit-backdrop-filter: blur(20px) saturate(1.4);
    backdrop-filter: blur(20px) saturate(1.4);
    box-shadow:
      inset 0 0 0 1px rgb(255 255 255 / 0.22),
      0 4px 14px rgb(0 0 0 / 0.25);
    transition: background-color 160ms var(--ease-out);
  }
  .overlay .ring {
    inset: -5px;
    border: 3px solid color-mix(in oklab, var(--accent) 80%, #fff);
  }
  .overlay .l {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 50%;
    translate: -50% 0;
    padding: 4px 10px;
    border-radius: 999px;
    background: rgb(0 0 0 / 0.55);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    font-size: var(--fs-caption1);
    opacity: 0;
    transition: opacity 160ms var(--ease-out);
    pointer-events: none;
  }
  .overlay.active .ic {
    background: var(--accent);
    color: var(--on-accent);
  }
  .overlay.active .ring,
  .overlay.active .l {
    opacity: 1;
  }
  .overlay:disabled {
    opacity: 0.5;
    cursor: default;
  }
  @media (prefers-reduced-motion: reduce) {
    .ring {
      transition: opacity 160ms;
    }
  }
</style>
