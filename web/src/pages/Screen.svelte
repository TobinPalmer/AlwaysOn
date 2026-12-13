<!--
  Screen: live view of a PC monitor (/stream/screen JPEG frames) that fits one phone screen.
    View      pinch / double-tap zoom (double-tap fits the window under your finger), "Window" pill
              zooms to the active window, expand button or two-finger double-tap → full screen
    Control   tap = click · hold = right-click · hold + move = drag · two fingers = scroll (a one-time coach
              over the picture says so) · key strip (arrows, Esc, Tab, Win, Alt+Tab, Fn page, hold-to-send Ctrl+Alt+Del)
    Keyboard  type / dictate into the focused field, paste from this phone, copy from the PC, send this
              phone's clipboard; the PC's clipboard history lives on the Clipboard page ("PC Clipboard ›")
    Ask AI    prompt + chips derived from what's on screen (an error dialog → "Fix this"); the answer's
              proposed clicks / keys run as input actions (dangerous ones need a hold)
  Quality, default zoom and rotation live in the ⋯ sheet. The stream runs only while the page is on screen.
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
  import { icons, type IconName } from '$lib/ui/icons';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { rate } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps, deviceName } from '$lib/core/session.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import type { InputMsg, Monitor, ScreenServerMsg, ViewerState } from '$lib/types/desktop';
  import { StreamClient, shareImage, saveImage, isIos } from './media/stream.svelte.js';
  import { usePageVisible } from './media/visible.svelte.js';
  import VisionSheet from './media/VisionSheet.svelte';
  import Viewer from './media/screen/Viewer.svelte';
  import KeyStrip from './media/screen/KeyStrip.svelte';
  import Immersive from './media/screen/Immersive.svelte';
  import CaptureStrip from './media/screen/CaptureStrip.svelte';
  import TrackpadSheet from './media/screen/TrackpadSheet.svelte';
  import MonitorSheet from './media/screen/MonitorSheet.svelte';
  import ThumbToast from './media/screen/ThumbToast.svelte';
  import { captures, type Capture } from './media/screen/captures.svelte.js';
  import { ClipRecorder, canRecord } from './media/screen/recorder.svelte.js';
  import { copyFromPc, pasteFromPhone } from './media/screen/clip';
  import { classify } from './media/screen/clipkind';
  import type { ClipboardHistory, ClipboardTopic } from '$lib/types/desktop';
  import { PcAudio } from './media/screen/loopback.svelte.js';
  import { Dictation } from './control/input/dictation.svelte.js';
  import type { MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { transport } from '$lib/core/transport';
  import { runProposed, type ProposedAction } from '$lib/core/ai';
  import type { SuggestResponse, VisionSuggestion, WinRect } from './media/screen/types';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const canStream = $derived(has('screen_stream') || has('screen'));
  const canControl = $derived(has('input'));
  const canAi = $derived(has('ai'));
  const canClip = $derived(has('clipboard'));
  const canClipHistory = $derived(caps.known ? caps.has('clipboard_history') : true);

  // ---------------------------------------------------------------- preferences
  type Quality = 'saver' | 'balanced' | 'sharp';
  const PRESETS: Record<Quality, { max_width: number; quality: number; fps: number }> = {
    saver: { max_width: 960, quality: 50, fps: 4 },
    balanced: { max_width: 1280, quality: 62, fps: 6 },
    sharp: { max_width: 1600, quality: 74, fps: 8 },
  };
  const QDESC: Record<Quality, string> = {
    saver: 'Smaller, softer picture at 4 fps — about a third of the data. Good on cellular.',
    balanced: 'Clear enough to read most text at 6 fps.',
    sharp: 'Full detail at 8 fps. Best on Wi-Fi.',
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
  let zoomPref = $state<'screen' | 'window'>(load('ao.screen.zoom', 'screen') === 'window' ? 'window' : 'screen');
  let rotate = $state(load('ao.screen.rotate', '1') !== '0');
  const cfg = $derived({ ...PRESETS[quality], monitor });

  $effect(() => save('ao.screen.rotate', rotate ? '1' : '0'));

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

  // ---------------------------------------------------------------- PC sound (loopback) alongside the picture
  const canSound = $derived(canStream && has('screen_audio'));
  const pc = new PcAudio();
  /** sound was on when the stream paused → bring it back with the picture */
  let soundResume = false;
  function toggleSound() {
    if (pc.on) {
      haptic('select');
      pc.stop();
      soundResume = false;
      return;
    }
    if (!pc.start()) {
      haptic('error');
      toast.error("This browser can't play your PC's sound");
      return;
    }
    haptic('select');
  }
  $effect(() => {
    if (want) {
      if (soundResume) untrack(() => pc.start());
      soundResume = false;
    } else if (untrack(() => pc.on)) {
      soundResume = true;
      pc.stop();
    }
  });
  $effect(() => {
    if (pc.on && pc.status === 'error') {
      untrack(() => {
        haptic('error');
        toast.error(pc.unsupported ? "Your PC's agent can't share its sound yet" : (pc.error ?? "Couldn't get your PC's sound"));
        pc.stop();
      });
    }
  });
  /** 0..4 lit meter bars */
  const soundBars = $derived(pc.live && !pc.silent ? Math.round(pc.level * 4) : 0);
  // deep link (screenshots / demo): ?sound=1 starts PC sound once the picture is up
  $effect(() => {
    if (untrack(() => params.sound) !== '1' || !canSound) return;
    const t = setTimeout(() => !pc.on && pc.start(), 600);
    return () => clearTimeout(t);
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
    viewer?.reset(false);
    fitted = -1;
    info = null;
    winRects = [];
    input.send({ type: 'monitor', index: i } satisfies InputMsg);
  }
  function pickQuality(q: Quality) {
    quality = q;
    save('ao.screen.quality', q);
  }
  function pickZoom(z: 'screen' | 'window') {
    zoomPref = z;
    save('ao.screen.zoom', z);
    if (z === 'window') viewer?.fitActive();
    else viewer?.reset();
  }

  /** "LG ULTRAGEAR" → "LG UltraGear", "Built-in Display" → "Built-in", "\\.\DISPLAY2" → "Display 2" */
  const BRANDS = ['UltraGear', 'UltraSharp', 'UltraFine', 'UltraWide', 'ProArt', 'Odyssey', 'ThinkVision', 'Predator', 'Nitro', 'ROG', 'Alienware', 'Dell', 'Samsung', 'Gigabyte'];
  function monLabel(m: Monitor) {
    let n = m.name?.trim() ?? '';
    if (!n || /^\\\\\.\\DISPLAY/i.test(n) || /^generic/i.test(n)) return m.primary ? 'Main' : `Display ${m.index + 1}`;
    if (/built-?in|internal|laptop|integrated/i.test(n)) return 'Built-in';
    n = n.replace(/\s+(display|monitor)$/i, '');
    const words = n.split(/\s+/).map((w) => {
      const b = BRANDS.find((x) => x.toLowerCase() === w.toLowerCase());
      if (b) return b;
      if (/^[A-Z]{2,3}$/.test(w)) return w; // LG, HP, AOC, MSI
      if (/\d/.test(w)) return w.toUpperCase(); // model numbers
      return w === w.toUpperCase() ? w.charAt(0) + w.slice(1).toLowerCase() : w;
    });
    let s = words.join(' ');
    if (s.length > 14) s = words.filter((w) => !/\d/.test(w)).join(' ') || s;
    return s.length > 16 ? s.slice(0, 15) + '…' : s;
  }

  // ---------------------------------------------------------------- remote control
  let control = $state(untrack(() => params.control) === '1');
  let kbOpen = $state(untrack(() => params.sheet) === 'keyboard');
  let tpOpen = $state(untrack(() => params.sheet) === 'trackpad');
  let monOpen = $state(untrack(() => params.sheet) === 'display');
  let full = $state(untrack(() => params.full) === '1');
  const input = new StreamClient<{ type?: string }>({ path: '/stream/input', kind: 'none' });
  const wantInput = $derived(vis.value && canControl && (control || kbOpen || tpOpen));
  $effect(() => {
    if (wantInput) untrack(() => !input.wanted && input.open({ monitor }));
    else input.close();
  });

  function toggleControl() {
    control = !control;
    haptic(control ? 'medium' : 'light');
  }

  function sendInput(msg: InputMsg) {
    if (input.send(msg)) return;
    void api.post('/input', { ...msg, monitor }).catch((e) => toast.error(e));
  }
  function key(k: string, modifiers: string[] = []) {
    if (!input.send({ type: 'key', key: k, modifiers } satisfies InputMsg)) {
      void api.post('/input/key', { key: k, modifiers }).catch((e) => toast.error(e));
    }
  }
  async function typeText(t: string) {
    if (!input.send({ type: 'text', text: t } satisfies InputMsg)) await api.post('/input/text', { text: t });
  }

  // ---------------------------------------------------------------- keyboard sheet: text, dictation, clipboard
  let text = $state('');
  let thenEnter = $state(false);
  let sending = $state(false);
  async function sendText() {
    const t = text;
    if (!t) return;
    sending = true;
    try {
      await typeText(t);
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

  const dict = new Dictation();
  let heard = $state('');
  function dictate() {
    if (dict.listening) {
      haptic('light');
      dict.stop();
      return;
    }
    haptic('medium');
    heard = '';
    dict.start({
      oninterim: (t) => (heard = t),
      onfinal: (t) => {
        heard = t;
        void typeText(t + ' ')
          .then(() => {
            haptic('success');
            toast.show(`Typed “${t.length > 28 ? t.slice(0, 27) + '…' : t}”`, { icon: 'mic', duration: 2200 });
          })
          .catch((e) => toast.error(e));
      },
      onfail: (why) => {
        if (why === 'not-allowed' || why === 'service-not-allowed') toast.error('Microphone access is off for AlwaysOn — use the keyboard’s mic key instead');
        else if (why !== 'unsupported') toast.error("Couldn't hear that — try again");
      },
    });
  }

  const dn = deviceName();
  const phoneName = /iPhone|iPad|Android|Pixel|Galaxy/i.test(dn) || !/PC|Mac|Browser/.test(dn) ? dn : 'this device';
  let clipBusy = $state<'paste' | 'copy' | null>(null);
  async function paste() {
    if (clipBusy) return;
    clipBusy = 'paste';
    try {
      const t = await pasteFromPhone(key, text.trim() ? text : undefined);
      haptic('success');
      toast.success(`Pasted ${t.length} character${t.length === 1 ? '' : 's'} on your PC`, { icon: 'clipboard' });
      if (text.trim()) text = '';
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      clipBusy = null;
    }
  }
  /** "Send iPhone's clipboard": put what was copied on this phone onto the PC clipboard (no paste) */
  let sendingClip = $state(false);
  async function sendPhoneClip() {
    if (sendingClip) return;
    let t = '';
    try {
      t = await navigator.clipboard.readText();
    } catch {
      haptic('error');
      toast.error(`Allow clipboard access to send ${phoneName}’s clipboard`);
      return;
    }
    if (!t) {
      toast.show(`${phoneName}’s clipboard is empty`, { icon: 'clipboard' });
      return;
    }
    sendingClip = true;
    try {
      await api.post('/clipboard', { text: t });
      haptic('success');
      toast.success(`Sent ${t.length} character${t.length === 1 ? '' : 's'} to your PC`, { icon: 'clipboard', detail: 'Press Ctrl+V on the PC, or tap Paste above' });
      void loadClip();
    } catch (err) {
      haptic('error');
      toast.error(err);
    } finally {
      sendingClip = false;
    }
  }

  // ---------------------------------------------------------------- "PC Clipboard ›" row: the latest entry as its subtitle
  const clipTopic = topic<ClipboardTopic>('clipboard');
  let clipLatest = $state<string | null>(null);
  async function loadClip() {
    if (!canClipHistory) return;
    try {
      const r = await api.get<ClipboardHistory>('/clipboard/history', { retries: 0 });
      const e = r.entries?.[0];
      if (!e) clipLatest = 'Nothing copied yet';
      else if (e.kind !== 'text' || !e.text) clipLatest = `Image · ${e.width ?? '?'}×${e.height ?? '?'}`;
      else {
        const c = classify(e.text);
        // codes, passwords and keys never show here
        clipLatest = c.secret ? `${c.label} · hidden` : e.text.replace(/\s+/g, ' ').trim();
      }
    } catch {
      clipLatest = null;
    }
  }
  $effect(() => {
    if (!canClip) return;
    void clipTopic.value?.changed_ms;
    void clipTopic.value?.count;
    untrack(() => void loadClip());
  });

  async function copyPc() {
    if (clipBusy) return;
    clipBusy = 'copy';
    try {
      const t = await copyFromPc(key);
      haptic('success');
      toast.success(`Copied “${t.length > 30 ? t.slice(0, 29) + '…' : t}”`, { icon: 'copy' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      clipBusy = null;
    }
  }

  // ---------------------------------------------------------------- viewer, window rects, default zoom
  let viewer = $state<ReturnType<typeof Viewer>>();
  let zoom = $state(1);
  let winRects = $state<WinRect[]>([]);
  let rectsOk = $state(true);
  let fitted = -1;
  $effect(() => {
    if (!want || !rectsOk) return;
    const m = monitor;
    let stop = false;
    const tick = () =>
      api
        .get<{ monitor?: number; windows: WinRect[] }>('/screen/windows', { query: { monitor: m }, retries: 0 })
        .then((r) => {
          if (!stop && (r.monitor ?? m) === m) winRects = r.windows ?? [];
        })
        .catch(() => {
          rectsOk = false; // agent can't report window positions → no window zoom
          winRects = [];
        });
    void tick();
    const t = setInterval(tick, 4000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  });
  // "Active window" default zoom: fit once per monitor when the first frame + rects are in
  $effect(() => {
    if (zoomPref !== 'window' || !stream.frame || !winRects.length || fitted === monitor) return;
    untrack(() => {
      if (viewer?.fitActive(false)) fitted = monitor;
    });
  });

  function enterFull() {
    haptic('medium');
    full = true;
  }

  // ---------------------------------------------------------------- one-time gesture coach on the live view
  let coachSeen = $state(load('ao.screen.coach', '0') === '1');
  const coach = $derived(control && !coachSeen && !!stream.frame && !full);
  function dismissCoach() {
    if (coachSeen) return;
    coachSeen = true;
    save('ao.screen.coach', '1');
  }

  // ---------------------------------------------------------------- content scrolled under the collapsed nav bar is masked
  // (the shared nav material lets bold text show through; same idea as Media's clipUnderNav)
  function clipUnderNav(node: HTMLElement) {
    const sc = node.closest<HTMLElement>('[data-page-scroller]');
    const navEl = sc?.closest('.page')?.querySelector<HTMLElement>('header.nav') ?? sc?.querySelector<HTMLElement>('header.nav');
    if (!sc || !navEl) return;
    let raf = 0;
    const run = () => {
      raf = 0;
      const cut = Math.max(0, Math.round(navEl.getBoundingClientRect().bottom - node.getBoundingClientRect().top));
      node.style.setProperty('--cut', `${cut}px`);
      node.classList.toggle('under-nav', cut > 0);
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(run);
    };
    sc.addEventListener('scroll', on, { passive: true });
    addEventListener('resize', on);
    const ro = new ResizeObserver(on);
    ro.observe(node);
    run();
    return {
      destroy() {
        sc.removeEventListener('scroll', on);
        removeEventListener('resize', on);
        ro.disconnect();
        cancelAnimationFrame(raf);
      },
    };
  }

  // ---------------------------------------------------------------- captures: screenshots + clips (kept on this phone)
  let view = $state<Capture | null>(null);
  let viewOpen = $state(false);
  /** "See All": every capture on this phone in a grid */
  let allOpen = $state(untrack(() => params.sheet) === 'captures');
  let shooting = $state(false);
  let flash = $state(0);
  /** id of the capture that just landed (pops into the strip) */
  let fresh = $state<string | null>(null);
  /** the thumbnail toast after a capture */
  let thumb = $state<Capture | null>(null);
  let thumbT: ReturnType<typeof setTimeout> | undefined;
  const curMon = $derived(monitors.find((m) => m.index === monitor) ?? null);

  function popThumb(c: Capture) {
    clearTimeout(thumbT);
    thumb = c;
    fresh = c.id;
    thumbT = setTimeout(() => (thumb = null), 5000);
    setTimeout(() => fresh === c.id && (fresh = null), 1600);
  }
  async function grabShot(m: number, maxWidth = 3840): Promise<Blob | null> {
    try {
      const r = await api.get<Response>('/screen/shot', { query: { monitor: m, quality: 92, max_width: maxWidth }, raw: true, retries: 0 });
      return await r.blob();
    } catch {
      return null;
    }
  }
  async function screenshot() {
    if (shooting) return;
    shooting = true;
    haptic('light');
    flash++;
    const b = (await grabShot(monitor)) ?? stream.lastBlob;
    shooting = false;
    if (!b) {
      haptic('error');
      toast.error("Couldn't take a screenshot");
      return;
    }
    haptic('success');
    popThumb(await captures.add(b, { kind: 'shot', width: curMon?.width, height: curMon?.height }));
  }
  function openCapture(c: Capture) {
    haptic('light');
    clearTimeout(thumbT);
    thumb = null;
    allOpen = false;
    view = c;
    viewOpen = true;
  }
  async function shareCapture(c: Capture) {
    const r = await shareImage(c.blob, c.name);
    if (r === 'downloaded') toast.success(c.kind === 'clip' ? 'Clip saved' : 'Screenshot saved', { icon: 'download' });
    return r;
  }
  function deleteCapture(c: Capture) {
    const gone = captures.remove(c.id);
    if (!gone) return;
    haptic('medium');
    if (view?.id === c.id) viewOpen = false;
    if (thumb?.id === c.id) thumb = null;
    toast.undo(c.kind === 'clip' ? 'Clip deleted' : 'Screenshot deleted', () => captures.restore(gone));
  }
  async function saveCapture(c: Capture) {
    const r = await saveImage(c.blob, c.name);
    if (r === 'downloaded') {
      haptic('success');
      toast.success(c.kind === 'clip' ? 'Clip saved to Downloads' : 'Screenshot saved to Downloads', { icon: 'download' });
    }
  }
  const captureMenu = (c: Capture): MenuItem[] => [
    { label: 'Share…', icon: 'share', run: () => void shareCapture(c) },
    { label: isIos() ? 'Save to Photos' : 'Save to Downloads', icon: 'download', run: () => void saveCapture(c) },
    ...(canAi && c.kind === 'shot' ? [{ label: 'Ask AI', icon: 'sparkle' as IconName, run: () => ask('Summarize this', c.blob) }] : []),
    { label: 'Delete', icon: 'trash', destructive: true, run: () => deleteCapture(c) },
  ];
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function capSub(c: Capture) {
    const d = new Date(c.ts);
    const today = d.toDateString() === new Date().toDateString();
    const when = today ? `Today, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const extra = c.kind === 'clip' ? mmss(c.duration ?? 0) : c.width && c.height ? `${c.width}×${c.height}` : null;
    return extra ? `${when} · ${extra}` : when;
  }

  // clip recording (client-side: stream frames → canvas → MediaRecorder)
  const rec = new ClipRecorder();
  const recOk = canRecord();
  rec.onlimit = () => void stopRec();
  function toggleRec() {
    if (rec.recording) return void stopRec();
    if (!stream.frame) {
      toast.show('Wait for the picture to start, then record', { icon: 'record' });
      return;
    }
    if (!rec.start(info?.width ?? 1280, info?.height ?? 720, stream.frame)) {
      haptic('error');
      toast.error("This browser can't record clips");
      return;
    }
    haptic('medium');
  }
  async function stopRec() {
    if (!rec.recording) return;
    haptic('light');
    const r = await rec.stop();
    if (!r) {
      toast.error('The clip came out empty — try a longer one');
      return;
    }
    haptic('success');
    popThumb(await captures.add(r.blob, { kind: 'clip', width: r.width, height: r.height, duration: r.duration, poster: r.poster ?? undefined }));
  }
  $effect(() => {
    const f = stream.frame;
    if (rec.recording) untrack(() => rec.frame(f));
  });
  $effect(() => {
    if (!want) untrack(() => void stopRec());
  });

  // load the strip; the demo starts with a couple of earlier screenshots so it isn't empty
  $effect(() => {
    void captures.load().then(async () => {
      if (transport().kind !== 'mock' || captures.list.length || sessionStorage.getItem('ao.screen.seeded')) return;
      sessionStorage.setItem('ao.screen.seeded', '1');
      for (const [m, ago] of [
        [0, 3 * 3600_000],
        [1, 26 * 60_000],
      ]) {
        const b = await grabShot(m, 1600);
        const mon = monitors[m];
        if (b) await captures.add(b, { kind: 'shot', ts: Date.now() - ago, width: mon?.width, height: mon?.height });
      }
    });
  });

  // ---------------------------------------------------------------- AI: prompt + contextual chips
  const FALLBACK: VisionSuggestion[] = [
    { label: "What's on screen?", prompt: "What's on my screen?", icon: 'eye' },
    { label: 'Summarize this', prompt: 'Summarize this', icon: 'text' },
    { label: 'Any errors?', prompt: 'Are there any errors or problems on my screen I should fix?', icon: 'warning' },
    { label: 'Read the text', prompt: 'Read out the main text on my screen', icon: 'text' },
  ];
  let sugg = $state<SuggestResponse | null>(null);
  let suggOk = true;
  async function refreshSuggestions() {
    if (!suggOk || !canAi) return;
    try {
      const m = monitor;
      const r = await api.post<SuggestResponse>('/ai/vision/suggest', { source: 'screen', monitor: m }, { retries: 0, timeoutMs: 8000 });
      if (m === monitor) sugg = r;
    } catch {
      suggOk = false; // older agent: fall back to the generic chips
      sugg = null;
    }
  }
  $effect(() => {
    if (!want || !canAi) return;
    void monitor;
    untrack(() => void refreshSuggestions());
    const t = setInterval(() => void refreshSuggestions(), 6000);
    return () => clearInterval(t);
  });
  const chips = $derived<VisionSuggestion[]>(sugg?.suggestions?.length ? sugg.suggestions : FALLBACK);
  const dialog = $derived(sugg?.context?.dialog ?? null);
  /** with a dialog up, its "Fix this" lives on the alert row instead of the chip row */
  const fixPrompt = $derived(dialog ? (chips.find((c) => c.tone === 'warn')?.prompt ?? `${dialog.app} says “${dialog.title}”. Fix this.`) : null);
  /** always a 3-chip rail like Media's: the frame's contextual chips first, padded with generic ones */
  const rowChips = $derived.by(() => {
    const own = dialog ? chips.filter((c) => c.tone !== 'warn') : chips;
    if (own.length >= 3) return own;
    return [...own, ...FALLBACK.filter((f) => !own.some((c) => c.prompt === f.prompt || c.label === f.label))].slice(0, 3);
  });

  // chip row edge fades (only on the side that has more)
  let chipRow = $state<HTMLDivElement>();
  let chipL = $state(false);
  let chipR = $state(false);
  function chipEdges() {
    if (!chipRow) return;
    chipL = chipRow.scrollLeft > 4;
    chipR = chipRow.scrollLeft + chipRow.clientWidth < chipRow.scrollWidth - 4;
  }
  $effect(() => {
    void rowChips.length;
    if (!chipRow) return;
    requestAnimationFrame(chipEdges);
    const ro = new ResizeObserver(chipEdges);
    ro.observe(chipRow);
    return () => ro.disconnect();
  });
  const iconOf = (n?: string): IconName => (n && n in icons ? (n as IconName) : 'sparkle');

  // ---------------------------------------------------------------- dialog "Fix with AI": preview, then confirm
  /** the fix is shown (what it will click / press, and what happens next) before anything runs */
  let fixOpen = $state(false);
  let fixStatus = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  const fixAction = $derived<ProposedAction | null>(
    dialog?.fix ? { id: `fix:${dialog.title}`, action: dialog.fix.action, title: dialog.fix.title, args: dialog.fix.args, reason: dialog.fix.reason } : null,
  );
  // a different (or no) dialog → start over
  $effect(() => {
    void dialog?.title;
    untrack(() => {
      fixOpen = false;
      fixStatus = {};
    });
  });
  // deep link (screenshots / demo): ?fix=1 opens the preview once the dialog's fix is known
  let fixLinked = untrack(() => params.fix) !== '1';
  $effect(() => {
    if (fixLinked || !fixAction) return;
    fixLinked = true;
    fixOpen = true;
  });
  function fixTap() {
    // no ready-made fix from the agent → the AI sheet explains and proposes (each step still needs a tap)
    if (!fixAction) return void (fixPrompt && ask(fixPrompt));
    haptic('select');
    fixOpen = true;
  }
  /** input proposals go out as real input on this monitor; anything else through the actions API */
  async function runFix(a: ProposedAction) {
    const g = a.args ?? {};
    if (a.action === 'input.click' && typeof g.x === 'number' && typeof g.y === 'number') {
      sendInput({ type: 'click', x: g.x, y: g.y, button: g.button === 'right' ? 'right' : 'left' } satisfies InputMsg);
      return { ok: true };
    }
    if (a.action === 'input.key' && typeof g.key === 'string') {
      key(g.key, Array.isArray(g.modifiers) ? (g.modifiers as string[]) : []);
      return { ok: true };
    }
    return runProposed(a);
  }
  /** the plan card already names the step, so the button just says "Do It" */
  async function doFix() {
    const a = fixAction;
    if (!a || fixStatus[a.id] === 'run' || fixStatus[a.id] === 'ok') return;
    fixStatus = { ...fixStatus, [a.id]: 'run' };
    try {
      await runFix(a);
      fixStatus = { ...fixStatus, [a.id]: 'ok' };
      haptic('success');
      fixRan(a);
    } catch (e) {
      fixStatus = { ...fixStatus, [a.id]: 'err' };
      haptic('error');
      toast.error(e);
    }
  }
  function fixRan(a: ProposedAction) {
    toast.success('Done', { icon: 'check', detail: a.title, duration: 2200 });
    setTimeout(() => {
      fixOpen = false;
      void refreshSuggestions();
    }, 1400);
  }

  let aiOpen = $state(false);
  let aiPrompt = $state("What's on my screen?");
  let aiField = $state('');
  let aiBlob: Blob | null = null;
  function ask(q: string, blob: Blob | null = null) {
    if (!q.trim()) return;
    haptic('select');
    aiPrompt = q.trim();
    aiBlob = blob;
    viewOpen = false;
    aiField = '';
    aiOpen = true;
  }
  /** follow-ups in the AI sheet: the same contextual chips (not the one just asked) */
  const followups = $derived(rowChips.filter((c) => c.prompt !== aiPrompt).slice(0, 3).map((c) => ({ label: c.label, prompt: c.prompt, icon: iconOf(c.icon) })));

  // ---------------------------------------------------------------- settings sheet + deep links (screenshots)
  let setOpen = $state(untrack(() => params.sheet) === 'settings');
  $effect(() => {
    const a = untrack(() => params.ai);
    if (!a || !canAi) return;
    const t = setTimeout(() => ask(a === '1' ? 'Docker says the engine stopped unexpectedly. Fix this.' : a), 1400);
    return () => clearTimeout(t);
  });

  onDestroy(() => {
    stream.dispose();
    pc.dispose();
    input.dispose();
    dict.stop();
    rec.dispose();
    clearTimeout(thumbT);
  });

  // ---------------------------------------------------------------- derived view state
  const aspect = $derived(info ? info.width / info.height : 16 / 9);
  const live = $derived(stream.status === 'live' && !!stream.frame && !capErr);
  const hiddenMsg = $derived(
    userPaused ? 'Paused' : vis.reason === 'background' ? 'Paused while AlwaysOn is in the background' : vis.reason ? 'Paused while you’re away from this page' : null,
  );
  const capText = $derived(capErr && /lock|secure|winlogon|uac/i.test(capErr) ? 'Your PC is locked or showing a secure prompt' : capErr);
  /** drop this phone from a viewer list (the agent doesn't say which entry is "you") */
  function others(list: string[], self: boolean) {
    if (!self || !list.length) return list;
    let i = list.findIndex((n) => n.toLowerCase().includes(dn.toLowerCase()));
    if (i < 0) i = 0;
    return list.filter((_, j) => j !== i);
  }
  const watchers = $derived(viewers.value?.viewers ?? []);
  const otherWatchers = $derived(others(watchers, stream.status === 'live'));
  const otherControllers = $derived(others(viewers.value?.controllers ?? [], control && input.status === 'live'));
  // stats stay hidden until the first real sample (no "0 fps" while the first second is measured)
  const fpsTxt = $derived(live && stream.fps > 0 ? `${stream.fps} fps` : null);
  const bpsTxt = $derived(live && stream.bps > 0 ? rate(stream.bps) : null);
  // toolbar under the stream: display picker + window zoom
  const activeWin = $derived(winRects.find((w) => w.focused) ?? winRects[0] ?? null);
  const zoomed = $derived(zoom > 1.01);
  const canFit = $derived(!!activeWin && activeWin.rect.w <= 0.9 && !!stream.frame);
  function zoomToggle() {
    haptic('select');
    if (zoomed) viewer?.reset();
    else viewer?.fitActive();
  }
</script>

<Page title="Screen" bleed>
  {#snippet actions()}
    {#if canStream}
      <Button
        round
        variant={userPaused ? 'tinted' : 'plain'}
        icon={userPaused ? 'play' : 'pause'}
        label={userPaused ? 'Resume stream' : 'Pause stream'}
        haptic="select"
        class={userPaused ? 'paused-btn' : ''}
        onclick={() => (userPaused = !userPaused)}
      />
      <Button round variant="plain" icon="ellipsis" label="Stream settings" haptic="select" onclick={() => (setOpen = true)} />
    {/if}
  {/snippet}

  {#if !canStream}
    <div class="pad">
      <EmptyState icon="screen" title="Screen viewing is off" body="Turn on screen sharing in AlwaysOn on your PC to watch it from here." />
    </div>
  {:else}
    <div class="vwrap" style="--ar:{aspect}" use:clipUnderNav>
      <div class="box" class:controlling={control} class:paused={userPaused} onpointerdowncapture={dismissCoach}>
        <Viewer bind:this={viewer} bind:zoom src={stream.frame} {control} windows={winRects} send={sendInput} onfullscreen={enterFull} pill={false}>
          {#key flash}{#if flash}<span class="flash" aria-hidden="true"></span>{/if}{/key}

          <div class="chrome top">
            {#if userPaused}
              <span class="pill paused"><Icon name="pause" size={11} stroke={2.6} />Paused</span>
            {:else if live && !hiddenMsg}
              <span class="pill live"><span class="dot"></span>LIVE{#if fpsTxt}<span class="sep"></span><span class="num">{fpsTxt}</span>{/if}</span>
            {:else if stream.status === 'connecting'}
              <span class="pill"><Spinner size={12} />Connecting</span>
            {/if}
            {#if control && input.status === 'live'}
              <span class="pill ctl"><Icon name="cursor" size={12} stroke={2.4} />Control</span>
            {/if}
            {#if rec.recording}
              <span class="pill recp"><span class="rdot"></span><span class="num">{mmss(rec.elapsed)}</span></span>
            {/if}
            <span class="grow"></span>
            {#if pc.live}
              <span class="pill snd" title={pc.silent ? 'Nothing playing on your PC' : `Sound from ${pc.device ?? 'your PC'}`}>
                <Icon name={pc.silent ? 'volume' : 'speaker-wave'} size={12} stroke={2.4} />{pc.silent ? 'Quiet' : 'Sound'}
              </span>
            {/if}
            {#if otherWatchers.length}
              <span class="pill" title="Also watching: {otherWatchers.join(', ')}"><Icon name="eye" size={13} stroke={2.2} />{otherWatchers.length + 1}</span>
            {/if}
          </div>
          <button class="expand" aria-label="Full screen" onpointerdown={(e) => e.stopPropagation()} onclick={enterFull}>
            <span class="expand-v"><Icon name="maximize" size={15} stroke={2.4} /></span>
          </button>
          {#if coach && !hiddenMsg && !capErr}
            <!-- one-time: goes away on the first touch of the picture (remembered on this phone) -->
            <div class="coach" role="note" aria-label="Tap to click, hold to right-click, hold and move to drag, two fingers to scroll">
              <div class="coach-card">
                <span class="coach-i"><span class="coach-g"><Icon name="cursor" size={14} stroke={2.3} /></span><b>Tap</b>click</span>
                <span class="coach-i"><span class="coach-g"><Icon name="hand" size={14} stroke={2.3} /></span><b>Hold</b>right-click</span>
                <span class="coach-i"><span class="coach-g"><Icon name="drag-handle" size={14} stroke={2.3} /></span><b>Hold + move</b>drag</span>
                <span class="coach-i"><span class="coach-g"><Icon name="arrow-down" size={14} stroke={2.3} /></span><b>Two fingers</b>scroll</span>
              </div>
              <span class="coach-f">Touch the screen to start</span>
            </div>
          {/if}

          {#if hiddenMsg}
            <div class="veil">
              <span class="veil-ic"><Icon name="pause" size={22} /></span>
              <span class="veil-t">{hiddenMsg}</span>
              {#if userPaused}
                <span role="presentation" onpointerdown={(e) => e.stopPropagation()}>
                  <Button size="sm" variant="filled" icon="play" haptic="select" onclick={() => (userPaused = false)}>Resume</Button>
                </span>
              {/if}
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
              <span role="presentation" onpointerdown={(e) => e.stopPropagation()}>
                <Button size="sm" variant="filled" icon="refresh" onclick={() => stream.reopen(cfg)}>Try again</Button>
              </span>
            </div>
          {:else if !stream.frame}
            <div class="veil soft">
              <Spinner size={22} />
              <span class="veil-t">Connecting to your PC…</span>
            </div>
          {/if}
        </Viewer>
      </div>
    </div>

    <div class="col" use:clipUnderNav>
      {#if monitors.length > 1 || rectsOk || bpsTxt || canSound}
        <div class="vbar">
          {#if monitors.length > 1}
            <Pressable class="vb-btn vb-mon" label={`Display: ${curMon ? monLabel(curMon) : 'choose'}. Change display`} onclick={() => (monOpen = true)}>
              <Icon name="desktop" size={15} stroke={2.1} /><span class="vb-l">{curMon ? monLabel(curMon) : 'Display'}</span><Icon name="chevron-down" size={12} stroke={2.6} />
            </Pressable>
          {/if}
          <!-- data rate only (fps is in the LIVE pill); a container, so it hides itself when squeezed -->
          <span class="vb-stats" aria-label={bpsTxt ? `Using ${bpsTxt}` : undefined}><span class="vb-stats-t num">{bpsTxt ?? ''}</span></span>
          {#if canSound}
            <Pressable
              class="vb-btn vb-snd {pc.on ? 'on' : ''}"
              label={`PC sound${pc.on && pc.device ? ` from ${pc.device}` : ''}`}
              pressed={pc.on}
              haptic={false}
              onclick={toggleSound}
            >
              <Icon name={pc.on ? 'speaker-wave' : 'volume-mute'} size={15} stroke={2.2} />
              <span>{pc.on ? 'Sound On' : 'Sound Off'}</span>
              {#if pc.on}
                {#if pc.status === 'connecting'}
                  <Spinner size={11} />
                {:else}
                  <span class="meter" class:idle={pc.silent} aria-hidden="true">{#each [0, 1, 2, 3] as i (i)}<i class:lit={i < soundBars}></i>{/each}</span>
                {/if}
              {/if}
            </Pressable>
          {/if}
          {#if zoomed || canFit}
            <Pressable
              class="vb-btn vb-zoom {zoomed ? 'on' : ''}"
              label={zoomed ? `Zoomed ${zoom.toFixed(1)} times — show the whole screen` : `Zoom to ${activeWin?.app ?? 'the active window'}`}
              haptic={false}
              onclick={zoomToggle}
            >
              {#if zoomed}<Icon name="minimize" size={14} stroke={2.3} /><span class="num">{zoom.toFixed(1)}×</span><span class="vb-sub">Fit</span>{:else}<Icon name="maximize" size={14} stroke={2.3} /><span>Window</span>{/if}
            </Pressable>
          {/if}
        </div>
      {/if}

      <div class="tiles">
        {#if canControl}
          <Pressable class="tile {control ? 'on' : ''}" label={control ? 'Stop remote control' : 'Remote control'} pressed={control} haptic={false} onclick={toggleControl}>
            <span class="tile-ic"><Icon name="cursor" size={21} /></span><span class="tile-l">{control ? 'Controlling' : 'Control'}</span>
          </Pressable>
        {/if}
        <Pressable class="tile" label="Take screenshot" onclick={screenshot} disabled={shooting}>
          <span class="tile-ic">{#if shooting}<Spinner size={20} />{:else}<Icon name="image" size={21} />{/if}</span><span class="tile-l">Screenshot</span>
        </Pressable>
        {#if canControl}
          <Pressable class="tile {kbOpen ? 'act' : ''}" label="Keyboard, dictation and clipboard" pressed={kbOpen} onclick={() => (kbOpen = true)}>
            <span class="tile-ic"><Icon name="keyboard" size={21} /></span><span class="tile-l">Keyboard</span>
          </Pressable>
          <Pressable class="tile {tpOpen ? 'act' : ''}" label="Trackpad" pressed={tpOpen} onclick={() => (tpOpen = true)}>
            <span class="tile-ic"><Icon name="mouse" size={21} /></span><span class="tile-l">Trackpad</span>
          </Pressable>
        {/if}
      </div>

      {#if control}
        <div class="ctl-panel">
          <KeyStrip onkey={key} bleed="var(--margin)" />
        </div>
      {/if}

      {#if canAi}
        <section class="ai" aria-label="Ask AI about your screen">
          {#if dialog}
            <div class="arow" role="status">
              <div class="arow-h">
                <span class="arow-ic"><Icon name="warning" size={17} stroke={2.2} /></span>
                <span class="arow-t"><span class="arow-title" title={dialog.title}>{dialog.title}</span><span class="arow-sub">{dialog.app} · on your screen now</span></span>
              </div>
              {#if fixOpen && fixAction}
                <div class="fixp" aria-label="Proposed fix">
                  <p class="fixp-hd">
                    <Icon name="sparkle" size={12} stroke={2.2} /><span>{fixStatus[fixAction.id] === 'ok' ? 'Done' : 'AI will do this · nothing happens until you tap'}</span>
                  </p>
                  <div class="pv" class:done={fixStatus[fixAction.id] === 'ok'}>
                    <span class="pv-i"><Icon name={fixStatus[fixAction.id] === 'ok' ? 'check' : fixAction.action === 'input.key' ? 'keyboard' : 'cursor'} size={14} stroke={2.3} /></span>
                    <span class="pv-t">
                      <span class="pv-title">{fixAction.title}</span>
                      {#if fixAction.reason}<span class="pv-why">{fixAction.reason}</span>{/if}
                    </span>
                  </div>
                  {#if fixStatus[fixAction.id] !== 'ok'}
                    <Button variant="filled" full icon="bolt" loading={fixStatus[fixAction.id] === 'run'} haptic={false} label={`Do it: ${fixAction.title}`} onclick={doFix}>
                      {fixStatus[fixAction.id] === 'err' ? 'Try Again' : 'Do It'}
                    </Button>
                  {/if}
                  <div class="fixp-alt">
                    <Button variant="plain" size="sm" haptic="tick" onclick={() => (fixOpen = false)}>Not now</Button>
                    <Button variant="plain" size="sm" icon="sparkle" haptic={false} onclick={() => fixPrompt && ask(fixPrompt)}>Explain first</Button>
                  </div>
                </div>
              {:else}
                <Pressable class="fix" label={`Fix “${dialog.title}” with AI`} haptic={false} onclick={fixTap}>
                  <Icon name="wand" size={15} stroke={2.2} /><span>Fix with AI</span>
                </Pressable>
              {/if}
            </div>
          {/if}
          <form
            class="askf"
            onsubmit={(e) => {
              e.preventDefault();
              ask(aiField);
            }}
          >
            <span class="askf-ic"><Icon name="sparkle" size={17} stroke={2} /></span>
            <input bind:value={aiField} placeholder="Ask about your screen…" enterkeyhint="send" autocomplete="off" aria-label="Ask AI about your screen" />
            <button type="submit" class="send" disabled={!aiField.trim()} aria-label="Ask"><Icon name="arrow-up" size={17} stroke={2.5} /></button>
          </form>
          {#if !(fixOpen && fixAction)}
            <div class="chips" role="list" aria-label="Suggestions" bind:this={chipRow} onscroll={chipEdges} style:--fl={chipL ? '28px' : '0px'} style:--fr={chipR ? '32px' : '0px'}>
              {#each rowChips as c (c.label)}
                <Pressable class="chip {c.tone ?? ''}" label={c.label} haptic={false} onclick={() => ask(c.prompt)}>
                  <Icon name={iconOf(c.icon)} size={14} stroke={2.2} /><span>{c.label}</span>
                </Pressable>
              {/each}
            </div>
          {/if}
        </section>
      {/if}

      {#if canStream}
        <CaptureStrip
          list={captures.list}
          loaded={captures.loaded}
          recording={rec.recording}
          elapsed={rec.elapsed}
          canRecord={recOk}
          {live}
          {fresh}
          onopen={openCapture}
          onshot={screenshot}
          onrecord={toggleRec}
          onall={() => {
            haptic('tick');
            allOpen = true;
          }}
          menu={captureMenu}
        />
      {/if}

      {#if canClip}
        <ListGroup class="pcclip">
          <ListRow title="PC Clipboard" subtitle={clipLatest ?? 'Copy between this phone and your PC'} icon="clipboard" iconTint="neutral" to="clipboard" />
        </ListGroup>
      {/if}

      {#if otherWatchers.length || otherControllers.length}
        <div class="foot">
          {#if otherWatchers.length}<span class="also"><Icon name="eye" size={12} stroke={2.2} />Also watching: {otherWatchers.join(', ')}</span>{/if}
          {#if otherControllers.length}<span class="also"><Icon name="cursor" size={12} stroke={2.2} />{otherControllers.join(', ')} can control too</span>{/if}
        </div>
      {/if}
    </div>
  {/if}
</Page>

<Immersive
  bind:open={full}
  bind:control
  bind:rotate
  src={stream.frame}
  {aspect}
  canControl={canControl}
  windows={winRects}
  fitWindow={zoomPref === 'window'}
  {live}
  paused={userPaused}
  connecting={stream.status === 'connecting'}
  fps={stream.fps}
  send={sendInput}
  onkey={key}
  onkeyboard={() => (kbOpen = true)}
  onresume={() => (userPaused = false)}
  sound={pc.on}
  onsound={canSound ? toggleSound : undefined}
/>

<Sheet bind:open={setOpen} title="Stream settings">
  <div class="set">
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
      <p class="sect-f">{QDESC[quality]}</p>
    </section>
    <section class="sect">
      <h3 class="t-eyebrow">Start zoomed to</h3>
      <Segmented
        label="Default zoom"
        options={[
          { value: 'screen', label: 'Whole screen' },
          { value: 'window', label: 'Active window' },
        ]}
        value={zoomPref}
        onchange={(v) => pickZoom(v as 'screen' | 'window')}
      />
      <p class="sect-f">
        {rectsOk ? 'Active window fills the width with the window you’re using, so text is readable without pinching.' : 'Your PC’s agent doesn’t report window positions yet, so this falls back to the whole screen.'}
      </p>
    </section>
    <ListGroup header="Full screen" footer="Open full screen with the expand button or a two-finger double-tap.">
      <ListRow title="Turn sideways when upright" subtitle="Rotates the picture if the phone can’t lock to landscape" icon="phone" iconTint="cool">
        {#snippet accessory()}<Switch checked={rotate} label="Turn sideways when upright" onchange={(v) => (rotate = v)} />{/snippet}
      </ListRow>
    </ListGroup>
    <ListGroup header="Right now" footer="The stream only runs while this page is open and stops when AlwaysOn goes to the background.">
      <ListRow title="Data" value={bpsTxt ?? '—'} icon="activity" iconTint="accent" />
      <ListRow title="Resolution" value={info ? `${info.width}×${info.height}` : '—'} icon="screen" iconTint="neutral" />
      <ListRow title="Watching" value={watchers.length ? watchers.join(', ') : 'Nobody'} icon="eye" iconTint="good" />
      {#if (viewers.value?.controllers ?? []).length}
        <ListRow title="In control" value={(viewers.value?.controllers ?? []).join(', ')} icon="cursor" iconTint="warn" />
      {/if}
    </ListGroup>
  </div>
</Sheet>

<Sheet bind:open={kbOpen} title="Type on your PC" subtitle="Goes to whatever has focus">
  <div class="kb">
    <!-- svelte-ignore a11y_autofocus -->
    <textarea
      bind:value={text}
      rows="3"
      placeholder={dict.listening ? 'Listening…' : 'Type something…'}
      autocapitalize="off"
      autocomplete="off"
      spellcheck="false"
      onkeydown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && sendText()}
    ></textarea>
    {#if dict.listening}
      <p class="heard" aria-live="polite"><span class="rec"></span>{heard || 'Speak now — words are typed on your PC'}</p>
    {/if}
    <label class="kb-row"><span>Press Enter after sending</span><Switch bind:checked={thenEnter} label="Press Enter after sending" /></label>
    <Button variant="filled" full icon="send" loading={sending} disabled={!text} onclick={sendText}>Send to PC</Button>

    <div class="kb-acts">
      <Pressable class="kb-act" label={text.trim() ? 'Paste this text on the PC' : `Paste ${phoneName}'s clipboard on the PC`} onclick={paste} disabled={clipBusy !== null}>
        <span class="kb-act-ic">{#if clipBusy === 'paste'}<Spinner size={18} />{:else}<Icon name="clipboard" size={20} />{/if}</span>
        <span class="kb-act-l">Paste</span>
      </Pressable>
      <Pressable class="kb-act" label="Copy the PC's selection to this phone" onclick={copyPc} disabled={clipBusy !== null}>
        <span class="kb-act-ic">{#if clipBusy === 'copy'}<Spinner size={18} />{:else}<Icon name="copy" size={20} />{/if}</span>
        <span class="kb-act-l">Copy from PC</span>
      </Pressable>
      {#if dict.supported}
        <Pressable class="kb-act {dict.listening ? 'rec-on' : ''}" label={dict.listening ? 'Stop dictation' : 'Dictate'} pressed={dict.listening} haptic={false} onclick={dictate}>
          <span class="kb-act-ic"><Icon name={dict.listening ? 'stop' : 'mic'} size={20} /></span>
          <span class="kb-act-l">{dict.listening ? 'Stop' : 'Dictate'}</span>
        </Pressable>
      {/if}
    </div>

    {#if canClip}
      <ListGroup class="kb-list">
        <ListRow title="Send {phoneName}’s clipboard" subtitle="Puts what you copied here on the PC’s clipboard" icon="upload" iconTint="accent" haptic="tick" onclick={sendPhoneClip}>
          {#snippet accessory()}{#if sendingClip}<Spinner size={16} />{/if}{/snippet}
        </ListRow>
      </ListGroup>
    {/if}

    <KeyStrip onkey={key} bleed="var(--sp-4)" />
  </div>
</Sheet>

{#if canControl}
  <TrackpadSheet bind:open={tpOpen} send={sendInput} />
{/if}

{#if monitors.length > 1}
  <MonitorSheet bind:open={monOpen} {monitors} current={monitor} frame={stream.frame} label={monLabel} onpick={pickMonitor} />
{/if}

<Sheet bind:open={allOpen} title="Captures" subtitle={`${captures.list.length} on this ${/iPad|Tablet/i.test(phoneName) ? 'device' : 'phone'}`}>
  <div class="allcaps">
    {#if !captures.list.length}
      <EmptyState icon="image" title="No captures yet" body="Screenshots and clips you take of your PC are kept on this phone." />
    {:else}
      <div class="ac-grid">
        {#each captures.list as c (c.id)}
          <Pressable class="ac-cell" label={`${c.kind === 'clip' ? 'Clip' : 'Screenshot'}, ${capSub(c)}`} onclick={() => openCapture(c)}>
            <img src={c.kind === 'clip' ? (c.poster ?? '') : c.url} alt="" loading="lazy" draggable="false" />
            {#if c.kind === 'clip'}<span class="ac-badge num"><Icon name="play" size={9} stroke={3} />{mmss(c.duration ?? 0)}</span>{/if}
          </Pressable>
        {/each}
      </div>
    {/if}
  </div>
</Sheet>

<Sheet bind:open={viewOpen} title={view?.kind === 'clip' ? 'Screen clip' : 'Screenshot'} subtitle={view ? capSub(view) : undefined}>
  {#snippet trailing()}
    {#if view}<Button round variant="gray" icon="trash" label="Delete" haptic={false} onclick={() => view && deleteCapture(view)} />{/if}
  {/snippet}
  {#if view}
    <div class="shot">
      {#if view.kind === 'clip'}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video src={view.url} poster={view.poster} controls playsinline autoplay muted loop></video>
      {:else}
        <img src={view.url} alt="Screenshot of your PC" />
      {/if}
      <div class="shot-actions">
        <Button variant="filled" full icon="share" onclick={() => view && shareCapture(view)}>Save or share</Button>
        {#if canAi && view.kind === 'shot'}<Button variant="tinted" full icon="sparkle" onclick={() => ask('Summarize this', view?.blob ?? null)}>Ask AI about it</Button>{/if}
      </div>
    </div>
  {/if}
</Sheet>

<ThumbToast cap={thumb} onopen={openCapture} onshare={(c) => void shareCapture(c)} ondismiss={() => (thumb = null)} />

{#if canAi}
  <VisionSheet
    bind:open={aiOpen}
    source="screen"
    prompt={aiPrompt}
    capture={() => aiBlob ?? stream.lastBlob}
    suggestions={followups}
    onran={() => setTimeout(() => void refreshSuggestions(), 900)}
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
    width: min(100%, calc((100dvh - 480px) * var(--ar)));
    min-width: min(100%, 280px);
    aspect-ratio: var(--ar);
    border-radius: var(--r-card);
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: var(--shadow-card);
    transition: box-shadow var(--dur-fast) var(--ease-out);
  }
  .box.controlling {
    box-shadow: 0 0 0 2px var(--accent), var(--shadow-card);
  }
  .box.paused {
    box-shadow: 0 0 0 2px var(--warn), var(--shadow-card);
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
    right: 52px;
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
  .pill.paused {
    background: var(--warn);
    color: #1a1200;
  }
  .pill.ctl {
    background: var(--accent);
    color: var(--on-accent);
  }
  .pill.recp {
    background: var(--bad);
  }
  .pill.recp .rdot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #fff;
    animation: ao-pulse 1.2s ease-in-out infinite;
  }
  .expand {
    position: absolute;
    top: 0;
    right: 0;
    width: 48px;
    height: 44px;
    display: grid;
    place-items: center;
    padding: 4px 0 0 4px;
    border: 0;
    background: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .expand-v {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: rgb(0 0 0 / 0.55);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: #fff;
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .expand:active .expand-v {
    transform: scale(0.9);
  }
  .expand:focus-visible .expand-v {
    outline: 2px solid #fff;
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

  :global(.paused-btn) {
    color: var(--warn) !important;
    background: var(--warn-bg) !important;
  }

  .col {
    max-width: 640px;
    margin: 0 auto;
    padding: var(--sp-3) var(--margin) var(--sp-6);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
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
    gap: 5px;
    min-height: 64px;
    border-radius: var(--r-control);
    background: var(--surface);
    color: var(--label);
    box-shadow: var(--shadow-card);
  }
  .tiles :global(.tile.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  /* the tile whose sheet is open */
  .tiles :global(.tile.act) {
    background: var(--accent-soft);
    color: var(--accent);
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }

  .vbar {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 36px;
    margin-top: calc(-1 * var(--sp-1));
  }
  .vbar :global(.vb-btn) {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    position: relative;
  }
  /* 44px hit area around the 36px pill */
  .vbar :global(.vb-btn)::after {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .vbar :global(.vb-mon) {
    min-width: 0;
    max-width: 55%;
  }
  .vb-l {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .vbar :global(.vb-zoom) {
    color: var(--accent);
    background: var(--accent-soft);
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .vbar :global(.vb-zoom.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .vbar :global(.vb-snd) {
    color: var(--label-2);
  }
  /* on = filled accent, like the zoomed Window pill */
  .vbar :global(.vb-snd.on) {
    color: var(--on-accent);
    background: var(--accent);
  }
  .meter {
    display: inline-flex;
    align-items: flex-end;
    gap: 2px;
    height: 12px;
  }
  .meter i {
    width: 3px;
    border-radius: 1.5px;
    background: currentColor;
    opacity: 0.3;
    transition: opacity 90ms linear;
  }
  .meter i:nth-child(1) {
    height: 4px;
  }
  .meter i:nth-child(2) {
    height: 7px;
  }
  .meter i:nth-child(3) {
    height: 10px;
  }
  .meter i:nth-child(4) {
    height: 12px;
  }
  .meter i.lit {
    opacity: 1;
  }
  .meter.idle i {
    opacity: 0.2;
  }
  .vb-sub {
    opacity: 0.85;
  }
  .vb-stats {
    flex: 1 1 0;
    min-width: 0;
    container-type: inline-size;
  }
  .vb-stats-t {
    display: block;
    padding: 0 var(--sp-1);
    font-size: var(--fs-caption1);
    color: var(--label-3);
    white-space: nowrap;
    text-align: center;
  }
  /* less than ~64px free: say nothing rather than "1.2…" (the same figure is under ⋯ › Right now) */
  @container (max-width: 64px) {
    .vb-stats-t {
      display: none;
    }
  }
  .tile-ic {
    display: grid;
    place-items: center;
    height: 22px;
  }
  .tile-l {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }

  .ctl-panel {
    display: flex;
    flex-direction: column;
    gap: 4px;
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .col :global(.pcclip),
  .kb :global(.kb-list) {
    margin: 0;
  }

  /* content scrolled under the collapsed nav bar (see clipUnderNav) */
  :global(.under-nav) {
    -webkit-mask-image: linear-gradient(to bottom, transparent var(--cut), #000 calc(var(--cut) + 12px));
    mask-image: linear-gradient(to bottom, transparent var(--cut), #000 calc(var(--cut) + 12px));
  }

  /* one-time gesture coach over the live picture (pointer-events pass through to the viewer) */
  .coach {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 40px 12px 12px;
    background: rgb(0 0 0 / 0.45);
    pointer-events: none;
    animation: ao-fade-in 280ms var(--ease-out) both;
  }
  .coach-card {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, auto));
    gap: 6px 8px;
  }
  .coach-i {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
    padding: 0 10px 0 4px;
    border-radius: var(--r-pill);
    background: rgb(20 20 22 / 0.72);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: rgb(255 255 255 / 0.78);
    font-size: var(--fs-caption1);
    white-space: nowrap;
  }
  .coach-i b {
    color: #fff;
    font-weight: var(--w-semibold);
  }
  .coach-g {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
  }
  .coach-f {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: rgb(255 255 255 / 0.85);
  }

  /* "See All" captures sheet */
  .allcaps {
    padding: 0 var(--sp-4) var(--sp-6);
  }
  .ac-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));
    gap: 6px;
  }
  .ac-grid :global(.ac-cell) {
    position: relative;
    aspect-ratio: 16 / 10;
    border-radius: 10px;
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: 0 0 0 0.5px var(--hairline);
  }
  .ac-grid img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .ac-badge {
    position: absolute;
    left: 5px;
    bottom: 5px;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 18px;
    padding: 0 6px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.62);
    color: #fff;
    font-size: 11px;
    font-weight: var(--w-semibold);
  }

  .ai {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  /* the on-screen dialog: an inset row of the AI section (not a card in a card) */
  .arow {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: -2px 0 0;
    padding: 0 0 12px;
    border-bottom: 0.5px solid var(--hairline);
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .arow-h {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 40px;
  }
  .arow-ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--warn) 16%, transparent);
    color: var(--warn);
  }
  .arow-t {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.25;
  }
  .arow-title {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .arow-sub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* standard tinted accent capsule (the warning colour stays on the triangle badge only) */
  .arow :global(.fix) {
    display: flex !important;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 100%;
    min-height: 44px;
    padding: 0 16px;
    border-radius: var(--r-pill);
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  /* the fix preview (same anatomy as Audio Assist's "changes ready" list + confirm chips) */
  .fixp {
    display: flex;
    flex-direction: column;
    gap: 8px;
    animation: ao-rise-in 280ms var(--ease-out) both;
  }
  .fixp-hd {
    display: flex;
    align-items: center;
    gap: 5px;
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .fixp-hd :global(svg) {
    color: var(--accent);
  }
  .pv {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--fill-3);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .pv-i {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .pv.done .pv-i {
    background: var(--good-bg);
    color: var(--good);
  }
  .pv-t {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .pv-title {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .pv-why {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .fixp-alt {
    display: flex;
    justify-content: space-between;
    margin: -2px -8px -6px;
  }
  .askf {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 4px 4px 12px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
  }
  .askf:focus-within {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .askf-ic {
    display: grid;
    place-items: center;
    color: var(--accent);
  }
  .askf input {
    flex: 1;
    min-width: 0;
    height: 36px;
    border: 0;
    background: none;
    outline: none;
    color: var(--label);
    font: inherit;
    font-size: 16px;
  }
  .askf input::placeholder {
    color: var(--label-3);
  }
  .send {
    flex: none;
    width: 36px;
    height: 36px;
    border: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
    cursor: pointer;
    transition:
      opacity var(--dur-fast) var(--ease-out),
      transform var(--dur-spring-press) var(--spring-press);
  }
  .send:disabled {
    background: var(--fill-3);
    color: var(--label-3);
    cursor: default;
  }
  .send:disabled:active {
    transform: none;
  }
  .send:active {
    transform: scale(0.9);
  }
  .chips {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: -4px -12px;
    padding: 0 12px;
    scroll-padding-inline: 12px;
    --fl: 0px;
    --fr: 0px;
    -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
    mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chips :global(.chip) {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .chips :global(.chip.warn) {
    background: color-mix(in srgb, var(--warn) 15%, transparent);
    color: var(--warn);
  }

  .foot {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-align: center;
  }
  .also {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--label-2);
  }

  .set {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
    padding: 0 var(--sp-4) var(--sp-6);
  }
  .sect {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .sect h3 {
    margin: 0 var(--sp-4);
  }
  .sect-f {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .set :global(.list-group),
  .set :global(section) {
    margin: 0;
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
  .heard {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 var(--sp-1);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .rec {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--bad);
    animation: ao-pulse 1.2s ease-in-out infinite;
  }
  .kb-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .kb-acts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(90px, 1fr));
    gap: var(--sp-2);
  }
  .kb-acts :global(.kb-act) {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: 64px;
    padding: 6px;
    border-radius: var(--r-control);
    background: var(--surface);
    color: var(--label);
    box-shadow: var(--shadow-card);
    text-align: center;
  }
  .kb-acts :global(.kb-act.rec-on) {
    background: var(--bad);
    color: #fff;
  }
  .kb-act-ic {
    display: grid;
    place-items: center;
    height: 22px;
    color: var(--accent);
  }
  :global(.kb-act.rec-on) .kb-act-ic {
    color: #fff;
  }
  .kb-act-l {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    line-height: 1.2;
  }

  .shot {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding: 0 var(--sp-4) var(--sp-4);
  }
  .shot video {
    width: 100%;
    max-height: 60dvh;
    border-radius: var(--r-inner);
    background: #000;
    display: block;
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
    .veil,
    .arow,
    .ctl-panel,
    .coach,
    .rec,
    .pill.live .dot,
    .pill.recp .rdot {
      transition: none;
      animation: none;
    }
  }
</style>
