<!--
  App shell: picks the transport (real / ?mock=1), boots the session, then shows either the
  pairing screen (unpaired) or the tabbed navigation stack with the global overlays.
  Public / onboarding routes (routes.ts `public: true`, e.g. pair?preview=success while paired) get
  the whole screen: the tab bar is hidden and the command bar isn't mounted. Every navigation resets
  the tab bar's base mode (pages use the scoped `tabbar.request()` to keep it hidden).
  Mini player: while something is playing, the Now Playing bar floats just above the tab bar on the
  Home and More tab roots; html[data-ao-mini] grows that tab's bottom inset so content clears it.
-->
<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { recordVisit } from '$lib/core/stats.svelte.js';
  import { chooseTransport } from '$lib/core/transport';
  import { session } from '$lib/core/session.svelte.js';
  import { on } from '$lib/core/live.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { findRoute } from '$lib/router/routes';
  import type { Entry } from '$lib/router/router.svelte.js';
  import type { AlertEvent } from '$lib/types/core';
  import StackView from '$lib/ui/StackView.svelte';
  import TabBar from '$lib/ui/TabBar.svelte';
  import Toaster from '$lib/ui/Toaster.svelte';
  import ConnectionPill from '$lib/ui/ConnectionPill.svelte';
  import CommandBar from '$lib/ui/CommandBar.svelte';
  import ExplainSheet from '$lib/ui/ExplainSheet.svelte';
  import Layer from '$lib/ui/Layer.svelte';
  import { computers } from '$lib/core/computers.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { tabbar } from '$lib/ui/tabbar.svelte.js';
  import { fly } from 'svelte/transition';
  import MiniPlayer from './pages/media/nowplaying/MiniPlayer.svelte';
  import type { NowPlaying } from './pages/media/nowplaying/types';
  import Computers from './pages/core/computers/Computers.svelte';
  import ComputerDrawer from './pages/core/computers/ComputerDrawer.svelte';
  import AddComputerSheet from './pages/core/computers/AddComputerSheet.svelte';

  let ready = $state(false);
  /** transport chosen + computers registry loaded (the Computers screen can paint before /info answers) */
  let registry = $state(false);

  onMount(async () => {
    try {
      await chooseTransport();
    } catch {
      /* fall back to real */
    }
    computers.init();
    registry = true;
    await session.boot();
    nav.start();
    ready = true;
  });

  let lastVisit = '';
  $effect(() => {
    const entry = nav.current;
    if (!ready || session.state !== 'paired' || !entry || entry.route.public) return;
    const visit = computers.epoch + '/' + entry.key;
    if (lastVisit === visit) return;
    lastVisit = visit;
    untrack(() => recordVisit(entry.route.path));
  });

  // iOS standalone PWAs can scroll the outer document when opening the keyboard or resuming,
  // shifting position:fixed/top bars off-screen and lifting bottom bars. Keep window at (0, 0).
  $effect(() => {
    if (typeof window === 'undefined') return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const snap = () => {
      if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
    };
    const schedule = () => {
      snap();
      clearTimeout(t);
      t = setTimeout(snap, 60);
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        snap();
        setTimeout(snap, 140);
      }
    };
    window.addEventListener('focusin', schedule, true);
    window.addEventListener('focusout', schedule, true);
    window.visualViewport?.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('scroll', schedule);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearTimeout(t);
      window.removeEventListener('focusin', schedule, true);
      window.removeEventListener('focusout', schedule, true);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', schedule);
      document.removeEventListener('visibilitychange', onVis);
    };
  });

  /** Switching computers: the fresh page stack slides in from the side of the list it came from. */
  $effect(() => {
    const epoch = computers.epoch;
    if (epoch === 0) return;
    const dir = computers.direction;
    tick().then(() => {
      const el = document.querySelector<HTMLElement>('.stack');
      if (!el?.animate) return;
      const reduce = settings.reducedMotion;
      el.animate(
        reduce
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [
              { opacity: 0, transform: `translate3d(${dir * 36}px,0,0) scale(0.985)` },
              { opacity: 1, offset: 0.55 },
              { opacity: 1, transform: 'none' },
            ],
        { duration: reduce ? 200 : 480, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
      );
    });
  });

  // Agent-wide alerts (miner crashed, updates done, thermal throttle…) → toasts.
  $effect(() => {
    if (session.state !== 'paired') return;
    return on<AlertEvent>('alert', (a) => {
      if (!a?.title) return;
      const opts = { detail: a.body };
      if (a.level === 'error') toast.error(a.title, opts);
      else if (a.level === 'warning' || a.level === 'warn') toast.warning(a.title, opts);
      else if (a.level === 'success') toast.success(a.title, opts);
      else toast.show(a.title, { ...opts, icon: 'bell' });
    });
  });

  // ── public routes own the screen: no tab bar, no command bar ──
  const isPublic = $derived(session.state === 'paired' && !!nav.current?.route.public);
  $effect(() => {
    if (isPublic) return tabbar.request('hidden');
  });
  // a page's imperative setMode() shouldn't leak into the next screen
  $effect(() => {
    void nav.current?.key;
    tabbar.setMode('visible');
  });

  // ── mini player above the tab bar on the Home / More roots ──
  const mediaT = topic<NowPlaying>('media');
  const miniTab = $derived.by(() => {
    if (!ready || session.state !== 'paired' || isPublic || nav.depth !== 0) return null;
    const t = nav.activeTab;
    if (t !== 'home' && t !== 'more') return null;
    if (tabbar.mode !== 'visible' || (caps.known && !caps.has('media'))) return null;
    return t;
  });
  // only subscribe to `media` while the dock could show (short-circuits before .value)
  const mini = $derived(miniTab && mediaT.value?.active && mediaT.value?.title ? miniTab : null);
  $effect(() => {
    const el = document.documentElement;
    if (mini) el.setAttribute('data-ao-mini', mini);
    else el.removeAttribute('data-ao-mini');
  });
  $effect(() => () => document.documentElement.removeAttribute('data-ao-mini'));

  function pairParams(): Record<string, string> {
    const q = location.hash.split('?')[1] ?? '';
    const p: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(q)) if (k !== 'mock') p[k] = v;
    return p;
  }

  // svelte-ignore state_referenced_locally
  const pairEntry: Entry = { key: -1, route: findRoute('pair')!, params: pairParams() };
</script>

{#if !ready || session.state === 'booting'}
  <div class="boot" aria-busy="true"></div>
{:else if session.state === 'unpaired'}
  <div class="pair-root">
    <Layer entry={pairEntry} prevTitle={null} active />
  </div>
  <Toaster tabbar={false} />
{:else}
  {#key computers.epoch}
    <StackView />
  {/key}
  {#if mini}
    <div class="mini-dock" transition:fly={{ y: 24, duration: settings.reducedMotion ? 0 : 280 }}>
      <MiniPlayer />
    </div>
  {/if}
  <TabBar />
  <ConnectionPill />
  <Toaster tabbar={!isPublic} />
  {#if !isPublic}
    <CommandBar />
  {/if}
  <ExplainSheet />
  <ComputerDrawer />
{/if}

{#if registry}
  {#if computers.overview && session.state !== 'unpaired'}
    <Computers />
  {/if}
  <AddComputerSheet />
{/if}

<style>
  .boot {
    position: fixed;
    inset: 0;
    background: var(--bg-grouped);
  }
  .mini-dock {
    position: absolute;
    left: 0;
    right: 0;
    bottom: calc(var(--tabbar-h) + var(--tabbar-bottom) + 8px);
    z-index: var(--z-tabbar);
    width: min(calc(100% - 2 * 14px), 440px);
    margin: 0 auto;
  }
  /* the tab showing the dock scrolls its content clear of it (Page pads by --tabbar-inset) */
  :global(html[data-ao-mini='home'] .tab[data-tab='home']),
  :global(html[data-ao-mini='more'] .tab[data-tab='more']) {
    --tabbar-inset: calc(var(--tabbar-h) + var(--tabbar-bottom) + 64px);
  }
  /* toasts rise above the dock instead of covering it */
  :global(html[data-ao-mini] .toaster.above-tabbar) {
    bottom: calc(var(--tabbar-h) + var(--tabbar-bottom) + 76px);
  }
  .pair-root {
    position: fixed;
    inset: 0;
    overflow: hidden;
    background: var(--bg-grouped);
  }
</style>
