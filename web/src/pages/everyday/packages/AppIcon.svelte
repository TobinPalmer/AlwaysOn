<!-- App icon for an update row: `GET /packages/icon?manager=&id=` (the agent resolves it from the winget /
     msstore manifest, the installed exe or the vendor), cached as a blob URL for the session. A tinted
     monogram is the placeholder while it loads and the fallback when there is no icon. -->
<script lang="ts" module>
  import { api } from '$lib/core/api';

  const cache = new Map<string, Promise<string | null>>();
  /** the agent has no /packages/icon (older build): stop asking for the session */
  let missing = false;

  export function iconUrl(manager: string, id: string, size: number): Promise<string | null> {
    if (missing) return Promise.resolve(null);
    const key = `${manager}|${id}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const p = api
      .get<Response>('/packages/icon', { query: { manager, id, size: Math.round(size * 2) }, raw: true, timeoutMs: 15_000 })
      .then(async (r) => URL.createObjectURL(await r.blob()))
      .catch((e: { status?: number; code?: string }) => {
        if (e?.status === 404 && e.code !== 'not_found') missing = true;
        if (e?.status === 501 || e?.status === 405) missing = true;
        return null;
      });
    cache.set(key, p);
    return p;
  }
</script>

<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    manager: string;
    id: string;
    name: string;
    size?: number;
    /** generic glyph instead of a monogram when there's no icon (e.g. Windows Update) */
    glyph?: IconName;
    tone?: 'accent' | 'good' | 'warn' | 'cool' | 'bad' | 'neutral';
    done?: boolean;
  }
  let { manager, id, name, size = 40, glyph, tone, done = false }: Props = $props();

  let url = $state<string | null>(null);
  let failed = $state(false);
  let loaded = $state(false);
  $effect(() => {
    const key = manager + id;
    url = null;
    failed = false;
    loaded = false;
    let live = true;
    void iconUrl(manager, id, size).then((u) => {
      if (!live || key !== manager + id) return;
      if (u) url = u;
      else failed = true;
    });
    return () => (live = false);
  });

  // monogram tint: a stable hue per app name (purples skipped so tiles never read as the AI accent)
  const hue = $derived.by(() => {
    const h = [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 300;
    return h < 265 ? h : h + 60;
  });
  const letter = $derived((name.replace(/^(Microsoft|Google|Mozilla|ASUS|NVIDIA)\s+/i, '').replace(/[^\p{L}\p{N}]/gu, '')[0] ?? '?').toUpperCase());
  const radius = $derived(Math.round(size * 0.27));
</script>

<span class="ai {tone ? `tone-${tone}` : 'auto'}" class:shown={loaded && !failed} style="--s:{size}px;--r:{radius}px;--h:{hue}" aria-hidden="true">
  <!-- the monogram stays under the icon until it has faded in, so a row never shows an empty tile -->
  <span class="mono">
    {#if glyph}<Icon name={glyph} size={Math.round(size * 0.52)} stroke={2} />{:else}{letter}{/if}
  </span>
  {#if url && !failed}
    <img src={url} alt="" draggable="false" onload={() => (loaded = true)} onerror={() => (failed = true)} />
  {/if}
  {#if done}
    <span class="ok"><Icon name="check" size={Math.round(size * 0.3)} stroke={3.2} /></span>
  {/if}
</span>

<style>
  .ai {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: var(--s);
    height: var(--s);
    border-radius: var(--r);
  }
  .mono {
    grid-area: 1 / 1;
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    border-radius: inherit;
    font-family: var(--font-rounded);
    font-size: calc(var(--s) * 0.46);
    font-weight: var(--w-bold);
    background: color-mix(in srgb, var(--tone) 16%, var(--surface));
    color: var(--tone);
  }
  /* hidden only once the icon is fully in (150 ms), so transparent icons don't sit on a letter */
  .shown .mono {
    opacity: 0;
    transition: opacity 0s linear 150ms;
  }
  img {
    grid-area: 1 / 1;
    width: 100%;
    height: 100%;
    border-radius: inherit;
    object-fit: contain;
    opacity: 0;
    transition: opacity 150ms var(--ease-out);
  }
  .shown img {
    opacity: 1;
  }
  :global([data-motion='reduce']) img,
  :global([data-motion='reduce']) .shown .mono {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    img,
    .shown .mono {
      transition: none;
    }
  }
  .ok {
    position: absolute;
    right: -4px;
    bottom: -4px;
    display: grid;
    place-items: center;
    width: calc(var(--s) * 0.48);
    height: calc(var(--s) * 0.48);
    border-radius: 50%;
    background: var(--good);
    color: var(--on-accent);
    box-shadow: 0 0 0 2.5px var(--surface);
    animation: pop var(--dur-spring) var(--spring-smooth) both;
  }
  @keyframes pop {
    from {
      transform: scale(0.9);
      opacity: 0;
    }
  }
  .auto { --tone: oklch(0.76 0.12 var(--h)); }
  :global([data-theme='light']) .auto { --tone: oklch(0.56 0.14 var(--h)); }
  .tone-accent { --tone: var(--accent); }
  .tone-good { --tone: var(--good); }
  .tone-warn { --tone: var(--warn); }
  .tone-cool { --tone: var(--cool); }
  .tone-bad { --tone: var(--bad); }
  .tone-neutral { --tone: var(--label-2); }
</style>
