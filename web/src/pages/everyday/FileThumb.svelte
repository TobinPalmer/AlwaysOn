<!-- Lazy image thumbnail from /files/thumb (blob URL cache), falling back to the file-type icon. -->
<script lang="ts" module>
  import { api } from '$lib/core/api';

  const cache = new Map<string, Promise<string | null>>();
  const MAX = 160;

  /** Blob URL for a thumbnail, de-duplicated and cached for the session. */
  export function thumbUrl(path: string, modified: number | null, size: number): Promise<string | null> {
    const key = `${path}|${modified ?? 0}|${size}`;
    let p = cache.get(key);
    if (!p) {
      p = api
        .get<Response>('/files/thumb', { query: { path, size }, raw: true, timeoutMs: 20_000 })
        .then(async (r) => URL.createObjectURL(await r.blob()))
        .catch(() => {
          cache.delete(key);
          return null;
        });
      cache.set(key, p);
      if (cache.size > MAX) {
        const [k, old] = cache.entries().next().value as [string, Promise<string | null>];
        cache.delete(k);
        void old.then((u) => u && setTimeout(() => URL.revokeObjectURL(u), 30_000));
      }
    }
    return p;
  }
</script>

<script lang="ts">
  import type { FileEntry } from '$lib/types/system';
  import FileIcon from './FileIcon.svelte';
  import { kindOf, thumbable } from './files';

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
  const can = $derived(thumbable(entry));

  $effect(() => {
    if (!can || !el) return;
    const path = entry.path;
    const mod = entry.modified_ms;
    const px = Math.min(1024, Math.max(64, Math.round(size * Math.min(3, devicePixelRatio || 2))));
    let alive = true;
    const io = new IntersectionObserver(
      (es) => {
        if (!es.some((e) => e.isIntersecting)) return;
        io.disconnect();
        void thumbUrl(path, mod, px).then((u) => {
          if (alive) url = u;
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
</script>

<span class="fth" class:fill bind:this={el} style="--s:{size}px; --r:{radius}px" aria-hidden="true">
  {#if can && url}
    <img src={url} alt="" class:on={loaded} onload={() => (loaded = true)} draggable="false" />
  {/if}
  {#if !can || !url || !loaded}
    {#if can}
      <span class="ph"></span>
    {:else}
      <span class="ic"><FileIcon kind={kindOf(entry)} ext={entry.ext} size={fill ? Math.round(size * 0.62) : size} /></span>
    {/if}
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
  :global([data-motion='reduce']) img {
    transition: none;
  }
</style>
