<!--
  Compact now-playing bar for the app shell (Apple Music's mini player): artwork, title/artist,
  play/pause and next. Tapping the bar opens Now Playing. Renders nothing when nothing is playing.
  Self-contained (subscribes to the `media` topic itself), so it can be mounted anywhere:

    <MiniPlayer />            e.g. in the app shell, just above the tab bar

  Not mounted by this page — that's an app-shell decision.
-->
<script lang="ts">
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { artUrl } from '$lib/core/media';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import type { MediaCommand } from '$lib/types/desktop';
  import type { NowPlaying } from './types';

  let { class: cls = '' }: { class?: string } = $props();

  const mt = topic<NowPlaying>('media');
  const m = $derived(mt.value);
  const art = $derived(artUrl(m?.artwork_url));

  async function cmd(c: MediaCommand) {
    if (!m) return;
    const prev = m;
    haptic(c === 'toggle' ? 'medium' : 'light');
    if (c === 'toggle') mt.patch((v) => ({ ...v, playing: !v.playing }));
    try {
      await api.post(`/media/${c}`);
    } catch (e) {
      mt.patch(() => prev);
      toast.error(e);
    }
  }
</script>

{#if m?.active && m.title}
  <div class="mini material {cls}">
    <Pressable class="open" feedback="highlight" label="Now Playing: {m.title} by {m.artist}" haptic="tick" onclick={() => nav.push('media')}>
      <span class="art">{#if art}<img src={art} alt="" />{:else}<Icon name="music" size={18} />{/if}</span>
      <span class="tx">
        <span class="t">{m.title}</span>
        <span class="s">{m.artist}</span>
      </span>
    </Pressable>
    <Pressable class="b" feedback="highlight" label={m.playing ? 'Pause' : 'Play'} haptic={false} onclick={() => cmd('toggle')}>
      <span class="pp">
        <span class="g" class:on={!m.playing}><Icon name="play" size={24} /></span>
        <span class="g" class:on={m.playing}><Icon name="pause" size={24} /></span>
      </span>
    </Pressable>
    <Pressable class="b" feedback="highlight" label="Next track" disabled={m.can_next === false} haptic={false} onclick={() => cmd('next')}>
      <Icon name="next" size={24} />
    </Pressable>
  </div>
{/if}

<style>
  .mini {
    display: flex;
    align-items: center;
    gap: 2px;
    height: 56px;
    padding: 0 6px 0 0;
    border-radius: 16px;
    box-shadow: var(--shadow-float);
    overflow: hidden;
  }
  .mini :global(.open) {
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex !important;
    align-items: center;
    gap: 10px;
    padding: 0 8px;
  }
  .art {
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 8px;
    overflow: hidden;
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--label-3);
    box-shadow: 0 2px 6px rgb(0 0 0 / 0.18);
  }
  .art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .tx {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .t,
  .s {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .mini :global(.b) {
    flex: none;
    width: 44px;
    height: 44px;
    display: grid !important;
    place-items: center;
    border-radius: 50%;
    color: var(--label);
  }
  .pp {
    display: grid;
  }
  .g {
    grid-area: 1 / 1;
    display: grid;
    opacity: 0;
    transform: scale(0.6);
    transition:
      opacity 160ms var(--ease-out),
      transform 320ms var(--spring-bouncy);
  }
  .g.on {
    opacity: 1;
    transform: scale(1);
  }
</style>
