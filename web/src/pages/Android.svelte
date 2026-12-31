<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { api, authedUrl } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  type Instance = { id: string; name: string; avd: string; serial?: string; android_id: string; running: boolean; salt_straw_installed: boolean };
  let instances = $state<Instance[]>([]);
  let loading = $state(false);
  let creating = $state(false);
  let resetting = $state<string | null>(null);
  let selected = $state<string | null>(null);
  let tick = $state(0);
  let fullscreen = $state<string | null>(null);
  let streaming = $state<Record<string, boolean>>({});
  let start: {x:number; y:number; time:number; pointer:number} | null = null;

  async function refresh() {
    loading = true;
    try { instances = (await api.get<{ instances: Instance[] }>('/android/instances')).instances; }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Could not load Android simulators'); }
    finally { loading = false; }
  }
  async function create() {
    creating = true;
    try {
      const i = await api.post<Instance>('/android/instances', { name: `Android clone ${instances.length + 1}`, install_salt_straw: true }, {timeoutMs: 300000});
      instances = [i, ...instances]; selected = i.id; toast.show('Fresh Android simulator created', { kind: 'success' });
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not create simulator'); }
    finally { creating = false; }
  }
  async function action(i: Instance, path: string) {
    try { const updated = await api.post<Instance>(`/android/instances/${i.id}/${path}`, {}, {timeoutMs: 110000}); instances = instances.map(x => x.id === i.id ? updated : x); }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Simulator action failed'); }
  }
  async function remove(i: Instance) {
    if (!window.confirm(`Delete ${i.name} and all its files?`)) return;
    try { await api.del(`/android/instances/${i.id}`); instances = instances.filter(x => x.id !== i.id); if (selected === i.id) selected = null; }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Could not delete simulator'); }
  }
  async function reset(i: Instance) {
    if (!window.confirm(`Reset ${i.name} completely? This permanently removes apps, accounts, cookies, downloads, and settings.`)) return;
    resetting = i.id;
    try {
      toast.show('Reset started. The device will return when clean and ready.', { kind: 'success' });
      const updated = await api.post<Instance>(`/android/instances/${i.id}/reset`, { confirmation: 'RESET_DEVICE_DATA' }, { timeoutMs: 300000 });
      instances = instances.map(x => x.id === i.id ? updated : x);
      selected = i.id;
      toast.show(`${i.name} is back online and ready`, { kind: 'success' });
      tick += 1;
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not reset simulator'); await refresh(); }
    finally { resetting = null; }
  }
  function point(event: PointerEvent) {
    const img = event.currentTarget as HTMLImageElement | HTMLVideoElement;
    const rect = img.getBoundingClientRect();
    const width = ('videoWidth' in img ? img.videoWidth : img.naturalWidth) || 540;
    const height = ('videoHeight' in img ? img.videoHeight : img.naturalHeight) || 960;
    const x = Math.max(0, Math.min(width-1, Math.floor((event.clientX-rect.left)*width/rect.width)));
    const y = Math.max(0, Math.min(height-1, Math.floor((event.clientY-rect.top)*height/rect.height)));
    return {x,y};
  }
  function down(event: PointerEvent) {
    const img = event.currentTarget as HTMLImageElement;
    if (!event.isPrimary) return;
    event.preventDefault();
    img.setPointerCapture(event.pointerId);
    start = {...point(event), time:performance.now(), pointer:event.pointerId};
  }
  async function tap(i: Instance, event: PointerEvent) {
    if (!start || event.pointerId !== start.pointer) return;
    const {x,y,time} = start;
    start = null;
    const end = point(event);
    const ms = Math.round(performance.now()-time);
    const body = ms > 450 || Math.hypot(end.x-x,end.y-y)>16
      ? {kind:'swipe',x,y,end_x:end.x,end_y:end.y,ms} : {kind:'tap',x,y};
    try { await api.post(`/android/instances/${i.id}/input`, body); tick += 1; }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Could not send touch input'); }
  }
  async function typeText(i: Instance) {
    const text = window.prompt('Type on Android');
    if (text == null) return;
    try { await api.post(`/android/instances/${i.id}/input`, { kind: 'text', text }); tick += 1; }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Could not send text'); }
  }
  async function key(i: Instance, value: string) {
    try { await api.post(`/android/instances/${i.id}/input`, { kind: 'key', key: value }); tick += 1; }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Could not send key'); }
  }
  function full(i: Instance) {
    fullscreen = fullscreen === i.id ? null : i.id;
  }
  $effect(() => {
    if (!instances.some(i => i.running)) return;
    const timer = setInterval(() => { if (!document.hidden && !start) tick += 1; }, 280);
    return () => clearInterval(timer);
  });
  $effect(() => { refresh(); });
</script>

<Page title="Android Simulator" subtitle="Fast, disposable Android clones with all four template apps" onrefresh={refresh}>
  {#snippet actions()}<Button round icon="plus" label="New simulator" loading={creating} onclick={create} />{/snippet}
  <p class="intro">Each simulator starts from the clean template set. Reset removes all user data and reinstalls Coffee Bean, Salt & Straw, MobileRun Portal, and Insomnia Cookies. Delete removes the simulator entirely.</p>
  {#if loading && !instances.length}<EmptyState title="Loading simulators…" />
  {:else if !instances.length}<EmptyState title="No Android simulators" body="Create one to get a fresh device." />
    <div class="empty-action"><Button label="Create simulator" onclick={create} /></div>
  {:else}
    <ListGroup header="Devices">
      {#each instances as i (i.id)}
        <ListRow icon="devices" title={i.name} subtitle={i.running ? `Running · ${i.serial ?? 'connecting'}` : 'Stopped'}>
          {#snippet accessory()}<Button size="sm" variant={i.running ? 'gray' : 'tinted'} label={i.running ? 'Stop' : 'Start'} onclick={() => action(i, i.running ? 'stop' : 'start')} />{/snippet}
        </ListRow>
        {#if i.running}
          <div class="screen-card" class:fullscreen={fullscreen === i.id}>
            {#if streaming[i.id] !== false}
              <div class="stream-frame"><video src={authedUrl(`/android/instances/${i.id}/stream`)} autoplay muted playsinline controls={false} onerror={() => streaming = {...streaming, [i.id]: false}} onended={() => streaming = {...streaming, [i.id]: false}} draggable="false" aria-label={`${i.name} screen`}></video><div class="gesture-layer" role="application" aria-label={`${i.name} touch surface`} onpointerdown={down} onpointercancel={() => start = null} onpointerup={(e) => tap(i, e)}></div></div>
            {:else}
              <img draggable="false" onpointerdown={down} onpointercancel={() => start = null} onpointerup={(e) => tap(i, e)} src={authedUrl(`/android/instances/${i.id}/screenshot`, { t: tick })} alt={`${i.name} screen`} />
            {/if}
            <div class="controls"><Button size="sm" variant="gray" label="Refresh" onclick={() => tick += 1} /><Button size="sm" variant="tinted" label={fullscreen === i.id ? "Exit" : "Full screen"} onclick={() => full(i)} /><Button size="sm" variant="gray" label="Text" onclick={() => typeText(i)} /><Button size="sm" variant="gray" label="Back" onclick={() => key(i, 'BACK')} /><Button size="sm" variant="destructive" loading={resetting === i.id} label="Reset device" onclick={() => reset(i)} /><Button size="sm" variant="destructive" label="Delete" onclick={() => remove(i)} /></div>
          </div>
        {:else}<div class="device-meta">Android ID <code>{i.android_id}</code> · {i.salt_straw_installed ? 'All templates installed' : 'Template installation incomplete'} <span class="stopped-actions"><Button size="sm" variant="tinted" loading={resetting === i.id} label="Reset device" onclick={() => reset(i)} /><Button size="sm" variant="plain" label="Delete" onclick={() => remove(i)} /></span></div>{/if}
      {/each}
    </ListGroup>
  {/if}
</Page>

<style>
  .intro { color: var(--label-2); margin: 0 4px 16px; }
  .screen-card { margin: -8px 0 14px; padding: 0 14px 12px; }
  .screen-card img { display: block; width: auto; height: auto; margin: auto; max-width: 100%; max-height: 54dvh; object-fit: contain; border-radius: 14px; background: #111; touch-action: none; cursor: pointer; }
  .screen-card video { display: block; width: auto; height: auto; margin: auto; max-width: 100%; max-height: 54dvh; object-fit: contain; border-radius: 14px; background: #111; touch-action: none; cursor: pointer; }
  .stream-frame { position: relative; width: min(100%, 540px); aspect-ratio: 9 / 16; max-height: 54dvh; margin: auto; background: #111; border-radius: 14px; overflow: hidden; }
  .stream-frame video { width: 100%; height: 100%; object-fit: contain; }
  .gesture-layer { position: absolute; inset: 0; touch-action: none; }
  .screen-card.fullscreen { position: fixed; inset: 0; z-index: 100; margin: 0; padding: max(12px, env(safe-area-inset-top)) 8px max(12px, env(safe-area-inset-bottom)); background: #000; display: grid; place-items: center; }
  .screen-card.fullscreen img { max-height: calc(100dvh - 170px); max-width: 96vw; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; margin-top: 8px; }
  .device-meta { margin: -8px 14px 14px; color: var(--label-2); font-size: var(--fs-footnote); }
  .stopped-actions { display: inline-flex; gap: 8px; margin-left: 8px; vertical-align: middle; }
  code { font-family: ui-monospace, SFMono-Regular, monospace; }
</style>
