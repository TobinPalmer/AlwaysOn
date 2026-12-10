<!--
  Inline clip playback for a camera event: recorded frames across the clip, cross-faded so motion reads
  smoothly, with play / pause, a scrubber, elapsed / total time and a playback speed for long clips.
  Shows the keyframe until frames arrive; if the PC has no recording for the clip it says so and
  keeps the keyframe (still shareable).
    <ClipPlayer {footage} {event} poster={src} active={open} />
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { haptic } from '$lib/core/haptics';
  import { clock } from '$lib/core/format';
  import type { Footage } from './footage.svelte.js';
  import type { CameraEvent } from './types';

  interface Props {
    footage: Footage;
    event: CameraEvent;
    poster: string | null;
    /** sheet is open (pauses when it closes) */
    active: boolean;
  }
  let { footage, event, poster, active }: Props = $props();

  const SPEEDS = [1, 2, 4, 8, 16];
  const dur = $derived(Math.max(1, event.duration_s));
  const N = $derived(Math.max(10, Math.min(36, Math.round(dur * 1.5))));
  let frames = $state<(string | null)[]>([]);
  let loaded = $state(0);
  let unavailable = $state(false);
  let t = $state(0);
  let playing = $state(false);
  let speed = $state(1);
  let buffering = $state(false);
  /** the transport only appears once the clip has been played (Photos / Ring pattern), so the
   *  poster shows just one play affordance */
  let started = $state(false);

  const fmt = (s: number) => (dur < 600 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : clock(s));

  // load frames for this event (first frame first, then a few at a time)
  $effect(() => {
    const e = event;
    const n = N;
    let dead = false;
    untrack(() => {
      frames = Array(n).fill(null);
      loaded = 0;
      unavailable = false;
      t = 0;
      playing = false;
      started = false; SPEEDS.find((s) => dur / s <= 45) ?? 16;
    });
    const at = (i: number) => e.ts + (i / (n - 1)) * e.duration_s * 1000;
    void (async () => {
      const first = await footage.frame(e.device, at(0), 640, 250);
      if (dead) return;
      if (!first) {
        unavailable = true;
        return;
      }
      frames[0] = first;
      loaded = 1;
      let next = 1;
      const worker = async () => {
        while (!dead && next < n) {
          const i = next++;
          const u = await footage.frame(e.device, at(i), 640, 250);
          if (dead) return;
          frames[i] = u;
          loaded++;
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    })();
    return () => (dead = true);
  });

  $effect(() => {
    if (!active) playing = false;
  });

  // playback clock
  $effect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = requestAnimationFrame(function step(now) {
      const dt = (now - last) / 1000;
      last = now;
      const f = ((t + dt * speed) / dur) * (N - 1);
      const need = Math.min(N - 1, Math.ceil(f));
      if (!frames[need]) buffering = true;
      else {
        buffering = false;
        t = Math.min(dur, t + dt * speed);
      }
      if (t >= dur) {
        playing = false;
        return;
      }
      raf = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(raf);
  });

  const pos = $derived((t / dur) * (N - 1));
  const i0 = $derived(Math.floor(pos));
  const frac = $derived(pos - i0);
  const a = $derived(frames[i0] ?? lastLoaded(i0) ?? poster);
  const b = $derived(frames[Math.min(N - 1, i0 + 1)] ?? null);
  function lastLoaded(i: number) {
    for (let k = i; k >= 0; k--) if (frames[k]) return frames[k];
    return null;
  }

  function toggle() {
    if (unavailable) return;
    haptic('select');
    if (!playing && t >= dur - 0.05) t = 0;
    playing = !playing;
    started = true;
  }
  function cycleSpeed() {
    haptic('select');
    speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
  }
  let wasPlaying = false;
  function scrubStart() {
    wasPlaying = playing;
    playing = false;
  }
  function scrubEnd() {
    if (wasPlaying && t < dur) playing = true;
  }
  let lastTick = -1;
  function scrub(e: Event) {
    t = Number((e.currentTarget as HTMLInputElement).value);
    const k = Math.round((t / dur) * 10);
    if (k !== lastTick) {
      lastTick = k;
      haptic('tick');
    }
  }
</script>

<div class="clip" class:playing>
  <button class="stage" onclick={toggle} aria-label={playing ? 'Pause clip' : 'Play clip'} disabled={unavailable}>
    {#if a}
      <img class="fa" src={a} alt="Clip: {event.summary}" draggable="false" />
      {#if b && b !== a && frac > 0.02}<img class="fb" src={b} alt="" draggable="false" style="opacity:{frac}" />{/if}
    {:else}
      <Skeleton class="fill" w="100%" h="100%" r="0" delay={0} />
    {/if}
    {#if !started && !unavailable}
      <span class="big" aria-hidden="true"><Icon name="play" size={26} /></span>
      <span class="dur num" aria-hidden="true">{fmt(dur)}</span>
    {/if}
    {#if buffering && playing}
      <span class="buf" aria-hidden="true"></span>
    {/if}
  </button>

  {#if unavailable}
    <div class="bar note"><Icon name="video" size={13} stroke={2.4} /><span>Keyframe only · this clip wasn't recorded on your PC</span><span class="num tot">{fmt(dur)}</span></div>
  {:else if started}
    <div class="bar over">
      <button class="pp" onclick={toggle} aria-label={playing ? 'Pause' : 'Play'}><Icon name={playing ? 'pause' : 'play'} size={16} stroke={2.4} /></button>
      <span class="num tm">{fmt(t)}</span>
      <span class="track" style="--p:{(t / dur) * 100}%;--l:{(loaded / N) * 100}%">
        <input
          type="range"
          min="0"
          max={dur}
          step="0.1"
          value={t}
          aria-label="Scrub clip"
          aria-valuetext="{fmt(t)} of {fmt(dur)}"
          oninput={scrub}
          onpointerdown={scrubStart}
          onpointerup={scrubEnd}
          onkeydown={scrubStart}
          onkeyup={scrubEnd}
        />
      </span>
      <span class="num tm">{fmt(dur)}</span>
      <button class="spd num" onclick={cycleSpeed} aria-label="Playback speed {speed}×">{speed}×</button>
    </div>
  {/if}
</div>

<style>
  .clip {
    position: relative;
    border-radius: var(--r-inner);
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: var(--shadow-card);
  }
  .stage {
    position: relative;
    display: block;
    width: 100%;
    aspect-ratio: 16 / 9;
    padding: 0;
    border: 0;
    background: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .stage:disabled {
    cursor: default;
  }
  .stage :global(.sk-wrap.fill) {
    position: absolute;
    inset: 0;
  }
  .stage img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    user-select: none;
    -webkit-user-drag: none;
  }
  .big {
    position: absolute;
    left: 50%;
    top: 50%;
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    margin: -28px 0 0 -28px;
    padding-left: 3px;
    border-radius: 50%;
    background: rgb(0 0 0 / 0.45);
    -webkit-backdrop-filter: blur(14px);
    backdrop-filter: blur(14px);
    color: #fff;
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.18);
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .dur {
    position: absolute;
    right: 8px;
    bottom: 8px;
    padding: 2px 7px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.5);
    color: #fff;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .buf {
    position: absolute;
    right: 10px;
    top: 10px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    border: 2px solid rgb(255 255 255 / 0.3);
    border-top-color: #fff;
    animation: spin 800ms linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 44px;
    padding: 0 6px 0 4px;
    background: #16171a;
    color: #fff;
  }
  .bar.over {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 1;
    padding-top: 12px;
    height: 56px;
    background: linear-gradient(to bottom, transparent, rgb(0 0 0 / 0.62));
    animation: ao-fade-in 220ms var(--ease-out) both;
  }
  .bar.note {
    gap: 6px;
    padding: 0 12px;
    font-size: var(--fs-caption1);
    color: rgb(255 255 255 / 0.75);
  }
  .note span:not(.tot) {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pp,
  .spd {
    flex: none;
    display: grid;
    place-items: center;
    min-width: 36px;
    height: 36px;
    border: 0;
    border-radius: var(--r-pill);
    background: none;
    color: #fff;
    font: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .pp:active,
  .spd:active {
    background: rgb(255 255 255 / 0.12);
  }
  .spd {
    padding: 0 8px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    background: rgb(255 255 255 / 0.12);
    height: 26px;
    min-width: 34px;
    margin-right: 4px;
  }
  .tm,
  .tot {
    flex: none;
    font-size: var(--fs-caption1);
    font-weight: var(--w-medium, 500);
    color: rgb(255 255 255 / 0.8);
    min-width: 30px;
    text-align: center;
  }
  .track {
    position: relative;
    flex: 1;
    min-width: 0;
    height: 44px;
    display: flex;
    align-items: center;
  }
  .track::before,
  .track::after {
    content: '';
    position: absolute;
    left: 0;
    height: 4px;
    border-radius: 2px;
    pointer-events: none;
  }
  .track::before {
    right: 0;
    background: linear-gradient(to right, rgb(255 255 255 / 0.32) var(--l), rgb(255 255 255 / 0.14) var(--l));
  }
  .track::after {
    width: var(--p);
    background: #fff;
  }
  input[type='range'] {
    position: relative;
    z-index: 1;
    width: 100%;
    height: 44px;
    margin: 0;
    background: transparent;
    -webkit-appearance: none;
    appearance: none;
    cursor: pointer;
    touch-action: pan-y;
  }
  input[type='range']::-webkit-slider-runnable-track {
    height: 44px;
    background: transparent;
  }
  input[type='range']::-moz-range-track {
    height: 44px;
    background: transparent;
  }
  input[type='range']::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 14px;
    height: 14px;
    margin-top: 15px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.5);
    transition: transform 120ms var(--ease-out);
  }
  input[type='range']::-moz-range-thumb {
    width: 14px;
    height: 14px;
    border: 0;
    border-radius: 50%;
    background: #fff;
  }
  input[type='range']:active::-webkit-slider-thumb {
    transform: scale(1.35);
  }
  input[type='range']:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -8px;
    border-radius: 8px;
  }
  @media (prefers-reduced-motion: reduce) {
    .big,
    .bar.over,
    .buf {
      animation: none;
    }
  }
</style>
