<script lang="ts">
  import { onMount } from 'svelte';
  import Button from '$lib/ui/Button.svelte';
  import { api, authedUrl } from '$lib/core/api';

  let { device }: { device: string } = $props();
  let busy = $state('');
  let message = $state('');
  let frame = $state('');
  let streaming = $state(true);
  let path = $derived('/android/instances/' + device);
  let start: { x: number; y: number; pointer: number; time: number } | undefined;

  $effect(() => {
    if (busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const url = path + '/screenshot';
    async function refresh() {
      try {
        if (document.hidden || start || streaming) return;
        const response = await api.get<Response>(url, { raw: true, retries: 0, signal: controller.signal, query: { t: Date.now() } });
        const blob = await response.blob();
        if (controller.signal.aborted || start) return;
        if (frame) URL.revokeObjectURL(frame);
        frame = URL.createObjectURL(blob);
      } catch {
        if (!controller.signal.aborted) message = 'Screen unavailable. Check the Android connection.';
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, document.hidden ? 1200 : 260);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  });

  onMount(() => () => { if (frame) URL.revokeObjectURL(frame); });

  async function input(body: object) {
    if (busy) return;
    busy = 'Updating…';
    try {
      await api.post(path + '/input', body);
      message = '';
    } catch (e) { message = e instanceof Error ? e.message : 'Touch failed'; }
    finally { busy = ''; }
  }

  function point(event: PointerEvent) {
    const img = event.currentTarget as HTMLImageElement | HTMLVideoElement;
    const rect = img.getBoundingClientRect();
    const width = ('videoWidth' in img ? img.videoWidth : img.naturalWidth) || 540;
    const height = ('videoHeight' in img ? img.videoHeight : img.naturalHeight) || 960;
    return {
      x: Math.round((event.clientX - rect.left) * width / rect.width),
      y: Math.round((event.clientY - rect.top) * height / rect.height),
      pointer: event.pointerId
    };
  }
  function down(e: PointerEvent) {
    if (busy || !e.isPrimary) return;
    e.preventDefault();
    (e.currentTarget as HTMLImageElement | HTMLVideoElement).setPointerCapture(e.pointerId);
    start = { ...point(e), time: performance.now() };
  }
  function up(e: PointerEvent) {
    if (!start || start.pointer !== e.pointerId) return;
    const { x, y, time } = start;
    start = undefined;
    const end = point(e);
    const distance = Math.hypot(end.x-x, end.y-y);
    const elapsed = Math.max(60, Math.min(700, Math.round(performance.now() - time)));
    void input(distance > 20
      ? { kind: 'swipe', x, y, end_x: end.x, end_y: end.y, ms: elapsed }
      : { kind: 'tap', x, y });
  }
</script>
<div class="screen">
  {#if message}<small>{message}</small>{/if}
  {#if streaming}
    <div class="frame"><video src={authedUrl(path + '/stream')} autoplay muted playsinline controls={false} onerror={() => streaming = false} onended={() => streaming = false} aria-label="Live Coffee Bean app"></video><div class="gesture-layer" role="application" aria-label="Android touch surface" onpointerdown={down} onpointerup={up} onpointercancel={() => start = undefined}></div></div>
    <div class="controls"><Button size="sm" label="Back" variant="gray" disabled={!!busy} onclick={() => input({ kind: 'key', key: 'BACK' })} /></div>
  {:else if frame}
    <img src={frame} draggable="false" alt="Live Coffee Bean app" onpointerdown={down} onpointerup={up} onpointercancel={() => start = undefined} />
    <div class="controls">
      <Button size="sm" label="Back" variant="gray" disabled={!!busy} onclick={() => input({ kind: 'key', key: 'BACK' })} />
    </div>
  {/if}
</div>
<style>
  .screen { display: grid; gap: 10px; }
  .controls { display: flex; justify-content: center; gap: 8px; }
  img { width: min(100%, 41svh); justify-self: center; border-radius: 12px; touch-action: none; user-select: none; -webkit-touch-callout: none; }
  video { width: min(100%, 41svh); justify-self: center; border-radius: 12px; touch-action: none; user-select: none; background: #111; }
  .frame { position: relative; width: min(100%, 41svh); aspect-ratio: 9 / 16; justify-self: center; background: #111; border-radius: 12px; overflow: hidden; }
  .frame video { display: block; width: 100%; height: 100%; object-fit: contain; }
  .gesture-layer { position: absolute; inset: 0; touch-action: none; }
</style>
