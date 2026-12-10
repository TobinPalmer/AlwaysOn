<!--
  Camera: Ring-style live view of the PC webcam with two-way talk. The live view runs ONLY while this
  page is on screen and the app is focused: leaving the page, backgrounding the app or locking the
  phone turns it off. The PC's camera light is hardware-wired and stays on whenever the camera is open;
  a compact banner says so and opens the privacy details. Hold the mic disc on the live view to talk.
  Under the view: a 24 h scrubber over footage recorded on the PC, then Listen / Snapshot / Record Clip,
  snapshots + clips kept on this phone, the motion-event timeline, alerts (with an arming schedule) and
  AI watch rules.
  Params (deep links / screenshots): ?full=1 immersive · ?event=<id|latest|person|pet|motion>
    · ?sheet=snap|privacy|alerts|rule · ?scrub=<minutes ago> (recorded footage)
    · ?connecting=1 (holds the live view in its "Turning on the camera…" state, for screenshots)
-->
<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { hub, topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { timeOfDay, dayDate, clock } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import type { CameraDevice, CameraServerMsg, ViewerState } from '$lib/types/desktop';
  import { StreamClient, shareImage } from './media/stream.svelte.js';
  import { usePageVisible } from './media/visible.svelte.js';
  import { MicListener } from './media/listen.svelte.js';
  import { PushToTalk } from './media/talk.svelte.js';
  import VisionSheet from './media/VisionSheet.svelte';
  import ZoomView from './media/camera/ZoomView.svelte';
  import TalkTile from './media/camera/TalkTile.svelte';
  import Immersive from './media/camera/Immersive.svelte';
  import EventTimeline from './media/camera/EventTimeline.svelte';
  import EventSheet from './media/camera/EventSheet.svelte';
  import PrivacySheet from './media/camera/PrivacySheet.svelte';
  import AlertsWatch from './media/camera/AlertsWatch.svelte';
  import ScrubTimeline from './media/camera/ScrubTimeline.svelte';
  import { CameraEvents } from './media/camera/events.svelte.js';
  import { Footage } from './media/camera/footage.svelte.js';
  import { ClipRecorder, MAX_CLIP_S, type Clip } from './media/camera/recorder.svelte.js';
  import { describe } from './media/camera/describe';
  import { cameraSuggestions } from './media/camera/suggest';
  import { snaps as store, bakeFilter, luma as frameLuma, type Snap } from './media/camera/snapshots';
  import type { CameraEvent } from './media/camera/types';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const canCam = $derived(has('camera'));
  const canMic = $derived(has('mic'));
  const canTalk = $derived(has('talkback'));
  const canAi = $derived(has('ai'));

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

  // ---------------------------------------------------------------- devices
  let devices = $state<CameraDevice[] | null>(null);
  let device = $state(Number(load('ao.camera.device', '0')) || 0);
  let info = $state<{ width: number; height: number; fps: number; device: string } | null>(null);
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
    lum = null;
    zoom?.reset();
    save('ao.camera.device', String(d.index));
    if (stream.wanted) stream.reopen({ device: d.index });
  }

  // ---------------------------------------------------------------- stream (visible-only)
  const stream = new StreamClient<CameraServerMsg>({
    path: '/stream/camera',
    kind: 'image',
    onjson: (m) => {
      if (m.type === 'info') info = { width: m.width, height: m.height, fps: m.fps, device: m.device };
    },
  });
  const vis = usePageVisible({ focus: true });
  let stopped = $state(false);
  const holdConnecting = untrack(() => params.connecting === '1');
  const want = $derived(canCam && vis.value && !stopped && !holdConnecting);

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
    if (stopped) {
      mic.stop();
      ptt.stop();
      full = false;
    }
    privacyOpen = false;
  }

  // ---------------------------------------------------------------- night vision (client-side enhancement)
  const NIGHT = 'brightness(1.65) contrast(1.12) saturate(0.8)';
  let night = $state(load('ao.camera.night', '0') === '1');
  function toggleNight() {
    night = !night;
    haptic('select');
    save('ao.camera.night', night ? '1' : '0');
  }
  /** frame brightness 0..1, sampled every few seconds while live (low-light hint + AI suggestions) */
  let lum = $state<number | null>(null);
  $effect(() => {
    if (!live) return;
    const tick = () => {
      const b = stream.lastBlob;
      if (b) void frameLuma(b).then((v) => v !== null && (lum = v));
    };
    const first = setTimeout(tick, 600);
    const id = setInterval(tick, 5000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  });
  const dark = $derived(lum !== null && lum < 0.2);

  // ---------------------------------------------------------------- listen-in + push-to-talk
  const mic = new MicListener();
  let chime = $state(load('ao.camera.chime', '1') === '1');
  const ptt = new PushToTalk({ duck: mic, chime: () => chime });
  $effect(() => {
    if (!want) {
      untrack(() => {
        mic.stop();
        ptt.stop();
        if (rec.recording) void rec.stop().then(keepClip);
      });
    }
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
  function toggleChime() {
    chime = !chime;
    save('ao.camera.chime', chime ? '1' : '0');
    toast.show(chime ? 'A chime plays on your PC before you speak' : 'No chime before you speak', { icon: 'bell' });
  }
  const bars = $derived.by(() => {
    const h = mic.history.slice(-5);
    while (h.length < 5) h.unshift(0);
    return h;
  });
  const micTopic = topic<ViewerState>('mic');
  const talkBusy = $derived(!ptt.talking ? (micTopic.value?.talkback?.[0] ?? null) : null);

  // ---------------------------------------------------------------- zoom + immersive
  let scale = $state(1);
  let zoom = $state<ReturnType<typeof ZoomView>>();
  let full = $state(untrack(() => params.full === '1'));
  function enterFull() {
    haptic('medium');
    full = true;
  }

  // ---------------------------------------------------------------- snapshots (kept on this phone)
  interface Shot extends Snap {
    /** photo, or the clip's poster frame */
    url: string;
    /** the clip itself */
    clipUrl?: string;
  }
  let shots = $state<Shot[] | null>(null);
  let flash = $state(0);
  let viewing = $state<Shot | null>(null);
  let snapOpen = $state(false);
  let confirmDel = $state(false);
  let taking = $state(false);

  const isClip = (s: Snap) => s.kind === 'clip';
  const withUrl = (s: Snap): Shot => ({
    ...s,
    url: URL.createObjectURL(isClip(s) ? (s.poster ?? s.blob) : s.blob),
    clipUrl: isClip(s) ? URL.createObjectURL(s.blob) : undefined,
  });
  const revoke = (s: Shot) => {
    URL.revokeObjectURL(s.url);
    if (s.clipUrl) URL.revokeObjectURL(s.clipUrl);
  };
  /** what gets stored (object URLs are per-session) */
  const raw = ({ url: _u, clipUrl: _c, ...s }: Shot): Snap => s;
  const fileName = (s: Snap) => {
    const d = new Date(s.at);
    const p = (n: number) => String(n).padStart(2, '0');
    const when = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
    return isClip(s) ? `Camera clip ${when}.${s.blob.type.includes('mp4') ? 'mp4' : 'webm'}` : `Camera ${when}.jpg`;
  };
  onMount(() => {
    void store
      .list()
      .then((all) => (shots = all.map(withUrl)))
      .catch(() => (shots = []));
  });

  async function snapshot(open = false) {
    if (taking) return;
    taking = true;
    haptic('medium');
    try {
      let b = live ? stream.lastBlob : null;
      if (!b) {
        const r = await api.get<Response>('/camera/snapshot', { query: { device }, raw: true, retries: 0 });
        b = await r.blob();
      }
      if (night) b = await bakeFilter(b, NIGHT);
      flash++;
      const s: Shot = withUrl({ id: `s${Date.now().toString(36)}`, at: Date.now(), device: devName, blob: b, night });
      shots = [s, ...(shots ?? [])];
      void caption(s, true);
      await store.put(raw(s)).catch(() => toast.warning("Couldn't keep this snapshot after you leave — storage is full", { icon: 'warning' }));
      if (open) openSnap(s);
    } catch (e) {
      toast.error(e);
    } finally {
      taking = false;
    }
  }
  function openSnap(s: Shot) {
    viewing = s;
    confirmDel = false;
    snapOpen = true;
  }
  /** share sheet (falls back to a download where sharing files isn't supported) */
  async function shareSnap(s: Shot | null = viewing) {
    if (!s) return;
    const r = await shareImage(s.blob, fileName(s));
    if (r === 'downloaded') toast.success('Saved to Downloads', { icon: 'download' });
  }
  /** straight to Downloads / Files */
  function saveSnap(s: Shot | null = viewing) {
    if (!s) return;
    const a = document.createElement('a');
    a.href = s.clipUrl ?? s.url;
    a.download = fileName(s);
    document.body.appendChild(a);
    a.click();
    a.remove();
    haptic('success');
    toast.success(isClip(s) ? 'Clip saved to Downloads' : 'Saved to Downloads', { icon: 'download' });
  }

  // AI description of a snapshot (or a clip's poster frame), kept with it. New snapshots and clips get
  // one automatically (quietly: no toast if it fails); "Describe Again" re-runs it out loud.
  /** id → streamed text so far, present while that shot is being described */
  let drafts = $state<Record<string, string>>({});
  const descCtls = new Map<string, AbortController>();
  async function caption(s: Shot, quiet: boolean) {
    if (!canAi || s.id in drafts) return;
    const c = new AbortController();
    descCtls.set(s.id, c);
    drafts = { ...drafts, [s.id]: '' };
    try {
      const text = await describe(isClip(s) ? (s.poster ?? s.blob) : s.blob, (t) => s.id in drafts && (drafts = { ...drafts, [s.id]: t }), c.signal);
      if (!text) throw new Error("The assistant didn't describe this one");
      const cur = (shots ?? []).find((x) => x.id === s.id);
      if (!cur) return;
      const upd: Shot = { ...cur, caption: text };
      shots = (shots ?? []).map((x) => (x.id === s.id ? upd : x));
      if (viewing?.id === s.id) viewing = upd;
      void store.put(raw(upd)).catch(() => {});
    } catch (e) {
      if (!quiet && !c.signal.aborted) toast.error(e);
    } finally {
      descCtls.delete(s.id);
      const { [s.id]: _done, ...rest } = drafts;
      drafts = rest;
    }
  }
  function describeSnap(s: Shot) {
    if (!canAi || s.id in drafts) return;
    if (viewing?.id !== s.id || !snapOpen) openSnap(s);
    haptic('light');
    void caption(s, false);
  }
  /** the first sentence, for the one-line caption under a thumbnail */
  const firstLine = (t: string) => t.split(/(?<=[.!?])\s/)[0];

  // ---------------------------------------------------------------- record a clip (on this phone)
  const rec = new ClipRecorder();
  async function keepClip(c: Clip | null) {
    if (!c) {
      toast.error("Couldn't save the clip");
      return;
    }
    const s = withUrl({ id: `c${Date.now().toString(36)}`, at: Date.now() - c.duration * 1000, device: devName, blob: c.blob, poster: c.poster ?? undefined, kind: 'clip', duration: c.duration, night });
    shots = [s, ...(shots ?? [])];
    if (s.poster) void caption(s, true);
    haptic('success');
    toast.success(`Clip saved · ${clock(c.duration)}`, { icon: 'film' });
    await store.put(raw(s)).catch(() => toast.warning("Couldn't keep this clip after you leave — storage is full", { icon: 'warning' }));
  }
  rec.onautostop = (c) => void keepClip(c);
  async function toggleRecord() {
    if (rec.recording) {
      haptic('light');
      await keepClip(await rec.stop());
      return;
    }
    haptic('medium');
    const ok = await rec.start(() => stream.lastBlob, night ? NIGHT : '').catch(() => false);
    if (!ok) toast.error("Couldn't start recording on this device");
  }
  function deleteSnap(s: Shot | null = viewing) {
    if (!s) return;
    haptic('warning');
    const at = (shots ?? []).findIndex((x) => x.id === s.id);
    shots = (shots ?? []).filter((x) => x.id !== s.id);
    if (viewing?.id === s.id) snapOpen = false;
    confirmDel = false;
    descCtls.get(s.id)?.abort();
    void store.remove(s.id);
    let undone = false;
    toast.undo('Snapshot deleted', () => {
      undone = true;
      const list = [...(shots ?? [])];
      list.splice(Math.max(0, at), 0, s);
      shots = list;
      void store.put(raw(s));
    });
    setTimeout(() => !undone && revoke(s), 6500);
  }
  const shotItems = (s: Shot): MenuItem[] => [
    { label: 'Share…', icon: 'share', run: () => void shareSnap(s) },
    { label: 'Save to Downloads', icon: 'download', run: () => saveSnap(s) },
    ...(canAi
      ? [
          { label: s.caption ? 'Describe Again' : 'Describe with AI', icon: 'sparkle' as const, run: () => void describeSnap(s) },
          { label: 'Ask AI About This', icon: 'assistant' as const, run: () => ask('What do you see?', isClip(s) ? (s.poster ?? null) : s.blob) },
        ]
      : []),
    { label: 'Delete', icon: 'trash', destructive: true, run: () => deleteSnap(s) },
  ];

  // ---------------------------------------------------------------- events
  const ev = new CameraEvents();
  $effect(() => {
    if (canCam) {
      const d = device;
      untrack(() => void ev.load(d));
    }
  });
  let sel = $state<CameraEvent | null>(null);
  let eventOpen = $state(false);
  function openEvent(e: CameraEvent) {
    sel = e;
    eventOpen = true;
  }
  let deepEvent: string | undefined = untrack(() => params.event);
  $effect(() => {
    if (!deepEvent || ev.loading || !ev.list.length) return;
    const k = deepEvent;
    deepEvent = undefined;
    const e = k === 'latest' ? ev.list[0] : k === 'person' || k === 'pet' || k === 'motion' ? ev.list.find((x) => x.kind === k) : ev.list.find((x) => x.id === k);
    if (e) untrack(() => openEvent(e));
  });
  let watching = $state(0);
  /** a rule's test result → open that clip */
  function openEventId(id: string) {
    const e = ev.list.find((x) => x.id === id);
    if (e) openEvent(e);
    else toast.show('That clip is no longer on your PC', { icon: 'film' });
  }
  const alertsDeep = untrack(() => (params.sheet === 'alerts' ? 'arming' : params.sheet === 'rule' ? 'rule' : null));

  // ---------------------------------------------------------------- recorded footage + 24 h scrubber
  const footage = new Footage();
  $effect(() => {
    if (canCam) {
      const d = device;
      untrack(() => void footage.load(d));
    }
  });
  const scrubParam = untrack(() => Number(params.scrub));
  /** epoch ms of recorded footage being viewed; null = live */
  let scrubTs = $state<number | null>(scrubParam > 0 ? Date.now() - scrubParam * 60_000 : null);
  let scrubSrc = $state<string | null>(null);
  let scrubMissing = $state(false);
  const scrubbing = $derived(scrubTs !== null);
  $effect(() => {
    const ts = scrubTs;
    const d = device;
    if (ts === null) {
      scrubSrc = null;
      scrubMissing = false;
      return;
    }
    let gone = false;
    const t = setTimeout(() => {
      void footage.frame(d, ts, 960, 2000).then((u) => {
        if (gone) return;
        scrubMissing = !u;
        if (u) scrubSrc = u;
      });
    }, 30);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  });
  function scrub(ts: number | null) {
    if (ts !== null && scrubTs === null) ptt.stop();
    scrubTs = ts;
  }
  let camEl = $state<HTMLDivElement>();
  function jumpTo(ts: number) {
    eventOpen = false;
    scrub(ts);
    haptic('select');
    camEl?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center' });
  }

  // ---------------------------------------------------------------- AI
  let aiOpen = $state(false);
  let aiPrompt = $state('What do you see?');
  let aiBlob: Blob | null = null;
  function ask(q: string, blob: Blob | null = null) {
    aiPrompt = q;
    aiBlob = blob;
    snapOpen = false;
    eventOpen = false;
    aiOpen = true;
  }
  const suggestions = $derived(cameraSuggestions(ev.list, { desk: device === 1, luma: lum }));

  // ---------------------------------------------------------------- privacy
  let privacyOpen = $state(untrack(() => params.sheet === 'privacy'));
  const viewers = topic<ViewerState>('camera');
  const watchers = $derived(viewers.value?.viewers ?? []);
  const others = $derived(watchers.length > 1 ? watchers.slice(1) : []);

  // deep link: ?sheet=snap takes a snapshot once live and opens it
  let deepSnap = untrack(() => params.sheet === 'snap');
  $effect(() => {
    if (deepSnap && live) {
      deepSnap = false;
      setTimeout(() => void snapshot(true), 400);
    }
  });

  onDestroy(() => {
    stream.dispose();
    ptt.dispose();
    mic.dispose();
    ev.dispose();
    footage.dispose();
    for (const c of descCtls.values()) c.abort();
    // leaving mid-recording keeps the clip
    if (rec.recording) void rec.stop().then((c) => c && store.put({ id: `c${Date.now().toString(36)}`, at: Date.now() - c.duration * 1000, device: devName, blob: c.blob, poster: c.poster ?? undefined, kind: 'clip', duration: c.duration, night }));
    for (const s of shots ?? []) revoke(s);
  });

  const offline = $derived(hub.status === 'offline');
  const aspect = $derived(info ? info.width / info.height : 16 / 9);
  const devName = $derived(info?.device ?? devices?.find((d) => d.index === device)?.name ?? 'Camera');
  const quality = $derived(info ? `${info.height}p · ${stream.fps || info.fps} fps` : null);
  const phase = $derived<'live' | 'connecting' | 'error' | 'off' | 'away' | 'offline'>(
    holdConnecting ? 'connecting' : stopped ? 'off' : !vis.value ? 'away' : live ? 'live' : offline ? 'offline' : stream.status === 'error' ? 'error' : 'connecting',
  );
  const awayText = $derived(
    vis.reason === 'blur' ? 'Camera turned off while AlwaysOn isn’t focused' : vis.reason === 'background' ? 'Camera turned off in the background' : 'Camera turned off while you’re away',
  );
  // calm by default: a small red "on air" dot + plain text; red tone only for something unexpected
  const banner = $derived.by(() => {
    if (phase === 'live' || phase === 'connecting') {
      if (others.length) return { tone: 'alert', icon: 'eye' as const, text: `${others[0]} is also watching` };
      if (ptt.talking) return { tone: 'on', icon: 'volume' as const, text: 'Your voice is playing on your PC' };
      if (rec.recording) return { tone: 'on', icon: 'record' as const, text: 'Recording a clip to this phone' };
      if (mic.on) return { tone: 'on', icon: 'mic' as const, text: 'Camera light and microphone are on' };
      return { tone: 'on', icon: 'camera' as const, text: 'Camera light is on at your PC' };
    }
    if (phase === 'away') return { tone: 'off', icon: 'camera-off' as const, text: 'Camera is off while you’re away' };
    return { tone: 'off', icon: 'camera-off' as const, text: watching ? 'Live view is off · motion alerts still on' : 'Camera is off · light is off' };
  });

  // ⋯ menu + camera picker
  let more = $state<ReturnType<typeof ContextMenu>>();
  let picker = $state<ReturnType<typeof ContextMenu>>();
  const camItems = $derived<MenuItem[]>((devices ?? []).map((d) => ({ label: d.name, icon: 'camera', checked: d.index === device, run: () => pickDevice(d) })));
  const moreItems = $derived<MenuItem[]>([
    { label: 'Night Vision', icon: 'moon', checked: night, run: toggleNight },
    ...(canTalk ? [{ label: 'Chime Before Talking', icon: 'bell' as const, checked: chime, run: toggleChime }] : []),
    { label: 'Full Screen', icon: 'maximize', disabled: phase !== 'live', run: enterFull },
    ...(rec.supported ? [{ label: rec.recording ? 'Stop Recording' : 'Record Clip', icon: rec.recording ? ('stop' as const) : ('record' as const), disabled: phase !== 'live' || scrubbing, run: () => void toggleRecord() }] : []),
    ...(devices && devices.length > 1 ? camItems : []),
    { label: 'Privacy Details', icon: 'shield', run: () => (privacyOpen = true) },
    stopped ? { label: 'Turn On Camera', icon: 'camera', run: toggleCamera } : { label: 'Turn Off Camera', icon: 'camera-off', destructive: true, run: toggleCamera },
  ]);
</script>

<Page title="Camera" large={false} bleed>
  {#snippet actions()}
    {#if canCam}
      {#if canAi}
        <Button round variant="plain" icon="sparkle" label="Ask what the camera sees" disabled={!live} onclick={() => ask('What do you see?')} />
      {/if}
      <ContextMenu items={moreItems} bind:this={more}>
        <Button round variant="plain" icon="ellipsis" label="More camera options" onclick={() => more?.show()} />
      </ContextMenu>
    {/if}
  {/snippet}

  {#if !canCam}
    <div class="pad">
      <EmptyState icon="camera-off" title="Camera is unavailable" body="Your PC doesn't have a camera, or camera access is turned off in AlwaysOn." />
    </div>
  {:else}
    <div class="vwrap" style="--ar:{aspect}">
      <div class="cam" bind:this={camEl}>
        {#if scrubbing ? scrubSrc || stream.frame : stream.frame && phase !== 'off'}
          <ZoomView
            bind:this={zoom}
            src={scrubbing ? (scrubSrc ?? stream.frame) : stream.frame}
            alt={scrubbing ? `Recorded footage from ${devName}` : `Live view from ${devName}`}
            bind:scale
            filter={night ? NIGHT : ''}
            dim={scrubbing ? scrubMissing || !scrubSrc : phase !== 'live'}
          />
        {/if}
        {#key flash}{#if flash}<span class="flash" aria-hidden="true"></span>{/if}{/key}

        {#if scrubbing && scrubTs !== null}
          <div class="ov top">
            <span class="pill recd"><Icon name="history" size={13} stroke={2.4} />{dayDate(scrubTs) === dayDate(now) ? 'Today' : 'Yesterday'}<span class="num">{timeOfDay(scrubTs)}</span></span>
            <span class="grow"></span>
          </div>
          {#if scrubMissing}
            <div class="veil soft">
              <span class="veil-ic"><Icon name="film" size={22} /></span>
              <span class="veil-t">Nothing recorded at {timeOfDay(scrubTs)}</span>
              <span class="veil-s">Your PC was off or asleep. Drag to another time.</span>
            </div>
          {/if}
          <div class="ov bottom">
            <span class="grow"></span>
            <button class="glass" class:on={night} onclick={toggleNight} aria-pressed={night} aria-label="Night vision"><Icon name="moon" size={16} stroke={2.2} /></button>
            <button class="glass golive" onclick={() => (haptic('light'), scrub(null))}><span class="gl-dot" aria-hidden="true"></span>Live</button>
          </div>
        {:else if phase === 'live'}
          <div class="ov top">
            <span class="pill live"><span class="dot"></span>LIVE<span class="num">{clock(liveSince ? (now - liveSince) / 1000 : 0)}</span></span>
            {#if rec.recording}
              <span class="pill recp" aria-live="polite"><span class="rdot"></span><span class="num">{clock(rec.elapsed)}</span></span>
            {/if}
            <span class="grow"></span>
            <ContextMenu items={camItems} title="Camera" disabled={!devices || devices.length < 2} bind:this={picker}>
              <button class="pill dev" onclick={() => devices && devices.length > 1 && picker?.show()} aria-label="Camera: {devName}{quality ? `, ${quality}` : ''}">
                <span class="dev-n">{devName}</span>
                {#if quality}<span class="dev-q num">{quality}</span>{/if}
                {#if devices && devices.length > 1}<Icon name="chevron-down" size={12} stroke={2.6} />{/if}
              </button>
            </ContextMenu>
          </div>
          <div class="ov bottom">
            <span class="stamp num">{timeOfDay(now)}</span>
            {#if mic.on}
              <span class="pill"><Icon name="headphones" size={13} stroke={2.2} /><span class="bars" aria-hidden="true">{#each bars as b, i (i)}<i style="transform: scaleY({0.18 + b * 0.82})"></i>{/each}</span></span>
            {/if}
            <span class="grow"></span>
            {#if scale > 1.05}
              <button class="pill zoomchip num" onclick={() => zoom?.reset()} aria-label="Reset zoom">{scale.toFixed(1)}×</button>
            {/if}
            <button class="glass" class:on={night} class:wide={dark && !night} onclick={toggleNight} aria-pressed={night} aria-label="Night vision">
              <Icon name="moon" size={16} stroke={2.2} />{#if dark && !night}<span>Low light</span>{/if}
            </button>
            <button class="glass" onclick={enterFull} aria-label="Full screen"><Icon name="maximize" size={16} stroke={2.2} /></button>
          </div>
          {#if canTalk}
            <!-- Ring-style: hold the disc on the picture to talk -->
            <div class="talk-ov">
              <TalkTile {ptt} variant="overlay" busy={talkBusy} />
            </div>
          {/if}
        {:else if phase === 'off'}
          <div class="veil">
            <span class="veil-ic"><Icon name="camera-off" size={24} /></span>
            <span class="veil-t">Camera is off</span>
            <Button variant="filled" icon="camera" onclick={toggleCamera}>Turn On Camera</Button>
          </div>
        {:else if phase === 'away'}
          <div class="veil">
            <span class="veil-ic"><Icon name="camera-off" size={24} /></span>
            <span class="veil-t">{awayText}</span>
            <span class="veil-s">It turns back on when you return.</span>
          </div>
        {:else if phase === 'offline'}
          <div class="veil">
            <span class="veil-ic"><Icon name="wifi-off" size={24} /></span>
            <span class="veil-t">Can't reach your PC</span>
            <span class="veil-s">The live view comes back when you're connected.</span>
          </div>
        {:else if phase === 'error'}
          <div class="veil">
            <span class="veil-ic bad"><Icon name="warning" size={24} /></span>
            <span class="veil-t">{stream.error ?? "Couldn't open the camera"}</span>
            <Button size="sm" variant="filled" icon="refresh" onclick={() => stream.reopen({ device })}>Try Again</Button>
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
      {#if !footage.unavailable}
        <ScrubTimeline segments={footage.segments} events={ev.list} value={scrubTs} onchange={scrub} />
      {/if}

      <!-- privacy: one calm line (red only when something's unexpected); details in a sheet -->
      <button class="privacy {banner.tone}" onclick={() => (privacyOpen = true)} aria-live="polite" aria-haspopup="dialog">
        {#if banner.tone === 'on'}
          <span class="p-dot" class:pulse={phase === 'live'} aria-hidden="true"></span>
        {:else}
          <span class="p-ic"><Icon name={banner.icon} size={15} stroke={2.2} /></span>
        {/if}
        <span class="p-t">{banner.text}</span>
        <span class="p-chev"><Icon name="chevron-right" size={14} stroke={2.4} /></span>
      </button>

      <div class="tiles">
        {#if canMic}
          <Pressable class="tile {mic.on ? 'on' : ''}" label={mic.on ? 'Stop listening' : 'Listen in'} pressed={mic.on} disabled={phase !== 'live'} haptic={false} onclick={toggleListen}>
            <span class="tile-ic">
              {#if mic.on}
                <span class="bars big" aria-hidden="true">{#each bars as b, i (i)}<i style="transform: scaleY({0.18 + b * 0.82})"></i>{/each}</span>
              {:else}
                <Icon name="headphones" size={22} />
              {/if}
            </span>
            <span class="tile-l">{mic.on ? 'Listening' : 'Listen'}</span>
          </Pressable>
        {/if}
        <Pressable class="tile" label="Take snapshot" disabled={phase !== 'live' || taking} haptic={false} onclick={() => snapshot()}>
          <span class="tile-ic"><Icon name="camera" size={22} /></span><span class="tile-l">Snapshot</span>
        </Pressable>
        {#if rec.supported}
          <Pressable
            class="tile {rec.recording ? 'rec' : ''}"
            label={rec.recording ? 'Stop recording' : `Record a clip (up to ${MAX_CLIP_S} seconds)`}
            pressed={rec.recording}
            disabled={(phase !== 'live' || scrubbing) && !rec.recording}
            haptic={false}
            onclick={() => void toggleRecord()}
          >
            <span class="tile-ic">
              {#if rec.recording}<span class="stop-sq" aria-hidden="true"></span>{:else}<Icon name="record" size={22} />{/if}
            </span>
            <span class="tile-l num">{rec.recording ? clock(rec.elapsed) : 'Record Clip'}</span>
          </Pressable>
        {/if}
      </div>
      {#if phase === 'connecting'}
        <p class="tiles-wait" aria-live="polite">Waiting for camera…</p>
      {/if}

      {#if mic.on && mic.blocked}
        <button class="unblock" onclick={() => mic.unblock()}><Icon name="volume" size={16} />Tap to Hear Audio</button>
      {/if}

      <section class="snaps" aria-label="Snapshots">
        <div class="sec-h">
          <h3 class="t-title3">Snapshots</h3>
          {#if shots?.length}<span class="sec-c num">{shots.length}</span>{/if}
        </div>
        {#if shots === null}
          <div class="strip"><span class="thumb ph"></span><span class="thumb ph"></span></div>
        {:else if shots.length}
          <div class="strip">
            {#each shots as s (s.id)}
              <ContextMenu items={shotItems(s)} title={`${dayDate(s.at)} at ${timeOfDay(s.at)}`}>
                <Pressable class="shot-i" label="{s.kind === 'clip' ? 'Clip' : 'Snapshot'} from {dayDate(s.at)} at {timeOfDay(s.at)}{s.caption ? `: ${s.caption}` : ''}" onclick={() => openSnap(s)}>
                  <span class="thumb">
                    <img src={s.url} alt="" draggable="false" />
                    {#if s.kind === 'clip'}<span class="t-clip num"><Icon name="play" size={9} stroke={3} />{clock(s.duration ?? 0)}</span>{/if}
                    <span class="t-time num">{timeOfDay(s.at)}</span>
                    {#if s.night}<span class="t-night" aria-label="Night vision"><Icon name="moon" size={10} stroke={2.6} /></span>{/if}
                  </span>
                  {#if s.id in drafts}
                    <span class="t-cap" aria-hidden="true"><span class="t-shim"></span></span>
                  {:else if s.caption}
                    <span class="t-cap" aria-hidden="true"><Icon name="sparkle" size={10} stroke={2.4} /><span class="t-cap-t">{firstLine(s.caption)}</span></span>
                  {/if}
                </Pressable>
              </ContextMenu>
            {/each}
          </div>
        {:else}
          <!-- empty: passive (the Snapshot tile above is the one way to take one) -->
          <div class="empty">
            <span class="stack-g" aria-hidden="true">
              <span class="sg back"></span>
              <span class="sg mid"></span>
              <span class="sg front"><Icon name="image" size={18} stroke={1.9} /></span>
            </span>
            <p class="empty-t">Snapshots and clips you take stay on this phone</p>
          </div>
        {/if}
      </section>

      <EventTimeline {ev} onopen={openEvent} onretry={() => ev.load(device)} />

      <div class="settings">
        <AlertsWatch {canAi} desk={device === 1} onchange={(n) => (watching = n)} onmatch={openEventId} initial={alertsDeep} />
      </div>

    </div>
  {/if}
</Page>

{#if full && canCam}
  <Immersive
    bind:open={full}
    src={phase === 'off' ? null : stream.frame}
    alt="Live view from {devName}"
    {aspect}
    live={phase === 'live'}
    status={phase === 'connecting' ? 'connecting' : phase === 'away' ? awayText : phase === 'offline' ? "Can't reach your PC" : phase === 'off' ? 'Camera is off' : (stream.error ?? "Couldn't open the camera")}
    since={liveSince}
    {now}
    device={quality ? `${devName} · ${quality}` : devName}
    {night}
    filter={night ? NIGHT : ''}
    {ptt}
    {canTalk}
    {talkBusy}
    {canMic}
    micOn={mic.on}
    {bars}
    {flash}
    onnight={toggleNight}
    onlisten={toggleListen}
    onsnapshot={() => snapshot()}
  />
{/if}

<Sheet bind:open={snapOpen} title={viewing?.kind === 'clip' ? 'Clip' : 'Snapshot'} subtitle={viewing ? `${dayDate(viewing.at)} at ${timeOfDay(viewing.at)}` : undefined}>
  {#snippet trailing()}
    {#if viewing}
      <Button round size="sm" variant="gray" icon="share" label="Share" onclick={() => shareSnap()} />
    {/if}
  {/snippet}
  {#if viewing}
    <div class="shot">
      {#if viewing.kind === 'clip' && viewing.clipUrl}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video src={viewing.clipUrl} poster={viewing.url} controls playsinline preload="metadata"></video>
      {:else}
        <img src={viewing.url} alt="Camera snapshot from {viewing.device}" />
      {/if}
      <p class="shot-meta">
        {viewing.device}{viewing.kind === 'clip' ? ` · ${clock(viewing.duration ?? 0)}` : ''}{viewing.night ? ' · Night vision' : ''} · Saved on this phone
      </p>
      {#if viewing.id in drafts || viewing.caption}
        <div class="caption" aria-live="polite">
          <span class="cap-h"><Icon name="sparkle" size={13} stroke={2.4} />AI Description</span>
          {#if viewing.id in drafts}
            <p>{drafts[viewing.id]}{#if !drafts[viewing.id]}<span class="cap-wait">Looking…</span>{/if}<span class="caret" aria-hidden="true"></span></p>
          {:else}
            <p>{viewing.caption}</p>
          {/if}
        </div>
      {/if}
      <div class="shot-actions">
        <Button variant="filled" full icon="download" onclick={() => saveSnap()}>{viewing.kind === 'clip' ? 'Save Clip' : 'Save to Downloads'}</Button>
        {#if canAi}
          {#if !viewing.caption}
            <Button variant="tinted" full icon="sparkle" loading={viewing.id in drafts} onclick={() => viewing && describeSnap(viewing)}>Describe with AI</Button>
          {/if}
          <Button variant={viewing.caption ? 'tinted' : 'gray'} full icon="assistant" onclick={() => viewing && ask('What do you see?', viewing.kind === 'clip' ? (viewing.poster ?? null) : viewing.blob)}>Ask AI About This</Button>
        {/if}
        {#if confirmDel}
          <div class="confirm" role="group" aria-label="Confirm delete">
            <Button variant="gray" full onclick={() => (confirmDel = false)}>Cancel</Button>
            <Button variant="destructive" full icon="trash" onclick={() => deleteSnap()}>{viewing.kind === 'clip' ? 'Delete Clip' : 'Delete Snapshot'}</Button>
          </div>
        {:else}
          <Button variant="plain" full icon="trash" class="del" haptic="warning" onclick={() => (confirmDel = true)}>Delete</Button>
        {/if}
      </div>
    </div>
  {/if}
</Sheet>

<EventSheet bind:open={eventOpen} {ev} {footage} event={sel} {canAi} onask={(b, q) => ask(q, b)} onjump={jumpTo} />

<PrivacySheet
  bind:open={privacyOpen}
  {phase}
  since={liveSince}
  {now}
  micOn={mic.on}
  talking={ptt.talking}
  viewers={watchers}
  {watching}
  retention={footage.unavailable ? null : footage.retention}
  ontoggle={toggleCamera}
/>

{#if canAi}
  <VisionSheet bind:open={aiOpen} source="camera" prompt={aiPrompt} capture={() => aiBlob ?? stream.lastBlob} {suggestions} />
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
    width: min(100%, calc((100dvh - 360px) * var(--ar)));
    min-width: min(100%, 280px);
    max-width: 960px;
    aspect-ratio: var(--ar);
    border-radius: var(--r-card);
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: var(--shadow-card);
    isolation: isolate;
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
  .ov > :global(*) {
    pointer-events: auto;
  }
  .ov .stamp,
  .ov .pill.live {
    pointer-events: none;
  }
  .ov.top {
    top: 10px;
  }
  .ov.bottom {
    bottom: 8px;
  }
  .grow {
    flex: 1;
    pointer-events: none !important;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 9px;
    border: 0;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.5);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: #fff;
    font: inherit;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    white-space: nowrap;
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
  .pill.dev {
    max-width: 100%;
    min-width: 0;
    cursor: pointer;
  }
  .ov.top :global(.ctx-host),
  .ov.top > :global(div) {
    min-width: 0;
  }
  .dev-n {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dev-q {
    flex: none;
    font-weight: var(--w-regular);
    opacity: 0.8;
  }
  .zoomchip {
    cursor: pointer;
  }
  /* recorded footage: neutral, never the red LIVE */
  .pill.recd .num {
    font-weight: var(--w-regular);
    opacity: 0.9;
  }
  .pill.recp {
    pointer-events: none;
  }
  .rdot {
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: var(--bad);
    animation: ao-pulse 1.6s ease-in-out infinite;
  }
  .glass.golive {
    padding: 0 12px;
  }
  .gl-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--bad);
  }
  .talk-ov {
    position: absolute;
    left: 50%;
    bottom: 6px;
    translate: -50% 0;
    z-index: 1;
  }
  .glass {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 34px;
    height: 34px;
    padding: 0 9px;
    border: 0;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.5);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: #fff;
    font: inherit;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    cursor: pointer;
    position: relative;
    transition: transform 140ms var(--ease-out);
  }
  /* 44px hit area around the 34px glass buttons */
  .glass::after {
    content: '';
    position: absolute;
    inset: -5px;
  }
  .glass:active {
    transform: scale(0.92);
  }
  .glass.on {
    background: #fff;
    color: #000;
  }
  .glass.wide {
    background: rgb(255 255 255 / 0.22);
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
    background: currentColor;
    transform-origin: 50% 50%;
    transition: transform 120ms linear;
  }
  .bars.big {
    height: 22px;
    gap: 3px;
  }
  .bars.big i {
    height: 20px;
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
    padding: var(--sp-3) var(--margin) var(--sp-8);
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }

  .privacy {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    margin-bottom: calc(-1 * var(--sp-1));
    padding: 0 var(--sp-3) 0 var(--sp-4);
    border: 0;
    border-radius: var(--r-control);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
    text-align: left;
    cursor: pointer;
    transition: transform 140ms var(--ease-out);
    -webkit-tap-highlight-color: transparent;
  }
  .privacy:active {
    transform: scale(0.985);
  }
  /* small "on air" dot — the only red in the calm state */
  .p-dot {
    position: relative;
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--bad);
  }
  .p-dot.pulse::after {
    content: '';
    position: absolute;
    inset: -4px;
    border-radius: 50%;
    border: 1.5px solid var(--bad);
    animation: ring 2.4s var(--ease-out) infinite;
  }
  @keyframes ring {
    from {
      transform: scale(0.6);
      opacity: 0.8;
    }
    to {
      transform: scale(1.5);
      opacity: 0;
    }
  }
  .p-ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 20px;
    margin-left: -4px;
    color: var(--label-3);
  }
  .p-t {
    flex: 1;
    min-width: 0;
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .p-chev {
    display: grid;
    color: var(--label-3);
  }
  .privacy.off .p-t {
    font-weight: var(--w-medium);
    color: var(--label-2);
  }
  /* genuinely unexpected (someone else is watching) */
  .privacy.alert {
    background: var(--bad-bg);
    box-shadow: none;
    color: var(--bad);
  }
  .privacy.alert .p-ic,
  .privacy.alert .p-chev {
    color: var(--bad);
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
  .tiles :global(.tile.rec) {
    color: var(--bad);
  }
  .stop-sq {
    width: 16px;
    height: 16px;
    border-radius: 4px;
    background: var(--bad);
    animation: ao-pulse 1.6s ease-in-out infinite;
  }
  /* disabled (camera not live yet): the tile keeps its surface; glyph + label at ~40% so they stay legible */
  .tiles :global(.tile.disabled) {
    opacity: 1;
  }
  .tiles :global(.tile.disabled .tile-ic),
  .tiles :global(.tile.disabled .tile-l) {
    opacity: 0.4;
  }
  .tiles-wait {
    margin: calc(-1 * var(--sp-2)) 0 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    animation: ao-fade-in 240ms var(--ease-out) both;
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

  .sec-h {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    margin: 0 var(--sp-1);
  }
  .sec-h h3 {
    margin: 0;
  }
  .sec-c {
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .snaps {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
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
    display: block;
    width: 128px;
    aspect-ratio: 16 / 9;
    border-radius: var(--r-sm);
    overflow: hidden;
    background: var(--fill-3);
    box-shadow: var(--shadow-card);
  }
  .thumb.ph {
    box-shadow: none;
  }
  /* a snapshot tile: the thumbnail plus its one-line AI caption */
  .strip :global(.shot-i) {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 5px;
    width: 128px;
    animation: snap-in 360ms var(--spring-bouncy) both;
  }
  .t-cap {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    height: 16px;
    padding-inline: 2px;
    color: var(--accent);
  }
  .t-cap :global(svg) {
    flex: none;
  }
  .t-cap-t {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--label-2);
    font-size: var(--fs-caption1);
    line-height: 16px;
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .t-shim {
    width: 82%;
    height: 9px;
    border-radius: 5px;
    background: linear-gradient(90deg, var(--fill-3) 0%, var(--fill-2) 50%, var(--fill-3) 100%);
    background-size: 200% 100%;
    animation: t-shim 1.2s linear infinite;
  }
  @keyframes t-shim {
    from {
      background-position: 100% 0;
    }
    to {
      background-position: -100% 0;
    }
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
    -webkit-user-drag: none;
    user-select: none;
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
  .t-night {
    position: absolute;
    right: 5px;
    top: 5px;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: rgb(0 0 0 / 0.5);
    color: #fff;
  }
  /* empty state: a quiet photo-stack glyph + one line; no button (the Snapshot tile does that) */
  .empty {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 72px;
    padding: 0 var(--sp-1);
  }
  .stack-g {
    position: relative;
    flex: none;
    width: 52px;
    height: 44px;
  }
  .sg {
    position: absolute;
    left: 6px;
    top: 6px;
    width: 40px;
    height: 30px;
    border-radius: 7px;
    background: var(--fill-2);
  }
  .sg.back {
    transform: rotate(-10deg) translate(-3px, -1px);
    background: var(--fill-3);
  }
  .sg.mid {
    transform: rotate(6deg) translate(3px, -2px);
    background: var(--fill-2);
  }
  .sg.front {
    display: grid;
    place-items: center;
    top: 9px;
    background: var(--surface);
    box-shadow:
      0 0 0 0.5px var(--separator),
      0 2px 6px rgb(0 0 0 / 0.08);
    color: var(--label-3);
  }
  .empty-t {
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-3);
    text-wrap: pretty;
  }
  .t-clip {
    position: absolute;
    right: 5px;
    bottom: 4px;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 6px 1px 5px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.55);
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
  }

  .settings {
    margin-top: var(--sp-2);
  }

  .shot {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: 0 var(--sp-4) var(--sp-4);
  }
  .shot video {
    width: 100%;
    border-radius: var(--r-inner);
    background: #000;
    box-shadow: var(--shadow-card);
    display: block;
  }
  .caption {
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-control);
    background: var(--fill-3);
  }
  .cap-h {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .caption p {
    margin: 4px 0 0;
    font-size: var(--fs-body);
    line-height: 1.35;
    color: var(--label);
  }
  .cap-wait {
    color: var(--label-3);
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1em;
    margin-left: 2px;
    vertical-align: -0.15em;
    background: var(--accent);
    animation: ao-pulse 1s ease-in-out infinite;
  }
  .shot img {
    width: 100%;
    border-radius: var(--r-inner);
    box-shadow: var(--shadow-card);
    display: block;
  }
  .shot-meta {
    margin: 0 var(--sp-1);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .shot-actions {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .shot-actions :global(.del) {
    color: var(--bad);
  }
  .confirm {
    display: grid;
    grid-template-columns: 1fr 1.4fr;
    gap: var(--sp-2);
    animation: ao-fade-in 200ms var(--ease-out) both;
  }

  @media (prefers-reduced-motion: reduce) {
    .flash,
    .p-dot.pulse::after,
    .stop-sq,
    .rdot,
    .caret,
    .pill.live .dot,
    .veil,
    .confirm,
    .tiles-wait,
    .t-cap-t,
    .strip :global(.shot-i) {
      animation: none;
    }
    .t-shim {
      animation: none;
      opacity: 0.7;
    }
  }
</style>
