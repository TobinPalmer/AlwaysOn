<!--
  Camera: one fresh webcam frame, only when you ask (GET /camera/snapshot opens the camera, the
  LED blinks and the PC shows a toast). Never fetches on its own — not on mount, not in the Add
  sheet preview (params.preview === '1' shows the placeholder). The last frame lives in memory for
  this session only, with its capture time; tap the round button to retake, tap the card for the
  live Camera page. A red "Live" pill shows while anyone is streaming the camera (topic `camera`).
  medium — 16:9 frame.  small — square frame.
-->
<script module lang="ts">
  // in-memory only (privacy): survives page pushes, gone when the app closes
  let last: { url: string; at: number } | null = null;
</script>

<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { ago, timeOfDay } from '$lib/core/format';
  import type { ViewerState } from '$lib/types/desktop';
  import type { WidgetProps } from './index';

  let { size = 'medium', params = {} }: WidgetProps = $props();
  const small = $derived(size === 'small');
  const preview = $derived(params.preview === '1');

  const cam = topic<ViewerState>('camera');
  const live = $derived(!!cam.value?.active);
  const viewers = $derived(cam.value?.viewers ?? []);

  let shot = $state(last);
  let taking = $state(false);
  let flash = $state(0);
  const view = $derived(preview ? null : shot);

  let now = $state(Date.now());
  $effect(() => {
    if (!view) return;
    const id = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(id);
  });

  async function take() {
    if (taking || preview) return;
    taking = true;
    haptic('medium');
    try {
      const r = await api.get<Response>('/camera/snapshot', { query: { w: small ? 480 : 960 }, raw: true, retries: 0 });
      const blob = await r.blob();
      if (last) URL.revokeObjectURL(last.url);
      last = { url: URL.createObjectURL(blob), at: Date.now() };
      shot = last;
      now = Date.now();
      flash++;
      haptic('success');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      taking = false;
    }
  }
</script>

<Card title="Camera" icon="camera" tint="neutral" to="camera" meta={view && !small ? timeOfDay(view.at) : undefined} class={small ? 'half' : ''}>
  <div class="frame" class:small class:has={!!view}>
    {#if view}
      <img src={view.url} alt="Webcam snapshot taken at {timeOfDay(view.at)}" />
      {#key flash}<span class="flash" class:on={flash > 0 && !settings.reducedMotion} aria-hidden="true"></span>{/key}
      <span class="when num">{small ? ago(view.at, now) : `${timeOfDay(view.at)} · ${ago(view.at, now)}`}</span>
      <Pressable class="retake" label="Take a new snapshot" haptic={false} disabled={taking} onclick={take}>
        {#if taking}<Spinner size={16} />{:else}<Icon name="refresh" size={16} stroke={2.25} />{/if}
      </Pressable>
    {:else}
      <Pressable class="empty" label="Take a snapshot" haptic={false} disabled={taking} onclick={take}>
        <span class="lens">{#if taking}<Spinner size={20} />{:else}<Icon name="camera" size={small ? 20 : 22} stroke={2} />{/if}</span>
        <span class="cta">{taking ? 'Taking…' : small ? 'Snapshot' : 'Take a Snapshot'}</span>
        {#if !small}<span class="hint">The camera light blinks once on your PC</span>{/if}
      </Pressable>
    {/if}
    {#if live}
      <span class="live" title={viewers.length ? `Viewed by ${viewers.join(', ')}` : undefined}>
        <i aria-hidden="true"></i>{small || !viewers.length ? 'Live' : `Live · ${viewers[0]}`}
      </span>
    {/if}
  </div>
</Card>

<style>
  .frame {
    position: relative;
    aspect-ratio: 16 / 9;
    border-radius: var(--r-inner);
    overflow: hidden;
    background: var(--fill-3);
    isolation: isolate;
  }
  .frame.small {
    aspect-ratio: auto;
    flex: 1;
    min-height: 0;
  }
  .frame.has {
    background: #000;
  }
  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    animation: ao-fade-in 400ms var(--ease-out);
  }
  .flash {
    position: absolute;
    inset: 0;
    background: #fff;
    opacity: 0;
    pointer-events: none;
  }
  .flash.on {
    animation: shutter 420ms var(--ease-out);
  }
  @keyframes shutter {
    from {
      opacity: 0.7;
    }
    to {
      opacity: 0;
    }
  }
  /* placeholder: the whole frame is the button */
  .frame :global(.empty) {
    position: absolute !important;
    inset: 0;
    display: flex !important;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: var(--label-2);
    text-align: center;
    padding: var(--sp-3);
  }
  .lens {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--label);
    background: var(--fill-2);
    margin-bottom: 2px;
  }
  .small .lens {
    width: 40px;
    height: 40px;
  }
  .cta {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .hint {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  /* overlays on the photo: dark glass chips that read on any frame */
  .when,
  .live {
    position: absolute;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 9px;
    border-radius: 12px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: #fff;
    background: oklch(0 0 0 / 0.5);
    -webkit-backdrop-filter: blur(12px) saturate(1.4);
    backdrop-filter: blur(12px) saturate(1.4);
    white-space: nowrap;
    max-width: calc(100% - 16px);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .when {
    left: 8px;
    bottom: 8px;
  }
  .small .when {
    max-width: calc(100% - 60px);
  }
  .live {
    left: 8px;
    top: 8px;
  }
  .live i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--bad);
    flex-shrink: 0;
  }
  .frame :global(.retake) {
    position: absolute !important;
    right: 4px;
    bottom: 4px;
    width: 44px;
    height: 44px;
    display: grid !important;
    place-items: center;
    color: #fff;
    z-index: 1;
  }
  .frame :global(.retake)::before {
    content: '';
    position: absolute;
    inset: 6px;
    border-radius: 50%;
    background: oklch(0 0 0 / 0.5);
    -webkit-backdrop-filter: blur(12px) saturate(1.4);
    backdrop-filter: blur(12px) saturate(1.4);
    z-index: -1;
  }
  .frame :global(.retake > *) {
    position: relative;
  }
</style>
