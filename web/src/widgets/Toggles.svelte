<!--
  Quick controls: the four things you reach for most, as Control-Center circles.
  Optimistic: the tile flips instantly, rolls back with a toast if the PC says no.
-->
<script lang="ts">
  import Tile from '$lib/ui/Tile.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { optimistic, runAction } from '$lib/core/actions';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import type { PerfState, PowerState } from '$lib/types/system';
  import type { AudioState } from '$lib/types/desktop';
  import type { WidgetProps } from './index';

  // single size (full width); accepts the registry props so Home can pass them uniformly
  let _props: WidgetProps = $props();

  const power = topic<PowerState>('power');
  const audio = topic<AudioState>('audio');
  const perf = topic<PerfState>('perf');

  const awake = $derived(!!power.value?.keep_awake.active);
  const muted = $derived(!!audio.value?.muted);
  const silent = $derived(perf.value?.mode === 'silent');
  let locking = $state(false);

  async function lock() {
    locking = true;
    try {
      await api.post('/power/lock');
      haptic('success');
      toast.success('PC locked');
    } catch (e) {
      toast.error(e);
    } finally {
      locking = false;
    }
  }

  function setAwake(on: boolean) {
    optimistic({
      apply: () => power.patch((p) => ({ ...p, keep_awake: { ...p.keep_awake, active: on, since_ms: on ? Date.now() : null } })),
      rollback: () => power.patch((p) => ({ ...p, keep_awake: { ...p.keep_awake, active: !on } })),
      run: () => api.post('/power/keep-awake', { enabled: on }),
    });
  }

  function setMuted(on: boolean) {
    optimistic({
      apply: () => audio.patch((a) => ({ ...a, muted: on })),
      rollback: () => audio.patch((a) => ({ ...a, muted: !on })),
      run: () => api.post('/audio/mute', { muted: on }),
    });
  }

  function setSilent(on: boolean) {
    const prev = perf.value?.mode ?? 'balanced';
    const next = on ? 'silent' : prev === 'silent' ? 'balanced' : prev;
    optimistic({
      apply: () => perf.patch((p) => ({ ...p, mode: next })),
      rollback: () => perf.patch((p) => ({ ...p, mode: prev })),
      run: () => runAction('perf.set_mode', { mode: next }, { silent: true }),
    });
  }
</script>

<div class="row" role="group" aria-label="Quick controls">
  <div class="c"><Tile shape="circle" icon="lock" title="Lock" toggle={false} busy={locking} haptic="medium" onclick={lock} /></div>
  <div class="c">
    <Tile shape="circle" icon={awake ? 'sun' : 'moon'} title="Keep Awake" on={awake} tint="warn" onclick={() => setAwake(!awake)} />
  </div>
  <div class="c">
    <Tile shape="circle" icon={muted ? 'volume-mute' : 'volume'} title={muted ? 'Muted' : 'Sound'} on={muted} tint="bad" onclick={() => setMuted(!muted)} />
  </div>
  <div class="c">
    <Tile shape="circle" icon="fan" title="Silent" on={silent} tint="cool" disabled={!perf.value?.modes.includes('silent')} onclick={() => setSilent(!silent)} />
  </div>
</div>

<style>
  .row {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    padding: var(--sp-3) var(--sp-2) var(--sp-2);
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .c {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
  }
</style>
