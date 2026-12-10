<!--
  Screen: live view of a PC monitor (/stream/screen JPEG frames), monitor picker, pinch / double-tap
  zoom, remote control (tap = click, hold = right-click, keys, text), screenshots and AI vision.
  The stream runs only while this page is on screen.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { rate, clamp } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { nav } from '$lib/router/router.svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { InputMsg, Monitor, ScreenServerMsg, ViewerState } from '$lib/types/desktop';
  import { StreamClient, shareImage, stamp } from './media/stream.svelte';
  import { usePageVisible } from './media/visible.svelte';
  import VisionSheet from './media/VisionSheet.svelte';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const canStream = $derived(has('screen_stream') || has('screen'));
  const canControl = $derived(has('input'));
  const canAi = $derived(has('ai'));

  // ---------------------------------------------------------------- preferences
  type Quality = 'saver' | 'balanced' | 'sharp';
  const PRESETS: Record<Quality, { max_width: number; quality: number; fps: number }> = {
    saver: { max_width: 960, quality: 50, fps: 4 },
    balanced: { max_width: 1280, quality: 62, fps: 6 },
    sharp: { max_width: 1600, quality: 74, fps: 8 },
  };
  const load = (k: string, d: string) => {
    try {
      return localStorage.getItem(k) ?? d;
    } catch {
      return d;
    }
  };
  const save = (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  };
  const initQ = load('ao.screen.quality', 'balanced') as Quality;
  let quality = $state<Quality>(initQ in PRESETS ? initQ : 'balanced');
  let monitor = $state(Number(untrack(() => params.monitor) ?? load('ao.screen.monitor', '0')) || 0);
  const cfg = $derived({ ...PRESETS[quality], monitor });

  // ---------------------------------------------------------------- stream
  let monitors = $state<Monitor[]>([]);
  let info = $state<{ width: number; height: number } | null>(null);
  let capErr = $state<string | null>(null);
  let userPaused = $state(false);

  const stream = new StreamClient<ScreenServerMsg>({
    path: '/stream/screen',
    kind: 'image',
    onjson: (m) => {
      if (m.type === 'monitor') {
        monitors = m.monitors;
        if (m.monitor.index !== monitor) monitor = m.monitor.index;
      } else if (m.type === 'info') {
        info = { width: m.width, height: m.height };
        capErr = null;
      } else if (m.type === 'status') {
        capErr = m.error;
      }
    },
  });

  const vis = usePageVisible();
  const want = $derived(vis.value && !userPaused && canStream);

  $effect(() => {
    if (want) untrack(() => !stream.wanted && stream.open(cfg));
    else stream.close();
  });
  // live config changes (quality, monitor) go over the open socket
  $effect(() => {
    const c = cfg;
    untrack(() => {
      stream.setQuery(c);
      if (stream.ready) stream.send({ type: 'config', ...c });
    });
  });

  $effect(() => {
    if (!canStream) return;
    void api
      .get<{ monitors: Monitor[] }>('/screen/monitors')
      .then((r) => {
        if (!monitors.length) monitors = r.monitors;
      })
      .catch(() => {});
  });

  const viewers = topic<ViewerState>('screen');

  function pickMonitor(i: number) {
    if (i === monitor) return;
    monitor = i;
    save('ao.screen.monitor', String(i));
    resetZoom(false);
    info = null;
    input.send({ type: 'monitor', index: i } satisfies InputMsg);
  }
  function pickQuality(q: Quality) {
    quality = q;
    save('ao.screen.quality', q);
  }
  const monLabel = (m: Monitor) => {
    const n = m.name?.trim();
    if (!n || /^\\\\\.\\DISPLAY/i.test(n)) return m.primary ? 'Main display' : `Display ${m.index + 1}`;
    return n.length > 18 ? n.slice(0, 17) + '…' : n;
  };

  // ---------------------------------------------------------------- remote control
  let control = $state(untrack(() => params.control) === '1');
  const input = new StreamClient<{ type?: string }>({ path: '/stream/input', kind: 'none' });
  $effect(() => {
    if (control && vis.value && canControl) untrack(() => !input.wanted && input.open({ monitor }));
    else input.close();
  });

  function toggleControl() {
    control = !control;
    haptic(control ? 'medium' : 'light');
    if (control) toast.show('Remote control on — tap to click, hold to right-click', { icon: 'cursor', duration: 2600 });
  }

  function sendInput(msg: InputMsg) {
    if (input.send(msg)) return;
    void api.post('/input', { ...msg, monitor }).catch((e) => toast.error(e));
  }
  function key(k: string, modifiers: string[] = []) {
    haptic('tick');
    if (!input.send({ type: 'key', key: k, modifiers } satisfies InputMsg)) {
      void api.post('/input/key', { key: k, modifiers }).catch((e) => toast.error(e));
    }
  }
  const KEYS: { label: string; key: string; mods?: string[]; icon?: IconName }[] = [
    { label: 'Esc', key: 'esc' },
    { label: 'Tab', key: 'tab' },
    { label: 'Enter', key: 'enter' },
    { label: 'Delete', key: 'backspace' },
    { label: 'Start', key: 'win' },
    { label: 'Switch app', key: 'tab', mods: ['alt'] },
    { label: 'Copy', key: 'c', mods: ['ctrl'], icon: 'copy' },
    { label: 'Paste', key: 'v', mods: ['ctrl'] },
    { label: 'Undo', key: 'z', mods: ['ctrl'] },
    { label: 'Desktop', key: 'd', mods: ['win'] },
  ];

  let kbOpen = $state(false);
  let text = $state('');
  let thenEnter = $state(false);
  let sending = $state(false);
  async function sendText() {
    const t = text;
    if (!t) return;
    sending = true;
    try {
      if (!input.send({ type: 'text', text: t } satisfies InputMsg)) await api.post('/input/text', { text: t });
      if (thenEnter) key('enter');
      haptic('success');
      text = '';
      kbOpen = false;
    } catch (e) {
      toast.error(e);
    } finally {
      sending = false;
    }
  }

  // ---------------------------------------------------------------- viewer gestures (pinch / pan / tap)
  let box = $state<HTMLDivElement>();
  let z = $state(1);
  let tx = $state(0);
  let ty = $state(0);
  let animating = $state(false);
  let ripples = $state<{ id: number; x: number; y: number; right: boolean }[]>([]);
  let rid = 0;

  const pts = new Map<number, { x: number; y: number }>();
  let g: { kind: 'tap' | 'pan' | 'pinch' | 'none'; sx: number; sy: number; t0x: number; t0y: number; d0: number; z0: number; mx: number; my: number } = {
    kind: 'none', sx: 0, sy: 0, t0x: 0, t0y: 0, d0: 1, z0: 1, mx: 0, my: 0,
  };
  let lp: ReturnType<typeof setTimeout> | undefined;
  let lastTap = { t: 0, x: 0, y: 0 };

  function clampPan(nx: number, ny: number, nz = z) {
    if (!box) return [nx, ny];
    const w = box.clientWidth;
    const h = box.clientHeight;
    return [clamp(nx, w - w * nz, 0), clamp(ny, h - h * nz, 0)];
  }
  function local(e: PointerEvent | MouseEvent) {
    const r = box!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  }
  /** box-local point → normalized position on the monitor (accounts for zoom + pan) */
  function norm(x: number, y: number) {
    const w = box!.clientWidth;
    const h = box!.clientHeight;
    return { x: clamp((x - tx) / z / w, 0, 1), y: clamp((y - ty) / z / h, 0, 1) };
  }
  function zoomTo(nz: number, cx: number, cy: number) {
    const ix = (cx - tx) / z;
    const iy = (cy - ty) / z;
    nz = clamp(nz, 1, 5);
    const [nx, ny] = clampPan(cx - ix * nz, cy - iy * nz, nz);
    z = nz;
    tx = nx;
    ty = ny;
  }
  function animate(fn: () => void) {
    animating = true;
    fn();
    setTimeout(() => (animating = false), 320);
  }
  function resetZoom(anim = true) {
    const f = () => ((z = 1), (tx = 0), (ty = 0));
    if (anim) animate(f);
    else f();
  }
  function ripple(x: number, y: number, right = false) {
    const id = ++rid;
    ripples = [...ripples, { id, x, y, right }];
    setTimeout(() => (ripples = ripples.filter((r) => r.id !== id)), 650);
  }
  function click(x: number, y: number, button: 'left' | 'right' = 'left') {
    const p = norm(x, y);
    ripple(x, y, button === 'right');
    haptic(button === 'right' ? 'medium' : 'light');
    sendInput({ type: 'click', button, x: p.x, y: p.y });
  }

  function down(e: PointerEvent) {
    if (!box || (e.pointerType === 'mouse' && e.button !== 0)) return;
    box.setPointerCapture(e.pointerId);
    const p = local(e);
    pts.set(e.pointerId, p);
    clearTimeout(lp);
    if (pts.size === 1) {
      g = { kind: 'tap', sx: p.x, sy: p.y, t0x: tx, t0y: ty, d0: 1, z0: z, mx: p.x, my: p.y };
      if (control) {
        lp = setTimeout(() => {
          if (g.kind !== 'tap') return;
          g.kind = 'none';
          click(g.sx, g.sy, 'right');
        }, 520);
      }
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      g = { kind: 'pinch', sx: 0, sy: 0, t0x: tx, t0y: ty, d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: z, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    }
  }
  function move(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return;
    const p = local(e);
    pts.set(e.pointerId, p);
    if (g.kind === 'pinch' && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const nz = clamp((g.z0 * d) / g.d0, 1, 5);
      const ix = (g.mx - g.t0x) / g.z0;
      const iy = (g.my - g.t0y) / g.z0;
      const [nx, ny] = clampPan(mx - ix * nz, my - iy * nz, nz);
      z = nz;
      tx = nx;
      ty = ny;
      return;
    }
    const moved = Math.hypot(p.x - g.sx, p.y - g.sy) > 8;
    if (g.kind === 'tap' && moved) {
      clearTimeout(lp);
      g.kind = z > 1.01 ? 'pan' : 'none';
    }
    if (g.kind === 'pan') {
      const [nx, ny] = clampPan(g.t0x + p.x - g.sx, g.t0y + p.y - g.sy);
      tx = nx;
      ty = ny;
    }
  }
  function up(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    clearTimeout(lp);
    if (e.type === 'pointerup' && g.kind === 'tap' && pts.size === 0) {
      const now = performance.now();
      if (control) click(g.sx, g.sy);
      else if (now - lastTap.t < 320 && Math.hypot(g.sx - lastTap.x, g.sy - lastTap.y) < 30) {
        haptic('light');
        if (z > 1.05) resetZoom();
        else animate(() => zoomTo(2.5, g.sx, g.sy));
        lastTap.t = 0;
        return;
      }
      lastTap = { t: now, x: g.sx, y: g.sy };
    }
    if (pts.size === 1 && g.kind === 'pinch') {
      // continue as a pan with the remaining finger
      const [p] = [...pts.values()];
      g = { ...g, kind: z > 1.01 ? 'pan' : 'none', sx: p.x, sy: p.y, t0x: tx, t0y: ty };
    }
    if (pts.size === 0) {
      g.kind = 'none';
      if (z < 1.04 && z !== 1) resetZoom();
    }
  }
  let wheelAcc = 0;
  function wheel(e: WheelEvent) {
    if (e.ctrlKey && box) {
      e.preventDefault();
      const p = local(e);
      zoomTo(z * Math.exp(-e.deltaY / 200), p.x, p.y);
      return;
    }
    if (!control) return;
    e.preventDefault();
    wheelAcc += e.deltaY / 100;
    if (Math.abs(wheelAcc) >= 1) {
      sendInput({ type: 'scroll', dy: Math.trunc(wheelAcc) });
      wheelAcc -= Math.trunc(wheelAcc);
    }
  }
  function scroll(dy: number) {
    haptic('tick');
    sendInput({ type: 'scroll', dy });
  }

  // ---------------------------------------------------------------- screenshot
  let shot = $state<{ url: string; blob: Blob; name: string } | null>(null);
  let shotOpen = $state(false);
  let shooting = $state(false);
  let flash = $state(0);
  async function screenshot() {
    if (shooting) return;
    shooting = true;
    haptic('medium');
    flash++;
    let b: Blob | null = null;
    try {
      const r = await api.get<Response>('/screen/shot', { query: { monitor, quality: 92, max_width: 3840 }, raw: true, retries: 0 });
      b = await r.blob();
    } catch {
      b = stream.lastBlob;
    }
    shooting = false;
    if (!b) {
      toast.error("Couldn't take a screenshot");
      return;
    }
    if (shot) URL.revokeObjectURL(shot.url);
    shot = { url: URL.createObjectURL(b), blob: b, name: `Screenshot ${stamp()}.jpg` };
    shotOpen = true;
  }
  async function shareShot() {
    if (!shot) return;
    const r = await shareImage(shot.blob, shot.name);
    if (r === 'downloaded') toast.success('Screenshot saved', { icon: 'download' });
    if (r !== 'cancelled') shotOpen = false;
  }

  // ---------------------------------------------------------------- AI
  let aiOpen = $state(false);
  let aiPrompt = $state("What's on my screen?");
  let aiBlob: Blob | null = null;
  function ask(q: string, blob: Blob | null = null) {
    aiPrompt = q;
    aiBlob = blob;
    shotOpen = false;
    aiOpen = true;
  }

  onDestroy(() => {
    stream.dispose();
    input.dispose();
    if (shot) URL.revokeObjectURL(shot.url);
  });

  const aspect = $derived(info ? info.width / info.height : 16 / 9);
  const live = $derived(stream.status === 'live' && !!stream.frame && !capErr);
  const hiddenMsg = $derived(
    userPaused ? 'Paused' : vis.reason === 'background' ? 'Paused while AlwaysOn is in the background' : vis.reason ? 'Paused while you’re away from this page' : null,
  );
  const capText = $derived(capErr && /lock|secure|winlogon|uac/i.test(capErr) ? 'Your PC is locked or showing a secure prompt' : capErr);
  const watchers = $derived(viewers.value?.viewers ?? []);
  const controllers = $derived(viewers.value?.controllers ?? []);
  const footText = $derived(
    [
      live ? `Using about ${rate(stream.bps)}${info ? ` at ${info.width}×${info.height}` : ''}` : null,
      'The stream runs only while this page is open',
      watchers.length ? `Watching now: ${watchers.join(', ')}` : null,
      controllers.length ? `In control: ${controllers.join(', ')}` : null,
    ]
      .filter(Boolean)
      .join('. ') + '.',
  );
</script>

<Page title="Screen" large={false} bleed>
  {#snippet actions()}
    {#if canStream}
      <Button round variant="plain" icon={userPaused ? 'play' : 'pause'} label={userPaused ? 'Resume stream' : 'Pause stream'} onclick={() => (userPaused = !userPaused)} />
    {/if}
  {/snippet}

  {#if !canStream}
    <div class="pad">
      <EmptyState icon="screen" title="Screen viewing is off" body="Turn on screen sharing in AlwaysOn on your PC to watch it from here." />
    </div>
  {:else}
    <div class="vwrap" style="--ar:{aspect}">
      <div
        class="box"
        class:controlling={control}
        class:zoomed={z > 1.01}
        bind:this={box}
        onpointerdown={down}
        onpointermove={move}
        onpointerup={up}
        onpointercancel={up}
        onwheel={wheel}
        oncontextmenu={(e) => e.preventDefault()}
        role="application"
        aria-label={control ? 'PC screen — tap to click' : 'PC screen — pinch or double-tap to zoom'}
      >
        <div class="frame" class:animating style="transform: translate3d({tx}px, {ty}px, 0) scale({z})">
          {#if stream.frame}
            <img src={stream.frame} alt="" draggable="false" />
          {/if}
        </div>

        {#each ripples as r (r.id)}
          <span class="ripple" class:right={r.right} style="left:{r.x}px;top:{r.y}px" aria-hidden="true"></span>
        {/each}
        {#key flash}{#if flash}<span class="flash" aria-hidden="true"></span>{/if}{/key}

        <!-- status chrome -->
        <div class="chrome top">
          {#if live && !hiddenMsg}
            <span class="pill live"><span class="dot"></span>LIVE<span class="sep"></span><span class="num">{stream.fps} fps</span></span>
          {:else if stream.status === 'connecting'}
            <span class="pill"><Spinner size={12} />Connecting</span>
          {/if}
          <span class="grow"></span>
          {#if watchers.length > 1}
            <span class="pill"><Icon name="eye" size={13} stroke={2.2} />{watchers.length}</span>
          {/if}
          {#if control && input.status === 'live'}
            <span class="pill ctl"><Icon name="cursor" size={13} stroke={2.2} />Control</span>
          {/if}
        </div>
        {#if z > 1.01}
          <button class="pill zoom num" onclick={() => resetZoom()} onpointerdown={(e) => e.stopPropagation()}>{z.toFixed(1)}× · Fit</button>
        {/if}

        {#if hiddenMsg}
          <div class="veil">
            <span class="veil-ic"><Icon name="pause" size={22} /></span>
            <span class="veil-t">{hiddenMsg}</span>
            {#if userPaused}<Button size="sm" variant="filled" icon="play" onclick={() => (userPaused = false)}>Resume</Button>{/if}
          </div>
        {:else if capErr}
          <div class="veil">
            <span class="veil-ic"><Icon name="lock" size={22} /></span>
            <span class="veil-t">{capText}</span>
            <span class="veil-s">The picture resumes automatically.</span>
          </div>
        {:else if stream.status === 'error'}
          <div class="veil">
            <span class="veil-ic bad"><Icon name="warning" size={22} /></span>
            <span class="veil-t">{stream.error ?? "Couldn't connect to your PC"}</span>
            <Button size="sm" variant="filled" icon="refresh" onclick={() => stream.reopen(cfg)}>Try again</Button>
          </div>
        {:else if !stream.frame}
          <div class="veil soft">
            <Spinner size={22} />
            <span class="veil-t">Connecting to your PC…</span>
          </div>
        {/if}
      </div>
    </div>

    <div class="col">
      {#if monitors.length > 1}
        <Segmented label="Display" size="sm" options={monitors.map((m) => ({ value: String(m.index), label: monLabel(m) }))} value={String(monitor)} onchange={(v) => pickMonitor(Number(v))} />
      {/if}

      {#if control}
        <div class="banner" role="status">
          <Icon name="cursor" size={18} />
          <div class="banner-t">
            <strong>You're controlling your PC</strong>
            <span>Tap to click · hold to right-click · pinch to zoom</span>
          </div>
          <Button size="sm" variant="gray" onclick={toggleControl}>Stop</Button>
        </div>
      {/if}

      <div class="tiles">
        {#if canControl}
          <Pressable class="tile {control ? 'on' : ''}" label={control ? 'Stop remote control' : 'Remote control'} pressed={control} haptic={false} onclick={toggleControl}>
            <span class="tile-ic"><Icon name="cursor" size={22} /></span><span class="tile-l">Control</span>
          </Pressable>
        {/if}
        <Pressable class="tile" label="Take screenshot" onclick={screenshot} disabled={shooting}>
          <span class="tile-ic">{#if shooting}<Spinner size={20} />{:else}<Icon name="image" size={22} />{/if}</span><span class="tile-l">Screenshot</span>
        </Pressable>
        {#if canControl}
          <Pressable class="tile" label="Keyboard" onclick={() => (kbOpen = true)}>
            <span class="tile-ic"><Icon name="keyboard" size={22} /></span><span class="tile-l">Keyboard</span>
          </Pressable>
          <Pressable class="tile" label="Trackpad" onclick={() => nav.push('input')}>
            <span class="tile-ic"><Icon name="mouse" size={22} /></span><span class="tile-l">Trackpad</span>
          </Pressable>
        {/if}
      </div>

      {#if control}
        <div class="keys" role="toolbar" aria-label="Keys">
          <Pressable class="key ic" label="Scroll up" onclick={() => scroll(-3)}><Icon name="arrow-up" size={17} /></Pressable>
          <Pressable class="key ic" label="Scroll down" onclick={() => scroll(3)}><Icon name="arrow-down" size={17} /></Pressable>
          {#each KEYS as k (k.label)}
            <Pressable class="key" label={k.label} haptic={false} onclick={() => key(k.key, k.mods)}>{k.label}</Pressable>
          {/each}
        </div>
      {/if}

      {#if canAi}
        <ListGroup header="Ask AI" footer="Sends the current frame to your assistant. Nothing is saved.">
          <ListRow title="What's on my screen?" icon="sparkle" iconTint="accent" chevron onclick={() => ask("What's on my screen?")} />
          <ListRow title="Summarize this" icon="text" iconTint="cool" chevron onclick={() => ask('Summarize this')} />
          <ListRow title="Anything I should fix?" icon="warning" iconTint="warn" chevron onclick={() => ask('Are there any errors or problems on my screen I should fix?')} />
        </ListGroup>
      {/if}

      <section class="sect">
        <h3 class="t-eyebrow">Quality</h3>
        <Segmented
          label="Stream quality"
          options={[
            { value: 'saver', label: 'Data saver' },
            { value: 'balanced', label: 'Balanced' },
            { value: 'sharp', label: 'Sharp' },
          ]}
          value={quality}
          onchange={(v) => pickQuality(v as Quality)}
        />
        <p class="foot">{footText}</p>
      </section>
    </div>
  {/if}
</Page>

<Sheet bind:open={kbOpen} title="Type on your PC" subtitle="Text goes to whatever has focus">
  <div class="kb">
    <!-- svelte-ignore a11y_autofocus -->
    <textarea
      bind:value={text}
      rows="3"
      placeholder="Type something…"
      autofocus
      autocapitalize="off"
      autocomplete="off"
      spellcheck="false"
      onkeydown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && sendText()}
    ></textarea>
    <label class="kb-row"><span>Press Enter after sending</span><Switch bind:checked={thenEnter} label="Press Enter after sending" /></label>
    <Button variant="filled" full icon="send" loading={sending} disabled={!text} onclick={sendText}>Send to PC</Button>
    <div class="keys sheet-keys">
      {#each KEYS.slice(0, 6) as k (k.label)}
        <Pressable class="key" label={k.label} haptic={false} onclick={() => key(k.key, k.mods)}>{k.label}</Pressable>
      {/each}
    </div>
  </div>
</Sheet>

<Sheet bind:open={shotOpen} title="Screenshot" subtitle={shot?.name.replace('.jpg', '')}>
  {#if shot}
    <div class="shot">
      <img src={shot.url} alt="Screenshot of your PC" />
      <div class="shot-actions">
        <Button variant="filled" full icon="share" onclick={shareShot}>Save or share</Button>
        {#if canAi}<Button variant="tinted" full icon="sparkle" onclick={() => ask('Summarize this', shot?.blob ?? null)}>Ask AI about it</Button>{/if}
      </div>
    </div>
  {/if}
</Sheet>

{#if canAi}
  <VisionSheet
    bind:open={aiOpen}
    source="screen"
    prompt={aiPrompt}
    capture={() => aiBlob ?? stream.lastBlob}
    suggestions={['Any errors?', 'What should I do next?', 'Read the text out']}
  />
{/if}

<style>
  .pad {
    padding: var(--sp-8) var(--margin);
  }

  .vwrap {
    display: flex;
    justify-content: center;
    padding: var(--sp-2) var(--margin) 0;
  }
  .box {
    position: relative;
    width: min(100%, calc((100dvh - 300px) * var(--ar)));
    min-width: min(100%, 280px);
    aspect-ratio: var(--ar);
    border-radius: var(--r-card);
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: var(--shadow-card);
    touch-action: pan-y;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    cursor: zoom-in;
  }
  .box.zoomed,
  .box.controlling {
    touch-action: none;
  }
  .box.zoomed {
    cursor: grab;
  }
  .box.controlling {
    cursor: crosshair;
    box-shadow: 0 0 0 2px var(--accent), var(--shadow-card);
  }
  .frame {
    position: absolute;
    inset: 0;
    transform-origin: 0 0;
    will-change: transform;
  }
  .frame.animating {
    transition: transform 300ms var(--ease-out);
  }
  .frame img {
    width: 100%;
    height: 100%;
    object-fit: fill;
    display: block;
    pointer-events: none;
  }

  .ripple {
    position: absolute;
    width: 44px;
    height: 44px;
    margin: -22px 0 0 -22px;
    border-radius: 50%;
    border: 2px solid #fff;
    background: color-mix(in srgb, var(--accent) 35%, transparent);
    pointer-events: none;
    animation: ripple 620ms var(--ease-out) forwards;
  }
  .ripple.right {
    border-color: var(--warn);
  }
  @keyframes ripple {
    from {
      transform: scale(0.3);
      opacity: 1;
    }
    to {
      transform: scale(1.4);
      opacity: 0;
    }
  }
  .flash {
    position: absolute;
    inset: 0;
    background: #fff;
    pointer-events: none;
    animation: flash 420ms var(--ease-out) forwards;
  }
  @keyframes flash {
    from {
      opacity: 0.7;
    }
    to {
      opacity: 0;
    }
  }

  .chrome {
    position: absolute;
    left: 8px;
    right: 8px;
    display: flex;
    align-items: center;
    gap: 6px;
    pointer-events: none;
  }
  .chrome.top {
    top: 8px;
  }
  .grow {
    flex: 1;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 9px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.55);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    letter-spacing: 0.02em;
  }
  .pill.live .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--bad);
    animation: ao-pulse 1.6s ease-in-out infinite;
  }
  .pill .sep {
    width: 1px;
    height: 10px;
    background: rgb(255 255 255 / 0.3);
  }
  .pill.ctl {
    background: var(--accent);
    color: var(--on-accent);
  }
  .pill.zoom {
    position: absolute;
    right: 8px;
    bottom: 8px;
    border: 0;
    height: 30px;
    padding: 0 12px;
    font: inherit;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    cursor: pointer;
  }

  .veil {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    padding: var(--sp-4);
    text-align: center;
    background: rgb(0 0 0 / 0.55);
    -webkit-backdrop-filter: blur(6px) saturate(0.6);
    backdrop-filter: blur(6px) saturate(0.6);
    color: #fff;
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .veil.soft {
    background: transparent;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
    color: rgb(255 255 255 / 0.8);
  }
  .veil-ic {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.16);
  }
  .veil-ic.bad {
    color: var(--bad);
  }
  .veil-t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    max-width: 30ch;
  }
  .veil-s {
    font-size: var(--fs-footnote);
    opacity: 0.75;
  }

  .col {
    max-width: 640px;
    margin: 0 auto;
    padding: var(--sp-4) var(--margin) var(--sp-8);
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }

  .banner {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 10px 10px 10px var(--sp-4);
    border-radius: var(--r-control);
    background: var(--accent-soft);
    color: var(--accent);
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .banner-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .banner-t strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .banner-t span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }

  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(72px, 1fr));
    gap: var(--sp-2);
  }
  .tiles :global(.tile) {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 76px;
    border-radius: var(--r-control);
    background: var(--surface);
    color: var(--label);
    box-shadow: var(--shadow-card);
  }
  .tiles :global(.tile.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .tile-ic {
    display: grid;
    place-items: center;
    height: 24px;
  }
  .tile-l {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }

  .keys {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin));
    padding: 2px var(--margin);
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .keys::-webkit-scrollbar {
    display: none;
  }
  .keys :global(.key) {
    flex: none;
    display: grid;
    place-items: center;
    min-width: 44px;
    height: 40px;
    padding: 0 14px;
    border-radius: var(--r-sm);
    background: var(--surface);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    box-shadow: var(--shadow-card);
    white-space: nowrap;
  }
  .keys :global(.key.ic) {
    padding: 0;
    color: var(--accent);
  }

  .sect {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .sect h3 {
    margin: 0 var(--sp-4);
  }
  .foot {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }

  .kb {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: 0 var(--sp-4) var(--sp-4);
  }
  .kb textarea {
    width: 100%;
    resize: none;
    border: 0;
    border-radius: var(--r-control);
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    padding: 12px 14px;
    outline: none;
  }
  .kb textarea:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .kb-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .sheet-keys {
    margin: 0;
    padding: 2px 0;
    flex-wrap: wrap;
  }

  .shot {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding: 0 var(--sp-4) var(--sp-4);
  }
  .shot img {
    width: 100%;
    border-radius: var(--r-inner);
    box-shadow: var(--shadow-card);
    display: block;
  }
  .shot-actions {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }

  @media (prefers-reduced-motion: reduce) {
    .frame.animating,
    .ripple,
    .flash,
    .veil,
    .pill.live .dot {
      transition: none;
      animation: none;
    }
  }
</style>
