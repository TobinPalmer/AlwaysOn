<!--
  Thumbnail for an image in clipboard history. Uses `src` when the phone already has the pixels
  (images sent from here, the image on the PC right now), otherwise asks the agent for
  GET /clipboard/history/{id}/thumb (cached per id). Falls back to the image glyph.
    <HistThumb id={r.pcId} src={r.thumb} />
-->
<script lang="ts" module>
  const cache = new Map<string, Promise<string | null>>();
</script>

<script lang="ts">
  import { api } from '$lib/core/api';
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    id?: string;
    src?: string;
    icon?: IconName;
  }
  let { id, src, icon = 'image' }: Props = $props();

  let fetched = $state<string | null>(null);
  let failed = $state(false);

  $effect(() => {
    if (src || !id) return;
    const key = id;
    let p = cache.get(key);
    if (!p) {
      p = api
        .get<Response>(`/clipboard/history/${encodeURIComponent(key)}/thumb`, { query: { size: 160 }, raw: true, retries: 0, timeoutMs: 8000 })
        .then(async (r) => URL.createObjectURL(await r.blob()))
        .catch(() => null);
      cache.set(key, p);
    }
    let live = true;
    p.then((u) => {
      if (!live) return;
      fetched = u;
      failed = !u;
    });
    return () => {
      live = false;
    };
  });

  const shown = $derived(src || fetched);
</script>

<span class="th" class:img={!!shown}>
  {#if shown && !failed}
    <img src={shown} alt="" draggable="false" onerror={() => (failed = true)} />
  {:else}
    <Icon name={icon} size={16} stroke={2} />
  {/if}
</span>

<style>
  .th {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 9px;
    overflow: hidden;
    background: oklch(0.74 0.15 70);
    color: #fff;
  }
  .th.img {
    background: var(--fill-3);
    box-shadow: inset 0 0 0 0.5px var(--separator);
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
</style>
