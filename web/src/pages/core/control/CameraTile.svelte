<!--
  Camera snapshot module (2×2). The last snapshot fills the tile (kept on this phone across reloads,
  downscaled into localStorage) with a "2 min ago" stamp. Tap → GET /camera/snapshot: shutter flash +
  haptic, the new frame cross-fades in. A green privacy dot (the PC's camera LED) shows while the
  camera is open — during the snapshot itself, or while someone is streaming it (`camera` topic).
  Long-press (in Control) → Open Camera for the live view.
-->
<script module lang="ts">
  const KEY = 'ao.control.camsnap';
  function load(): { url: string | null; at: number } {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || 'null') as { url?: string; at?: number } | null;
      if (v?.url?.startsWith('data:image/') && v.at) return { url: v.url, at: v.at };
    } catch {
      /* private mode / corrupt */
    }
    return { url: null, at: 0 };
  }
  // survives page navigation within the session; seeded from the copy kept on this phone
  const cache = $state<{ url: string | null; at: number }>(typeof localStorage === 'undefined' ? { url: null, at: 0 } : load());

  /** downscale to ~480 px and keep as a data URL so the tile isn't empty after a reload */
  async function persist(blob: Blob, at: number) {
    try {
      const bmp = await createImageBitmap(blob);
      const w = Math.min(480, bmp.width);
      const h = Math.round((bmp.height / bmp.width) * w);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d')?.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      localStorage.setItem(KEY, JSON.stringify({ url: c.toDataURL('image/jpeg', 0.72), at }));
    } catch {
      /* quota / no canvas: session cache only */
    }
  }
</script>

<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import { ago, timeOfDay } from '$lib/core/format';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { ViewerState } from '$lib/types/desktop';

  interface Props {
    disabled?: boolean;
    /** take one snapshot on mount (screenshot/deep-link param) */
    auto?: boolean;
  }
  let { disabled = false, auto = false }: Props = $props();

  const camera = topic<ViewerState>('camera');
  const streaming = $derived(!!camera.value?.active);
  const viewers = $derived(camera.value?.viewers ?? []);

  let busy = $state(false);
  let flash = $state(0); // bump → replays the shutter animation
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(id);
  });

  const ledOn = $derived(busy || streaming);
  const ledText = $derived(busy ? 'Camera on' : streaming ? (viewers.length === 1 ? viewers[0] : `${viewers.length} watching`) : '');

  export async function snap() {
    if (busy || disabled) return;
    busy = true;
    try {
      const r = await api.get<Response>('/camera/snapshot', { query: { w: 720 }, raw: true, retries: 0 });
      const blob = await r.blob();
      flash++;
      haptic('success');
      if (cache.url?.startsWith('blob:')) URL.revokeObjectURL(cache.url);
      cache.url = URL.createObjectURL(blob);
      cache.at = Date.now();
      now = cache.at;
      void persist(blob, cache.at);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }

  $effect(() => {
    if (auto) void snap();
  });
</script>

<div class="cam" class:has={!!cache.url} class:busy>
  <Pressable
    class="hit"
    label={cache.url ? `Camera snapshot from ${ago(cache.at, now)}. Take a new snapshot` : 'Take a camera snapshot'}
    haptic="medium"
    {disabled}
    onclick={snap}
  >
    <span class="sr-only">Snapshot</span>
  </Pressable>

  {#if cache.url}
    {#key cache.url}
      <img src={cache.url} alt="" class="shot" />
    {/key}
    <span class="scrim" aria-hidden="true"></span>
    <span class="meta">
      <Icon name="camera" size={12} stroke={2.4} />
      <span class="num" title={timeOfDay(cache.at)}>{ago(cache.at, now)}</span>
    </span>
    <span class="again" aria-hidden="true">{#if busy}<Spinner size={14} />{:else}<Icon name="refresh" size={14} stroke={2.4} />{/if}</span>
  {:else}
    <span class="lens" aria-hidden="true">
      <span class="ring"></span>
      {#if busy}<Spinner size={20} />{:else}<Icon name="camera" size={24} stroke={2} />{/if}
    </span>
    <span class="tx">
      <span class="t">Camera</span>
      <span class="s">{busy ? 'Taking snapshot…' : 'Tap for a snapshot'}</span>
    </span>
    <span class="led-note"><span class="ld" aria-hidden="true"></span>Light blinks once</span>
  {/if}

  {#if ledOn}
    <span class="led" role="status" aria-label="Camera is on{streaming ? ` · ${ledText}` : ''}">
      <span class="ld" aria-hidden="true"></span>
      {#if cache.url}<span class="lt">{ledText}</span>{/if}
    </span>
  {/if}

  {#key flash}
    {#if flash}<span class="shutter" aria-hidden="true"></span>{/if}
  {/key}
</div>

<style>
  .cam {
    --led: oklch(0.78 0.2 145);
    position: relative;
    isolation: isolate;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 12px;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    overflow: hidden;
    text-align: center;
  }
  .cam:not(.has) {
    background:
      radial-gradient(120% 90% at 50% 30%, color-mix(in oklch, var(--fill) 70%, transparent), transparent 70%),
      var(--surface);
  }
  .cam :global(.hit) {
    position: absolute !important;
    inset: 0;
    z-index: 3;
    border-radius: inherit;
  }
  .shot {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    z-index: 0;
    animation: develop 420ms var(--ease-out) both;
  }
  @keyframes develop {
    from {
      opacity: 0;
      transform: scale(1.04);
      filter: brightness(1.4);
    }
  }
  .busy .shot {
    transform: scale(0.98);
    transition: transform 300ms var(--ease-out);
  }
  .scrim {
    position: absolute;
    inset: auto 0 0 0;
    height: 44%;
    z-index: 1;
    background: linear-gradient(transparent, oklch(0 0 0 / 0.42));
    pointer-events: none;
  }
  .meta,
  .again,
  .led {
    position: absolute;
    z-index: 2;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: oklch(0.98 0 0);
    background: oklch(0.12 0 0 / 0.5);
    -webkit-backdrop-filter: blur(14px) saturate(160%);
    backdrop-filter: blur(14px) saturate(160%);
    pointer-events: none;
  }
  .meta {
    left: 8px;
    bottom: 8px;
    height: 24px;
    padding: 0 9px 0 8px;
    border-radius: var(--r-pill);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .again {
    right: 8px;
    bottom: 8px;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    justify-content: center;
  }
  /* privacy light — mirrors the camera LED on the PC */
  .led {
    top: 8px;
    left: 8px;
    height: 22px;
    padding: 0 8px 0 7px;
    border-radius: var(--r-pill);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    max-width: calc(100% - 16px);
  }
  .cam:not(.has) .led {
    background: transparent;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
    padding: 0;
    top: 12px;
    left: 12px;
  }
  .lt {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ld {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--led);
    box-shadow: 0 0 6px var(--led);
    flex: none;
  }
  .led .ld {
    animation: pulse 1.2s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.45;
    }
  }
  .lens {
    position: relative;
    width: 56px;
    height: 56px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label);
    pointer-events: none;
  }
  .ring {
    position: absolute;
    inset: -6px;
    border-radius: 50%;
    border: 1.5px dashed color-mix(in oklch, var(--label-3) 60%, transparent);
  }
  .busy .ring {
    animation: turn 2.4s linear infinite;
  }
  @keyframes turn {
    to {
      transform: rotate(360deg);
    }
  }
  .tx {
    display: flex;
    flex-direction: column;
    pointer-events: none;
    margin-top: 4px;
  }
  .t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  /* footer pinned bottom-left, one line; the dot sits on the text's first baseline */
  .led-note {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: 10px;
    display: flex;
    justify-content: flex-start;
    align-items: first baseline;
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    gap: 5px;
    font-size: var(--fs-caption2);
    color: var(--label-2);
    pointer-events: none;
  }
  .led-note .ld {
    width: 6px;
    height: 6px;
    box-shadow: none;
    opacity: 0.8;
  }
  /* shutter: a quick white flash with a closing iris */
  .shutter {
    position: absolute;
    inset: 0;
    z-index: 2;
    pointer-events: none;
    background: radial-gradient(circle, oklch(1 0 0 / 0.95) 0 40%, oklch(1 0 0 / 0.6) 70%, oklch(0 0 0 / 0.5) 100%);
    animation: shutter 380ms var(--ease-out) both;
  }
  @keyframes shutter {
    0% {
      opacity: 0;
      clip-path: circle(75% at 50% 50%);
    }
    25% {
      opacity: 1;
      clip-path: circle(75% at 50% 50%);
    }
    100% {
      opacity: 0;
      clip-path: circle(75% at 50% 50%);
    }
  }
  :global([data-motion='reduce']) .shot,
  :global([data-motion='reduce']) .ring,
  :global([data-motion='reduce']) .led .ld {
    animation: none;
  }
  :global([data-motion='reduce']) .shutter {
    animation-duration: 160ms;
  }
  @media (prefers-reduced-motion: reduce) {
    .shot,
    .ring,
    .led .ld {
      animation: none;
    }
    .shutter {
      animation-duration: 160ms;
    }
  }
</style>
