<!--
  Display (performance/display): every connected monitor (live brightness, refresh rate, HDR,
  60 Hz on battery), the display MUX / Advanced Optimus, and an AI optimizer. Agents that only
  ship GET /display {brightness} get a brightness-only page; capabilities gate each control
  (brightness, display_modes, hdr, gpu_mux).
  Data: topics `display` (superset*), `perf` (gpu_mode, gpu_mode_pending*); GET /display,
  POST /display/brightness {value, monitor*}, /display/refresh*, /display/hdr*,
  /display/auto-refresh*, /display/advanced-optimus*, /perf/gpu-mode, /power/restart.  (* proposed)
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import OfflineBanner from '$lib/ui/OfflineBanner.svelte';
  import MonitorCard from './MonitorCard.svelte';
  import GraphicsCard from './GraphicsCard.svelte';
  import DisplayAssist from './DisplayAssist.svelte';
  import { DisplayCtl, has } from './display.svelte.js';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const ctl = new DisplayCtl();
  let offline = $state(false);
  onMount(() => void ctl.load());

  const anyCap = $derived(has('brightness') || has('display_modes') || has('hdr') || has('gpu_mux'));
  const ready = $derived(!!ctl.cfg);
  const monitors = $derived(has('brightness') || has('display_modes') || has('hdr') ? ctl.monitors : []);
  const dim = $derived(offline || ctl.stale);
  const subtitle = $derived(ctl.monitors.length > 1 ? `${ctl.monitors.length} displays connected` : undefined);
  const aiCtx = $derived({
    topic: 'display',
    title: 'Display',
    data: { monitors: ctl.monitors.map((m) => ({ name: m.name, brightness: m.brightness, hz: m.hz, hdr: m.hdr })), gpu_mode: ctl.gpu },
    followups: ['Why does refresh rate affect battery?', 'Should I use HDR on this OLED?', 'What does dGPU Direct do?'],
  });
</script>

<Page title="Display" {subtitle} onrefresh={() => ctl.load()}>
  <OfflineBanner bind:offline />
  {#if !anyCap}
    <div class="empty">
      <EmptyState icon="screen" title="No display controls" body="This PC’s agent can’t change brightness or display modes. Update AlwaysOn on the PC to get them." />
    </div>
  {:else if !ready && ctl.error}
    <div class="empty">
      <EmptyState icon="warning" tone="warn" title="Couldn’t load displays" body={ctl.error} action={{ label: 'Try Again', onclick: () => void ctl.load() }} />
    </div>
  {:else if !ready}
    <div class="stack" aria-busy="true">
      {#each [0, 1] as i (i)}
        <Card>
          <Skeleton w="45%" h="18px" />
          <div class="skgap"><Skeleton h="44px" r="12px" /></div>
          <div class="skgap"><Skeleton h="32px" r="9px" /></div>
        </Card>
      {/each}
    </div>
  {:else}
    <div class="stack">
      {#if monitors.length}
        {#each monitors as m, i (m.id)}
          <MonitorCard {ctl} {m} disabled={dim} ai={i === 0 ? aiCtx : undefined} />
        {/each}
        {#if ctl.basic}
          <p class="foot">Refresh rate, HDR and external monitors need a newer AlwaysOn agent on the PC.</p>
        {/if}
      {:else if has('brightness')}
        <EmptyState icon="display-off" title="No adjustable display" body="The connected screen doesn’t accept brightness changes from Windows." compact />
      {/if}

      {#if ctl.muxSupported}
        <GraphicsCard {ctl} disabled={dim} />
      {/if}

      {#if !ctl.basic && monitors.length}
        <DisplayAssist {ctl} disabled={dim} />
      {/if}
    </div>
  {/if}
</Page>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
    padding-bottom: var(--sp-6);
  }
  .empty {
    padding-top: 15vh;
  }
  .skgap {
    margin-top: var(--sp-4);
  }
  .foot {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
</style>
