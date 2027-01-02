// Shared Control actions + live state, used by the Control tab AND the Home "Quick Controls" widget so
// a control behaves, looks and reads (icon, tint, caption) the same everywhere.
//   ctl.setAwake(true, 60) · ctl.toggleMic() · ctl.setMode('silent') · ctl.runPower('sleep', 900) …
//   qcItem('awake') → { name, state: 'On' | '45 min left', icon, on, tint, run } for a circle control.
// Lit means ACTIVE, app-wide: Microphone / Sound are lit while live ('On'), unlit when muted ('Muted').
// (The toggles still call /audio/mic-mute and /audio/mute — tapping a lit circle mutes it.)
// Everything is optimistic (flip now, roll back + error haptic + toast when the PC says no). Haptics
// fire only from these user-initiated calls — never from state changes.
import { topic } from '$lib/core/live.svelte.js';
import { api } from '$lib/core/api';
import { optimistic, runAction } from '$lib/core/actions';
import { toast } from '$lib/core/toast.svelte.js';
import { haptic } from '$lib/core/haptics';
import { caps } from '$lib/core/session.svelte.js';
import { nav } from '$lib/router/router.svelte.js';
import { duration, timeOfDay } from '$lib/core/format';
import { boost } from './boost.svelte.js';
import { quick } from './quick.svelte.js';
import type { PerfMode, PerfState, PowerOp, PowerScheduled, PowerState, SystemSample } from '$lib/types/system';
import type { AudioState, ViewerState } from '$lib/types/desktop';
import type { MinerStatus } from '$lib/types/miner';
import type { VpnTopic } from '$lib/types/extras';
import type { IconName } from '$lib/ui/icons';
import type { QcId } from './tiles';

export type SheetOp = 'sleep' | 'display_off' | 'restart' | 'shutdown';

export const MODES: Record<PerfMode, { label: string; icon: IconName; tint: 'good' | 'accent' | 'warn'; blurb: string }> = {
  silent: { label: 'Silent', icon: 'leaf', tint: 'good', blurb: 'Quiet fans, lower power' },
  balanced: { label: 'Balanced', icon: 'gauge', tint: 'accent', blurb: 'Everyday default' },
  turbo: { label: 'Turbo', icon: 'bolt', tint: 'warn', blurb: 'Full power, louder fans' },
};

const DONE: Record<SheetOp, string> = {
  sleep: 'Your PC is going to sleep',
  display_off: 'Display turned off',
  restart: 'Restarting your PC',
  shutdown: 'Shutting down your PC',
};
export const OP_NAME: Record<string, string> = { sleep: 'Sleep', display_off: 'Display off', restart: 'Restart', shutdown: 'Shut down', hibernate: 'Hibernate', lock: 'Lock', logout: 'Sign out' };

class Ctl {
  readonly power = topic<PowerState>('power');
  readonly audio = topic<AudioState>('audio');
  readonly perf = topic<PerfState>('perf');
  readonly system = topic<SystemSample>('system');
  readonly miner = topic<MinerStatus>('miner');
  readonly vpn = topic<VpnTopic>('vpn');
  readonly screen = topic<ViewerState>('screen');

  vpnBusy = $state(false);
  modeBusy = $state(false);
  minerBusy = $state(false);
  busyOp = $state<PowerOp | null>(null);
  displayOffAt = $state(0);
  /** ticks every 30 s while something on screen shows a countdown */
  now = $state(Date.now());

  has(c: string) {
    return !caps.known || caps.has(c);
  }

  // ---------------------------------------------------------------- derived reads (reactive getters)
  get awake() {
    return !!this.power.value?.keep_awake.active;
  }
  get awakeUntil() {
    return this.power.value?.keep_awake.until_ms ?? null;
  }
  get micMuted() {
    return !!this.audio.value?.mic_muted;
  }
  get muted() {
    return !!this.audio.value?.muted;
  }
  get vpnOn() {
    return !!this.vpn.value?.connected;
  }
  get mode(): PerfMode | null {
    return this.perf.value?.mode ?? null;
  }
  get modes(): PerfMode[] {
    return this.perf.value?.modes ?? [];
  }
  get minerRunning() {
    const mn = this.miner.value;
    return !!mn && ['mining', 'starting', 'retrying', 'cooling'].includes(mn.state);
  }
  get minerSub() {
    const mn = this.miner.value;
    if (!mn) return this.has('miner') ? 'Unavailable' : 'Not set up';
    if (mn.state === 'starting') return 'Starting…';
    if (mn.state === 'stopping') return 'Stopping…';
    if (mn.state === 'mining') return mn.coins.find((c) => c.running)?.hashrate_text ?? 'Mining';
    if (mn.state === 'cooling') return 'Cooling down';
    return mn.rules.hold_reason ? 'On hold' : 'Off';
  }
  get sched(): PowerScheduled | null {
    return this.power.value?.scheduled ?? null;
  }
  canOp(op: PowerOp) {
    const p = this.power.value;
    return !!p && (!p.actions?.length || p.actions.includes(op));
  }

  // ---------------------------------------------------------------- toggles
  setAwake(on: boolean, minutes?: number) {
    const prev = this.power.value?.keep_awake;
    optimistic({
      apply: () => this.power.patch((p) => ({ ...p, keep_awake: { ...p.keep_awake, active: on, since_ms: on ? Date.now() : null, until_ms: on && minutes ? Date.now() + minutes * 60_000 : null } })),
      rollback: () => prev && this.power.patch((p) => ({ ...p, keep_awake: prev })),
      run: async () => {
        const r = await api.post<PowerState>('/power/keep-awake', { enabled: on, ...(minutes ? { minutes } : {}) });
        if (r?.keep_awake) this.power.patch((p) => ({ ...p, keep_awake: r.keep_awake }));
        return r;
      },
    });
    toast.show(on ? (minutes ? `Keeping your PC awake for ${duration(minutes * 60)}` : 'Keeping your PC awake') : 'Normal sleep restored', { icon: on ? 'coffee' : 'sleep', duration: 1800 });
  }
  toggleMic() {
    const on = !this.micMuted;
    optimistic({
      apply: () => this.audio.patch((a) => ({ ...a, mic_muted: on })),
      rollback: () => this.audio.patch((a) => ({ ...a, mic_muted: !on })),
      run: () => api.post('/audio/mic-mute', { muted: on }),
    });
  }
  toggleMute() {
    const on = !this.muted;
    optimistic({
      apply: () => this.audio.patch((a) => ({ ...a, muted: on })),
      rollback: () => this.audio.patch((a) => ({ ...a, muted: !on })),
      run: () => api.post('/audio/mute', { muted: on }),
    });
  }
  async toggleVpn() {
    if (this.vpnBusy || !this.vpn.value) return;
    this.vpnBusy = true;
    const on = !this.vpnOn;
    this.vpn.patch((v) => ({ ...v, connected: on }));
    try {
      await api.post(on ? '/vpn/connect' : '/vpn/disconnect', {}, { timeoutMs: 95000 });
      haptic('success');
    } catch (e) {
      this.vpn.patch((v) => ({ ...v, connected: !on }));
      haptic('error');
      toast.error(e);
    } finally {
      this.vpnBusy = false;
    }
  }

  async setMode(next: PerfMode) {
    const prev = this.mode;
    if (this.modeBusy || next === prev) return;
    this.modeBusy = true;
    const r = await optimistic({
      apply: () => this.perf.patch((p) => ({ ...p, mode: next })),
      rollback: () => this.perf.patch((p) => ({ ...p, mode: prev })),
      run: async () => {
        await runAction('perf.set_mode', { mode: next }, { silent: true });
        return true;
      },
    });
    this.modeBusy = false;
    if (r) {
      haptic('success');
      toast.show(`${MODES[next].label} mode`, { icon: MODES[next].icon, duration: 1600 });
    }
  }
  /** Silent on ↔ back to Balanced (the widget's one-tap "Silent" control). */
  toggleSilent() {
    void this.setMode(this.mode === 'silent' ? 'balanced' : 'silent');
  }

  async toggleMiner() {
    const mn = this.miner.value;
    if (!mn || this.minerBusy) return;
    this.minerBusy = true;
    const start = !this.minerRunning;
    this.miner.patch((v) => ({ ...v, state: start ? 'starting' : 'stopping' }));
    try {
      const r = await api.post<MinerStatus>(start ? '/miner/start' : '/miner/stop');
      if (r?.state) this.miner.patch(() => r);
      haptic('success');
      toast.show(start ? 'Miner started' : 'Miner stopped', { icon: 'pickaxe', duration: 1600 });
    } catch (e) {
      this.miner.patch(() => mn);
      haptic('error');
      toast.error(e);
    } finally {
      this.minerBusy = false;
    }
  }

  async setDnd(on: boolean, minutes?: number) {
    try {
      await quick.setDnd(on, minutes);
      haptic(on ? 'success' : 'light');
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  async setNight(on: boolean) {
    try {
      await quick.setNight(on);
      haptic(on ? 'success' : 'light');
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  async startBoost(minutes: number) {
    try {
      await boost.start(minutes, this.perf.value);
      haptic('success');
      toast.show(`Fans on full for ${minutes} min`, { icon: 'wind', duration: 2200 });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  async stopBoost() {
    try {
      await boost.stop();
      haptic('light');
      toast.show('Fan Boost ended · automatic cooling restored', { icon: 'fan', duration: 2000 });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  toggleBoost = () => (boost.active ? this.stopBoost() : this.startBoost(15));

  // ---------------------------------------------------------------- power
  async lock() {
    if (this.busyOp) return;
    this.busyOp = 'lock';
    try {
      await api.post('/power/lock');
      haptic('success');
      toast.success('PC locked');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      this.busyOp = null;
    }
  }

  /** POST /power/{op} {delay_s?}. With a delay the reply is the `power` payload, whose `scheduled`
   *  carries {action, at_ms, in_s, delay_s, scheduled_ms} (docs/API.md) — used as-is. */
  async runPower(op: SheetOp, delay_s: number) {
    if (this.busyOp) return;
    this.busyOp = op;
    try {
      const r = await api.post<Partial<PowerState> & { ok?: boolean }>(`/power/${op}`, delay_s > 0 ? { delay_s } : {});
      haptic('success');
      if (delay_s > 0) {
        const t0 = Date.now();
        const scheduled: PowerScheduled = r?.scheduled ?? { action: op, at_ms: t0 + delay_s * 1000, in_s: delay_s, delay_s, scheduled_ms: t0 };
        this.power.patch((p) => ({ ...p, scheduled }));
        toast.success(`${OP_NAME[op]} at ${timeOfDay(scheduled.at_ms)}`, { icon: 'clock' });
      } else {
        if (op === 'display_off') this.displayOffAt = Date.now();
        toast.success(DONE[op]);
      }
    } catch (e) {
      haptic('error');
      toast.error(e);
      throw e;
    } finally {
      this.busyOp = null;
    }
  }
}

export const ctl = new Ctl();

// ------------------------------------------------------------------ circle-control view model
export interface QcItem {
  id: QcId;
  name: string;
  /** caption under the name: On / Off / 42% / Until 10 PM … */
  state: string;
  icon: IconName;
  on: boolean;
  tint: 'warn' | 'bad' | 'accent' | 'good' | 'cool';
  disabled: boolean;
  busy: boolean;
  /** accessible name incl. state */
  label: string;
  /** toggles expose aria-pressed; actions (lock, sleep…) don't */
  toggle: boolean;
}

/** The live view of one quick control. `now` = a ticking clock for countdown captions. */
export function qcItem(id: QcId, now = Date.now()): QcItem {
  const c = ctl;
  const base = { id, busy: false, toggle: true };
  switch (id) {
    case 'awake': {
      const until = c.awakeUntil;
      const st = c.awake ? (until ? `${duration(Math.max(60, (until - now) / 1000))} left` : 'On') : 'Off';
      return { ...base, name: 'Keep Awake', state: st, icon: 'coffee', on: c.awake, tint: 'warn', disabled: !c.power.value, label: `Keep awake, ${st}` };
    }
    case 'mic': {
      const a = c.audio.value;
      const ok = a?.mic_muted != null;
      const live = ok && !c.micMuted;
      const st = !ok ? 'Unavailable' : live ? 'On' : 'Muted';
      return { ...base, name: 'Microphone', state: st, icon: live || !ok ? 'mic' : 'mic-off', on: live, tint: 'accent', disabled: !ok, label: `Microphone, ${st}` };
    }
    case 'sound': {
      const a = c.audio.value;
      const live = !!a && !c.muted;
      const st = !a ? 'Unavailable' : live ? `On · ${Math.round(a.volume * 100)}%` : 'Muted';
      return { ...base, name: 'Sound', state: st, icon: a && c.muted ? 'volume-mute' : 'volume', on: live, tint: 'accent', disabled: !a, label: `Sound, ${!a ? 'unavailable' : live ? `on, ${Math.round(a.volume * 100)} percent` : 'muted'}` };
    }
    case 'vpn': {
      const v = c.vpn.value;
      const ok = c.has('vpn') && !!v;
      const st = !ok ? 'Unavailable' : c.vpnBusy ? (c.vpnOn ? 'Connecting…' : 'Disconnecting…') : c.vpnOn ? (v!.name ?? 'Connected') : 'Off';
      return { ...base, name: 'VPN', state: st, icon: 'vpn', on: c.vpnOn, tint: 'accent', disabled: !ok || c.vpnBusy, busy: c.vpnBusy, label: `VPN, ${st}` };
    }
    case 'silent': {
      const m = c.mode;
      const st = !m ? (c.has('perf') ? 'Unavailable' : 'Not supported') : m === 'silent' ? 'On' : MODES[m].label;
      return { ...base, name: 'Silent', state: st, icon: 'leaf', on: m === 'silent', tint: 'good', disabled: !c.modes.includes('silent'), busy: c.modeBusy, label: `Silent mode, ${m === 'silent' ? 'on' : `off, ${st}`}` };
    }
    case 'miner':
      return { ...base, name: 'Miner', state: c.minerSub, icon: 'pickaxe', on: c.minerRunning, tint: 'warn', disabled: !c.has('miner') || !c.miner.value, busy: c.minerBusy, label: `Miner, ${c.minerSub}` };
    case 'dnd': {
      const d = quick.dnd;
      const st = !d ? 'Unavailable' : d.enabled ? (d.until_ms ? `Until ${timeOfDay(d.until_ms)}` : 'On') : 'Off';
      return { ...base, name: 'Do Not Disturb', state: st, icon: d?.enabled ? 'bell-off' : 'bell', on: !!d?.enabled, tint: 'cool', disabled: !d, label: `Do not disturb, ${st}` };
    }
    case 'night': {
      const n = quick.night;
      const st = !n ? 'Unavailable' : n.enabled ? `${Math.round(n.strength * 100)}% warm` : 'Off';
      return { ...base, name: 'Night Light', state: st, icon: 'sunset', on: !!n?.enabled, tint: 'warn', disabled: !n, label: `Night light, ${st}` };
    }
    case 'boost': {
      const s = boost.state;
      const left = s.active && s.until_ms ? Math.max(0, s.until_ms - now) : 0;
      const st = s.active ? (left ? `${Math.ceil(left / 60000)} min left` : 'On') : (c.perf.value?.fan_curves_supported || c.perf.value?.fan_boost_supported) ? 'Off' : 'Unavailable';
      return { ...base, name: 'Fan Boost', state: st, icon: 'wind', on: s.active, tint: 'cool', disabled: !(c.perf.value?.fan_curves_supported || c.perf.value?.fan_boost_supported), busy: boost.busy, label: `Fan boost, ${st}` };
    }
    case 'lock':
      return { ...base, toggle: false, name: 'Lock', state: 'Instantly', icon: 'lock', on: false, tint: 'accent', disabled: !c.canOp('lock'), busy: c.busyOp === 'lock', label: 'Lock PC' };
    case 'sleep': {
      const s = c.sched;
      const st = s?.action === 'sleep' ? `At ${timeOfDay(s.at_ms)}` : 'Now or later';
      return { ...base, toggle: false, name: 'Sleep', state: st, icon: 'sleep', on: false, tint: 'accent', disabled: !c.canOp('sleep'), busy: c.busyOp === 'sleep', label: `Sleep, ${st}. Opens a confirmation` };
    }
    case 'display': {
      const off = now - c.displayOffAt < 60_000;
      return { ...base, toggle: false, name: 'Display Off', state: off ? 'Turned off' : 'Screen dark', icon: 'display-off', on: false, tint: 'accent', disabled: !c.canOp('display_off'), busy: c.busyOp === 'display_off', label: 'Turn display off. Opens a confirmation' };
    }
    case 'screen': {
      const v = c.screen.value;
      const n = v?.viewers.length ?? 0;
      const st = v?.active ? `${n} watching` : 'View live';
      return { ...base, toggle: false, name: 'Screen', state: st, icon: 'screen', on: false, tint: 'accent', disabled: !c.has('screen'), label: `View screen, ${st}` };
    }
  }
}

/** What a tap on a quick control does. Sleep / Display Off go through `confirm` (PowerSheet). */
export function runQc(id: QcId, confirm: (op: SheetOp) => void) {
  const c = ctl;
  switch (id) {
    case 'awake':
      return c.setAwake(!c.awake);
    case 'mic':
      return c.toggleMic();
    case 'sound':
      return c.toggleMute();
    case 'vpn':
      return void c.toggleVpn();
    case 'silent':
      return c.toggleSilent();
    case 'miner':
      return void c.toggleMiner();
    case 'dnd':
      return void c.setDnd(!quick.dnd?.enabled);
    case 'night':
      return void c.setNight(!quick.night?.enabled);
    case 'boost':
      return void c.toggleBoost();
    case 'lock':
      return void c.lock();
    case 'sleep':
      return confirm('sleep');
    case 'display':
      return confirm('display_off');
    case 'screen':
      return nav.push('screen');
  }
}
