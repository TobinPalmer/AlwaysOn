<!--
  Camera snapshot module (2×2): tap to grab one frame from the webcam (GET /camera/snapshot, the LED
  blinks and the PC shows a toast), shows it with "2 min ago". The last frame is kept for the session.
  Long-press (in Control) → Open Camera for the live view.
-->
<script module lang="ts">
  // survives page navigation within the session
  const cache = $state<{ url: string | null; at: number }>({ url: null, at: 0 });
</script>

<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api } from '$lib/core/api';
  import { ago } from '$lib/core/format';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';

  interface Props {
    disabled?: boolean;
    /** take one snapshot on mount (screenshot/deep-link param) */
    auto?: boolean;
  }
  let { disabled = false, auto = false }: Props = $props();

  let busy = $state(false);
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(id);
  });

  export async function snap() {
    if (busy || disabled) return;
    busy = true;
    try {
      const r = await api.get<Response>('/camera/snapshot', { query: { w: 720 }, raw: true, retries: 0 });
      const blob = await r.blob();
      if (cache.url?.startsWith('blob:')) URL.revokeObjectURL(cache.url);
      cache.url = URL.createObjectURL(blob);
      cache.at = Date.now();
      now = cache.at;
      haptic('success');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }

  $effect(() => {
    if (auto && !cache.url) void snap();
  });
</script>

<div class="cam" class:has={!!cache.url}>
  <Pressable class="hit" label={cache.url ? 'Take a new snapshot' : 'Take a camera snapshot'} haptic="medium" {disabled} onclick={snap}>
    <span class="sr-only">Snapshot</span>
  </Pressable>
  {#if cache.url}
    <img src={cache.url} alt="Latest webcam snapshot" />
    <span class="meta material">
      <Icon name="camera" size={13} stroke={2.2} />
      <span class="num">{ago(cache.at, now)}</span>
    </span>
    <span class="again material" aria-hidden="true">{#if busy}<Spinner size={14} />{:else}<Icon name="refresh" size={15} stroke={2.2} />{/if}</span>
  {:else}
    <span class="glyph">{#if busy}<Spinner size={20} />{:else}<Icon name="camera" size={22} stroke={2} />{/if}</span>
    <span class="tx">
      <span class="t">Camera</span>
      <span class="s">{busy ? 'Taking snapshot…' : 'Tap for a snapshot'}</span>
      <span class="led">The camera light blinks once</span>
    </span>
  {/if}
</div>

<style>
  .cam {
    position: relative;
    isolation: isolate;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: 12px;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    overflow: hidden;
  }
  .cam :global(.hit) {
    position: absolute !important;
    inset: 0;
    z-index: 2;
    border-radius: inherit;
  }
  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    z-index: 0;
  }
  .meta,
  .again {
    position: absolute;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: oklch(0.98 0 0);
    background: oklch(0.15 0 0 / 0.5);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    pointer-events: none;
  }
  .meta {
    left: 8px;
    bottom: 8px;
    height: 24px;
    padding: 0 9px;
    border-radius: var(--r-pill);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .again {
    right: 8px;
    top: 8px;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    justify-content: center;
  }
  .glyph {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label);
    pointer-events: none;
  }
  .tx {
    display: flex;
    flex-direction: column;
    pointer-events: none;
  }
  .t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .led {
    margin-top: 4px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
</style>
