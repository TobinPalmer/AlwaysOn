<!--
  Camera: Ring-style live view of the PC webcam. The camera runs ONLY while this page is on screen
  and the app is focused: leaving the page, backgrounding the app or locking the phone turns it off.
  The PC's camera light is hardware-wired and stays on whenever the camera is open — this page says
  so prominently and never offers a way around it.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { timeOfDay, dayDate, clock } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { CameraDevice, CameraServerMsg, ViewerState } from '$lib/types/desktop';
  import { StreamClient, shareImage, stamp } from './media/stream.svelte';
  import { usePageVisible } from './media/visible.svelte';
  import { MicListener } from './media/listen.svelte';
  import VisionSheet from './media/VisionSheet.svelte';

  let { params: _params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const canCam = $derived(has('camera'));
  const canMic = $derived(has('mic'));
  const canAi = $derived(has('ai'));

  const load = (k: string, d: string) => {
    try {
      return localStorage.getItem(k) ?? d;
    } catch {
      return d;
    }
  };

  // ---------------------------------------------------------------- devices
  let devices = $state<CameraDevice[] | null>(null);
  let device = $state(Number(load('ao.camera.device', '0')) || 0);
  let info = $state<{ width: number; height: number; device: string } | null>(null);
  $effect(() => {
    if (!canCam) return;
    void api
      .get<{ devices: CameraDevice[] }>('/camera/devices')
      .then((r) => (devices = r.devices))
      .catch(() => (devices = []));
  });
  function pickDevice(d: CameraDevice) {
    if (d.index === device) return;
    haptic('select');
    device = d.index;
    info = null;
    try {
      localStorage.setItem('ao.camera.device', String(d.index));
    } catch {
      /* private mode */
    }
    if (stream.wanted) stream.reopen({ device: d.index });
  }

  // ---------------------------------------------------------------- stream (visible-only)
  const stream = new StreamClient<CameraServerMsg>({
    path: '/stream/camera',
    kind: 'image',
    onjson: (m) => {
      if (m.type === 'info') info = { width: m.width, height: m.height, device: m.device };
    },
  });
  const vis = usePageVisible({ focus: true });
  let stopped = $state(false);
  const want = $derived(canCam && vis.value && !stopped);

  $effect(() => {
    if (want) untrack(() => !stream.wanted && stream.open({ device }));
    else stream.close();
  });

  const live = $derived(stream.status === 'live' && !!stream.frame && want);
  let liveSince = $state<number | null>(null);
  $effect(() => {
    if (live) untrack(() => (liveSince ??= Date.now()));
    else liveSince = null;
  });
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });

  function toggleCamera() {
    stopped = !stopped;
    haptic(stopped ? 'light' : 'medium');
    if (stopped) mic.stop();
  }

  // ---------------------------------------------------------------- listen-in
  const mic = new MicListener();
  $effect(() => {
    if (!want) untrack(() => mic.stop());
  });
  function toggleListen() {
    if (mic.on) {
      mic.stop();
      haptic('light');
    } else {
      mic.start();
      haptic('medium');
    }
  }
  const bars = $derived.by(() => {
    const h = mic.history.slice(-5);
    while (h.length < 5) h.unshift(0);
    return h;
  });

  // ---------------------------------------------------------------- snapshots (kept on this phone)
  interface Snap {
    id: number;
    url: string;
    blob: Blob;
    at: number;
  }
  let snaps = $state<Snap[]>([]);
  let sid = 0;
  let flash = $state(0);
  let viewing = $state<Snap | null>(null);
  let snapOpen = $state(false);

  async function snapshot() {
    haptic('medium');
    let b = live ? stream.lastBlob : null;
    if (!b) {
      try {
        const r = await api.get<Response>('/camera/snapshot', { query: { device }, raw: true, retries: 0 });
        b = await r.blob();
      } catch (e) {
        toast.error(e);
        return;
      }
    }
    flash++;
    snaps = [{ id: ++sid, url: URL.createObjectURL(b), blob: b, at: Date.now() }, ...snaps].slice(0, 12);
  }
  function openSnap(s: Snap) {
    viewing = s;
    snapOpen = true;
  }
  async function shareSnap() {
    if (!viewing) return;
    const r = await shareImage(viewing.blob, `Camera ${stamp()}.jpg`);
    if (r === 'downloaded') toast.success('Snapshot saved', { icon: 'download' });
  }
  function deleteSnap() {
    if (!viewing) return;
    const v = viewing;
    snaps = snaps.filter((s) => s.id !== v.id);
    snapOpen = false;
    setTimeout(() => URL.revokeObjectURL(v.url), 400);
  }

  // ---------------------------------------------------------------- AI
  let aiOpen = $state(false);
  let aiPrompt = $state('What do you see?');
  let aiBlob: Blob | null = null;
  function ask(q: string, blob: Blob | null = null) {
    aiPrompt = q;
    aiBlob = blob;
    snapOpen = false;
    aiOpen = true;
  }

  const viewers = topic<ViewerState>('camera');
  const watchers = $derived(viewers.value?.viewers ?? []);

  onDestroy(() => {
    stream.dispose();
    mic.dispose();
    for (const s of snaps) URL.revokeObjectURL(s.url);
  });

  const aspect = $derived(info ? info.width / info.height : 16 / 9);
  const devName = $derived(info?.device ?? devices?.find((d) => d.index === device)?.name ?? 'Camera');
  const phase = $derived<'live' | 'connecting' | 'error' | 'off' | 'away'>(
    stopped ? 'off' : !vis.value ? 'away' : stream.status === 'error' ? 'error' : live ? 'live' : 'connecting',
  );
  const awayText = $derived(
    vis.reason === 'blur' ? 'Camera turned off while AlwaysOn isn’t focused' : vis.reason === 'background' ? 'Camera turned off in the background' : 'Camera turned off while you’re away',
  );
</script>

<Page title="Camera" large={false} bleed>
  {#snippet actions()}
    {#if canCam && canAi}
      <Button round variant="plain" icon="sparkle" label="Ask what the camera sees" disabled={!live} onclick={() => ask('What do you see?')} />
    {/if}
  {/snippet}

  {#if !canCam}
    <div class="pad">
      <EmptyState icon="camera-off" title="Camera is unavailable" body="Your PC doesn't have a camera, or camera access is turned off in AlwaysOn." />
    </div>
  {:else}
    <div class="vwrap" style="--ar:{aspect}">
      <div class="cam" class:is-live={phase === 'live'}>
        {#if stream.frame && phase !== 'off'}
          <img src={stream.frame} alt="Live view from {devName}" class:dim={phase !== 'live'} draggable="false" />
        {/if}
        {#key flash}{#if flash}<span class="flash" aria-hidden="true"></span>{/if}{/key}

        {#if phase === 'live'}
          <div class="ov top">
            <span class="pill live"><span class="dot"></span>LIVE<span class="num">{clock(liveSince ? (now - liveSince) / 1000 : 0)}</span></span>
            <span class="grow"></span>
            <span class="pill">{devName}</span>
          </div>
          <div class="ov bottom">
            <span class="stamp num">{dayDate(now)} · {timeOfDay(now)}</span>
            <span class="grow"></span>
            {#if mic.on}
              <span class="pill"><Icon name="headphones" size={13} stroke={2.2} /><span class="bars" aria-hidden="true">{#each bars as b, i (i)}<i style="transform: scaleY({0.18 + b * 0.82})"></i>{/each}</span></span>
            {/if}
          </div>
        {:else if phase === 'off'}
          <div class="veil">
            <span class="veil-ic"><Icon name="camera-off" size={24} /></span>
            <span class="veil-t">Camera is off</span>
            <Button variant="filled" icon="camera" onclick={toggleCamera}>Turn on camera</Button>
          </div>
        {:else if phase === 'away'}
          <div class="veil">
            <span class="veil-ic"><Icon name="camera-off" size={24} /></span>
            <span class="veil-t">{awayText}</span>
            <span class="veil-s">It turns back on when you return.</span>
          </div>
        {:else if phase === 'error'}
          <div class="veil">
            <span class="veil-ic bad"><Icon name="warning" size={24} /></span>
            <span class="veil-t">{stream.error ?? "Couldn't open the camera"}</span>
            <Button size="sm" variant="filled" icon="refresh" onclick={() => stream.reopen({ device })}>Try again</Button>
          </div>
        {:else}
          <div class="veil soft">
            <Spinner size={22} />
            <span class="veil-t">Turning on the camera…</span>
          </div>
        {/if}
      </div>
    </div>

    <div class="col">
      <!-- privacy: always visible, impossible to miss while live -->
      <div class="privacy" class:on={phase === 'live' || phase === 'connecting'} role="status" aria-live="polite">
        <span class="p-ic">
          <Icon name={phase === 'live' || phase === 'connecting' ? 'camera' : 'camera-off'} size={20} />
          {#if phase === 'live'}<span class="p-ring" aria-hidden="true"></span>{/if}
        </span>
        <div class="p-text">
          {#if phase === 'live'}
            <strong>LIVE · camera light is on</strong>
            <span>The light on your PC's camera stays on while you watch{mic.on ? ', and the microphone is open' : ''}. Everything turns off when you leave this page.</span>
          {:else if phase === 'connecting'}
            <strong>Turning on the camera</strong>
            <span>The camera light on your PC will come on.</span>
          {:else}
            <strong>Camera is off</strong>
            <span>Nothing is being streamed. The camera light on your PC is off.</span>
          {/if}
        </div>
      </div>

      <div class="tiles">
        <Pressable class="tile {stopped ? '' : 'stop'}" label={stopped ? 'Turn on camera' : 'Turn off camera'} haptic={false} onclick={toggleCamera}>
          <span class="tile-ic"><Icon name={stopped ? 'camera' : 'camera-off'} size={22} /></span><span class="tile-l">{stopped ? 'Start' : 'Stop'}</span>
        </Pressable>
        <Pressable class="tile" label="Take snapshot" disabled={phase !== 'live'} onclick={snapshot}>
          <span class="tile-ic"><Icon name="image" size={22} /></span><span class="tile-l">Snapshot</span>
        </Pressable>
        {#if canMic}
          <Pressable class="tile {mic.on ? 'on' : ''}" label={mic.on ? 'Stop listening' : 'Listen in'} pressed={mic.on} disabled={phase !== 'live'} haptic={false} onclick={toggleListen}>
            <span class="tile-ic"><Icon name={mic.on ? 'volume' : 'headphones'} size={22} /></span><span class="tile-l">{mic.on ? 'Listening' : 'Listen'}</span>
          </Pressable>
        {/if}
        {#if canAi}
          <Pressable class="tile" label="Ask AI what it sees" disabled={phase !== 'live'} onclick={() => ask('What do you see?')}>
            <span class="tile-ic"><Icon name="sparkle" size={22} /></span><span class="tile-l">Ask AI</span>
          </Pressable>
        {/if}
      </div>

      {#if mic.on && mic.blocked}
        <button class="unblock" onclick={() => mic.unblock()}><Icon name="volume" size={16} />Tap to hear audio</button>
      {/if}

      {#if snaps.length}
        <section class="snaps">
          <h3 class="t-eyebrow">Snapshots</h3>
          <div class="strip">
            {#each snaps as s (s.id)}
              <Pressable class="thumb" label="Snapshot from {timeOfDay(s.at)}" onclick={() => openSnap(s)}>
                <img src={s.url} alt="" />
                <span class="t-time num">{timeOfDay(s.at)}</span>
              </Pressable>
            {/each}
          </div>
          <p class="foot">Snapshots stay on this phone until you leave this page — save the ones you want.</p>
        </section>
      {/if}

      {#if devices && devices.length > 1}
        <ListGroup header="Camera">
          {#each devices as d (d.id || d.index)}
            <ListRow title={d.name} icon="camera" iconTint={d.index === device ? 'accent' : 'neutral'} checked={d.index === device} haptic={false} onclick={() => pickDevice(d)} />
          {/each}
        </ListGroup>
      {/if}

      <p class="foot">
        {watchers.length ? `Watching now: ${watchers.join(', ')}. ` : ''}The camera only runs while this page is open and on screen.
      </p>
    </div>
  {/if}
</Page>

<Sheet bind:open={snapOpen} title="Snapshot" subtitle={viewing ? `${dayDate(viewing.at)} at ${timeOfDay(viewing.at)}` : undefined}>
  {#if viewing}
    <div class="shot">
      <img src={viewing.url} alt="Camera snapshot" />
      <div class="shot-actions">
        <Button variant="filled" full icon="share" onclick={shareSnap}>Save or share</Button>
        {#if canAi}<Button variant="tinted" full icon="sparkle" onclick={() => ask('What do you see?', viewing?.blob ?? null)}>Ask AI about it</Button>{/if}
        <Button variant="plain" full icon="trash" onclick={deleteSnap}>Delete</Button>
      </div>
    </div>
  {/if}
</Sheet>

{#if canAi}
  <VisionSheet
    bind:open={aiOpen}
    source="camera"
    prompt={aiPrompt}
    capture={() => aiBlob ?? stream.lastBlob}
    suggestions={['Is anyone there?', 'Is the window open?', 'Is the cat okay?']}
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
  .cam {
    position: relative;
    width: min(100%, calc((100dvh - 320px) * var(--ar)));
    min-width: min(100%, 280px);
    aspect-ratio: var(--ar);
    border-radius: var(--r-card);
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: var(--shadow-card);
  }
  .cam.is-live {
    box-shadow: 0 0 0 2px var(--bad), var(--shadow-card);
  }
  .cam img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    user-select: none;
    transition: opacity 300ms var(--ease-out);
  }
  .cam img.dim {
    opacity: 0.35;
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
      opacity: 0.75;
    }
    to {
      opacity: 0;
    }
  }

  .ov {
    position: absolute;
    left: 10px;
    right: 10px;
    display: flex;
    align-items: center;
    gap: 6px;
    pointer-events: none;
  }
  .ov.top {
    top: 10px;
  }
  .ov.bottom {
    bottom: 10px;
  }
  .grow {
    flex: 1;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    max-width: 55%;
    padding: 0 9px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.5);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pill.live {
    background: var(--bad);
    letter-spacing: 0.04em;
  }
  .pill.live .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #fff;
    animation: ao-pulse 1.6s ease-in-out infinite;
  }
  .pill.live .num {
    font-weight: var(--w-regular);
    opacity: 0.9;
  }
  .stamp {
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    text-shadow: 0 1px 3px rgb(0 0 0 / 0.7);
    letter-spacing: 0.02em;
  }
  .bars {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 12px;
  }
  .bars i {
    width: 3px;
    height: 12px;
    border-radius: 2px;
    background: #fff;
    transform-origin: 50% 50%;
    transition: transform 120ms linear;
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
    color: #fff;
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .veil.soft {
    color: rgb(255 255 255 / 0.8);
  }
  .veil-ic {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.14);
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

  .privacy {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-control);
    background: var(--fill-3);
    color: var(--label-2);
  }
  .privacy.on {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .p-ic {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: var(--fill-2);
    margin-top: 1px;
  }
  .privacy.on .p-ic {
    background: var(--bad);
    color: #fff;
  }
  .p-ring {
    position: absolute;
    inset: -4px;
    border-radius: 50%;
    border: 2px solid var(--bad);
    animation: ring 1.8s var(--ease-out) infinite;
  }
  @keyframes ring {
    from {
      transform: scale(0.85);
      opacity: 0.9;
    }
    to {
      transform: scale(1.35);
      opacity: 0;
    }
  }
  .p-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .p-text strong {
    font-size: var(--fs-headline);
    font-weight: var(--w-bold);
    color: inherit;
    letter-spacing: -0.01em;
  }
  .privacy:not(.on) .p-text strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .p-text span {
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
  .tiles :global(.tile.stop) {
    color: var(--bad);
  }
  .tiles :global(.tile.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .tiles :global(.tile[aria-disabled='true']),
  .tiles :global(.tile:disabled) {
    color: var(--label-4);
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

  .unblock {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }

  .snaps {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .snaps h3 {
    margin: 0 var(--sp-4);
  }
  .strip {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin));
    padding: 2px var(--margin) 4px;
  }
  .strip::-webkit-scrollbar {
    display: none;
  }
  .strip :global(.thumb) {
    position: relative;
    flex: none;
    width: 128px;
    aspect-ratio: 16 / 9;
    border-radius: var(--r-sm);
    overflow: hidden;
    box-shadow: var(--shadow-card);
    animation: snap-in 360ms var(--spring-bouncy) both;
  }
  @keyframes snap-in {
    from {
      transform: scale(0.6);
      opacity: 0;
    }
  }
  .strip img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .t-time {
    position: absolute;
    left: 6px;
    bottom: 4px;
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    text-shadow: 0 1px 3px rgb(0 0 0 / 0.8);
  }
  .foot {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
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
    .flash,
    .p-ring,
    .pill.live .dot,
    .veil,
    .strip :global(.thumb) {
      animation: none;
    }
  }
</style>
