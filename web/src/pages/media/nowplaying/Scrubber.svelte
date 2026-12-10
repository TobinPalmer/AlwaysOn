<!--
  Apple Music–style line scrubber (page-local; lib/ui Slider's line track can't grow or report drag
  state). Idle it's a 4px hairline; on touch the track springs to 10px and the parent can enlarge its
  labels via `bind:active`. Drags are relative (touch anywhere, slide — no accidental jumps); a mouse
  click without movement seeks to the click point. Pulling past either end rubber-bands the track.
  'select' haptic when the drag starts and ends. Keyboard: arrows / PageUp/Down / Home / End.
  `knob` (default on, for volume-style use: the mixer rows) draws an iOS slider thumb — a 22px white
  disc with a soft shadow that grows a little under the finger — on a steady 4px accent track, so it
  reads as draggable at rest. The Now Playing progress + master volume pass knob={false} to keep the
  Apple Music hairline.

    <Scrubber label="Playback position" value={frac} bind:active oninput={(v) => (scrub = v)} onchange={seek} />
-->
<script lang="ts">
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';

  interface Props {
    value: number;
    label: string;
    /** spoken value, e.g. "1:14 of 4:03" */
    valuetext?: string;
    disabled?: boolean;
    /** muted: drawn as an empty track but still usable (dragging restores / sets the level) */
    dim?: boolean;
    /** keyboard step */
    step?: number;
    /** iOS slider thumb (volume-style); off = Apple Music hairline that thickens on touch */
    knob?: boolean;
    /** true while the finger / mouse is down */
    active?: boolean;
    oninput?: (v: number) => void;
    onchange?: (v: number) => void;
    class?: string;
  }
  let { value, label, valuetext, disabled = false, dim = false, knob = true, step = 0.02, active = $bindable(false), oninput, onchange, class: cls = '' }: Props = $props();

  let el = $state<HTMLDivElement>();
  let drag = $state<number | null>(null);
  /** rubber-band stretch in px (negative = past the start) */
  let over = $state(0);
  let width = 1;
  let x0 = 0;
  let v0 = 0;
  let moved = false;
  let pid: number | null = null;
  let mouse = false;

  const shown = $derived(drag ?? Math.min(1, Math.max(0, value || 0)));
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

  function down(e: PointerEvent) {
    if (disabled || !el || pid !== null || e.button > 0) return;
    pid = e.pointerId;
    el.setPointerCapture(e.pointerId);
    width = el.getBoundingClientRect().width || 1;
    x0 = e.clientX;
    v0 = shown;
    moved = false;
    mouse = e.pointerType === 'mouse';
    active = true;
    haptic('select');
  }
  function move(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    const dx = e.clientX - x0;
    if (!moved && Math.abs(dx) < 3) return;
    moved = true;
    const raw = v0 + dx / width;
    const v = clamp01(raw);
    const past = (raw - v) * width;
    over = past ? Math.sign(past) * rubber(Math.abs(past), width, 0.35) : 0;
    if (v !== drag) {
      if ((v === 0 || v === 1) && drag !== null && drag !== v) haptic('tick');
      drag = v;
      oninput?.(v);
    }
  }
  function up(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    pid = null;
    let v = drag;
    if (!moved && mouse && el && e.type === 'pointerup') {
      const r = el.getBoundingClientRect();
      v = clamp01((e.clientX - r.left) / r.width);
      oninput?.(v);
    }
    active = false;
    over = 0;
    drag = null;
    if (e.type === 'pointerup' && v !== null) {
      haptic('select');
      onchange?.(v);
    } else if (e.type === 'pointerup') haptic('select');
  }
  function key(e: KeyboardEvent) {
    if (disabled) return;
    const big = step * 5;
    const map: Record<string, number> = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: big, PageDown: -big };
    let v: number | null = null;
    if (e.key in map) v = clamp01(shown + map[e.key]);
    else if (e.key === 'Home') v = 0;
    else if (e.key === 'End') v = 1;
    if (v === null) return;
    e.preventDefault();
    oninput?.(v);
    onchange?.(v);
  }

  const stretch = $derived(over ? 1 + Math.abs(over) / (el?.clientWidth || 300) : 1);
</script>

<div
  bind:this={el}
  class="scrubber {cls}"
  class:active
  class:dim
  class:disabled
  class:knob
  role="slider"
  tabindex={disabled ? -1 : 0}
  aria-label={label}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={Math.round(shown * 100)}
  aria-valuetext={valuetext}
  aria-disabled={disabled || undefined}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  onlostpointercapture={up}
  onkeydown={key}
>
  <div class="stretch" style="transform:scaleX({stretch});transform-origin:{over < 0 ? 'right' : 'left'} center">
    <div class="track">
      {#if knob}
        <!-- the fill ends under the thumb's centre, which travels between r and width − r -->
        <div class="fill" style="transform:translateX(calc({shown - 1} * (100% - var(--kn)) - var(--kn) / 2))"></div>
      {:else}
        <div class="fill" style="transform:translateX({(shown - 1) * 100}%)"></div>
      {/if}
    </div>
  </div>
  {#if knob}
    <div class="krail" aria-hidden="true">
      <div class="kslide" style="transform:translateX(calc({shown * 100}% + {over}px))"><span class="thumb"></span></div>
    </div>
  {/if}
</div>

<style>
  .scrubber {
    position: relative;
    height: 28px;
    display: flex;
    align-items: center;
    touch-action: none;
    cursor: pointer;
    outline: none;
    -webkit-tap-highlight-color: transparent;
    /* overridable from the parent for tinted surfaces */
    --sc-track: color-mix(in srgb, var(--label) 16%, transparent);
    --sc-fill: color-mix(in srgb, var(--label) 62%, transparent);
    --sc-fill-active: var(--label);
  }
  .scrubber.disabled {
    cursor: default;
    opacity: 0.45;
  }
  .scrubber:focus-visible .track {
    box-shadow: 0 0 0 3px var(--focus);
  }
  .stretch {
    width: 100%;
    transition: transform 420ms var(--spring-bouncy);
  }
  .active .stretch {
    transition: none;
  }
  .track {
    position: relative;
    height: 10px;
    border-radius: 5px;
    overflow: hidden;
    background: var(--sc-track);
    transform: scaleY(0.4);
    transition: transform var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  .active .track {
    transform: scaleY(1);
  }
  .fill {
    position: absolute;
    inset: 0;
    background: var(--sc-fill);
    border-radius: inherit;
    transition: background-color var(--dur-fast) var(--ease-out);
  }
  .active .fill {
    background: var(--sc-fill-active);
  }
  /* muted: an empty, untinted track (plain fill-3); the level is remembered and comes back on drag */
  .dim .track {
    background: var(--fill-3);
  }
  .dim .fill {
    opacity: 0;
  }
  .dim.active .fill {
    background: var(--sc-fill-active);
    opacity: 1;
  }

  /* ---- knob (iOS slider): steady 4px track, accent fill, white thumb */
  .knob {
    --kn: 22px;
    height: 32px;
    --sc-track: color-mix(in srgb, var(--label) 14%, transparent);
    --sc-fill: var(--accent);
    --sc-fill-active: var(--accent);
  }
  .knob .track,
  .knob.active .track {
    height: 4px;
    border-radius: 2px;
    transform: none;
  }
  .knob.dim.active .fill {
    background: var(--sc-fill);
  }
  .krail {
    position: absolute;
    inset: 0 var(--kn) 0 0;
    pointer-events: none;
  }
  .kslide {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
  }
  .thumb {
    width: var(--kn);
    height: var(--kn);
    border-radius: 50%;
    background: #fff;
    box-shadow:
      0 0 0 0.5px rgb(0 0 0 / 0.06),
      0 2px 6px rgb(0 0 0 / 0.18),
      0 0.5px 1.5px rgb(0 0 0 / 0.12);
    transition: transform var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  .active .thumb {
    transform: scale(1.18);
  }
  .knob:focus-visible .track {
    box-shadow: none;
  }
  .knob:focus-visible .thumb {
    box-shadow:
      0 0 0 3px var(--focus),
      0 2px 6px rgb(0 0 0 / 0.18);
  }
  .knob.disabled .thumb {
    box-shadow: 0 0 0 0.5px rgb(0 0 0 / 0.1);
  }

  :global([data-motion='reduce']) .thumb,
  :global([data-motion='reduce']) .track,
  :global([data-motion='reduce']) .stretch {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .thumb,
    .track,
    .stretch {
      transition: none;
    }
  }
</style>
