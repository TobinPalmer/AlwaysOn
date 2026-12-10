<!--
  App shell: picks the transport (real / ?mock=1), boots the session, then shows either the
  pairing screen (unpaired) or the tabbed navigation stack with the global overlays.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { chooseTransport } from '$lib/core/transport';
  import { session } from '$lib/core/session.svelte';
  import { on } from '$lib/core/live.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { nav } from '$lib/router/router.svelte';
  import { findRoute } from '$lib/router/routes';
  import type { Entry } from '$lib/router/router.svelte';
  import type { AlertEvent } from '$lib/types/core';
  import StackView from '$lib/ui/StackView.svelte';
  import TabBar from '$lib/ui/TabBar.svelte';
  import Toaster from '$lib/ui/Toaster.svelte';
  import ConnectionPill from '$lib/ui/ConnectionPill.svelte';
  import CommandBar from '$lib/ui/CommandBar.svelte';
  import ExplainSheet from '$lib/ui/ExplainSheet.svelte';
  import Layer from '$lib/ui/Layer.svelte';

  let ready = $state(false);

  onMount(async () => {
    try {
      await chooseTransport();
    } catch {
      /* fall back to real */
    }
    await session.boot();
    nav.start();
    ready = true;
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
  <StackView />
  <TabBar />
  <ConnectionPill />
  <Toaster />
  <CommandBar />
  <ExplainSheet />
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
