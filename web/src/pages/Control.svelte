<!--
  Control: an iOS Control-Center grid for the PC. 4 columns of square cells (container-query sized);
  the tiles, their order and which are shown live in settings.controls {order, hidden} (Edit → jiggle,
  drag to reorder, minus to remove, "Add Controls" list). Default layout:
    [quick toggles 2x2][now playing 2x2]
    [performance wide ][miner wide     ]
    [brightness][volume][lock ][sleep  ]
    [    1x2   ][ 1x2  ][displ][screen ]
    [fans 2x2          ][camera 2x2    ]
    [do not disturb    ][night light   ]
  then Restart / Shut Down. Everything that cuts off remote access (Sleep, Display Off, Restart,
  Shut Down) goes through PowerSheet: plain-words consequences, Now/Later scheduling, hold to confirm.
  Toggles are optimistic (flip now, revert + error haptic + toast on failure); sliders coalesce.
  Long-press any tile for options; Performance and Fans offer "Why is the fan loud?" (AI, live telemetry).
  Screenshot/deep-link params: ?edit=1 · ?sheet=sleep|display_off|restart|shutdown|schedule|privacy · ?snap=1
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
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import PowerSheet, { type SheetOp } from './core/control/PowerSheet.svelte';
  import PrivacySheet, { type Kind } from './core/control/PrivacySheet.svelte';
  import ScheduleBanner from './core/control/ScheduleBanner.svelte';
  import FanTile from './core/control/FanTile.svelte';
  import CameraTile from './core/control/CameraTile.svelte';
  import { TILE, DEFAULT_ORDER, isTile, type TileId } from './core/control/tiles';
  import { boost } from './core/control/boost.svelte';
  import { quick } from './core/control/quick.svelte';
  import { remember } from './core/control/schedule';
  import { fanSnapshot, fanContext, perfContext } from './core/control/explain';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { artUrl } from '$lib/core/media';
  import { coalesce, optimistic, runAction } from '$lib/core/actions';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { settings } from '$lib/core/settings.svelte';
  import { overlays } from '$lib/core/overlays.svelte';
  import { nav } from '$lib/router/router.svelte';
  import { duration, num, timeOfDay } from '$lib/core/format';
  import type { PerfMode, PerfState, PowerOp, PowerScheduled, PowerState, SystemSample } from '$lib/types/system';
  import type { AudioState, DisplayState, MediaState, ViewerState } from '$lib/types/desktop';
  import type { MinerStatus } from '$lib/types/miner';
  import type { VpnTopic } from '$lib/types/extras';
  import type { IconName } from '$lib/ui/icons';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const power = topic<PowerState>('power');
  const audio = topic<AudioState>('audio');
  const display = topic<DisplayState>('display');
  const perf = topic<PerfState>('perf');
  const system = topic<SystemSample>('system');
  const media = topic<MediaState>('media');
  const miner = topic<MinerStatus>('miner');
  const vpn = topic<VpnTopic>('vpn');
  const camera = topic<ViewerState>('camera');
  const mic = topic<ViewerState>('mic');
  const screen = topic<ViewerState>('screen');

  const has = (c: string) => !caps.known || caps.has(c);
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

  // ------------------------------------------------------------------ edit mode
  let editing = $state(untrack(() => params.edit === '1')); // deep link #/control?edit=1 (initial only)
  function startEditing() {
    if (editing) return;
    haptic('medium');
    editing = true;
  }
  function stopEditing() {
    editing = false;
    haptic('light');
  }
  function hide(id: TileId) {
    haptic('light');
    save(
      visible.filter((v) => v !== id),
      [...hidden, id],
    );
  }
  function unhide(id: TileId) {
    haptic('select');
    save(
      [...visible, id],
      [...hidden].filter((h) => h !== id),
    );
  }
  function resetLayout() {
    haptic('select');
    settings.set('controls', { order: [...DEFAULT_ORDER], hidden: [] });
  }

  // drag to reorder (same model as Home: hit the middle 70% of a neighbour → move before it)
  let grid = $state<HTMLDivElement>();
  const els: Partial<Record<TileId, HTMLElement>> = {};
  let drag = $state<{ id: TileId; x: number; y: number } | null>(null);
  let ptr = { x: 0, y: 0, gx: 0, gy: 0, pid: -1, armed: false, sx: 0, sy: 0, id: 'conn' as TileId };
  let raf = 0;
  let scroller: HTMLElement | null = null;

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

  // ------------------------------------------------------------------ quick toggles
  const awake = $derived(!!power.value?.keep_awake.active);
  const awakeUntil = $derived(power.value?.keep_awake.until_ms ?? null);
  const micMuted = $derived(!!audio.value?.mic_muted);
  const muted = $derived(!!audio.value?.muted);
  const vpnOn = $derived(!!vpn.value?.connected);
  let vpnBusy = $state(false);
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(id);
  });

  function setAwake(on: boolean, minutes?: number) {
    const prev = power.value?.keep_awake;
    optimistic({
      apply: () => power.patch((p) => ({ ...p, keep_awake: { ...p.keep_awake, active: on, until_ms: on && minutes ? Date.now() + minutes * 60_000 : null } })),
      rollback: () => prev && power.patch((p) => ({ ...p, keep_awake: prev })),
      run: async () => {
        const r = await api.post<PowerState>('/power/keep-awake', { enabled: on, ...(minutes ? { minutes } : {}) });
        if (r?.keep_awake) power.patch((p) => ({ ...p, keep_awake: r.keep_awake }));
        return r;
      },
    });
    toast.show(on ? (minutes ? `Keeping your PC awake for ${duration(minutes * 60)}` : 'Keeping your PC awake') : 'Normal sleep restored', { icon: on ? 'coffee' : 'sleep', duration: 1800 });
  }
  function toggleMic() {
    const on = !micMuted;
    optimistic({
      apply: () => audio.patch((a) => ({ ...a, mic_muted: on })),
      rollback: () => audio.patch((a) => ({ ...a, mic_muted: !on })),
      run: () => api.post('/audio/mic-mute', { muted: on }),
    });
  }
  function toggleMute() {
    const on = !muted;
    optimistic({
      apply: () => audio.patch((a) => ({ ...a, muted: on })),
      rollback: () => audio.patch((a) => ({ ...a, muted: !on })),
      run: () => api.post('/audio/mute', { muted: on }),
    });
  }
  async function toggleVpn() {
    if (vpnBusy || !vpn.value) return;
    vpnBusy = true;
    const on = !vpnOn;
    vpn.patch((v) => ({ ...v, connected: on }));
    try {
      await api.post(on ? '/vpn/connect' : '/vpn/disconnect', {});
      haptic('success');
    } catch (e) {
      vpn.patch((v) => ({ ...v, connected: !on }));
      haptic('error');
      toast.error(e);
    } finally {
      vpnBusy = false;
    }
  }

  interface Quad {
    id: string;
    name: string;
    state: string;
    icon: IconName;
    on: boolean;
    tint: 'warn' | 'bad' | 'accent';
    disabled: boolean;
    label: string;
    run: () => void;
  }
  const quads = $derived<Quad[]>([
    {
      id: 'awake',
      name: 'Keep Awake',
      state: awake ? (awakeUntil ? `${duration(Math.max(60, (awakeUntil - now) / 1000))} left` : 'On') : 'Off',
      icon: 'coffee',
      on: awake,
      tint: 'warn',
      disabled: !power.value,
      label: `Keep awake, ${awake ? 'on' : 'off'}`,
      run: () => setAwake(!awake),
    },
    {
      id: 'mic',
      name: 'Microphone',
      state: audio.value?.mic_muted == null ? 'Unavailable' : micMuted ? 'Muted' : 'On',
      icon: micMuted ? 'mic-off' : 'mic',
      on: micMuted,
      tint: 'bad',
      disabled: audio.value?.mic_muted == null,
      label: `Mute microphone, ${micMuted ? 'muted' : 'on'}`,
      run: toggleMic,
    },
    {
      id: 'sound',
      name: 'Sound',
      state: muted ? 'Muted' : audio.value ? `${Math.round(audio.value.volume * 100)}%` : '—',
      icon: muted ? 'volume-mute' : 'volume',
      on: muted,
      tint: 'bad',
      disabled: !audio.value,
      label: `Mute sound, ${muted ? 'muted' : 'on'}`,
      run: toggleMute,
    },
    {
      id: 'vpn',
      name: 'VPN',
      state: !has('vpn') || !vpn.value ? 'Unavailable' : vpnBusy ? (vpnOn ? 'Connecting…' : 'Disconnecting…') : vpnOn ? (vpn.value.name ?? 'Connected') : 'Off',
      icon: 'vpn',
      on: vpnOn,
      tint: 'accent',
      disabled: !has('vpn') || !vpn.value || vpnBusy,
      label: `VPN, ${vpnOn ? 'connected' : 'off'}`,
      run: toggleVpn,
    },
  ]);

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
  const MODES: Record<PerfMode, { label: string; icon: IconName; tint: 'good' | 'accent' | 'warn'; blurb: string }> = {
    silent: { label: 'Silent', icon: 'leaf', tint: 'good', blurb: 'Quiet fans, lower power' },
    balanced: { label: 'Balanced', icon: 'gauge', tint: 'accent', blurb: 'Everyday default' },
    turbo: { label: 'Turbo', icon: 'bolt', tint: 'warn', blurb: 'Full power, louder fans' },
  };
  const mode = $derived(perf.value?.mode ?? null);
  const modes = $derived(perf.value?.modes ?? []);
  const fans = $derived(system.value?.fans ?? []);
  const maxRpm = $derived(fans.length ? Math.max(...fans.map((f) => f.rpm)) : null);
  const perfSub = $derived(!mode ? (has('perf') ? 'Unavailable' : 'Not supported') : maxRpm != null ? `Performance · ${num(maxRpm)} rpm` : 'Performance');
  let modeBusy = $state(false);
  async function setMode(next: PerfMode) {
    if (modeBusy || next === mode) return;
    const prev = mode;
    modeBusy = true;
    const r = await optimistic({
      apply: () => perf.patch((p) => ({ ...p, mode: next })),
      rollback: () => perf.patch((p) => ({ ...p, mode: prev })),
      run: async () => {
        await runAction('perf.set_mode', { mode: next }, { silent: true });
        return true;
      },
    });
    modeBusy = false;
    if (r) {
      haptic('success');
      toast.show(`${MODES[next].label} mode`, { icon: MODES[next].icon, duration: 1600 });
    }
  }

  const snap = () => fanSnapshot(system.value, perf.value, boost.active, miner.value);
  const explainFans = () => overlays.openExplain(fanContext(snap()), 'Why is the fan loud?');
  const explainPerf = () => overlays.openExplain(perfContext(snap()), 'Which mode should I use right now?');

  async function startBoost(minutes: number) {
    try {
      await boost.start(minutes, perf.value);
      haptic('success');
      toast.show(`Fans on full for ${minutes} min`, { icon: 'wind', duration: 2200 });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  async function stopBoost() {
    try {
      await boost.stop();
      haptic('light');
      toast.show('Fan Boost ended · your curve is back', { icon: 'fan', duration: 2000 });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  const toggleBoost = () => (boost.active ? stopBoost() : startBoost(15));

  // ------------------------------------------------------------------ miner
  const mn = $derived(miner.value);
  const minerRunning = $derived(!!mn && ['mining', 'starting', 'retrying', 'cooling'].includes(mn.state));
  const minerSub = $derived.by(() => {
    if (!mn) return has('miner') ? 'Unavailable' : 'Not set up';
    if (mn.state === 'starting') return 'Starting…';
    if (mn.state === 'stopping') return 'Stopping…';
    if (mn.state === 'mining') return mn.coins.find((c) => c.running)?.hashrate_text ?? 'Mining';
    if (mn.state === 'cooling') return 'Cooling down';
    return mn.rules.hold_reason ? 'On hold' : 'Off';
  });
  let minerBusy = $state(false);
  async function toggleMiner() {
    if (!mn || minerBusy) return;
    minerBusy = true;
    const prev = mn;
    const start = !minerRunning;
    miner.patch((v) => ({ ...v, state: start ? 'starting' : 'stopping' }));
    try {
      const r = await api.post<MinerStatus>(start ? '/miner/start' : '/miner/stop');
      if (r?.state) miner.patch(() => r);
      haptic('success');
      toast.show(start ? 'Miner started' : 'Miner stopped', { icon: 'pickaxe', duration: 1600 });
    } catch (e) {
      miner.patch(() => prev);
      haptic('error');
      toast.error(e);
    } finally {
      minerBusy = false;
    }
  }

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
    if (muted && v > 0) audio.patch((a) => ({ ...a, muted: false }));
    sendVol(v);
  }
  function onBri(v: number) {
    briDrag = true;
    clearTimeout(briT);
    sendBri(v);
  }
  const volIcon = (v: number): IconName => (muted || v === 0 ? 'volume-mute' : 'volume');
  const briIcon = (v: number): IconName => (v < 0.35 ? 'moon' : 'sun');

  // ------------------------------------------------------------------ power (lock / sheet ops / schedule)
  const ops = $derived(new Set(power.value?.actions ?? []));
  const canOp = (op: PowerOp) => !!power.value && (!power.value.actions?.length || ops.has(op));
  let busyOp = $state<PowerOp | null>(null);
  let displayOffAt = $state(0);

  async function lock() {
    if (busyOp) return;
    busyOp = 'lock';
    try {
      await api.post('/power/lock');
      haptic('success');
      toast.success('PC locked');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busyOp = null;
    }
  }

  let sheetOpen = $state(false);
  let sheetOp = $state<SheetOp>('sleep');
  let sheetLater = $state(false);
  function openSheet(op: SheetOp, later = false) {
    if (busyOp) return;
    sheetOp = op;
    sheetLater = later;
    sheetOpen = true;
  }

  const DONE: Record<SheetOp, string> = {
    sleep: 'Your PC is going to sleep',
    display_off: 'Display turned off',
    restart: 'Restarting your PC',
    shutdown: 'Shutting down your PC',
  };
  const NAME: Record<string, string> = { sleep: 'Sleep', display_off: 'Display off', restart: 'Restart', shutdown: 'Shut down', hibernate: 'Hibernate', lock: 'Lock', logout: 'Sign out' };

  async function runPower(op: SheetOp, delay_s: number) {
    if (busyOp) return;
    busyOp = op;
    const t0 = Date.now();
    try {
      const r = await api.post<Partial<PowerState> & { ok?: boolean }>(`/power/${op}`, delay_s > 0 ? { delay_s } : {});
      haptic('success');
      if (delay_s > 0) {
        remember(delay_s, t0);
        const mine: PowerScheduled = { action: op, at_ms: t0 + delay_s * 1000, in_s: delay_s, delay_s, scheduled_ms: t0 };
        const got = r?.scheduled;
        power.patch((p) => ({ ...p, scheduled: got ? { ...mine, ...got, delay_s: got.delay_s ?? delay_s, scheduled_ms: got.scheduled_ms ?? t0 } : mine }));
        toast.success(`${NAME[op]} at ${timeOfDay(t0 + delay_s * 1000)}`, { icon: 'clock' });
      } else {
        if (op === 'display_off') displayOffAt = Date.now();
        toast.success(DONE[op]);
      }
    } catch (e) {
      haptic('error');
      toast.error(e);
      throw e;
    } finally {
      busyOp = null;
    }
  }

  const sched = $derived(power.value?.scheduled ?? null);
  let cancelBusy = $state(false);
  async function cancelSched() {
    if (cancelBusy) return;
    cancelBusy = true;
    const prev = sched;
    power.patch((p) => ({ ...p, scheduled: null }));
    try {
      await api.post('/power/cancel');
      haptic('success');
      toast.show(`${prev ? NAME[prev.action] ?? 'Scheduled action' : 'Schedule'} cancelled`, { icon: 'check-circle', duration: 1800 });
    } catch (e) {
      power.patch((p) => ({ ...p, scheduled: prev }));
      haptic('error');
      toast.error(e);
    } finally {
      cancelBusy = false;
    }
  }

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
  $effect(() => {
    const s = params.sheet;
    if (s === 'privacy') privacyOpen = true;
    else if (s === 'schedule') openSheet('restart', true);
    else if (s === 'sleep' || s === 'display_off' || s === 'restart' || s === 'shutdown') openSheet(s);
  });

  // ------------------------------------------------------------------ dnd + night light
  const dnd = $derived(quick.dnd);
  const night = $derived(quick.night);
  async function setDnd(on: boolean, minutes?: number) {
    try {
      await quick.setDnd(on, minutes);
      haptic(on ? 'success' : 'light');
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  async function setNight(on: boolean) {
    try {
      await quick.setNight(on);
      haptic(on ? 'success' : 'light');
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  const dndSub = $derived(!dnd ? 'Unavailable' : dnd.enabled ? (dnd.until_ms ? `Until ${timeOfDay(dnd.until_ms)}` : 'On') : 'Off');
  const nightSub = $derived(!night ? 'Unavailable' : night.enabled ? `On · ${Math.round(night.strength * 100)}% warm` : 'Off');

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

  // ------------------------------------------------------------------ long-press menus
  const menus: Partial<Record<TileId, ReturnType<typeof ContextMenu>>> = $state({});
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
      case 'perf':
        return [
          ...modes.map((md) => ({ label: MODES[md].label, icon: MODES[md].icon, checked: md === mode, run: () => setMode(md) })),
          { label: 'Why Is the Fan Loud?', icon: 'sparkle', run: explainFans },
          { label: 'Which Mode Should I Use?', icon: 'sparkle', run: explainPerf },
          { label: 'Performance Settings', icon: 'sliders', run: () => nav.push('performance') },
          ...common(id),
        ];
      case 'fans':
        return [
          ...(boost.active
            ? [{ label: 'End Fan Boost', icon: 'fan' as IconName, run: stopBoost }]
            : [15, 30, 60].map((mins) => ({ label: `Boost for ${mins} min`, icon: 'wind' as IconName, disabled: !perf.value?.fan_curves_supported, run: () => startBoost(mins) }))),
          { label: 'Why Is the Fan Loud?', icon: 'sparkle', run: explainFans },
          { label: 'Edit Fan Curves', icon: 'sliders', run: () => nav.push('performance') },
          ...common(id),
        ];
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

<Page title="Control">
  {#snippet actions()}
    {#if editing}
      <Button variant="plain" onclick={stopEditing}><span class="done">Done</span></Button>
    {:else}
      <Button variant="plain" onclick={startEditing}>Edit</Button>
    {/if}
  {/snippet}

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
        <ScheduleBanner {sched} busy={cancelBusy} oncancel={cancelSched} />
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
          animate:flip={{ duration: drag?.id === id ? 0 : 320, easing: (x) => 1 - Math.pow(1 - x, 3) }}
        >
          <div class="inner" class:small={t.w === 1} style="--d: {(i % 4) * -0.11}s; --dir: {i % 2 ? -1 : 1}">
            <ContextMenu items={menuFor(id)} title={t.title} disabled={editing} bind:this={menus[id]}>
              {@render tile(id)}
            </ContextMenu>
          </div>
          {#if editing}
            <div
              class="shield"
              role="button"
              tabindex="-1"
              aria-label="Drag {t.title}"
              onpointerdown={(e) => down(e, id)}
              onpointermove={move}
              onpointerup={up}
              onpointercancel={up}
              transition:fade={{ duration: 120 }}
            ></div>
            <button class="minus" aria-label="Remove {t.title}" onclick={() => hide(id)} transition:scale={{ duration: 220, start: 0.4 }}>
              <Icon name="minus" size={14} stroke={3} />
            </button>
          {/if}
        </div>
      {/each}
    </div>

    {#if editing}
      <div class="add" transition:fade={{ duration: 180 }}>
        {#if hiddenList.length}
          <ListGroup header="Add Controls">
            {#each hiddenList as id (id)}
              {@const t = TILE[id]}
              <ListRow title={t.title} subtitle={t.blurb} icon={t.icon} iconTint="neutral" onclick={() => unhide(id)} haptic={false}>
                {#snippet accessory()}<span class="plus"><Icon name="plus" size={14} stroke={3} /></span>{/snippet}
              </ListRow>
            {/each}
          </ListGroup>
        {/if}
        <p class="hint">Drag controls to rearrange them. Tap <span class="mi"><Icon name="minus" size={9} stroke={3.5} /></span> to remove one.</p>
        <div class="reset"><Button variant="plain" size="sm" onclick={resetLayout}>Reset to Default</Button></div>
      </div>
    {:else}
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
        <span class="np-art">{#if art}<img src={art} alt="" />{:else}<Icon name="music" size={16} />{/if}</span>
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
      label="Performance mode: {mode ? MODES[mode].label : 'unavailable'}. Opens a menu"
      on={!!mode}
      tint={mode ? MODES[mode].tint : 'accent'}
      busy={modeBusy}
      toggle={false}
      disabled={!has('perf') || !modes.length}
      onclick={() => menus.perf?.show()}
    >
      <span class="updown" aria-hidden="true"><Icon name="chevron-down" size={14} stroke={2.4} /></span>
    </Tile>
  {:else if id === 'miner'}
    <Tile
      icon="pickaxe"
      title="Miner"
      subtitle={minerSub}
      on={minerRunning}
      tint="warn"
      busy={minerBusy}
      disabled={!has('miner') || !mn}
      haptic="medium"
      onclick={toggleMiner}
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
    <Pressable class="sq" label="Lock PC" haptic="medium" disabled={!canOp('lock') || busyOp === 'lock'} onclick={lock}>
      <Icon name="lock" size={24} stroke={2} />
      <span class="sqcap">Lock</span>
    </Pressable>
  {:else if id === 'sleep'}
    <Pressable class="sq" label="Sleep. Opens a confirmation" haptic="medium" disabled={!canOp('sleep') || busyOp === 'sleep'} onclick={() => openSheet('sleep')}>
      <Icon name="sleep" size={24} stroke={2} />
      <span class="sqcap">{sched?.action === 'sleep' ? timeOfDay(sched.at_ms) : 'Sleep'}</span>
    </Pressable>
  {:else if id === 'display'}
    {@const off = now - displayOffAt < 60_000}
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
    <FanTile sys={system.value} perf={perf.value} disabled={!perf.value} onboost={toggleBoost} />
  {:else if id === 'camera'}
    <CameraTile disabled={!has('camera')} auto={params.snap === '1'} />
  {:else if id === 'dnd'}
    <Tile icon={dnd?.enabled ? 'bell-off' : 'bell'} title="Do Not Disturb" subtitle={dndSub} on={!!dnd?.enabled} tint="cool" disabled={!dnd} onclick={() => setDnd(!dnd?.enabled)} />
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
  mining={minerRunning}
  scheduled={sched}
  onrun={runPower}
  onkeepawake={() => setAwake(true)}
/>
<PrivacySheet bind:open={privacyOpen} states={viewerStates} busy={stopBusy} onstop={stopStream} />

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
    animation: jiggle 0.36s ease-in-out infinite alternate;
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
  .minus::after {
    content: '';
    position: absolute;
    inset: -9px;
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

  /* now playing */
  .np {
    display: flex;
    flex-direction: column;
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
    align-items: center;
    gap: 8px;
    pointer-events: none;
  }
  .np-art {
    width: 38px;
    height: 38px;
    border-radius: 9px;
    overflow: hidden;
    background: var(--fill);
    color: var(--label-3);
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }
  .np-art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .np-app {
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
    margin-top: auto;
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
    margin: 4px -6px -6px;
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
