<script lang="ts">
  import { onMount } from 'svelte';
  import Button from '$lib/ui/Button.svelte';
  import { api } from '$lib/core/api';

  type Device = { id: string; name: string };
  type Reward = { available: boolean | null; detail?: string };
  type Result = { reward?: Reward; message?: string; error?: string };
  let { email, store }: { email: string; store?: { street: string; zip: string } } = $props();
  let devices = $state<Device[]>([]);
  let device = $state('');
  let busy = $state('Finding Android devices…');
  let message = $state('');
  let reward = $state<Reward>();
  let visible = $state(false);
  let frame = $state('');
  let path = $derived('/android/instances/' + device);
  let start: { x: number; y: number; pointer: number } | undefined;

  onMount(() => {
    api.get<{ instances: Device[] }>('/android/instances').then(({ instances }) => {
      devices = instances;
      device = instances[0]?.id ?? '';
      if (!device) message = 'Set up an Android emulator with Coffee Bean installed on this computer.';
    }).catch(e => message = e.message).finally(() => busy = '');
  });

  $effect(() => {
    if (!visible || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const url = path + '/screenshot';
    async function refresh() {
      try {
        if (document.hidden || start) return;
        const response = await api.get<Response>(url, { raw: true, retries: 0, signal: controller.signal, query: { t: Date.now() } });
        const blob = await response.blob();
        if (controller.signal.aborted || start) return;
        if (frame) URL.revokeObjectURL(frame);
        frame = URL.createObjectURL(blob);
      } catch {
        if (!controller.signal.aborted) message = 'Screen unavailable. Check the Android connection.';
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 1300);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  });

  onMount(() => () => { if (frame) URL.revokeObjectURL(frame); });

  async function run(action: 'connect' | 'menu' | 'regular') {
    if (busy) return;
    if (action === 'connect') {
      reward = undefined;
      visible = false;
      if (frame) URL.revokeObjectURL(frame);
      frame = '';
    }
    busy = { connect: 'Signing in and checking rewards…', menu: 'Opening pickup menu…', regular: 'Checking size and adding…' }[action];
    message = '';
    try {
      const result = await api.post<Result>('/coffeebean/apk', { device, email, action, street: store?.street ?? '', zip: store?.zip ?? '' }, { timeoutMs: 330000 });
      visible = true;
      if (result.reward) reward = result.reward;
      message = result.error ?? result.message ?? 'Choose Pickup menu to start your order.';
    } catch (e) {
      message = e instanceof Error ? e.message : 'Could not control Coffee Bean.';
    } finally { busy = ''; }
  }

  async function input(body: object) {
    if (busy) return;
    busy = 'Updating…';
    try {
      await api.post(path + '/input', body);
      await new Promise(resolve => setTimeout(resolve, 350));
      message = '';
    } catch (e) { message = e instanceof Error ? e.message : 'Touch failed'; }
    finally { busy = ''; }
  }

  function point(event: PointerEvent) {
    const img = event.currentTarget as HTMLImageElement;
    const rect = img.getBoundingClientRect();
    return {
      x: Math.round((event.clientX - rect.left) * img.naturalWidth / rect.width),
      y: Math.round((event.clientY - rect.top) * img.naturalHeight / rect.height),
      pointer: event.pointerId
    };
  }
  function down(e: PointerEvent) {
    if (busy || !e.isPrimary) return;
    (e.currentTarget as HTMLImageElement).setPointerCapture(e.pointerId);
    start = point(e);
  }
  function up(e: PointerEvent) {
    if (!start || start.pointer !== e.pointerId) return;
    const { x, y } = start;
    start = undefined;
    const end = point(e);
    void input(Math.hypot(end.x-x, end.y-y) > 20
      ? { kind: 'swipe', x, y, end_x: end.x, end_y: end.y, ms: 460 }
      : { kind: 'tap', x, y });
  }
</script>

<section aria-label="Coffee Bean pickup">
  <strong>Order pickup</strong>
  {#if devices.length > 1}
    <select aria-label="Android device" bind:value={device} disabled={!!busy} onchange={() => { visible = false; reward = undefined; message = ''; }}>
      {#each devices as d}<option value={d.id}>{d.name}</option>{/each}
    </select>
  {/if}
  {#if reward}
    <div class="reward">
      <b>Free regular drink</b>
      <span>{reward.available === true ? 'Available' : reward.available === false ? 'None available' : 'Check Rewards + in the app'}</span>
      {#if reward.detail}<small>{reward.detail}</small>{/if}
    </div>
  {/if}
  <div class="controls">
    <Button size="sm" variant={reward ? 'gray' : 'filled'} label={visible ? 'Reconnect' : 'Sign in & check rewards'} disabled={!device || !!busy} onclick={() => run('connect')} />
    {#if reward}<Button size="sm" label="Pickup menu" disabled={!!busy} onclick={() => run('menu')} />{/if}
  </div>
  <small role="status">{busy || message || 'Tap or swipe in the app. Review the pickup store and total before paying.'}</small>
  {#if visible && frame}
    <img src={frame} draggable="false" alt="Live Coffee Bean app" onpointerdown={down} onpointerup={up} onpointercancel={() => start = undefined} />
    <div class="controls">
      <Button size="sm" label="Back" variant="gray" disabled={!!busy} onclick={() => input({ kind: 'key', key: 'BACK' })} />
      <Button size="sm" label="Type" variant="gray" disabled={!!busy} onclick={() => { const text = window.prompt('Enter text for Android'); if (text) void input({ kind: 'text', text }); }} />
      {#if reward}<Button size="sm" label="Add regular" disabled={!!busy} onclick={() => run('regular')} />{/if}
    </div>
    <small>Open a drink before choosing Add regular. Apply rewards and complete checkout in the app.</small>
  {/if}
</section>

<style>
  section { display: grid; gap: 12px; padding: 16px; border-top: 1px solid var(--separator); }
  .controls, .reward { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .reward { border-radius: 12px; background: var(--fill-1); padding: 12px; font-size: var(--fs-subhead); }
  .reward b { margin-right: auto; }
  small { color: var(--label-2); font-size: var(--fs-footnote); line-height: 1.4; }
  img { width: min(100%, 34svh); justify-self: center; border-radius: 12px; touch-action: none; user-select: none; -webkit-touch-callout: none; }
</style>
