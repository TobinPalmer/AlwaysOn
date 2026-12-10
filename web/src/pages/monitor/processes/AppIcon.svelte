<!--
  An app's icon chip: the real icon (GET /processes/icons, cached) when the agent has one, else the
  recognisable glyph or the initial on a tinted square. The chip box never changes size, so an icon
  arriving later fades in over the fallback without moving anything. Rows only ask for their icon
  once they scroll near the screen.
  Well-known apps (Steam, Discord, Spotify, Chrome, VS Code, Teams, Slack, Zoom, OneDrive) fall back
  to a built-in brand mark (brands.ts) instead of a generic glyph, matched on the exe or the title.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { glyph } from './model';
  import { appIcon } from './icons.svelte.js';
  import { brandIcon } from './brands';

  interface Props {
    /** exe name ("chrome.exe") */
    name: string;
    /** text the monogram comes from (friendly title) */
    title: string;
    /** data: URL from the list entry, if the agent sent one */
    inline?: string | null;
    size?: number;
  }
  let { name, title, inline = null, size = 34 }: Props = $props();

  let el = $state<HTMLElement>();
  let near = $state(false);
  $effect(() => {
    if (near || !el) return;
    if (typeof IntersectionObserver === 'undefined') {
      near = true;
      return;
    }
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        near = true;
        io.disconnect();
      }
    }, { rootMargin: '240px 0px' });
    io.observe(el);
    return () => io.disconnect();
  });

  const src = $derived(appIcon(name, { inline, load: near }));
  const g = $derived(glyph(name));
  let loadedSrc = $state<string | null>(null);
  let failedSrc = $state<string | null>(null);
  const loaded = $derived(!!src && loadedSrc === src);
  const radius = $derived(Math.round(size * 0.265));
  const showImg = $derived(!!src && failedSrc !== src);
  const brand = $derived(brandIcon(name) ?? brandIcon(title));
</script>

<span bind:this={el} class="chip tint-{(showImg && loaded) || brand ? 'none' : g.tint}" style="width:{size}px;height:{size}px;border-radius:{radius}px" aria-hidden="true">
  {#if !(showImg && loaded)}
    {#if brand}<img class="img on" src={brand} alt="" width={size} height={size} />{:else if g.icon}<Icon name={g.icon} size={Math.round(size * 0.53)} stroke={size > 40 ? 1.9 : 2} />{:else}<span class="initial" style="font-size:{Math.round(size * 0.47)}px">{title.charAt(0).toUpperCase()}</span>{/if}
  {/if}
  {#if showImg}
    <img class="img" class:on={loaded} {src} alt="" width={size} height={size} decoding="async" onload={() => (loadedSrc = src)} onerror={() => (failedSrc = src)} />
  {/if}
</span>

<style>
  .chip {
    position: relative;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    overflow: hidden;
    transition: background-color 200ms;
  }
  .img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    opacity: 0;
    transition: opacity 220ms var(--ease-out);
  }
  .img.on {
    opacity: 1;
  }
  .initial {
    font-family: var(--font-rounded);
    font-weight: var(--w-bold);
    line-height: 1;
  }
  .tint-none {
    background: transparent;
  }
  .tint-accent {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tint-good {
    background: color-mix(in oklch, var(--good) 18%, transparent);
    color: var(--good);
  }
  .tint-warn {
    background: color-mix(in oklch, var(--warn) 18%, transparent);
    color: var(--warn);
  }
  .tint-bad {
    background: color-mix(in oklch, var(--bad) 18%, transparent);
    color: var(--bad);
  }
  .tint-cool {
    background: color-mix(in oklch, var(--cool) 18%, transparent);
    color: var(--cool);
  }
  .tint-neutral {
    background: var(--fill);
    color: var(--label-2);
  }
</style>
