<!--
  Talk & Listen status: one surface that is always explicit about privacy.
    off / connecting / error → a compact row (state + Listen / Cancel / Retry)
    listening                → waveform of what the PC mic hears, elapsed time, listening volume
                               (knob + %, shown once "Tap to hear the audio" has unlocked playback)
    talking                  → your own voice level (PushToTalk.history) going to the PC speakers;
                               a neutral CONNECTING pill (the only connecting text on the page,
                               beside the disc spinner) until the first audio has reached the PC
                               (ptt.phase), then red TALKING ("chime playing" → "speak now")
  State changes are announced through a persistent polite live region (the card itself re-renders
  and its clock ticks, so it isn't live).
-->
<script lang="ts">
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { clock } from '$lib/core/format';
  import type { MicListener } from '../listen.svelte.js';
  import type { PushToTalk } from '../talk.svelte.js';
  import { shortName, deviceDetail } from '../audio';
  import Waveform from './Waveform.svelte';
  import VolumeSlider from './VolumeSlider.svelte';
  import type { TalkMode } from './types';

  interface Props {
    mode: TalkMode;
    mic: MicListener;
    ptt: PushToTalk;
    canListen: boolean;
    volume: number;
    /** PC output device name (where your voice plays) */
    output?: string | null;
    ontoggle: () => void;
    onvolume: (v: number) => void;
    el?: HTMLElement;
  }
  let { mode, mic, ptt, canListen, volume, output, ontoggle, onvolume, el = $bindable() }: Props = $props();

  let now = $state(Date.now());
  $effect(() => {
    if (mode !== 'listening' && mode !== 'talking') return;
    now = Date.now();
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });
  const elapsed = $derived(mic.since ? Math.max(0, Math.floor((now - mic.since) / 1000)) : 0);
  const micName = $derived(mic.device ? shortName(mic.device) : 'PC microphone');
  const micDetail = $derived(mic.device ? deviceDetail(mic.device)?.replace(/®/g, '') : undefined);
  const outName = $derived(output ? shortName(output) : 'the PC speakers');

  /** talking, but nothing has reached the PC yet */
  const pending = $derived(mode === 'talking' && ptt.phase === 'connecting');
  const chiming = $derived(mode === 'talking' && ptt.phase === 'chime');

  // ---------------------------------------------------------------- screen-reader announcements
  let wasOn = false;
  const announce = $derived.by(() => {
    if (mode === 'talking') return pending ? 'Connecting your microphone' : chiming ? 'Talking. Chime playing on your PC' : 'Talking. Your voice is playing on your PC';
    if (mode === 'listening') return 'Listening';
    if (mode === 'connecting') return 'Connecting';
    if (mode === 'error') return "Couldn't connect";
    return wasOn ? 'Stopped' : '';
  });
  $effect(() => {
    wasOn = mode !== 'off';
  });
</script>

<p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{announce}</p>

{#if mode === 'listening' || mode === 'talking'}
  <section class="status live surface mode-{mode}" class:pending bind:this={el} aria-label={mode === 'talking' ? 'Talking' : 'Listening'}>
    <div class="top">
      {#if pending}
        <span class="tag"><Spinner size={11} />Connecting</span>
        <span class="time">To {outName}</span>
      {:else}
        <span class="tag"><span class="dot" aria-hidden="true"></span>{mode === 'talking' ? 'Talking' : 'Listening'}</span>
        {#if mode === 'listening'}
          <span class="time">{clock(elapsed)}</span>
        {:else}
          <span class="time">On {outName}</span>
        {/if}
      {/if}
      <span class="sp"></span>
      {#if mode === 'talking' && ptt.locked}
        <Button size="sm" variant="destructive" icon="stop" onclick={() => ptt.stop()}>End</Button>
      {:else if mic.on}
        <Button size="sm" variant="gray" icon="stop" onclick={ontoggle}>Stop</Button>
      {/if}
    </div>
    {#if !pending}
      <div class="what">
        {#if chiming}
          <strong>Chime playing on your PC</strong>
          <span>Start speaking after the tick.</span>
        {:else if mode === 'talking'}
          <strong>Your voice is playing on your PC</strong>
          <span>{ptt.locked ? 'Locked on — tap End when you’re done.' : 'Let go of the button to stop.'}</span>
        {:else}
          <strong>Hearing {micName}</strong>
          <span>{micDetail ?? 'Default input device'} · nothing is recorded</span>
        {/if}
      </div>
    {/if}
    <Waveform
      data={mode === 'talking' ? ptt.history : mic.history}
      color={pending ? 'var(--label-4)' : mode === 'talking' ? 'var(--bad)' : 'var(--warn)'}
      floor={mode === 'talking' ? 0.04 : 0.12}
      label={mode === 'talking' ? 'Your voice level' : 'Sound level at the PC'}
    />
    {#if mode === 'listening'}
      {#if mic.blocked}
        <!-- playback is still locked by the browser: the volume would do nothing yet -->
        <button class="unblock" onclick={() => mic.unblock()}><Icon name="volume" size={16} />Tap to hear the audio</button>
      {:else}
        <div class="vol">
          <VolumeSlider label="Listening volume" value={volume} oninput={onvolume} onchange={onvolume} />
        </div>
      {/if}
    {/if}
  </section>
{:else if canListen}
  <section class="status row surface mode-{mode}" bind:this={el} aria-label="Listening status">
    <span class="chip" aria-hidden="true">
      {#if mode === 'connecting'}<Spinner size={18} />{:else if mode === 'error'}<Icon name="warning" size={20} />{:else}<Icon name="mic-off" size={20} />{/if}
    </span>
    <span class="txt">
      {#if mode === 'connecting'}
        <strong>Connecting…</strong>
        <span>Opening {micName}</span>
      {:else if mode === 'error'}
        <strong>Couldn't connect</strong>
        <span>{mic.error ?? 'The PC microphone isn’t responding'}</span>
      {:else}
        <strong>Not listening</strong>
        <span>Mic and speakers are idle</span>
      {/if}
    </span>
    {#if mode === 'connecting'}
      <Button size="sm" variant="gray" onclick={ontoggle}>Cancel</Button>
    {:else}
      <Button size="sm" variant="filled" icon={mode === 'error' ? 'refresh' : 'headphones'} onclick={ontoggle}>{mode === 'error' ? 'Retry' : 'Listen'}</Button>
    {/if}
  </section>
{/if}

<style>
  .status {
    --c: var(--warn);
  }
  .status.mode-talking {
    --c: var(--bad);
  }
  /* talking, but nothing out yet: a neutral pill, not the red "on air" one */
  .status.pending {
    --c: var(--fill-2);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 68px;
    padding: var(--sp-3) var(--sp-3) var(--sp-3) var(--sp-4);
  }
  .chip {
    display: grid;
    place-items: center;
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--label-3);
  }
  .mode-error .chip {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .txt strong,
  .what strong {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
    letter-spacing: -0.014em;
  }
  .txt span,
  .what span {
    font-size: var(--fs-footnote);
    line-height: 1.3;
    color: var(--label-2);
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }

  .live {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
    animation: ao-fade-in 220ms var(--ease-out);
  }
  .top {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 32px;
  }
  .sp {
    flex: 1;
  }
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 10px;
    border-radius: var(--r-pill);
    background: var(--c);
    color: oklch(0.2 0.02 60);
    font-size: var(--fs-caption1);
    font-weight: var(--w-bold);
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }
  .mode-talking .tag {
    color: #fff;
  }
  .pending .tag {
    color: var(--label-2);
  }
  .pending .tag :global(.spinner) {
    color: currentColor;
  }
  .tag .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
    animation: ao-pulse 1.4s ease-in-out infinite;
  }
  .time {
    font-size: var(--fs-subhead);
    font-variant-numeric: tabular-nums;
    color: var(--label-2);
    font-weight: var(--w-semibold);
  }
  .what {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .vol {
    padding: 0 2px;
  }
  .unblock {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    cursor: pointer;
  }
  @media (prefers-reduced-motion: reduce) {
    .live,
    .tag .dot {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .live,
  :global([data-motion='reduce']) .tag .dot {
    animation: none;
  }
</style>
