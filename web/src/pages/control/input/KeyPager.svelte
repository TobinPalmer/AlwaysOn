<!--
  Shortcut keys for the Input page as a horizontal pager: Keys (F1–F12 + navigation), Numpad, Edit, Windows,
  Media (now playing, transport keys and a live volume slider). Swipe between pages (scroll-snap) or use
  the segmented control — the two stay in sync.

  <KeyPager bind:group onkey={(s) => press(s)} canAudio={has('audio')} />
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import KeyCap from '../KeyCap.svelte';
  import { api } from '$lib/core/api';
  import { coalesce } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { topic } from '$lib/core/live.svelte.js';
  import type { AudioState, MediaState } from '$lib/types/desktop';
  import { FKEYS, NAVKEYS, SHORTCUT_GROUPS, type GroupId, type Shortcut } from '../inputLink.svelte.js';

  interface Props {
    group: GroupId;
    onkey: (s: Shortcut) => void;
    canAudio?: boolean;
    canMedia?: boolean;
  }
  let { group = $bindable(), onkey, canAudio = true, canMedia = true }: Props = $props();

  const TABS: { value: GroupId; label: string }[] = [
    { value: 'keys', label: 'Keys' },
    { value: 'num', label: 'Numpad' },
    { value: 'edit', label: 'Edit' },
    { value: 'win', label: 'Windows' },
    { value: 'media', label: 'Media' },
  ];
  const GRIDS: GroupId[] = ['edit', 'win'];
  const keysOf = (id: GroupId) => SHORTCUT_GROUPS.find((g) => g.id === id)?.keys ?? [];

  // ------------------------------------------------------------------ pager ↔ segmented sync
  let pager = $state<HTMLDivElement>();
  let fromScroll = false;
  let settle: ReturnType<typeof setTimeout> | undefined;

  function scrollToGroup(id: GroupId, smooth = true) {
    const i = TABS.findIndex((t) => t.value === id);
    if (!pager || i < 0) return;
    const reduce = document.documentElement.dataset.motion === 'reduce';
    pager.scrollTo({ left: i * pager.clientWidth, behavior: smooth && !reduce ? 'smooth' : 'auto' });
  }
  function onscroll() {
    clearTimeout(settle);
    settle = setTimeout(() => {
      if (!pager) return;
      const i = Math.round(pager.scrollLeft / Math.max(1, pager.clientWidth));
      const id = TABS[Math.min(TABS.length - 1, Math.max(0, i))].value;
      if (id !== group) {
        fromScroll = true;
        group = id;
        haptic('select');
      }
    }, 90);
  }
  $effect(() => {
    const id = group;
    if (fromScroll) {
      fromScroll = false;
      return;
    }
    scrollToGroup(id);
  });
  onMount(() => {
    scrollToGroup(group, false);
    const ro = new ResizeObserver(() => scrollToGroup(group, false));
    if (pager) ro.observe(pager);
    return () => {
      ro.disconnect();
      clearTimeout(settle);
    };
  });

  // ------------------------------------------------------------------ media + volume
  const audio = topic<AudioState>('audio');
  const media = topic<MediaState>('media');
  let vol = $state(0.5);
  let dragging = false;
  $effect(() => {
    const v = audio.value?.volume;
    if (v != null && !dragging) vol = v;
  });
  const muted = $derived(audio.value?.muted ?? false);
  const sendVol = coalesce((v: number) => api.post('/audio/volume', { value: +v.toFixed(3) }).catch(() => {}), 90);
  function oninputVol(v: number) {
    dragging = true;
    audio.patch((a) => ({ ...a, volume: v, muted: v > 0 ? false : a.muted }));
    void sendVol(v);
  }
  function onchangeVol(v: number) {
    dragging = false;
    void sendVol(v);
  }
  async function toggleMute() {
    haptic('select');
    audio.patch((a) => ({ ...a, muted: !a.muted }));
    try {
      await api.post('/audio/mute', { muted: !muted });
    } catch {
      audio.patch((a) => ({ ...a, muted: !a.muted }));
    }
  }
  const np = $derived(media.value?.active ? media.value : null);
  const transport = $derived(keysOf('media'));
</script>

<section class="keys" aria-label="Shortcut keys">
  <Segmented size="sm" label="Key group" options={TABS} bind:value={group} onchange={() => haptic('select')} />

  <div class="pager" bind:this={pager} {onscroll}>
    <!-- Keys: function row + navigation -->
    <div class="page" role="tabpanel" aria-label="Keys" inert={group !== 'keys'}>
      <div class="frow" role="group" aria-label="Function keys">
        {#each FKEYS as k (k.id)}
          <KeyCap label={k.label} glyph={k.glyph} compact caption={false} onpress={() => onkey(k)} />
        {/each}
      </div>
      <div class="frow nav" role="group" aria-label="Navigation keys">
        {#each NAVKEYS as k (k.id)}
          <KeyCap label={k.label} glyph={k.glyph} repeat={k.repeat} compact caption={false} onpress={() => onkey(k)} />
        {/each}
      </div>
      <div class="grid three">
        {#each keysOf('keys') as k (k.id)}
          <KeyCap label={k.label} glyph={k.glyph} icon={k.icon} repeat={k.repeat} caption={false} onpress={() => onkey(k)} />
        {/each}
      </div>
    </div>

    <!-- Numpad -->
    <div class="page" role="tabpanel" aria-label="Numpad" inert={group !== 'num'}>
      <div class="grid four">
        {#each keysOf('num') as k (k.id)}
          <KeyCap label={k.label} glyph={k.glyph} caption={false} onpress={() => onkey(k)} />
        {/each}
      </div>
    </div>

    <!-- Edit / Windows -->
    {#each GRIDS as id (id)}
      <div class="page" role="tabpanel" aria-label={TABS.find((t) => t.value === id)?.label} inert={group !== id}>
        <div class="grid three">
          {#each keysOf(id) as k (k.id)}
            <KeyCap label={k.label} glyph={k.glyph} icon={k.icon} repeat={k.repeat} onpress={() => onkey(k)} />
          {/each}
        </div>
      </div>
    {/each}

    <!-- Media -->
    <div class="page" role="tabpanel" aria-label="Media" inert={group !== 'media'}>
      {#if canMedia}
        <div class="np" aria-live="polite">
          <span class="np-ic" aria-hidden="true"><Icon name="music" size={18} /></span>
          {#if np}
            <div class="np-t">
              <strong>{np.title || 'Unknown track'}</strong>
              <span>{[np.artist, np.app].filter(Boolean).join(' · ')}{np.playing ? '' : ' · Paused'}</span>
            </div>
          {:else}
            <div class="np-t">
              <strong>Nothing playing</strong>
              <span>Media keys go to the last active player</span>
            </div>
          {/if}
        </div>
      {/if}
      <div class="grid three">
        {#each transport as k (k.id)}
          <KeyCap
            label={k.id === 'play' ? (np?.playing ? 'Pause' : 'Play') : k.label}
            icon={k.id === 'play' ? (np?.playing ? 'pause' : 'play') : k.icon}
            onpress={() => onkey(k)}
          />
        {/each}
      </div>
      {#if canAudio}
        <div class="vol" class:muted>
          <Pressable class="mute" role="switch" pressed={muted} label={muted ? 'Unmute' : 'Mute'} haptic={false} onclick={toggleMute}>
            <Icon name={muted ? 'volume-mute' : 'volume'} size={20} />
          </Pressable>
          <Slider
            variant="block"
            label="PC volume"
            bind:value={vol}
            showValue
            format={(v) => (muted ? 'Muted' : `${Math.round(v * 100)}%`)}
            icon={(v) => (muted || v === 0 ? 'volume-mute' : 'volume')}
            oninput={oninputVol}
            onchange={onchangeVol}
          />
        </div>
      {:else}
        <div class="grid two">
          <KeyCap label="Volume down" icon="minus" repeat onpress={() => onkey({ id: 'vd', label: 'Volume down', key: 'volumedown' })} />
          <KeyCap label="Volume up" icon="plus" repeat onpress={() => onkey({ id: 'vu', label: 'Volume up', key: 'volumeup' })} />
        </div>
      {/if}
    </div>
  </div>
</section>

<style>
  .keys {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .pager {
    display: flex;
    align-items: flex-start;
    overflow-x: auto;
    overflow-y: hidden;
    scroll-snap-type: x mandatory;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    /* room for key shadows; the page padding cancels it so edges still line up */
    margin: calc(var(--sp-2) * -1);
  }
  .pager::-webkit-scrollbar {
    display: none;
  }
  .page {
    flex: 0 0 100%;
    min-width: 0;
    box-sizing: border-box;
    padding: var(--sp-2);
    scroll-snap-align: start;
    scroll-snap-stop: always;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .grid {
    display: grid;
    gap: var(--sp-2);
  }
  .grid.two {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .grid.three {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .grid.four {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .grid.four :global(.cap) {
    min-height: 52px;
  }
  .frow {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 6px;
  }
  /* Ins / Home / End / PgUp / PgDn / PrtSc: longer words, so a slightly smaller glyph keeps them on one line */
  .frow.nav :global(.cap .g) {
    font-size: var(--fs-footnote);
    letter-spacing: -0.01em;
  }

  .np {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 0 var(--sp-4);
    border-radius: var(--r-control);
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .np-ic {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--r-xs);
    background: var(--accent-soft);
    color: var(--accent);
    flex: none;
  }
  .np-t {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .np-t strong,
  .np-t span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .np-t strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .np-t span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .vol {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: var(--sp-2);
  }
  .vol :global(.mute) {
    display: grid !important;
    place-items: center;
    width: 52px;
    height: 52px;
    border-radius: var(--r-control);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    color: var(--label);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .vol.muted :global(.mute) {
    background: var(--accent);
    color: var(--on-accent);
  }
</style>
