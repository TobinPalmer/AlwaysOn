<!--
  App shell: picks the transport (real / ?mock=1), boots the session, then shows either the
  pairing screen (unpaired) or the tabbed navigation stack with the global overlays.
-->
<script lang="ts">
  import { onMount, tick } from 'svelte';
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
  <TabBar />
  <ConnectionPill />
  <Toaster />
  <CommandBar />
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
  .pair-root {
    position: fixed;
    inset: 0;
    overflow: hidden;
    background: var(--bg-grouped);
  }
</style>
