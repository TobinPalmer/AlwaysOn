<!--
  Compact sound control for the Input page: what's playing (with previous / play-pause / next), the PC's
  master volume with mute, and links into the full mixer (per-app volumes) and output picker on the Now
  Playing page.

  <SoundSheet bind:open onkey={(s) => press(s)} canAudio canMedia />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { api } from '$lib/core/api';
  import { coalesce } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { topic } from '$lib/core/live.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { IconName } from '$lib/ui/icons';
  import type { AudioState, MediaState } from '$lib/types/desktop';
  import type { Shortcut } from '../inputLink.svelte.js';

  interface Props {
    open: boolean;
    /** media keys go through the input link like every other key */
    onkey: (s: Shortcut) => void;
    canAudio?: boolean;
    canMedia?: boolean;
  }
  let { open = $bindable(false), onkey, canAudio = true, canMedia = true }: Props = $props();

  const audio = topic<AudioState>('audio');
  const media = topic<MediaState>('media');

  let vol = $state(0.5);
  let dragging = false;
  $effect(() => {
    const v = audio.value?.volume;
    if (v != null && !dragging) vol = v;
  });
  const muted = $derived(audio.value?.muted ?? false);
  // output picker: POST /audio/device {id} (IPolicyConfig) — optimistic, the next audio frame confirms
  const outputs = $derived(audio.value?.devices ?? []);
  const switchable = $derived(!!audio.value?.can_switch);
  async function pickOutput(id: string) {
    haptic('select');
    const before = outputs.find((d) => d.default)?.id;
    const flip = (to: string | undefined) => audio.patch((a) => ({ ...a, devices: a.devices.map((d) => ({ ...d, default: d.id === to })) }));
    flip(id);
    try {
      await api.post('/audio/device', { id });
    } catch {
      flip(before);
      haptic('error');
      toast.error('Couldn’t switch the output');
    }
  }
  const deviceIcon = (name: string): IconName =>
    /airpods/i.test(name) ? 'airpods' : /head(phone|set)|buds|wh-|qc\d|arctis|hyperx/i.test(name) ? 'headphones' : /monitor|display|hdmi|lg |dell|tv\b/i.test(name) ? 'screen' : 'speaker';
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
    const next = !muted;
    audio.patch((a) => ({ ...a, muted: next }));
    try {
      await api.post('/audio/mute', { muted: next });
    } catch {
      audio.patch((a) => ({ ...a, muted: !next }));
    }
  }

  const np = $derived(media.value?.active ? media.value : null);
  const TRANSPORT: (Shortcut & { icon: 'previous' | 'next' })[] = [
    { id: 'prev', label: 'Previous track', key: 'prev', icon: 'previous' },
    { id: 'next', label: 'Next track', key: 'next', icon: 'next' },
  ];
  function key(s: Shortcut) {
    haptic('light');
    onkey(s);
  }
  function go(params?: Record<string, string>) {
    open = false;
    nav.push('media', params);
  }
</script>

<Sheet bind:open title="Sound" detents={['auto']}>
  {#snippet leading()}
    <span class="badge" aria-hidden="true"><Icon name={muted ? 'volume-mute' : 'volume'} size={16} /></span>
  {/snippet}

  <div class="body">
    {#if canMedia}
      <div class="np" aria-live="polite">
        <span class="art" aria-hidden="true"><Icon name="music" size={20} /></span>
        <div class="np-t">
          <strong>{np ? np.title || 'Unknown track' : 'Nothing playing'}</strong>
          <span>{np ? [np.artist, np.app].filter(Boolean).join(' · ') : 'Media keys go to the last active player'}</span>
        </div>
        <div class="tp">
          <Pressable class="tb" label={TRANSPORT[0].label} haptic={false} onclick={() => key(TRANSPORT[0])}>
            <Icon name="previous" size={20} />
          </Pressable>
          <Pressable class="tb main" label={np?.playing ? 'Pause' : 'Play'} haptic={false} onclick={() => key({ id: 'play', label: 'Play/pause', key: 'playpause' })}>
            <Icon name={np?.playing ? 'pause' : 'play'} size={22} />
          </Pressable>
          <Pressable class="tb" label={TRANSPORT[1].label} haptic={false} onclick={() => key(TRANSPORT[1])}>
            <Icon name="next" size={20} />
          </Pressable>
        </div>
      </div>
    {/if}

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
          oninput={oninputVol}
          onchange={onchangeVol}
        />
      </div>
    {:else}
      <div class="vk">
        <Pressable class="tb wide" label="Volume down" haptic={false} onclick={() => key({ id: 'vd', label: 'Volume down', key: 'volumedown' })}>
          <Icon name="minus" size={20} />
        </Pressable>
        <span>Volume</span>
        <Pressable class="tb wide" label="Volume up" haptic={false} onclick={() => key({ id: 'vu', label: 'Volume up', key: 'volumeup' })}>
          <Icon name="plus" size={20} />
        </Pressable>
      </div>
    {/if}

    {#if canAudio && outputs.length}
      <ListGroup header="Output" class="outs">
        {#each outputs as d (d.id)}
          <ListRow
            title={d.name}
            icon={deviceIcon(d.name)}
            iconTint={d.default ? 'accent' : 'neutral'}
            checked={d.default}
            chevron={false}
            haptic={false}
            disabled={!switchable && !d.default}
            onclick={switchable && !d.default ? () => pickOutput(d.id) : undefined}
          />
        {/each}
      </ListGroup>
    {/if}

    {#if canMedia}
      <ListGroup>
        <ListRow title="App volumes" subtitle="Per-app mixer on Now Playing" icon="sliders" iconTint="accent" onclick={() => go()} />
      </ListGroup>
    {/if}
  </div>
</Sheet>

<style>
  .badge {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-4);
  }
  .body :global(.group) {
    margin: 0;
  }
  /* device names like "Speakers (Realtek(R) Audio)" wrap instead of truncating */
  .body :global(.outs .lrow .title) {
    white-space: normal;
    text-wrap: pretty;
  }
  .np {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 64px;
    padding: var(--sp-2) var(--sp-2) var(--sp-2) var(--sp-3);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .art {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 10px;
    background: var(--accent-soft);
    color: var(--accent);
    flex: none;
  }
  .np-t {
    display: flex;
    flex-direction: column;
    flex: 1;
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
    color: var(--label);
  }
  .np-t span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .tp {
    display: flex;
    align-items: center;
    flex: none;
  }
  .body :global(.tb) {
    display: grid !important;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--label);
  }
  .body :global(.tb.main) {
    background: var(--fill-3);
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
    width: 56px;
    height: 56px;
    border-radius: var(--r-control);
    background: var(--surface);
    color: var(--label);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .vol.muted :global(.mute) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .vk {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--sp-1);
    border-radius: var(--r-card);
    background: var(--surface);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .body :global(.tb.wide) {
    width: 64px;
    border-radius: var(--r-control);
  }
</style>
