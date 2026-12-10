<!--
  Now Playing: artwork, track, a progress line extrapolated between server frames, and transport.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api, authedUrl } from '$lib/core/api';
  import { clock } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { MediaCommand, MediaState } from '$lib/types/desktop';
  import type { WidgetProps } from './index';

  // single size (full width); accepts the registry props so Home can pass them uniformly
  let _props: WidgetProps = $props();

  const t = topic<MediaState>('media');
  const m = $derived(t.value);
  const active = $derived(!!m?.active && !!m.title);

  let now = $state(Date.now());
  $effect(() => {
    if (!m?.playing) return;
    const id = setInterval(() => (now = Date.now()), 500);
    return () => clearInterval(id);
  });

  const pos = $derived.by(() => {
    if (!m || m.position_s == null) return null;
    const p = m.playing && m.position_ts ? m.position_s + (now - m.position_ts) / 1000 : m.position_s;
    return m.duration_s ? Math.min(p, m.duration_s) : p;
  });
  const frac = $derived(pos != null && m?.duration_s ? pos / m.duration_s : 0);

  const art = $derived.by(() => {
    const u = m?.artwork_url;
    if (!u) return null;
    if (u.startsWith('data:') || u.startsWith('http')) return u;
    return authedUrl(u.replace(/^\/api\/v1/, ''));
  });

  async function cmd(c: MediaCommand) {
    const prev = m;
    if (c === 'toggle' && m) t.patch((v) => ({ ...v, playing: !v.playing, position_s: pos, position_ts: Date.now() }));
    try {
      await api.post(`/media/${c}`);
    } catch (e) {
      if (prev) t.patch(() => prev);
      toast.error(e);
    }
  }
</script>

<Card title="Now Playing" icon="music" tint="bad" to="media" meta={active ? m?.app : undefined} stale={t.stale}>
  {#if active && m}
    <div class="np">
      <div class="art" class:paused={!m.playing}>
        {#if art}<img src={art} alt="" />{:else}<Icon name="music" size={22} />{/if}
      </div>
      <div class="meta">
        <span class="title">{m.title}</span>
        <span class="artist">{m.artist}{m.album ? ` — ${m.album}` : ''}</span>
      </div>
    </div>
    {#if m.duration_s}
      <div class="prog" aria-hidden="true">
        <div class="bar"><span style="transform: scaleX({frac})"></span></div>
        <div class="times num"><span>{clock(pos)}</span><span>-{clock(Math.max(0, m.duration_s - (pos ?? 0)))}</span></div>
      </div>
    {/if}
    <div class="ctl">
      <Pressable class="tb" label="Previous track" disabled={m.can_previous === false} onclick={() => cmd('previous')}>
        <Icon name="previous" size={26} />
      </Pressable>
      <Pressable class="tb play" label={m.playing ? 'Pause' : 'Play'} haptic="medium" onclick={() => cmd('toggle')}>
        <Icon name={m.playing ? 'pause' : 'play'} size={34} />
      </Pressable>
      <Pressable class="tb" label="Next track" disabled={m.can_next === false} onclick={() => cmd('next')}>
        <Icon name="next" size={26} />
      </Pressable>
    </div>
  {:else}
    <div class="idle">
      <div class="art"><Icon name="music" size={22} /></div>
      <div class="meta">
        <span class="title">Not Playing</span>
        <span class="artist">Start something on your PC</span>
      </div>
    </div>
  {/if}
</Card>

<style>
  .np,
  .idle {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .art {
    width: 60px;
    height: 60px;
    flex-shrink: 0;
    border-radius: 12px;
    overflow: hidden;
    background: var(--fill);
    color: var(--label-3);
    display: grid;
    place-items: center;
    box-shadow: 0 4px 14px oklch(0 0 0 / 0.18);
    transition: transform var(--dur-spring) var(--spring-bouncy);
  }
  .art.paused {
    transform: scale(0.9);
  }
  .idle .art {
    box-shadow: none;
  }
  .art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .meta {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 1px;
  }
  .title {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    letter-spacing: -0.016em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .artist {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .prog {
    margin-top: var(--sp-4);
  }
  .bar {
    height: 4px;
    border-radius: 2px;
    background: var(--track);
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--label-2);
    transform-origin: left;
    transition: transform 500ms linear;
  }
  .times {
    display: flex;
    justify-content: space-between;
    margin-top: 5px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
  .ctl {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: var(--sp-8);
    margin-top: var(--sp-1);
    /* the 48px hit areas pad the glyphs; pull the row down so the card's bottom inset matches the top */
    margin-bottom: -8px;
  }
  .ctl :global(.tb) {
    width: 52px;
    height: 48px;
    display: grid !important;
    place-items: center;
    color: var(--label);
    border-radius: 24px;
  }
  .ctl :global(.tb[aria-disabled='true']) {
    color: var(--label-4);
  }
</style>
