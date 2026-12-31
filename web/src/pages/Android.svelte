<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import AndroidScreen from './android/AndroidScreen.svelte';
  import { devices, createDevice, resetDevice, confirmReset, type Device as Instance } from './android/device';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  let instances = $state<Instance[]>([]);
  let loading = $state(false);
  let creating = $state(false);
  let resetting = $state<string | null>(null);
  async function refresh() {
    loading = true;
    try { instances = await devices(); }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Could not load Android simulators'); }
    finally { loading = false; }
  }
  async function create() {
    creating = true;
    try {
      const i = await createDevice(`Android clone ${instances.length + 1}`);
      instances = [i, ...instances]; toast.show('Fresh Android simulator created', { kind: 'success' });
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not create simulator'); }
    finally { creating = false; }
  }
  async function action(i: Instance, path: string) {
    try { const updated = await api.post<Instance>(`/android/instances/${i.id}/${path}`, {}, {timeoutMs: 150000}); instances = instances.map(x => x.id === i.id ? updated : x); }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Simulator action failed'); }
  }
  async function remove(i: Instance) {
    if (!window.confirm(`Delete ${i.name} and all its files?`)) return;
    try { await api.del(`/android/instances/${i.id}`); instances = instances.filter(x => x.id !== i.id); }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Could not delete simulator'); }
  }
  async function reset(i: Instance) {
    if (!confirmReset(i)) return;
    resetting = i.id;
    try {
      toast.show('Reset started. The device will return when clean and ready.', { kind: 'success' });
      const updated = await resetDevice(i);
      instances = instances.map(x => x.id === i.id ? updated : x);
      toast.show(`${i.name} is back online and ready`, { kind: 'success' });
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not reset simulator'); await refresh(); }
    finally { resetting = null; }
  }
  $effect(() => { refresh(); });
</script>

<Page title="Android Simulator" subtitle="Remote touch and keyboard" onrefresh={refresh}>
  {#snippet actions()}<Button round icon="plus" label="New simulator" loading={creating} onclick={create} />{/snippet}
  <p class="intro">Each simulator starts from the clean template set. Reset removes all user data and reinstalls Coffee Bean, Salt & Straw, MobileRun Portal, and Insomnia Cookies. Delete removes the simulator entirely.</p>
  {#if loading && !instances.length}<EmptyState title="Loading simulators…" />
  {:else if !instances.length}<EmptyState title="No Android simulators" body="Create one to get a fresh device." />
    <div class="empty-action"><Button label="Create simulator" onclick={create} /></div>
  {:else}
    <ListGroup header="Devices">
      {#each instances as i (i.id)}
        <ListRow icon="devices" title={i.name} subtitle={i.running ? `Running · ${i.serial ?? 'connecting'}` : 'Stopped'}>
          {#snippet accessory()}<Button size="sm" disabled={!!resetting} variant={i.running ? 'gray' : 'tinted'} label={i.running ? 'Stop' : 'Start'} onclick={() => action(i, i.running ? 'stop' : 'start')} />{/snippet}
        </ListRow>
        {#if resetting === i.id}
          <p class="intro" role="status">Resetting {i.name}…</p>
        {:else if i.running}
          <AndroidScreen device={i} reset={() => reset(i)} />
          <div class="delete"><Button size="sm" variant="plain" label="Delete simulator" onclick={() => remove(i)} /></div>
        {:else}<div class="device-meta">Android ID <code>{i.android_id}</code> · {i.salt_straw_installed ? 'All templates installed' : 'Template installation incomplete'} <span class="stopped-actions"><Button size="sm" variant="tinted" loading={resetting === i.id} label="Reset device" onclick={() => reset(i)} /><Button size="sm" variant="plain" label="Delete" onclick={() => remove(i)} /></span></div>{/if}
      {/each}
    </ListGroup>
  {/if}
</Page>

<style>
  .intro { color: var(--label-2); margin: 0 4px 16px; }
  .delete { text-align:center; padding-bottom:12px; }
  .device-meta { margin: -8px 14px 14px; color: var(--label-2); font-size: var(--fs-footnote); }
  .stopped-actions { display: inline-flex; gap: 8px; margin-left: 8px; vertical-align: middle; }
  code { font-family: ui-monospace, SFMono-Regular, monospace; }
</style>
