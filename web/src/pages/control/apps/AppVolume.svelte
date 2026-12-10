<!--
  Per-app volume for one window's app, from its mixer session in the `audio` topic (matched by
  exe). Slider (POST /audio/session {id, volume}, coalesced while dragging), a mute toggle, and a
  link to the full Sound Mixer on the Media page. Renders nothing when the app has no session.
-->
<script lang="ts" module>
  import type { AudioSession, AudioState, WindowInfo } from '$lib/types/desktop';
  /** the mixer session that belongs to a window's process (exe name, else pid) */
  export function sessionFor(audio: AudioState | null | undefined, w: WindowInfo | null | undefined): AudioSession | null {
    if (!audio?.sessions || !w) return null;
    const exe = w.exe.toLowerCase();
    return audio.sessions.find((s) => s.app.toLowerCase() === exe) ?? audio.sessions.find((s) => s.pid === w.pid) ?? null;
  }
</script>

<script lang="ts">
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { coalesce, optimistic } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte.js';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { shortApp } from './util';

  interface Props {
    w: WindowInfo;
  }
  let { w }: Props = $props();

  const at = topic<AudioState>('audio');
  const s = $derived(sessionFor(at.value, w));
  let vol = $state(0);
  let dragging = false;
  $effect(() => {
    if (s && !dragging) vol = s.volume;
  });

  const send = coalesce((id: string, body: Record<string, unknown>) => api.post('/audio/session', { id, ...body }), 120);
  const patch = (id: string, p: Partial<AudioSession>) => at.patch((x) => ({ ...x, sessions: x.sessions?.map((y) => (y.id === id ? { ...y, ...p } : y)) }));
  function input(v: number) {
    if (!s) return;
    dragging = true;
    const unmute = s.muted;
    patch(s.id, { volume: v, muted: false });
    void send(s.id, { volume: Math.round(v * 100) / 100, ...(unmute ? { muted: false } : {}) });
  }
  function change(v: number) {
    input(v);
    dragging = false;
  }
  function toggle() {
    if (!s) return;
    const id = s.id;
    const to = !s.muted;
    haptic('select');
    void optimistic({
      apply: () => patch(id, { muted: to }),
      rollback: () => patch(id, { muted: !to }),
      run: () => api.post('/audio/session', { id, muted: to }),
      errorMessage: `Couldn't ${to ? 'mute' : 'unmute'} ${shortApp(w.app)}`,
    });
  }
</script>

{#if s}
  <ListGroup header="Sound">
    <div class="vol" class:muted={s.muted}>
      <Pressable class="mute" label={s.muted ? `Unmute ${shortApp(w.app)}` : `Mute ${shortApp(w.app)}`} onclick={toggle}>
        <Icon name={s.muted ? 'volume-mute' : 'speaker-wave'} size={20} stroke={2} />
      </Pressable>
      <Slider bind:value={vol} variant="line" tone="accent" label="{shortApp(w.app)} volume" oninput={input} onchange={change} class="sl" />
      <span class="pct num">{s.muted ? 'Muted' : `${Math.round(vol * 100)}%`}</span>
    </div>
    <ListRow title="Sound Mixer" subtitle="All apps, outputs and presets" icon="sliders" iconTint="neutral" chevron onclick={() => nav.push('media')} />
  </ListGroup>
{/if}

<style>
  .vol {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 56px;
    padding: 4px var(--sp-4) 4px 6px;
    box-shadow: inset 0 -0.5px 0 var(--separator);
  }
  .vol :global(.mute) {
    flex: none;
    width: 44px;
    height: 44px;
    display: grid !important;
    place-items: center;
    color: var(--accent);
  }
  .vol.muted :global(.mute) {
    color: var(--label-3);
  }
  .vol :global(.sl) {
    flex: 1;
    min-width: 0;
  }
  .vol.muted :global(.sl) {
    opacity: 0.45;
  }
  .pct {
    flex: none;
    min-width: 44px;
    text-align: right;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
</style>
