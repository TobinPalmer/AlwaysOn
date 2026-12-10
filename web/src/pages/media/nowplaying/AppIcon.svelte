<!--
  The real icon of the process playing audio: the `windows` topic's icon_url for a window with the
  same exe (or pid), else the agent's `/windows/icon?pid=` PNG. If the PC can't give one (no window,
  404, offline) it falls back to a neutral app glyph — never a guess from the app's name.
  System sounds get the bell. A muted app shows a small speaker.slash badge.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { authedUrl } from '$lib/core/api';
  import type { WindowInfo } from '$lib/types/desktop';

  interface Props {
    app?: string | null;
    pid?: number | null;
    windows?: WindowInfo[];
    muted?: boolean;
    size?: number;
  }
  let { app = null, pid = null, windows = [], muted = false, size = 30 }: Props = $props();

  const system = $derived(!app || app.toLowerCase() === 'system' || !pid);
  const lc = (s: string) => s.toLowerCase().replace(/^.*[\\/]/, '');
  const src = $derived.by(() => {
    if (system) return null;
    const exe = lc(app ?? '');
    const w = windows.find((x) => x.pid === pid) ?? windows.find((x) => lc(x.exe ?? '') === exe);
    const u = w?.icon_url || `/windows/icon?pid=${pid}`;
    if (/^(data:|blob:|https?:)/.test(u)) return u;
    const [path, qs] = u.replace(/^\/api\/v1/, '').split('?');
    const q: Record<string, string | number> = Object.fromEntries(new URLSearchParams(qs ?? ''));
    return authedUrl(path, { ...q, size: Math.round(size * 2) });
  });

  let failed = $state<string | null>(null);
  let loaded = $state<string | null>(null);
  const showImg = $derived(!!src && failed !== src);
</script>

<span class="ai" class:muted class:system class:img={showImg && loaded === src} style="--sz:{size}px" aria-hidden="true">
  {#if showImg}
    <img {src} alt="" width={size} height={size} draggable="false" onload={() => (loaded = src)} onerror={() => (failed = src)} />
  {/if}
  {#if !showImg || loaded !== src}
    <span class="glyph"><Icon name={system ? 'bell' : 'apps'} size={Math.round(size * 0.56)} stroke={2} /></span>
  {/if}
  {#if muted}
    <span class="badge"><Icon name="volume-mute" size={10} stroke={2.6} /></span>
  {/if}
</span>

<style>
  .ai {
    position: relative;
    flex: none;
    width: var(--sz);
    height: var(--sz);
    border-radius: calc(var(--sz) * 0.24);
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--label-2);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .ai.system {
    background: var(--warn);
    color: #fff;
  }
  /* real icons carry their own shape — no tile behind them */
  .ai.img {
    background: transparent;
  }
  .ai > img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    border-radius: inherit;
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .glyph {
    display: grid;
  }
  .muted > img,
  .muted > .glyph {
    opacity: 0.4;
  }
  .ai.system.muted {
    background: color-mix(in srgb, var(--warn) 40%, transparent);
  }
  .badge {
    position: absolute;
    right: -4px;
    bottom: -4px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--bad);
    color: #fff;
    box-shadow: 0 0 0 2px var(--surface);
  }
  :global([data-motion='reduce']) .ai > img {
    animation: none;
  }
</style>
