<!--
  Live captions of what the PC microphone hears (streaming partials that settle into final lines),
  with detected sounds interleaved as pills. Newest at the bottom; follows along unless you scroll up.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { timeOfDay } from '$lib/core/format';
  import type { LiveCaptions } from './stores.svelte';
  import { soundMeta } from './types';

  interface Props {
    captions: LiveCaptions;
    /** stream is live (vs. still connecting) */
    live: boolean;
  }
  let { captions, live }: Props = $props();

  let box = $state<HTMLDivElement>();
  let follow = true;

  function onscroll() {
    if (!box) return;
    follow = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
  }

  $effect(() => {
    // re-run on every caption change (partials too)
    void captions.items.map((i) => (i.kind === 'line' ? i.text : i.id)).join('|');
    if (!follow) return;
    void tick().then(() => box && (box.scrollTop = box.scrollHeight));
  });

  const lines = $derived(captions.items.filter((i) => i.kind === 'line').length);
</script>

<Card title="Live captions" icon="waveform" tint="warn" meta={lines ? `${lines} line${lines === 1 ? '' : 's'}` : undefined}>
  <div class="box" bind:this={box} {onscroll} role="log" aria-live="polite" aria-label="Live captions">
    {#if !captions.items.length}
      <p class="empty">
        <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
        {live ? 'Listening for speech…' : 'Connecting…'}
      </p>
    {:else}
      {#each captions.items as it (it.kind + it.id)}
        {#if it.kind === 'line'}
          <p class="line" class:partial={!it.final}>
            <time>{timeOfDay(it.ts)}</time>
            <span class="t">{it.text}{#if !it.final}<span class="caret" aria-hidden="true"></span>{/if}</span>
          </p>
        {:else}
          {@const m = soundMeta(it.sound)}
          <p class="sound">
            <time>{timeOfDay(it.ts)}</time>
            <span class="pill"><Icon name={m.icon} size={14} stroke={2.2} />{m.label}<span class="conf">{Math.round(it.confidence * 100)}%</span></span>
          </p>
        {/if}
      {/each}
    {/if}
  </div>
  <p class="foot">Transcribed on your PC as it happens · not saved</p>
</Card>

<style>
  .box {
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-height: 196px;
    min-height: 72px;
    margin-top: var(--sp-3);
    overflow-y: auto;
    overscroll-behavior: contain;
    scroll-behavior: smooth;
    pointer-events: auto;
    mask-image: linear-gradient(to bottom, transparent 0, #000 14px);
  }
  .box > :first-child {
    margin-top: auto;
  }
  .empty {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: auto 0;
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .dots {
    display: inline-flex;
    gap: 4px;
  }
  .dots i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--label-3);
    animation: ao-pulse 1.2s ease-in-out infinite;
  }
  .dots i:nth-child(2) {
    animation-delay: 0.15s;
  }
  .dots i:nth-child(3) {
    animation-delay: 0.3s;
  }
  .line,
  .sound {
    display: grid;
    grid-template-columns: 4.6em 1fr;
    align-items: baseline;
    gap: var(--sp-2);
    margin: 0;
  }
  time {
    font-size: var(--fs-caption1);
    font-variant-numeric: tabular-nums;
    color: var(--label-3);
  }
  .t {
    font-size: var(--fs-body);
    line-height: 1.35;
    color: var(--label);
  }
  .partial .t {
    color: var(--label-2);
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1em;
    margin-left: 3px;
    vertical-align: -0.12em;
    border-radius: 1px;
    background: var(--warn);
    animation: ao-pulse 1s ease-in-out infinite;
  }
  .sound {
    align-items: center;
  }
  .pill {
    justify-self: start;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    border-radius: var(--r-pill);
    background: var(--warn-bg);
    color: var(--warn);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .conf {
    color: var(--label-3);
    font-weight: var(--w-regular);
    font-variant-numeric: tabular-nums;
  }
  .foot {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  @media (prefers-reduced-motion: reduce) {
    .dots i,
    .caret {
      animation: none;
    }
    .box {
      scroll-behavior: auto;
    }
  }
  :global([data-motion='reduce']) .dots i,
  :global([data-motion='reduce']) .caret {
    animation: none;
  }
</style>
