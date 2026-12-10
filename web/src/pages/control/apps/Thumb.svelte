<!--
  Live 16:10 window thumbnail from the agent (`GET /windows/:id/thumb?w=`; JPEG on the real agent).
  Refreshes every `every` ms only while on screen (IntersectionObserver) and the tab is visible;
  new frames cross-fade over the old one. The latest frame per window is cached for the session so
  rows, the long-press lift copy and the preview sheet never flash blank. Falls back to the app
  icon (older agents without the endpoint, closed windows, errors).
-->
<script lang="ts" module>
  import { api, ApiError } from '$lib/core/api';

  const latest = new Map<number, string>();
  const inflight = new Map<string, Promise<string | null>>();
  /** the agent has no thumbnail endpoint: stop asking for the session */
  let missing = $state(false);

  function grab(id: number, w: number): Promise<string | null> {
    const key = `${id}|${w}`;
    const hit = inflight.get(key);
    if (hit) return hit;
    const p = api
      .get<Response>(`/windows/${id}/thumb`, { query: { w }, raw: true, retries: 0, timeoutMs: 8000 })
      .then(async (r) => {
        const url = URL.createObjectURL(await r.blob());
        const old = latest.get(id);
        latest.set(id, url);
        // other instances may still show the old frame for a moment
        if (old) setTimeout(() => URL.revokeObjectURL(old), 15_000);
        return url;
      })
      .catch((e) => {
        if (e instanceof ApiError && (e.status === 501 || e.status === 405 || (e.status === 404 && e.code !== 'not_found'))) missing = true;
        return null;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    id: number;
    /** app icon shown while loading / as fallback */
    icon?: string;
    minimized?: boolean;
    /** refresh period while visible (ms) */
    every?: number;
    /** requested width in px */
    w?: number;
    /** corner radius */
    r?: string;
    class?: string;
    /** start pulling at once instead of waiting for the IntersectionObserver (sheets, overlays) */
    eager?: boolean;
    /**
     * show a shimmer over the last cached frame (or a blurred-icon placeholder) until this
     * instance has its own fresh frame, i.e. while the live preview connects
     */
    connecting?: boolean;
    /** true once a fresh frame has arrived in this instance */
    live?: boolean;
  }
  let {
    id,
    icon,
    minimized = false,
    every = 5000,
    w = 240,
    r = '8px',
    class: cls = '',
    eager = false,
    connecting = false,
    live = $bindable(false),
  }: Props = $props();

  let el = $state<HTMLElement>();
  const cached = () => latest.get(id) ?? null;
  let url = $state<string | null>(cached());
  let under = $state<string | null>(null);
  let visible = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dead = false;
  let failed = $state(false);

  async function pull() {
    clearTimeout(timer);
    if (dead || missing) return;
    if (visible && document.visibilityState === 'visible') {
      const u = await grab(id, w);
      if (dead) return;
      if (u && u !== url) {
        under = url;
        url = u;
      }
      if (u) live = true;
      failed = !u && !url;
    }
    if (visible) timer = setTimeout(pull, every);
  }

  $effect(() => {
    if (!el) return;
    // eager: on screen by definition (inside a sheet the IO can miss the first intersection
    // while the sheet is still transformed off-screen)
    if (eager) {
      visible = true;
      pull();
    }
    const io = new IntersectionObserver(
      ([e]) => {
        const was = visible;
        visible = eager || e.isIntersecting;
        if (visible && !was) pull();
        if (!visible) clearTimeout(timer);
      },
      { rootMargin: '80px' },
    );
    io.observe(el);
    const vis = () => document.visibilityState === 'visible' && visible && pull();
    document.addEventListener('visibilitychange', vis);
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', vis);
      clearTimeout(timer);
    };
  });
  // window id changed (keyed rows normally prevent this, but sheets reuse the instance)
  $effect(() => {
    void id;
    url = latest.get(id) ?? null;
    under = null;
    live = false;
    if (visible) pull();
  });
  onDestroy(() => {
    dead = true;
    clearTimeout(timer);
  });
</script>

<span bind:this={el} class="thumb {cls}" class:min={minimized} class:rm={settings.reducedMotion} style="--r:{r}" aria-hidden="true">
  {#if url && !missing}
    {#if under}<img class="shot" src={under} alt="" draggable="false" />{/if}
    {#key url}<img class="shot fresh" class:stale={connecting && !live} src={url} alt="" draggable="false" onload={() => (under = null)} />{/key}
  {:else if icon && connecting}
    <!-- no cached frame yet: the app's colours (blurred icon) behind its icon, not a flat grey box -->
    <span class="ph wash"><img class="bg" src={icon} alt="" draggable="false" /><img class="ico" src={icon} alt="" draggable="false" /></span>
  {:else if icon}
    <span class="ph" class:loading={!failed && !missing}><img class="ico" src={icon} alt="" draggable="false" /></span>
  {:else}
    <span class="ph" class:loading={!failed && !missing}></span>
  {/if}
  {#if connecting && !live && !failed && !missing}<span class="shimmer"></span>{/if}
</span>

<style>
  .thumb {
    position: relative;
    display: block;
    aspect-ratio: 16 / 10;
    border-radius: var(--r);
    overflow: hidden;
    background: var(--fill-3);
    box-shadow: inset 0 0 0 0.5px var(--separator);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .thumb.min {
    opacity: 0.5;
  }
  .shot {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  .shot.fresh {
    animation: ao-fade-in 320ms var(--ease-out) both;
  }
  .ph {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
  }
  .ph.loading {
    animation: ao-pulse 1.4s ease-in-out infinite;
  }
  .ico {
    width: 38%;
    max-width: 44px;
    aspect-ratio: 1;
    border-radius: 22%;
  }
  :global([data-motion='reduce']) .ph.loading,
  .rm .ph.loading {
    animation: none;
  }
  /* last cached frame while the live one loads: slightly dimmed, brightens when fresh */
  .shot.stale {
    filter: saturate(0.85) brightness(0.9);
  }
  .wash {
    overflow: hidden;
    background: var(--fill-3);
  }
  .wash .bg {
    position: absolute;
    inset: -20%;
    width: 140%;
    height: 140%;
    object-fit: cover;
    filter: blur(36px) saturate(1.4);
    opacity: 0.45;
  }
  .wash .ico {
    position: relative;
    box-shadow: 0 6px 18px rgb(0 0 0 / 0.25);
  }
  /* light sweep while connecting (transform only); a gentle opacity pulse with Reduce Motion */
  .shimmer {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .shimmer::before {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(100deg, transparent 20%, rgb(255 255 255 / 0.22) 50%, transparent 80%);
    animation: ao-shimmer 1.5s var(--ease-in-out, ease-in-out) infinite;
    will-change: transform;
  }
  :global([data-theme='light']) .shimmer::before {
    background: linear-gradient(100deg, transparent 20%, rgb(255 255 255 / 0.45) 50%, transparent 80%);
  }
  :global([data-motion='reduce']) .shimmer::before,
  .rm .shimmer::before {
    transform: none;
    background: rgb(255 255 255 / 0.12);
    animation: ao-pulse 1.6s ease-in-out infinite;
  }
  @media (prefers-reduced-motion: reduce) {
    .shimmer::before {
      transform: none;
      background: rgb(255 255 255 / 0.12);
      animation: ao-pulse 1.6s ease-in-out infinite;
    }
  }
</style>
