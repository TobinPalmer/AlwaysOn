<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { getLayer } from '$lib/router/layer';
  import { api, wsUrl } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { tabbar } from '$lib/ui/tabbar.svelte.js';
  import Button from '$lib/ui/Button.svelte';
  import { resetNotice, type Device } from './device';

  let { device, reset, email, fullscreen = $bindable(false), fullscreenHeader, onEmailTyped, accountAction, onScreenTap, typing = false }: {
    device: Device; reset: () => void; email?: string; fullscreen?: boolean; fullscreenHeader?: Snippet;
    onEmailTyped?: () => void; accountAction?: Snippet<[boolean]>;
    onScreenTap?: (x: number, y: number) => void; typing?: boolean;
  } = $props();
  let editor: HTMLDialogElement;
  let field: HTMLInputElement;
  let sending = $state(false);

  async function sendText(e: SubmitEvent) {
    e.preventDefault();
    if (!field.value || sending || typing) return;
    sending = true;
    try {
      if (await input({ kind: 'text', text: field.value })) editor.close();
    } finally { sending = false; }
  }
  let toolsOpen = $state(false);
  let path = $derived('/android/instances/' + device.id);
  const layer = getLayer();
  let visible = $state(!document.hidden);
  let connected = $state(false);
  let status = $state('');
  let retry = $state(0);
  let screen: HTMLCanvasElement;
  let socket: WebSocket | undefined;
  let disposed = false;
  let moveFrame = 0;
  type Finger = { id: number; x: number; y: number };
  const fingers = new Map<number, Finger>();
  let tap: { id: number; x: number; y: number; time: number } | undefined;
  let fallback: { x: number; y: number; time: number; id: number } | undefined;

  onMount(() => {
    const onVisibility = () => visible = !document.hidden;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !editor.open) fullscreen = false; };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('keydown', onKey);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('keydown', onKey);
    };
  });
  $effect(() => {
    if (fullscreen && layer?.active) return tabbar.request('hidden');
  });

  $effect(() => {
    void retry;
    if (!visible || layer?.active === false) return;
    const base = path;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let poll: ReturnType<typeof setTimeout>;
    let serial = 0;
    let drawn = 0;
    let ready = false;
    connected = false;
    status = 'Connecting…';

    async function paint(blob: Blob) {
      const n = ++serial;
      const image = await createImageBitmap(blob);
      try {
        if (signal.aborted || n <= drawn) return;
        if (screen.width !== image.width || screen.height !== image.height) {
          screen.width = image.width;
          screen.height = image.height;
        }
        screen.getContext('2d', { alpha: false })!.drawImage(image, 0, 0);
        drawn = n;
        ready = true;
      } finally { image.close(); }
    }

    async function snapshot() {
      if (signal.aborted) return;
      try {
        const res = await api.get<Response>(base + '/screenshot', { signal, retries: 0, raw: true, query: { t: Date.now() } });
        await paint(await res.blob());
        if (!signal.aborted) status = 'Snapshot mode · single touch';
      } catch { if (!signal.aborted) status = 'Screen unavailable'; }
      if (!signal.aborted) poll = setTimeout(snapshot, 250);
    }

    const ws = new WebSocket(wsUrl(base + '/stream'));
    socket = ws;
    const keepalive = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send('keepalive');
    }, 10000);
    const timeout = setTimeout(() => { if (!ready) ws.close(); }, 6000);
    ws.onmessage = async e => {
      if (signal.aborted || ws.readyState !== WebSocket.OPEN) return;
      try {
        await paint(e.data);
        if (signal.aborted || ws.readyState !== WebSocket.OPEN) return;
        connected = true;
        status = '';
        ws.send('ack');
      } catch { ws.close(); }
    };
    ws.onclose = () => {
      if (signal.aborted) return;
      release();
      connected = false;
      void snapshot();
      timer = setTimeout(() => retry++, 10000);
    };
    return () => {
      controller.abort();
      clearTimeout(timeout);
      clearInterval(keepalive);
      clearTimeout(timer);
      clearTimeout(poll);
      release();
      ws.close();
      socket = undefined;
    };
  });

  async function input(body: object) {
    try {
      await api.post(path + '/input', { ...body, expected_reset_ms: device.last_reset_ms });
      // A delayed typing or tap response must never drive the newly selected phone.
      return !disposed;
    } catch (e) {
      if (!disposed) toast.error(e instanceof Error ? e.message : 'Android input failed');
      return false;
    }
  }
  async function type(text: string | null, done?: () => void) {
    if (text && await input({ kind: 'text', text })) done?.();
  }
  function point(e: PointerEvent) {
    const r = screen.getBoundingClientRect();
    const clamp = (x: number) => Math.min(1, Math.max(0, x));
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  }
  function send() {
    cancelAnimationFrame(moveFrame);
    moveFrame = 0;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify([...fingers.values()]));
  }
  function release() {
    tap = undefined;
    fallback = undefined;
    if (fingers.size) { fingers.clear(); send(); }
  }
  function down(e: PointerEvent) {
    if (e.button !== 0 || fingers.size >= 10) return;
    e.preventDefault();
    screen.setPointerCapture(e.pointerId);
    const p = point(e);
    tap = onScreenTap && e.isPrimary && !fingers.size
      ? { id: e.pointerId, x: e.clientX, y: e.clientY, time: performance.now() } : undefined;
    if (!connected) {
      if (e.isPrimary && status.startsWith('Snapshot')) fallback = { ...p, time: performance.now(), id: e.pointerId };
      return;
    }
    let id = 0;
    while ([...fingers.values()].some(f => f.id === id)) id++;
    fingers.set(e.pointerId, { ...p, id });
    send();
  }
  function move(e: PointerEvent) {
    if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8) tap = undefined;
    const finger = fingers.get(e.pointerId);
    if (!finger) return;
    Object.assign(finger, point(e));
    if (!moveFrame) moveFrame = requestAnimationFrame(send);
  }
  function up(e: PointerEvent) {
    const isTap = tap?.id === e.pointerId && e.type === 'pointerup'
      && performance.now() - tap.time < 450 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= 8;
    tap = undefined;
    if (fallback?.id === e.pointerId) {
      const start = fallback;
      fallback = undefined;
      if (e.type !== 'pointerup') return;
      const p = point(e);
      const x = Math.round(start.x * (screen.width - 1)), y = Math.round(start.y * (screen.height - 1));
      const end_x = Math.round(p.x * (screen.width - 1)), end_y = Math.round(p.y * (screen.height - 1));
      const ms = Math.round(performance.now() - start.time);
      if (ms > 450 || Math.hypot(end_x - x, end_y - y) > 16) {
        void input({kind:'swipe', x, y, end_x, end_y, ms});
      } else {
        const notify = onScreenTap;
        void input({kind:'tap', x, y}).then(ok => { if (ok && isTap) notify?.(p.x, p.y); });
      }
    }
    if (!fingers.has(e.pointerId)) return;
    if (e.type === 'pointerup') { move(e); send(); }
    fingers.delete(e.pointerId);
    send();
    if (isTap) {
      const p = point(e);
      onScreenTap?.(p.x, p.y);
    }
  }
</script>

<div class="viewer" class:fullscreen class:headed={fullscreen && !!fullscreenHeader} class:timed={device.idle_reset?.state === 'waiting'}>
  {#if fullscreen && fullscreenHeader}{@render fullscreenHeader()}{/if}
  <div class="frame">
    <canvas bind:this={screen} width="720" height="1280" data-android-touch
      aria-label={device.name + ' touch screen'} oncontextmenu={e => e.preventDefault()}
      onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} onlostpointercapture={up}></canvas>
    {#if status}<span role="status">{status}</span>{/if}
  </div>
  <div class="controls">
    {#if accountAction}<div class="primary">{@render accountAction(fullscreen)}</div>{/if}
    <div class="toolbar">
      <Button size="sm" variant="gray" icon="chevron-left" label="Back" onclick={() => input({kind:'key', key:'BACK'})} />
      <Button size="sm" variant="tinted" label={fullscreen ? 'Exit' : 'Full screen'} onclick={() => fullscreen = !fullscreen} />
      <Button size="sm" variant="gray" icon="ellipsis" label={toolsOpen ? 'Less' : 'More'} onclick={() => toolsOpen = !toolsOpen} />
    </div>
    {#if status}<Button size="sm" variant="gray" label="Reconnect" onclick={() => retry++} />{/if}
    {#if toolsOpen}
      <div class="extras">
        <Button size="sm" variant="gray" label="Type text" disabled={typing} onclick={() => { editor.showModal(); field.focus(); }} />
        {#if email}<Button size="sm" variant="gray" label="Type email" disabled={typing} onclick={() => type(email ?? null, onEmailTyped)} />{/if}
        <Button size="sm" variant="destructive" label="Reset device" disabled={typing} onclick={reset} />
      </div>
    {/if}
    {#if device.idle_reset?.state === 'waiting'}
      <span class="idle" class:soon={device.idle_reset.at_ms - Date.now() < 120000}>{resetNotice(device)}</span>
    {/if}
  </div>
</div>

<dialog bind:this={editor} aria-labelledby={'type-' + device.id} onclose={() => field.value = ''}>
  <form onsubmit={sendText}>
    <label id={'type-' + device.id} for={'input-' + device.id}>Type on Android</label>
    <input id={'input-' + device.id} bind:this={field} required autocomplete="off" autocapitalize="none"
      spellcheck="false" enterkeyhint="send" placeholder="Enter text" disabled={sending} />
    <div>
      <Button size="sm" variant="gray" label="Cancel" disabled={sending} onclick={() => editor.close()} />
      <button class="send" disabled={sending || typing}>{sending ? 'Sending…' : 'Send'}</button>
    </div>
  </form>
</dialog>

<style>
  dialog { width:min(360px, calc(100% - 32px)); margin:auto; border:0; padding:20px; background:var(--surface); color:var(--label); border-radius:20px; }
  dialog::backdrop { background:rgb(0 0 0 / 48%); }
  form { display:grid; gap:14px; font-weight:600; }
  form div { display:flex; justify-content:flex-end; gap:10px; }
  input { width:100%; min-width:0; padding:12px; border-radius:12px; background:var(--fill-2); font-weight:400; font-family:inherit; font-size:16px; color:var(--label); }
  input:focus { outline:2px solid var(--accent); }
  .send { background:var(--accent); color:var(--on-accent); padding:10px 22px; border-radius:24px; }

  .viewer { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; padding:14px 12px; }
  .frame { display:grid; grid-template-columns:minmax(0,1fr); place-items:center; min-height:0; position:relative; }
  canvas { display:block; width:auto; height:auto; max-width:100%; max-height:54dvh; border-radius:10px; background:#000; touch-action:none; user-select:none; -webkit-touch-callout:none; }
  @media (orientation:portrait) {
    .timed:not(.fullscreen) canvas { max-height:clamp(280px, calc(100dvh - 420px - var(--safe-top) - var(--safe-bottom)), 54dvh); }
  }
  .frame span { position:absolute; top:8px; pointer-events:none; color:#fff; background:#141414; padding:6px 10px; border-radius:9px; font-size:var(--fs-footnote); }
  .controls { display:flex; align-items:center; flex-wrap:wrap; gap:7px; justify-content:center; }
  .controls > div { display:flex; align-items:center; justify-content:center; gap:8px; flex-wrap:wrap; width:100%; }
  .primary:empty { display:none; }
  .controls .toolbar { display:grid; grid-template-columns:1fr 1.25fr 1fr; gap:6px; }
  .extras { padding:10px 0 4px; border-top:1px solid var(--separator); }
  @media (max-width:365px), (orientation:landscape) and (max-height:520px) {
    .controls .toolbar { display:flex; }
  }
  .idle { color:var(--label-2); font-size:var(--fs-footnote); font-variant-numeric:tabular-nums; text-align:center; }
  .idle.soon { color:var(--bad); font-weight:var(--w-semibold); }
  .fullscreen { position:fixed; inset:0; z-index:100; margin:0; background:var(--bg); grid-template-rows:minmax(0, 1fr) auto; padding:max(8px, var(--safe-top)) var(--margin) max(8px, var(--safe-bottom)); }
  .fullscreen.headed { grid-template-rows:auto minmax(0, 1fr) auto; }
  /* WebKit otherwise sizes the grid row to the canvas’s intrinsic height on rotation. */
  .fullscreen .frame { grid-template-rows:minmax(0,1fr); min-width:0; }
  .fullscreen canvas { max-height:100%; }
  @media (orientation:landscape) and (max-height:520px) {
    .fullscreen { grid-template-columns:minmax(0,1fr) 120px; grid-template-rows:minmax(0,1fr); }
    .fullscreen.headed { grid-template-rows:auto minmax(0,1fr); }
    .headed .frame { grid-area:2 / 1; }
    .fullscreen .controls { grid-column:2; grid-row:1 / -1; max-height:100%; overflow:auto; }
  }
</style>
