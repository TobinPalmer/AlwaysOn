<!--
  Time-synced lyrics (Apple Music style): big bold lines, the current one bright, the rest dimmed;
  it follows the song and keeps the current line in view unless you've just scrolled yourself.
  Tap a line to jump there. Instrumental gaps show as three breathing dots.
  Backed by GET /media/lyrics (agent extension; mocked).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import type { Lyrics, NowPlaying } from './types';

  interface Props {
    open: boolean;
    m: NowPlaying;
    pos: number | null;
    onseek: (t: number) => void;
  }
  let { open = $bindable(), m, pos, onseek }: Props = $props();

  let lyr = $state<Lyrics | null>(null);
  let phase = $state<'loading' | 'ok' | 'none' | 'error'>('loading');
  let box = $state<HTMLDivElement>();

  async function load() {
    phase = 'loading';
    lyr = null;
    try {
      lyr = await api.get<Lyrics>('/media/lyrics');
      phase = lyr.lines.length ? 'ok' : 'none';
    } catch (e) {
      phase = e instanceof ApiError && e.status === 404 ? 'none' : 'error';
    }
  }
  $effect(() => {
    if (!open) return;
    void m.title;
    void load();
  });

  const cur = $derived.by(() => {
    if (!lyr?.synced || pos == null) return -1;
    let k = -1;
    for (let i = 0; i < lyr.lines.length; i++) if (lyr.lines[i].t_s <= pos + 0.25) k = i;
    return k;
  });

  // follow the current line unless the user scrolled in the last 4 s
  let userAt = 0;
  const touched = () => (userAt = Date.now());
  $effect(() => {
    const k = cur;
    if (k < 0 || !box || phase !== 'ok' || Date.now() - userAt < 4000) return;
    const el = box.querySelector<HTMLElement>(`[data-i="${k}"]`);
    el?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });

  function tap(t: number) {
    haptic('select');
    userAt = 0;
    onseek(t);
  }
</script>

<Sheet bind:open title={m.title} subtitle={m.artist} detents={['large']} surface="plain">
  {#if phase === 'loading'}
    <div class="sk">
      <Skeleton w="80%" h={28} /><Skeleton w="64%" h={28} /><Skeleton w="72%" h={28} /><Skeleton w="50%" h={28} />
    </div>
  {:else if phase === 'none'}
    <EmptyState icon="music" title="No lyrics for this song" body="Lyrics show up here for songs that have them." />
  {:else if phase === 'error'}
    <EmptyState icon="warning" title="Couldn't load lyrics" action={{ label: 'Try again', onclick: load, icon: 'refresh' }} />
  {:else if lyr}
    <div class="lyrics" bind:this={box} role="group" aria-label="Lyrics" onwheel={touched} ontouchmove={touched}>
      {#each lyr.lines as l, i (i)}
        {@const st = i === cur ? 'cur' : i < cur ? 'past' : 'next'}
        <button class="line {st}" class:gap={!l.text} data-i={i} onclick={() => tap(l.t_s)} aria-current={i === cur ? 'true' : undefined} aria-label={l.text || 'Instrumental'}>
          {#if l.text}{l.text}{:else}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>{/if}
        </button>
      {/each}
      <p class="credit">Lyrics provided by your music app</p>
    </div>
  {/if}
</Sheet>

<style>
  .sk {
    display: flex;
    flex-direction: column;
    gap: 18px;
    padding: var(--sp-4) 0;
  }
  .lyrics {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    padding: var(--sp-2) 0 40vh;
  }
  .line {
    font: inherit;
    text-align: left;
    background: none;
    border: 0;
    padding: 8px 10px;
    margin: 0 -10px;
    border-radius: 12px;
    color: var(--label);
    font-size: 28px;
    line-height: 1.22;
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    opacity: 0.28;
    transform-origin: left center;
    transform: scale(0.97);
    cursor: pointer;
    transition:
      opacity 420ms var(--ease-out),
      transform var(--dur-spring-smooth) var(--spring-smooth),
      background-color var(--dur-fast) var(--ease-out);
  }
  .line.past {
    opacity: 0.2;
  }
  .line.cur {
    opacity: 1;
    transform: scale(1);
  }
  .line:active {
    background: var(--fill-3);
  }
  .line.gap {
    padding-block: 14px;
  }
  .dots {
    display: inline-flex;
    gap: 9px;
  }
  .dots i {
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: currentColor;
  }
  .cur .dots i {
    animation: breathe 1.6s var(--ease-in-out) infinite both;
  }
  .cur .dots i:nth-child(2) {
    animation-delay: 0.2s;
  }
  .cur .dots i:nth-child(3) {
    animation-delay: 0.4s;
  }
  @keyframes breathe {
    0%,
    100% {
      transform: scale(0.7);
      opacity: 0.45;
    }
    50% {
      transform: scale(1);
      opacity: 1;
    }
  }
  .credit {
    margin: var(--sp-6) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  :global([data-motion='reduce']) .line {
    transition: opacity 200ms linear;
    transform: none;
  }
  :global([data-motion='reduce']) .dots i {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .line {
      transition: opacity 200ms linear;
      transform: none;
    }
    .dots i {
      animation: none;
    }
  }
</style>
