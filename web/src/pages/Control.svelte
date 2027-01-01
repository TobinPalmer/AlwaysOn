<!--
  Control: an iOS Control-Center grid for the PC. 4 columns of square cells (container-query sized);
  the tiles, their order and which are shown live in settings.controls {order, hidden}. Default layout:
    [quick toggles 2x2][now playing 2x2]
    [performance wide ][miner wide     ]
    [brightness][volume][lock ][sleep  ]
    [    1x2   ][ 1x2  ][displ][screen ]
    [fans 2x2          ][camera 2x2    ]
    [focus (DND)       ][night light   ]
  then a contextual AI row ("Why is the fan loud?" / "Why is it running hot?" / "Ask about performance"),
  then Restart / Shut Down. Everything that cuts off remote access (Sleep, Display Off, Restart,
  Shut Down) goes through PowerSheet: plain-words consequences, Now/Later scheduling, hold to confirm.
  Toggles are optimistic (flip now, revert + error haptic + toast on failure); sliders coalesce. The
  actions + captions are shared with Home's Quick Controls widget (core/control/ctl.svelte.ts).
  Long-press Fans, Performance, Volume or Brightness to open the full module in a sheet (fan curve,
  power plans, per-app volume, Night Light — ModuleSheet); other tiles long-press to a menu.
  Edit → jiggle: drag (pointer), the grip + arrow keys or the Move buttons (keyboard / VoiceOver),
  ⊖ removes with an Undo toast, "Add Controls" opens a sheet of the hidden tiles.
  Screenshot/deep-link params: ?edit=1 · ?add=1 (with edit) · ?module=fans|perf|audio|display ·
  ?sheet=sleep|display_off|restart|shutdown|schedule|privacy · ?snap=1
-->
<script lang="ts">
  import { flip } from 'svelte/animate';
  import { fade, scale } from 'svelte/transition';
  import { tick, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Tile from '$lib/ui/Tile.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import PowerSheet from './core/control/PowerSheet.svelte';
  import PrivacySheet, { type Kind } from './core/control/PrivacySheet.svelte';
  import PowerSchedulePill from './core/control/PowerSchedulePill.svelte';
  import FanTile from './core/control/FanTile.svelte';
  import CameraTile from './core/control/CameraTile.svelte';
  import ModuleSheet, { type ModuleKind } from './core/control/ModuleSheet.svelte';
  import { TILE, DEFAULT_ORDER, isTile, resetControlLayout, type TileId } from './core/control/tiles';
  import { ctl, qcItem, MODES, type SheetOp } from './core/control/ctl.svelte.js';
  import { boost } from './core/control/boost.svelte.js';
  import { quick } from './core/control/quick.svelte.js';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { artUrl } from '$lib/core/media';
  import { coalesce } from '$lib/core/actions';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { longpress } from '$lib/core/motion';
  import { num, timeOfDay } from '$lib/core/format';
  import { level } from '$lib/ui/levels';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { fanSnapshot, fanContext, perfContext } from './core/control/explain';
  import type { DisplayState, MediaState, ViewerState } from '$lib/types/desktop';
  import type { IconName } from '$lib/ui/icons';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const { power, audio, perf, system, miner, screen } = ctl;
  const display = topic<DisplayState>('display');
  const media = topic<MediaState>('media');
  const camera = topic<ViewerState>('camera');
  const mic = topic<ViewerState>('mic');

  const has = (c: string) => ctl.has(c);
  const wol = $derived(caps.known && caps.has('wol'));

  $effect(() => {
    void boost.refresh();
    void quick.load(has);
  });

  // ------------------------------------------------------------------ layout model (settings.controls)
  const saved = $derived(settings.current.controls);
  const order = $derived.by(() => {
    const o = (saved?.order ?? DEFAULT_ORDER).filter(isTile);
    for (const id of DEFAULT_ORDER) if (!o.includes(id)) o.push(id);
    return o;
  });
  const hidden = $derived(new Set((saved?.hidden ?? []).filter(isTile)));
  const available = (id: TileId) => {
    const c = TILE[id].cap;
    return !c || has(c);
  };
  const visible = $derived(order.filter((id) => !hidden.has(id) && available(id)));
  const hiddenList = $derived(order.filter((id) => hidden.has(id) && available(id)));
  let dragOrder = $state<TileId[] | null>(null);
  const shown = $derived(dragOrder ?? visible);

  function save(nextVisible: TileId[], nextHidden: TileId[]) {
    const rest = order.filter((id) => !nextVisible.includes(id));
    settings.set('controls', { order: [...nextVisible, ...rest], hidden: nextHidden });
  }

  // screen-reader announcements for edit-mode changes
  let liveMsg = $state('');
  function say(msg: string) {
    liveMsg = '';
    void tick().then(() => (liveMsg = msg));
  }

  // ------------------------------------------------------------------ edit mode
  let editing = $state(untrack(() => params.edit === '1')); // deep link #/control?edit=1 (initial only)
  let addOpen = $state(untrack(() => params.edit === '1' && params.add === '1'));
  function startEditing() {
    if (editing) return;
    haptic('medium');
    editing = true;
  }
  function stopEditing() {
    editing = false;
    addOpen = false;
    haptic('light');
  }
  function hide(id: TileId) {
    const prev = { order: [...order], hidden: [...hidden] };
    haptic('light');
    save(
      visible.filter((v) => v !== id),
      [...hidden, id],
    );
    say(`${TILE[id].title} removed`);
    toast.show(`${TILE[id].title} hidden`, {
      icon: 'minus',
      duration: 5000,
      action: {
        label: 'Undo',
        run: () => {
          settings.set('controls', prev);
          say(`${TILE[id].title} restored`);
        },
      },
    });
  }
  function unhide(id: TileId) {
    haptic('select');
    save(
      [...visible, id],
      [...hidden].filter((h) => h !== id),
    );
    say(`${TILE[id].title} added`);
    if (hiddenList.length <= 1) addOpen = false;
  }
  function resetLayout() {
    haptic('select');
    resetControlLayout();
    say('Default layout restored');
  }

  // keyboard / VoiceOver reorder: grip + arrow keys, or the visually-hidden Move buttons
  async function moveTile(id: TileId, delta: number) {
    const list = [...visible];
    const i = list.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) {
      haptic('warning');
      say(`${TILE[id].title} is already ${delta < 0 ? 'first' : 'last'}`);
      return;
    }
    list.splice(i, 1);
    list.splice(j, 0, id);
    save(list, [...hidden]);
    haptic('tick');
    say(`${TILE[id].title} moved to position ${j + 1} of ${list.length}`);
    await tick();
    (document.querySelector(`[data-handle="${id}"]`) as HTMLElement | null)?.focus();
  }
  function handleKey(e: KeyboardEvent, id: TileId) {
    const d = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0;
    if (!d) return;
    e.preventDefault();
    void moveTile(id, d);
  }

  // SpringBoard-style jiggle: every tile gets its own stable phase, direction and a ±15% duration,
  // seeded from its id (same recipe as Home), so no two tiles wobble in lockstep.
  function rnd(s: string, salt: number) {
    let h = 2166136261 ^ salt;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return ((h >>> 0) % 10000) / 10000;
  }
  const jiggle = (id: string) => {
    const dur = 0.34 * (0.85 + rnd(id, 7) * 0.3);
    return `--jd: ${dur.toFixed(3)}s; --d: ${(-rnd(id, 13) * dur).toFixed(3)}s; --dir: ${rnd(id, 29) > 0.5 ? 1 : -1}`;
  };

  // drag to reorder (same model as Home: hit the middle 70% of a neighbour → move before it)
  let grid = $state<HTMLDivElement>();
  const els: Partial<Record<TileId, HTMLElement>> = {};
  let drag = $state<{ id: TileId; x: number; y: number } | null>(null);
  let ptr = { x: 0, y: 0, gx: 0, gy: 0, pid: -1, armed: false, sx: 0, sy: 0, id: 'conn' as TileId };
  let raf = 0;
  let scroller: HTMLElement | null = null;
  const flipMs = $derived(settings.reducedMotion ? 0 : 250);

  function gridPoint(cx: number, cy: number) {
    const r = grid!.getBoundingClientRect();
    return { x: cx - r.left, y: cy - r.top };
  }
  function place() {
    if (!drag || !grid) return;
    const el = els[drag.id];
    if (!el) return;
    const p = gridPoint(ptr.x, ptr.y);
    drag = { id: drag.id, x: p.x - ptr.gx - el.offsetLeft, y: p.y - ptr.gy - el.offsetTop };
  }
  function down(e: PointerEvent, id: TileId) {
    if (!editing || e.button > 0) return;
    const el = els[id];
    if (!el || !grid) return;
    const p = gridPoint(e.clientX, e.clientY);
    ptr = { x: e.clientX, y: e.clientY, gx: p.x - el.offsetLeft, gy: p.y - el.offsetTop, pid: e.pointerId, armed: false, sx: e.clientX, sy: e.clientY, id };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    scroller = grid.closest('[data-page-scroller]');
  }
  async function move(e: PointerEvent) {
    if (e.pointerId !== ptr.pid) return;
    ptr.x = e.clientX;
    ptr.y = e.clientY;
    if (!ptr.armed) {
      if (Math.hypot(e.clientX - ptr.sx, e.clientY - ptr.sy) < 6) return;
      ptr.armed = true;
      dragOrder = [...visible];
      drag = { id: ptr.id, x: 0, y: 0 };
      haptic('light');
      loop();
    }
    await reorder();
  }
  async function reorder() {
    if (!drag || !dragOrder) return;
    const id = drag.id;
    for (const other of dragOrder) {
      if (other === id) continue;
      const r = els[other]?.getBoundingClientRect();
      if (!r) continue;
      const ix = r.width * 0.15;
      const iy = r.height * 0.15;
      if (ptr.x > r.left + ix && ptr.x < r.right - ix && ptr.y > r.top + iy && ptr.y < r.bottom - iy) {
        const next = dragOrder.filter((v) => v !== id);
        next.splice(dragOrder.indexOf(other), 0, id);
        if (next.join() !== dragOrder.join()) {
          dragOrder = next;
          haptic('tick');
          await tick();
        }
        break;
      }
    }
    place();
  }
  function loop() {
    cancelAnimationFrame(raf);
    const stepFn = () => {
      if (!drag) return;
      if (scroller) {
        const r = scroller.getBoundingClientRect();
        const edge = 90;
        let v = 0;
        if (ptr.y < r.top + edge) v = -Math.ceil(((r.top + edge - ptr.y) / edge) * 14);
        else if (ptr.y > r.bottom - edge - 80) v = Math.ceil(((ptr.y - (r.bottom - edge - 80)) / edge) * 14);
        if (v) {
          scroller.scrollTop += v;
          void reorder();
        }
      }
      place();
      raf = requestAnimationFrame(stepFn);
    };
    raf = requestAnimationFrame(stepFn);
  }
  function up(e: PointerEvent) {
    if (e.pointerId !== ptr.pid) return;
    ptr.pid = -1;
    cancelAnimationFrame(raf);
    if (drag && dragOrder) {
      save(dragOrder, [...hidden]);
      haptic('select');
    }
    drag = null;
    dragOrder = null;
  }

  // ------------------------------------------------------------------ quick toggles (shared with Home's widget)
  const awake = $derived(ctl.awake);
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(id);
  });
  const setAwake = (on: boolean, minutes?: number) => ctl.setAwake(on, minutes);
  const QUAD_RUN = { awake: () => setAwake(!ctl.awake), mic: () => ctl.toggleMic(), sound: () => ctl.toggleMute(), vpn: () => void ctl.toggleVpn() };
  const quads = $derived((['awake', 'mic', 'sound', 'vpn'] as const).map((id) => ({ ...qcItem(id, now), run: QUAD_RUN[id] })));

  // ------------------------------------------------------------------ now playing
  const m = $derived(media.value);
  const playing = $derived(!!m?.playing);
  const art = $derived(artUrl(m?.artwork_url));
  async function mediaCmd(c: 'toggle' | 'next' | 'previous') {
    const prev = m;
    if (c === 'toggle') media.patch((v) => ({ ...v, playing: !v.playing }));
    try {
      await api.post(`/media/${c}`);
    } catch (e) {
      if (prev) media.patch(() => prev);
      haptic('error');
      toast.error(e);
    }
  }

  // ------------------------------------------------------------------ performance + fans
  const mode = $derived(ctl.mode);
  const modes = $derived(ctl.modes);
  const fans = $derived(system.value?.fans ?? []);
  const maxRpm = $derived(fans.length ? Math.max(...fans.map((f) => f.rpm)) : null);
  // the title already says the mode, so the subtitle is just the live value
  const perfSub = $derived(!mode ? (has('perf') ? 'Unavailable' : 'Not supported') : maxRpm != null ? `${num(maxRpm)} rpm` : MODES[mode].blurb);

  // ------------------------------------------------------------------ AI: one contextual question about performance
  // Picks the question the user is most likely asking right now: hot → "Why is it running hot?",
  // loud fans → "Why is the fan loud?", otherwise a generic "Ask about performance". Opens the same
  // streamed Explain sheet (with live telemetry as context) as the Fans / Performance modules.
  const FAN_LOUD_RPM = 3000;
  const aiOk = $derived(!caps.known || caps.has('ai'));
  const aiAsk = $derived.by(() => {
    const s = system.value;
    if (!s) return null;
    const cpuT = s.cpu.temp_c ?? null;
    const gpuT = s.gpu?.[0]?.temp_c ?? null;
    const hotCpu = level('cpu_temp', cpuT);
    const hotGpu = level('gpu_temp', gpuT);
    const hot = hotCpu === 'warn' || hotCpu === 'bad' || hotGpu === 'warn' || hotGpu === 'bad';
    const loudFan = fans.length ? fans.reduce((a, b) => (b.rpm > a.rpm ? b : a)) : null;
    if (hot) {
      const parts = [cpuT != null ? `CPU ${Math.round(cpuT)}°` : '', gpuT != null ? `GPU ${Math.round(gpuT)}°` : ''].filter(Boolean);
      return { q: 'Why is it running hot?', sub: parts.join(' · '), kind: 'fans' as const, tint: 'warn' as const };
    }
    if (loudFan && loudFan.rpm >= FAN_LOUD_RPM && !boost.active) {
      return { q: 'Why is the fan loud?', sub: `${loudFan.name.replace(/\s*fan$/i, '')} fan ${num(loudFan.rpm)} rpm${mode ? ` · ${MODES[mode].label} mode` : ''}`, kind: 'fans' as const, tint: 'cool' as const };
    }
    const sub = [mode ? `${MODES[mode].label} mode` : '', `CPU ${Math.round(s.cpu.usage)}%`, cpuT != null ? `${Math.round(cpuT)}°` : ''].filter(Boolean).join(' · ');
    return { q: 'Ask about performance', sub, kind: 'perf' as const, tint: 'accent' as const };
  });
  function askAi() {
    const a = aiAsk;
    if (!a) return;
    const snap = fanSnapshot(system.value, perf.value, boost.active, miner.value);
    overlays.openExplain(a.kind === 'fans' ? fanContext(snap) : perfContext(snap), a.kind === 'perf' ? 'How is my PC performing right now, and should I change anything?' : a.q);
  }

  // ------------------------------------------------------------------ modules (long-press → full controls in a sheet)
  const MODULE_OF: Partial<Record<TileId, ModuleKind>> = { fans: 'fans', perf: 'perf', volume: 'audio', brightness: 'display' };
  let moduleKind = $state<ModuleKind>('fans');
  let moduleOpen = $state(false);
  const moduleTile = $derived((Object.keys(MODULE_OF) as TileId[]).find((t) => MODULE_OF[t] === moduleKind) ?? 'fans');
  /** user gesture (tap / long-press / right-click / keyboard) → haptic here, never from deep links */
  function openModule(k: ModuleKind, buzz = true) {
    if (editing) return;
    if (buzz) haptic('medium');
    moduleKind = k;
    moduleOpen = true;
  }

  // ------------------------------------------------------------------ miner
  const mn = $derived(miner.value);

  // ------------------------------------------------------------------ sliders
  let vol = $state(0);
  let bri = $state(0);
  let volDrag = false;
  let briDrag = false;
  let volT: ReturnType<typeof setTimeout> | undefined;
  let briT: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const v = audio.value?.volume;
    if (!volDrag && v != null) vol = v;
  });
  $effect(() => {
    const b = display.value?.brightness;
    if (!briDrag && b != null) bri = b;
  });
  const sendVol = coalesce((v: number) => api.post('/audio/volume', { value: v }), 90);
  const sendBri = coalesce((v: number) => api.post('/display/brightness', { value: v }), 120);
  function onVol(v: number) {
    volDrag = true;
    clearTimeout(volT);
    if (ctl.muted && v > 0) audio.patch((a) => ({ ...a, muted: false }));
    sendVol(v);
  }
  function onBri(v: number) {
    briDrag = true;
    clearTimeout(briT);
    sendBri(v);
  }
  const volIcon = (v: number): IconName => (ctl.muted || v === 0 ? 'volume-mute' : 'volume');
  const briIcon = (v: number): IconName => (v < 0.35 ? 'moon' : 'sun');

  // ------------------------------------------------------------------ power (lock / sheet ops / schedule)
  const canOp = (op: Parameters<typeof ctl.canOp>[0]) => ctl.canOp(op);
  const busyOp = $derived(ctl.busyOp);

  let sheetOpen = $state(false);
  let sheetOp = $state<SheetOp>('sleep');
  let sheetLater = $state(false);
  function openSheet(op: SheetOp, later = false) {
    if (ctl.busyOp) return;
    sheetOp = op;
    sheetLater = later;
    sheetOpen = true;
  }

  // pending schedule: the Live-Activity pill (PowerSchedulePill) owns countdown + cancel/undo.
  // Shape is the agent's own: power.scheduled {action, at_ms, in_s, delay_s, scheduled_ms}.
  const sched = $derived(ctl.sched);

  // ------------------------------------------------------------------ privacy (who's using camera / mic / screen)
  const viewerStates = $derived<Record<Kind, ViewerState | undefined>>({ camera: camera.value, mic: mic.value, screen: screen.value });
  const PRIV: { k: Kind; icon: IconName; what: string }[] = [
    { k: 'camera', icon: 'camera', what: 'Camera' },
    { k: 'mic', icon: 'mic', what: 'Mic' },
    { k: 'screen', icon: 'screen', what: 'Screen' },
  ];
  const inUse = $derived(PRIV.filter((p) => viewerStates[p.k]?.active));
  const inUseText = $derived.by(() => {
    if (!inUse.length) return '';
    const what = inUse.map((p) => p.what).join(' & ');
    const who = [...new Set(inUse.flatMap((p) => viewerStates[p.k]?.viewers ?? []))];
    return `${what} in use${who.length ? ` · ${who.length === 1 ? who[0] : `${who.length} devices`}` : ''}`;
  });
  let privacyOpen = $state(false);
  let stopBusy = $state<Partial<Record<Kind, boolean>>>({});
  const topicOf = { camera, mic, screen };
  async function stopStream(k: Kind) {
    if (stopBusy[k]) return;
    stopBusy = { ...stopBusy, [k]: true };
    const t = topicOf[k];
    const prev = t.value;
    t.patch((v) => ({ ...v, active: false, viewers: [], controllers: [], talkback: [] }));
    try {
      const r = await api.post<{ ok: boolean; stopped?: string[] }>(`/stream/${k}/stop`, {});
      haptic('success');
      const n = r?.stopped?.length ?? prev?.viewers.length ?? 0;
      toast.success(`${PRIV.find((p) => p.k === k)!.what === 'Mic' ? 'Microphone' : PRIV.find((p) => p.k === k)!.what} stopped${n ? ` · ${n} ${n === 1 ? 'device' : 'devices'} disconnected` : ''}`);
    } catch (e) {
      if (prev) t.patch(() => prev);
      haptic('error');
      toast.error(e);
    } finally {
      stopBusy = { ...stopBusy, [k]: false };
    }
  }

  // ------------------------------------------------------------------ deep-link / screenshot params
  // Only the param is tracked: openSheet reads ctl.busyOp, which must not re-open the sheet when a
  // power request settles. No haptics here — a URL-opened sheet is not a user gesture.
  $effect(() => {
    const s = params.sheet;
    const mod = params.module;
    untrack(() => {
      if (s === 'privacy') privacyOpen = true;
      else if (s === 'schedule') openSheet('restart', true);
      else if (s === 'sleep' || s === 'display_off' || s === 'restart' || s === 'shutdown') openSheet(s);
      if (mod === 'fans' || mod === 'perf' || mod === 'audio' || mod === 'display') openModule(mod, false);
    });
  });

  // ------------------------------------------------------------------ dnd + night light
  const dnd = $derived(quick.dnd);
  const night = $derived(quick.night);
  const setDnd = (on: boolean, minutes?: number) => ctl.setDnd(on, minutes);
  const setNight = (on: boolean) => ctl.setNight(on);
  const dndSub = $derived(qcItem('dnd', now).state);
  /** the wide tile reads "Focus" (like iOS); the subtitle names the mode while it's on */
  const focusSub = $derived(!dnd ? 'Unavailable' : dnd.enabled ? (dnd.until_ms ? `Until ${timeOfDay(dnd.until_ms)}` : 'Do Not Disturb') : 'Off');
  const nightSub = $derived(qcItem('night', now).state);

  // ------------------------------------------------------------------ stale (offline cache) dimming
  const staleOf = (id: TileId): boolean => {
    switch (id) {
      case 'conn':
        return power.stale || audio.stale;
      case 'media':
        return media.stale;
      case 'perf':
        return perf.stale || system.stale;
      case 'fans':
        return system.stale;
      case 'miner':
        return miner.stale;
      case 'brightness':
        return display.stale;
      case 'volume':
        return audio.stale;
      case 'lock':
      case 'sleep':
      case 'display':
        return power.stale;
      default:
        return false;
    }
  };

  // ------------------------------------------------------------------ long-press menus (non-module tiles)
  const common = (id: TileId): MenuItem[] => [
    { label: 'Edit Controls', icon: 'edit', run: startEditing },
    { label: 'Remove', icon: 'minus', destructive: true, run: () => hide(id) },
  ];
  function menuFor(id: TileId): MenuItem[] {
    switch (id) {
      case 'conn':
        return [
          awake ? { label: 'Turn Off Keep Awake', icon: 'sleep', run: () => setAwake(false) } : { label: 'Keep Awake for 1 Hour', icon: 'coffee', run: () => setAwake(true, 60) },
          ...(!awake ? [{ label: 'Keep Awake Until Turned Off', icon: 'coffee' as IconName, run: () => setAwake(true) }] : []),
          { label: 'VPN Settings', icon: 'vpn', disabled: !has('vpn'), run: () => nav.push('vpn') },
          ...common(id),
        ];
      case 'media':
        return [{ label: 'Open Media', icon: 'music', run: () => nav.push('media') }, ...common(id)];
      case 'miner':
        return [{ label: 'Open Miner', icon: 'pickaxe', run: () => nav.push('miner') }, ...common(id)];
      case 'sleep':
        return [
          { label: 'Sleep Now…', icon: 'sleep', run: () => openSheet('sleep') },
          { label: 'Schedule Sleep…', icon: 'clock', run: () => openSheet('sleep', true) },
          ...common(id),
        ];
      case 'camera':
        return [{ label: 'Open Camera', icon: 'camera', run: () => nav.push('camera') }, ...common(id)];
      case 'screen':
        return [{ label: 'View Screen', icon: 'screen', run: () => nav.push('screen') }, ...common(id)];
      case 'dnd':
        return [
          { label: 'For 1 Hour', icon: 'clock', run: () => setDnd(true, 60) },
          { label: 'Until Turned Off', icon: 'bell-off', run: () => setDnd(true) },
          ...(dnd?.enabled ? [{ label: 'Turn Off', icon: 'bell' as IconName, run: () => setDnd(false) }] : []),
          ...common(id),
        ];
      default:
        return common(id);
    }
  }
</script>

<Page title="Control" large={false} onpull={() => overlays.openCommand('')}>
  {#snippet actions()}
    {#if editing}
      <Button variant="plain" onclick={stopEditing}><span class="done">Done</span></Button>
    {:else}
      <Button variant="plain" onclick={startEditing}>Edit</Button>
    {/if}
  {/snippet}

  <div class="sr-only" aria-live="assertive" role="status">{liveMsg}</div>
  <div class="cc">
    {#if inUse.length && !editing}
      <div class="privacy-row" transition:fade={{ duration: 160 }}>
        <Pressable class="privacy" label="{inUseText}. Show who is connected" haptic="select" onclick={() => (privacyOpen = true)}>
          <span class="pdot" aria-hidden="true"></span>
          {#each inUse as p (p.k)}<Icon name={p.icon} size={14} stroke={2.25} />{/each}
          <span class="ptext">{inUseText}</span>
          <Icon name="chevron-right" size={13} stroke={2.5} />
        </Pressable>
      </div>
    {/if}

    {#if sched && !editing}
      <div class="sched" transition:fade={{ duration: 160 }}>
        <PowerSchedulePill />
      </div>
    {/if}

    <div class="grid" class:editing class:dragging={!!drag} bind:this={grid} role="list" aria-label="Controls">
      {#each shown as id, i (id)}
        {@const t = TILE[id]}
        <div
          class="cell w{t.w} h{t.h}"
          class:lifted={drag?.id === id}
          class:stale={staleOf(id)}
          role="listitem"
          aria-label={t.title}
          bind:this={els[id]}
          style={drag?.id === id ? `transform: translate3d(${drag.x}px, ${drag.y}px, 0) scale(1.03)` : ''}
          animate:flip={{ duration: drag?.id === id ? 0 : flipMs, easing: (x) => 1 - Math.pow(1 - x, 3) }}
        >
          <div class="inner" class:small={t.w === 1} style={jiggle(id)}>
            {#if MODULE_OF[id]}
              {@const k = MODULE_OF[id]!}
              <div
                class="mod"
                role="group"
                aria-label={t.title}
                use:longpress={() => openModule(k)}
                oncontextmenu={(e) => {
                  if (editing) return;
                  e.preventDefault();
                  openModule(k);
                }}
              >
                {@render tile(id)}
              </div>
              {#if !editing}
                <button class="sr-only" onclick={() => openModule(k, false)}>More {t.title} controls</button>
              {/if}
            {:else}
              <ContextMenu items={menuFor(id)} title={t.title} disabled={editing}>
                {@render tile(id)}
              </ContextMenu>
            {/if}
          </div>
          {#if editing}
            <div
              class="shield"
              aria-hidden="true"
              onpointerdown={(e) => down(e, id)}
              onpointermove={move}
              onpointerup={up}
              onpointercancel={up}
              transition:fade={{ duration: 120 }}
            ></div>
            <button class="minus" aria-label="Remove {t.title}" onclick={() => hide(id)} transition:scale={{ duration: 220, start: 0.4 }}>
              <Icon name="minus" size={14} stroke={3} />
            </button>
            <!-- small tiles: the whole tile is the drag handle; the grip stays for keyboard / VoiceOver only -->
            <button
              class="grip"
              class:kbd={t.w === 1}
              data-handle={id}
              aria-label="Reorder {t.title}, position {i + 1} of {shown.length}"
              aria-describedby="cc-reorder-hint"
              onkeydown={(e) => handleKey(e, id)}
              onclick={() => say('Use the arrow keys, or the Move buttons, to reorder')}
              transition:scale={{ duration: 220, start: 0.4 }}
            >
              <Icon name="grip" size={14} stroke={2.6} />
            </button>
            <div class="movers">
              <button class="mv" aria-label="Move {t.title} earlier" disabled={i === 0} onclick={() => moveTile(id, -1)}><Icon name="chevron-left" size={18} stroke={2.6} /></button>
              <button class="mv" aria-label="Move {t.title} later" disabled={i === shown.length - 1} onclick={() => moveTile(id, 1)}><Icon name="chevron-right" size={18} stroke={2.6} /></button>
            </div>
          {/if}
        </div>
      {/each}
    </div>

    {#if editing}
      <div class="add" transition:fade={{ duration: 180 }}>
        <Button variant="tinted" full icon="plus" disabled={!hiddenList.length} onclick={() => (addOpen = true)}>
          {hiddenList.length ? `Add Controls (${hiddenList.length})` : 'All Controls Shown'}
        </Button>
        <p class="hint" id="cc-reorder-hint">
          Drag a control, or focus its <span class="mi"><Icon name="grip" size={9} stroke={3} /></span> grip and use the arrow keys, to rearrange. Tap
          <span class="mi"><Icon name="minus" size={9} stroke={3.5} /></span> to remove one.
        </p>
        <div class="reset"><Button variant="plain" size="sm" onclick={resetLayout}>Reset to Default</Button></div>
      </div>
    {:else}
      {#if aiOk && aiAsk}
        <Pressable class="ask" label="{aiAsk.q}. Ask AI, {aiAsk.sub}" haptic="light" onclick={askAi}>
          <span class="ask-ic" aria-hidden="true"><Icon name="sparkle" size={17} stroke={2} /></span>
          <span class="ask-tx">
            <b>{aiAsk.q}</b>
            {#if aiAsk.sub}<span class="num">{aiAsk.sub}</span>{/if}
          </span>
          <span class="ask-go" aria-hidden="true">Ask<Icon name="chevron-right" size={13} stroke={2.6} /></span>
        </Pressable>
      {/if}
      <h2 class="sec">Power</h2>
      <div class="power">
        <Tile icon="restart" title="Restart" subtitle={sched?.action === 'restart' ? `At ${timeOfDay(sched.at_ms)}` : 'Now or later'} tint="warn" toggle={false} haptic="medium" disabled={!canOp('restart') || !!busyOp} onclick={() => openSheet('restart')} />
        <Tile icon="power" title="Shut Down" subtitle={sched?.action === 'shutdown' ? `At ${timeOfDay(sched.at_ms)}` : 'Now or later'} tint="bad" toggle={false} haptic="medium" disabled={!canOp('shutdown') || !!busyOp} onclick={() => openSheet('shutdown')} />
      </div>
      <Pressable class="schedule-link" label="Schedule a restart, sleep or shutdown" haptic="select" disabled={!power.value} onclick={() => openSheet('restart', true)}>
        <Icon name="clock" size={16} stroke={2.2} /> Schedule Restart, Sleep or Shut Down…
      </Pressable>
      <p class="foot">Long-press any control for more. Tap Edit to add, remove or rearrange.</p>
    {/if}
  </div>
</Page>

{#snippet tile(id: TileId)}
  {#if id === 'conn'}
    <div class="block conn" role="group" aria-label="Quick toggles">
      {#each quads as q (q.id)}
        <Pressable class="cq" label={q.label} pressed={q.on} haptic="select" disabled={q.disabled} onclick={q.run}>
          <span class="cb {q.on ? `on ${q.tint}` : ''}"><Icon name={q.icon} size={20} stroke={2} /></span>
          <span class="cap"><b>{q.name}</b><span class="st">{q.state}</span></span>
        </Pressable>
      {/each}
    </div>
  {:else if id === 'media'}
    <div class="block np">
      <Pressable class="np-hit" label="Now Playing" to="media" feedback="none"><span class="sr-only">Now Playing</span></Pressable>
      <div class="np-top">
        <span class="np-art">{#if art}<img src={art} alt="" />{:else}<Icon name="music" size={24} />{/if}</span>
        <span class="np-app">{m?.active ? m.app : 'Now Playing'}</span>
      </div>
      <div class="np-meta">
        <span class="np-title">{m?.active && m.title ? m.title : 'Not Playing'}</span>
        {#if m?.active && m.artist}<span class="np-artist">{m.artist}</span>{/if}
      </div>
      <div class="np-ctl">
        <Pressable class="np-b" label="Previous" disabled={!m?.active} onclick={() => mediaCmd('previous')}><Icon name="previous" size={20} /></Pressable>
        <Pressable class="np-b" label={playing ? 'Pause' : 'Play'} haptic="medium" disabled={!m?.active} onclick={() => mediaCmd('toggle')}>
          <Icon name={playing ? 'pause' : 'play'} size={26} />
        </Pressable>
        <Pressable class="np-b" label="Next" disabled={!m?.active} onclick={() => mediaCmd('next')}><Icon name="next" size={20} /></Pressable>
      </div>
    </div>
  {:else if id === 'perf'}
    <Tile
      class="perf-tile"
      icon={mode ? MODES[mode].icon : 'gauge'}
      title={mode ? MODES[mode].label : 'Performance'}
      subtitle={perfSub}
      label="Performance mode: {mode ? MODES[mode].label : 'unavailable'}. Opens performance options"
      on={!!mode}
      tint={mode ? MODES[mode].tint : 'accent'}
      busy={ctl.modeBusy}
      toggle={false}
      haptic="medium"
      disabled={!has('perf') || !modes.length}
      onclick={() => openModule('perf', false)}
    >
      <span class="updown" aria-hidden="true"><Icon name="chevron-down" size={14} stroke={2.4} /></span>
    </Tile>
  {:else if id === 'miner'}
    <Tile
      icon="pickaxe"
      title="Miner"
      subtitle={ctl.minerSub}
      on={ctl.minerRunning}
      tint="warn"
      busy={ctl.minerBusy}
      disabled={!has('miner') || !mn}
      haptic="medium"
      onclick={() => ctl.toggleMiner()}
    />
  {:else if id === 'brightness'}
    <Slider
      bind:value={bri}
      orientation="vertical"
      variant="block"
      icon={briIcon}
      label="Brightness"
      disabled={display.value?.brightness == null}
      oninput={onBri}
      onchange={() => (briT = setTimeout(() => (briDrag = false), 800))}
    />
  {:else if id === 'volume'}
    <Slider
      bind:value={vol}
      orientation="vertical"
      variant="block"
      icon={volIcon}
      label="Volume"
      disabled={!audio.value}
      oninput={onVol}
      onchange={() => (volT = setTimeout(() => (volDrag = false), 800))}
    />
  {:else if id === 'lock'}
    <Pressable class="sq" label="Lock PC" haptic="medium" disabled={!canOp('lock') || busyOp === 'lock'} onclick={() => ctl.lock()}>
      <Icon name="lock" size={24} stroke={2} />
      <span class="sqcap">Lock</span>
    </Pressable>
  {:else if id === 'sleep'}
    <Pressable class="sq" label="Sleep. Opens a confirmation" haptic="medium" disabled={!canOp('sleep') || busyOp === 'sleep'} onclick={() => openSheet('sleep')}>
      <Icon name="sleep" size={24} stroke={2} />
      <span class="sqcap">{sched?.action === 'sleep' ? timeOfDay(sched.at_ms) : 'Sleep'}</span>
    </Pressable>
  {:else if id === 'display'}
    {@const off = now - ctl.displayOffAt < 60_000}
    <Pressable class="sq {off ? 'is-off' : ''}" label="Turn display off. Opens a confirmation" haptic="medium" disabled={!canOp('display_off') || busyOp === 'display_off'} onclick={() => openSheet('display_off')}>
      <Icon name="display-off" size={24} stroke={2} />
      <span class="sqcap">{off ? 'Turned Off' : 'Display Off'}</span>
    </Pressable>
  {:else if id === 'screen'}
    <Pressable class="sq" label="View screen" to="screen" disabled={!has('screen')}>
      <Icon name="screen" size={24} stroke={2} />
      <span class="sqcap">Screen</span>
    </Pressable>
  {:else if id === 'fans'}
    <FanTile sys={system.value} perf={perf.value} disabled={!perf.value} onboost={() => ctl.toggleBoost()} onopen={() => openModule('fans', false)} />
  {:else if id === 'camera'}
    <CameraTile disabled={!has('camera')} auto={params.snap === '1'} />
  {:else if id === 'dnd'}
    <Tile icon="moon" title="Focus" subtitle={focusSub} label="Focus, Do Not Disturb, {dndSub}" on={!!dnd?.enabled} tint="cool" disabled={!dnd} onclick={() => setDnd(!dnd?.enabled)} />
  {:else if id === 'night'}
    <Tile icon="sunset" title="Night Light" subtitle={nightSub} on={!!night?.enabled} tint="warn" disabled={!night} onclick={() => setNight(!night?.enabled)} />
  {/if}
{/snippet}

<PowerSheet
  bind:open={sheetOpen}
  op={sheetOp}
  later={sheetLater}
  {awake}
  {wol}
  mining={ctl.minerRunning}
  scheduled={sched}
  onrun={(op, d) => ctl.runPower(op, d)}
  onkeepawake={() => setAwake(true)}
/>
<PrivacySheet bind:open={privacyOpen} states={viewerStates} busy={stopBusy} onstop={stopStream} />
<ModuleSheet bind:open={moduleOpen} kind={moduleKind} onedit={startEditing} onremove={() => hide(moduleTile)} ondisplayoff={() => openSheet('display_off')} />

<Sheet bind:open={addOpen} title="Add Controls" detents={hiddenList.length > 4 ? ['medium', 'large'] : ['auto']} closeButton>
  {#if hiddenList.length}
    <ListGroup footer="Added controls go to the end of the grid. Drag them anywhere.">
      {#each hiddenList as id (id)}
        {@const t = TILE[id]}
        <ListRow title={t.title} subtitle={t.blurb} icon={t.icon} iconTint="neutral" onclick={() => unhide(id)} haptic={false}>
          {#snippet accessory()}<span class="plus"><Icon name="plus" size={14} stroke={3} /></span>{/snippet}
        </ListRow>
      {/each}
    </ListGroup>
  {:else}
    <div class="empty">
      <span class="empty-ic" aria-hidden="true"><Icon name="check" size={22} stroke={2.6} /></span>
      <p><b>Every control is in your grid</b></p>
      <p>Tap <span class="mi"><Icon name="minus" size={9} stroke={3.5} /></span> on a control to remove it. Removed controls wait here until you add them back.</p>
    </div>
  {/if}
</Sheet>

<style>
  .cc {
    container-type: inline-size;
    padding-top: var(--sp-2);
  }
  .grid {
    --cell: calc((100cqw - 3 * var(--gap)) / 4);
    position: relative;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    grid-auto-rows: var(--cell);
    grid-auto-flow: row dense;
    gap: var(--gap);
    -webkit-touch-callout: none;
    user-select: none;
    -webkit-user-select: none;
  }
  .cell {
    position: relative;
    min-width: 0;
    min-height: 0;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .cell.w2 {
    grid-column: span 2;
  }
  .cell.w4 {
    grid-column: span 4;
  }
  .cell.h2 {
    grid-row: span 2;
  }
  /* last-known values stay visible but dimmed while the PC is unreachable */
  .cell.stale {
    opacity: 0.55;
  }
  .inner,
  .inner > .mod,
  .inner > :global(.cm-host),
  .inner > :global(.cm-host > *) {
    height: 100%;
  }
  .inner :global(.ao-tile) {
    min-height: 0;
    height: 100%;
  }
  .inner :global(.slider) {
    height: 100%;
    width: 100%;
    min-height: 0;
  }
  .cell.lifted {
    z-index: 10;
    transition: none;
  }
  .cell.lifted .inner {
    animation: none !important;
    filter: drop-shadow(0 14px 28px oklch(0 0 0 / 0.28));
  }

  /* jiggle */
  .editing .inner {
    animation: jiggle var(--jd, 0.34s) ease-in-out infinite alternate;
    animation-delay: var(--d);
  }
  .editing .inner.small {
    animation-name: jiggle-small;
  }
  @keyframes jiggle {
    from {
      transform: rotate(calc(var(--dir) * -0.5deg));
    }
    to {
      transform: rotate(calc(var(--dir) * 0.5deg));
    }
  }
  @keyframes jiggle-small {
    from {
      transform: rotate(calc(var(--dir) * -1.2deg));
    }
    to {
      transform: rotate(calc(var(--dir) * 1.2deg));
    }
  }
  :global([data-motion='reduce']) .editing .inner {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .editing .inner {
      animation: none;
    }
  }
  .editing.dragging {
    touch-action: none;
  }
  .shield {
    position: absolute;
    inset: 0;
    z-index: 5;
    border-radius: var(--r-card);
    touch-action: none;
    cursor: grab;
  }
  .lifted .shield {
    cursor: grabbing;
  }
  .minus {
    position: absolute;
    z-index: 6;
    top: -7px;
    left: -7px;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--label);
    background: var(--surface-3, var(--fill));
    box-shadow:
      0 0 0 0.5px var(--separator),
      0 2px 8px oklch(0 0 0 / 0.22);
  }
  .grip {
    position: absolute;
    z-index: 6;
    top: -7px;
    right: -7px;
    width: 26px;
    height: 26px;
    border: 0;
    padding: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--label);
    background: var(--surface-3, var(--fill));
    box-shadow:
      0 0 0 0.5px var(--separator),
      0 2px 8px oklch(0 0 0 / 0.22);
    cursor: grab;
  }
  .minus::after,
  .grip::after {
    content: '';
    position: absolute;
    inset: -9px;
  }
  /* small tiles: no visible grip (the tile itself drags); it appears only on keyboard focus */
  .grip.kbd {
    clip-path: inset(50%);
    opacity: 0;
  }
  .grip.kbd:focus-visible {
    clip-path: none;
    opacity: 1;
  }
  .minus:focus-visible,
  .grip:focus-visible,
  .mv:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  /* Move earlier/later: visually hidden until focused (VoiceOver swipes to them; keyboard tabs to them) */
  .movers {
    position: absolute;
    z-index: 7;
    right: 8px;
    bottom: 8px;
    display: flex;
    gap: 6px;
  }
  .mv {
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--label);
    background: var(--surface-3, var(--fill));
    box-shadow: 0 2px 8px oklch(0 0 0 / 0.22);
    clip-path: inset(50%);
    opacity: 0;
  }
  .mv:focus-visible {
    clip-path: none;
    opacity: 1;
  }
  .mv:disabled {
    display: none;
  }
  .add {
    margin-top: var(--sp-6);
  }
  .plus {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--good);
    color: oklch(0.99 0 0);
  }
  .hint {
    margin-top: var(--sp-4);
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    padding: 0 var(--sp-6);
  }
  .mi {
    display: inline-grid;
    place-items: center;
    width: 15px;
    height: 15px;
    border-radius: 50%;
    background: var(--fill);
    color: var(--label);
    vertical-align: -2px;
  }
  .reset {
    display: flex;
    justify-content: center;
    margin-top: var(--sp-2);
  }
  .done {
    font-weight: var(--w-semibold);
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: var(--sp-4) var(--sp-6) var(--sp-8);
    text-align: center;
    color: var(--label-2);
    font-size: var(--fs-subhead);
    line-height: 1.35;
  }
  .empty b {
    color: var(--label);
    font-weight: var(--w-semibold);
    font-size: var(--fs-body);
  }
  .empty-ic {
    width: 48px;
    height: 48px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    margin-bottom: 6px;
    background: color-mix(in oklch, var(--good) 18%, transparent);
    color: var(--good);
  }

  /* blocks (2x2 custom modules) */
  .block {
    height: 100%;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    position: relative;
    isolation: isolate;
  }

  /* quick toggles: circle + two-line caption per quadrant */
  .conn {
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr 1fr;
    padding: 6px;
  }
  .conn :global(.cq) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 0;
    border-radius: 14px;
  }
  .cb {
    width: min(42px, calc(var(--cell) * 0.5));
    aspect-ratio: 1;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label);
    flex: none;
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .cb.on.warn {
    background: var(--warn);
    color: oklch(0.22 0.04 70);
  }
  .cb.on.bad {
    background: var(--bad);
    color: oklch(0.99 0 0);
  }
  .cb.on.accent {
    background: var(--accent);
    color: var(--on-accent);
  }
  .cb.on.good {
    background: var(--good);
    color: oklch(0.2 0.03 150);
  }
  .cb.on.cool {
    background: var(--cool);
    color: oklch(0.2 0.03 230);
  }
  .cap {
    display: flex;
    flex-direction: column;
    align-items: center;
    max-width: 100%;
    line-height: 1.2;
    font-size: var(--fs-caption2);
    text-align: center;
  }
  .cap b,
  .cap .st {
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cap b {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .cap .st {
    color: var(--label-2);
  }
  .conn :global(.cq[aria-disabled='true']) {
    opacity: 0.45;
  }

  /* now playing: artwork top-left (sized to the module), title + artist, transport — spread to fill */
  .np {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: 12px;
    overflow: hidden;
  }
  .np :global(.np-hit) {
    position: absolute !important;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
  }
  .np-top {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-height: 0;
    pointer-events: none;
  }
  .np-art {
    width: clamp(44px, calc(var(--cell) * 0.72), 76px);
    aspect-ratio: 1;
    border-radius: 12px;
    overflow: hidden;
    background: var(--fill);
    color: var(--label-3);
    display: grid;
    place-items: center;
    flex-shrink: 0;
    box-shadow: 0 2px 8px oklch(0 0 0 / 0.18);
  }
  .np-art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .np-app {
    margin-top: 2px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .np-meta {
    display: flex;
    flex-direction: column;
    min-width: 0;
    pointer-events: none;
  }
  .np-title {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .np-artist {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .np-ctl {
    display: flex;
    justify-content: space-between;
    margin: 0 -6px -6px;
  }
  .np-ctl :global(.np-b) {
    flex: 1;
    height: 44px;
    display: grid !important;
    place-items: center;
    color: var(--label);
    border-radius: 12px;
  }
  .np-ctl :global(.np-b[aria-disabled='true']) {
    color: var(--label-4);
  }

  /* performance: the chevron says "this opens a menu" */
  .inner :global(.perf-tile) {
    position: relative;
  }
  .updown {
    margin-left: auto;
    color: var(--label-3);
    display: grid;
    flex: none;
  }

  /* square buttons with captions */
  .inner :global(.sq) {
    height: 100%;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    display: flex !important;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 6px 4px 4px;
    color: var(--label);
  }
  .sqcap {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .inner :global(.sq[aria-disabled='true']) {
    color: var(--label-4);
  }
  .inner :global(.sq.is-off) {
    color: var(--accent);
  }

  /* privacy indicator */
  .privacy-row {
    display: flex;
    justify-content: center;
    margin-bottom: var(--sp-3);
  }
  .privacy-row :global(.privacy) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    max-width: 100%;
    padding: 0 12px 0 10px;
    border-radius: var(--r-pill);
    background: color-mix(in oklch, var(--good) 16%, transparent);
    color: var(--good);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .pdot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--good);
    flex: none;
  }
  .ptext {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--label);
  }
  .sched {
    margin-bottom: var(--gap);
  }

  /* AI: one contextual question, a compact row under the grid */
  .cc :global(.ask) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    min-height: 56px;
    margin-top: var(--gap);
    padding: 8px 14px 8px 10px;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    color: var(--label);
  }
  .ask-ic {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    flex: none;
    color: var(--accent);
    background: var(--accent-softer, color-mix(in oklch, var(--accent) 14%, transparent));
  }
  .ask-tx {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
    line-height: 1.25;
  }
  .ask-tx b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ask-tx span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ask-go {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: none;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }

  .sec {
    margin: var(--sp-7) 0 var(--sp-2) var(--sp-1);
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
  }
  .power {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--gap);
  }
  .cc :global(.schedule-link) {
    display: flex !important;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    margin-top: var(--sp-2);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
  }
  .foot {
    margin-top: var(--sp-1);
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
