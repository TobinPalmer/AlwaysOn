<!-- Lazy thumbnail: /files/thumb for images the PC can decode, /files/preview (server transcode)
     for HEIC/RAW photos, PDF first pages and video posters. Any failure falls back to the
     file-type icon — never a blank tile. -->
<script lang="ts" module>
  import { api, ApiError } from '$lib/core/api';

  type Hit = { url: string; pages?: number; duration?: number };
  const cache = new Map<string, Promise<Hit | null>>();
  const MAX = 200;
  /** the agent doesn't have /files/preview (older build): stop asking for the session */
  let previewMissing = false;

  function remember(key: string, p: Promise<Hit | null>) {
    cache.set(key, p);
    if (cache.size > MAX) {
      const [k, old] = cache.entries().next().value as [string, Promise<Hit | null>];
      cache.delete(k);
      void old.then((h) => h && setTimeout(() => URL.revokeObjectURL(h.url), 30_000));
    }
    return p;
  }

  /** Blob URL for a thumbnail, de-duplicated and cached for the session. */
  export function thumbUrl(path: string, modified: number | null, size: number): Promise<string | null> {
    const key = `t|${path}|${modified ?? 0}|${size}`;
    const hit = cache.get(key);
    if (hit) return hit.then((h) => h?.url ?? null);
    const p = api
      .get<Response>('/files/thumb', { query: { path, size }, raw: true, timeoutMs: 20_000 })
      .then(async (r) => ({ url: URL.createObjectURL(await r.blob()) }))
      .catch(() => {
        // keep negative results for unsupported formats so lists don't re-request them
        setTimeout(() => cache.delete(key), 60_000);
        return null;
      });
    return remember(key, p).then((h) => h?.url ?? null);
  }

  /** Server-rendered preview: HEIC/RAW → JPEG, PDF page 1 (+ page count), video poster (+ duration). */
  export function previewUrl(path: string, modified: number | null, size: number): Promise<Hit | null> {
    if (previewMissing) return Promise.resolve(null);
    const key = `p|${path}|${modified ?? 0}|${size}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const p = api
      .get<Response>('/files/preview', { query: { path, size }, raw: true, timeoutMs: 30_000 })
      .then(async (r) => {
        const pages = Number(r.headers.get('x-page-count')) || undefined;
        const duration = Number(r.headers.get('x-duration-s')) || undefined;
        return { url: URL.createObjectURL(await r.blob()), pages, duration };
      })
      .catch((e) => {
        if (e instanceof ApiError && (e.status === 501 || e.status === 405 || (e.status === 404 && e.code !== 'not_found'))) previewMissing = true;
        setTimeout(() => cache.delete(key), 60_000);
        return null;
      });
    return remember(key, p);
  }
</script>

<script lang="ts">
  import type { FileEntry } from '$lib/types/system';
  import Icon from '$lib/ui/Icon.svelte';
  import FileIcon from './FileIcon.svelte';
  import { kindOf, posterable, thumbable } from './files';

  interface Props {
    entry: FileEntry;
    /** rendered box size in px */
    size?: number;
    /** square crop with rounded corners (grid) vs. icon-sized (list) */
    fill?: boolean;
    radius?: number;
  }
  let { entry, size = 40, fill = false, radius = 8 }: Props = $props();

  let el = $state<HTMLElement>();
  let url = $state<string | null>(null);
  let loaded = $state(false);
  let failed = $state(false);
  const direct = $derived(thumbable(entry));
  const can = $derived(direct || posterable(entry));
  const kind = $derived(kindOf(entry));

  $effect(() => {
    url = null;
    loaded = false;
    failed = false;
    if (!can || !el) return;
    const path = entry.path;
    const mod = entry.modified_ms;
    const viaThumb = direct;
    const px = Math.min(1024, Math.max(64, Math.round(size * Math.min(3, devicePixelRatio || 2))));
    let alive = true;
    const io = new IntersectionObserver(
      (es) => {
        if (!es.some((e) => e.isIntersecting)) return;
        io.disconnect();
        const p = viaThumb ? thumbUrl(path, mod, px) : previewUrl(path, mod, px).then((h) => h?.url ?? null);
        void p.then((u) => {
          if (!alive) return;
          if (u) url = u;
          else failed = true;
        });
      },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  });

  const showIcon = $derived(!can || failed);
</script>

<span class="fth" class:fill bind:this={el} style="--s:{size}px; --r:{radius}px" aria-hidden="true">
  {#if !showIcon && url}
    <img src={url} alt="" class:on={loaded} class:doc={kind === 'pdf'} onload={() => (loaded = true)} onerror={() => (failed = true)} draggable="false" />
  {/if}
  {#if showIcon}
    <span class="ic"><FileIcon {kind} ext={entry.ext} size={fill ? Math.round(size * 0.56) : size} /></span>
  {:else if !loaded && !fill}
    <!-- list size: the file-type icon stands in until the thumbnail decodes, then the image fades over it -->
    <span class="pend"><FileIcon {kind} ext={entry.ext} {size} /></span>
  {:else if !loaded}
    <span class="ph"></span>
  {/if}
  {#if kind === 'video' && loaded && !showIcon && size >= 56}
    <span class="vb"><Icon name="play" size={Math.round(size / 9)} stroke={0} /></span>
  {/if}
</span>

<style>
  .fth {
    position: relative;
    display: grid;
    place-items: center;
    width: var(--s);
    height: var(--s);
    flex: none;
  }
  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    border-radius: var(--r);
    opacity: 0;
    transition: opacity 260ms var(--ease-out);
    box-shadow: 0 0 0 0.5px var(--separator);
  }
  img.doc {
    object-position: top;
    background: #fff;
  }
  .fth:not(.fill) img {
    inset: 3px;
    width: calc(100% - 6px);
    height: calc(100% - 6px);
    border-radius: calc(var(--r) - 2px);
  }
  img.on {
    opacity: 1;
  }
  .ph {
    position: absolute;
    inset: 3px;
    border-radius: calc(var(--r) - 2px);
    background: var(--fill-3);
  }
  .fill .ph {
    inset: 0;
    border-radius: var(--r);
  }
  .ic {
    display: grid;
    place-items: center;
  }
  .pend {
    display: grid;
    place-items: center;
    opacity: 0.7;
  }
  .vb {
    position: absolute;
    left: 7px;
    bottom: 7px;
    display: grid;
    place-items: center;
    padding: 5px;
    border-radius: 50%;
    color: #fff;
    fill: #fff;
    background: rgb(0 0 0 / 0.42);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
  }
  .vb :global(svg) {
    fill: currentColor;
  }
  :global([data-motion='reduce']) img {
    transition: none;
  }
</style>
