// Deterministic quick fixes for problem / needs-attention events: they always render (no AI needed),
// in the event sheet (primary filled or hold-to-confirm, then secondary) and as the row's trailing
// swipe action. Each maps to a real agent action or page route where one exists; the rest are
// backend gaps (marked `gap`) that the mock implements and the real agent answers with 404/501,
// which the page reports as "not available on this PC yet".
//
//   real actions: packages.upgrade {manager:'winupdate', ids}, perf.set_mode, power.lock, power.sleep,
//                 miner.restart (danger), miner.pause, process.kill_by_name (danger)
//   real routes:  packages, files ?path / ?sheet=storage|cleanup, system ?sheet=thermal, network
//                 ?speedtest=run / ?diagnose=broken, processes ?name, settings/devices, camera ?sheet=privacy
//   gaps:         pairing.block {ip}, pairing.revoke_codes, driver.rollback {module, vendor?},
//                 network.block_device {mac?, ip?, name?}, miner.set_thermal {limit_c},
//                 devices.set_permission {device, camera?|mic?|screen?}

import type { IconName } from '$lib/ui/icons';
import { isAttention, isNewDevice, netIdentity, src, type Ev } from './model';

export type FixRun =
  | { kind: 'action'; action: string; args?: Record<string, unknown>; gap?: boolean }
  | { kind: 'nav'; to: string; params?: Record<string, string | number | undefined> }
  | { kind: 'review' }
  | { kind: 'wol'; name: string; mac: string; ip: string | null; vendor: string | null };

export interface Fix {
  id: string;
  /** button text in the sheet: "Retry update" */
  label: string;
  /** swipe button text (one short word or two) */
  short: string;
  icon: IconName;
  run: FixRun;
  /** hold-to-confirm (sheet); a swipe on it opens the sheet instead of running */
  danger?: boolean;
  /** one line under the primary button: what exactly it does */
  note?: string;
  /** success toast */
  done?: string;
}

const nav = (to: string, params?: Record<string, string | number | undefined>): FixRun => ({ kind: 'nav', to, params });
const act = (action: string, args?: Record<string, unknown>, gap = false): FixRun => ({ kind: 'action', action, args, gap });

/** Quick fixes for an event, most useful first. Empty for routine events. */
export function fixesFor(e: Ev): Fix[] {
  if (!isAttention(e) && !isNewDevice(e)) return [];
  const t = e.rawTitle;
  const text = `${t} · ${e.rawDetail ?? ''}`;
  const d = e.data ?? {};
  const s = src(e.source);

  // ---------------------------------------------------------------- network: unknown device joined
  if (isNewDevice(e)) {
    const n = netIdentity(e);
    const who = n.ip ?? n.name;
    return [
      { id: 'block', label: 'Block this device', short: 'Block', icon: 'shield', run: act('network.block_device', { mac: n.mac, ip: n.ip, name: n.name }, true), note: `Cuts ${who} off from your PC and its shares. You can undo it in Network.`, done: `Blocked ${n.name}` },
      ...(n.mac ? [{ id: 'wol', label: 'Add as Wake-on-LAN device', short: 'Add', icon: 'power' as const, run: { kind: 'wol', name: n.name, mac: n.mac, ip: n.ip, vendor: n.vendor } as FixRun, done: `${n.name} added to Wake on LAN` }] : []),
      { id: 'mine', label: "It's mine", short: "It's mine", icon: 'check-circle', run: { kind: 'review' } },
    ];
  }

  // ---------------------------------------------------------------- updates
  if (e.source === 'packages' && /fail|error|couldn.t install/i.test(t)) {
    const kb = text.match(/\bKB\d{6,8}\b/)?.[0];
    const winup = /windows update|KB\d/i.test(text);
    return [
      {
        id: 'retry',
        label: 'Retry update',
        short: 'Retry',
        icon: 'refresh',
        run: act('packages.upgrade', winup ? { manager: 'winupdate', ...(kb ? { ids: [kb] } : {}) } : { manager: String(d.manager ?? 'winget') }),
        note: kb ? `Downloads and installs ${kb} again through Windows Update.` : 'Runs the failed upgrade again.',
        done: kb ? `Retrying ${kb}` : 'Retrying the update',
      },
      { id: 'history', label: 'Open update history', short: 'History', icon: 'history', run: nav('packages') },
    ];
  }

  // ---------------------------------------------------------------- pairing / sign-in problems
  if (e.source === 'auth') {
    const ip = netIdentity(e).ip;
    return [
      ...(ip ? [{ id: 'block', label: 'Block this device', short: 'Block', icon: 'shield' as const, run: act('pairing.block', { ip }, true), note: `Ignores every pairing request from ${ip} from now on.`, done: `Blocked ${ip}` }] : []),
      { id: 'revoke', label: 'Revoke pairing codes', short: 'Revoke', icon: 'key', run: act('pairing.revoke_codes', {}, true), note: 'Invalidates any code on the PC right now. Paired devices stay signed in.', done: 'Pairing codes revoked' },
      { id: 'devices', label: 'Manage devices', short: 'Devices', icon: 'devices', run: nav('settings/devices') },
    ];
  }

  // ---------------------------------------------------------------- crashes
  if (e.source === 'reliability' && /blue screen|bsod|stop error|bugcheck/i.test(t)) {
    const module = String(d.module ?? text.match(/\b[\w-]+\.sys\b/i)?.[0] ?? '');
    const vendor = String(d.module_vendor ?? (/^nv/i.test(module) ? 'NVIDIA' : /^amd|^ati/i.test(module) ? 'AMD' : /^igd/i.test(module) ? 'Intel' : ''));
    const dump = typeof d.dump === 'string' ? d.dump : '';
    const dir = dump ? dump.replace(/[\\/][^\\/]+$/, '') : 'C:\\Windows\\Minidump';
    return [
      {
        id: 'rollback',
        label: `Roll back ${vendor || 'the'} driver`,
        short: 'Roll back',
        icon: 'history',
        danger: true,
        run: act('driver.rollback', { module, ...(vendor ? { vendor } : {}) }, true),
        note: `Reinstalls the previous ${vendor ? `${vendor} ` : ''}driver${d.driver ? ` (now ${d.driver})` : ''}. The screen goes black for a few seconds.`,
        done: `${vendor || 'Driver'} rollback started`,
      },
      { id: 'dump', label: 'Open crash dump', short: 'Dump', icon: 'file', run: nav('files', { path: dir }) },
    ];
  }
  if (e.source === 'reliability') {
    const exe = String(d.process ?? text.match(/\b[\w.-]+\.exe\b/i)?.[0] ?? '');
    return [
      ...(exe ? [{ id: 'inspect', label: `Open ${exe} in Processes`, short: 'Inspect', icon: 'activity' as const, run: nav('processes', { name: exe }) }] : []),
      { id: 'system', label: 'Open reliability history', short: 'History', icon: 'history', run: nav('system') },
    ];
  }

  // ---------------------------------------------------------------- miner
  if (e.source === 'miner' && (e.level === 'error' || /crash|exited|stopped unexpectedly|failed/i.test(t))) {
    return [
      { id: 'restart', label: 'Restart miner', short: 'Restart', icon: 'restart', danger: true, run: act('miner.restart'), note: 'Starts the miner again with the same coins and settings.', done: 'Miner restarting' },
      { id: 'open', label: 'Open Miner', short: 'Miner', icon: 'coin', run: nav('miner') },
    ];
  }
  if (e.source === 'miner' && /thermal/i.test(t)) {
    const limit = Number(d.limit_c) || 85;
    return [
      { id: 'raise', label: `Raise thermal guard to ${limit + 2}°C`, short: `${limit + 2}°C`, icon: 'thermometer', run: act('miner.set_thermal', { limit_c: limit + 2 }, true), note: 'Fewer slowdowns. The guard still stops mining if the GPU reaches 89°C.', done: `Thermal guard set to ${limit + 2}°C` },
      { id: 'pause', label: 'Pause miner while gaming', short: 'Pause', icon: 'pause', run: act('miner.pause'), done: 'Miner paused' },
    ];
  }

  // ---------------------------------------------------------------- heat, battery, storage
  if (/thermal|throttl|overheat/i.test(t)) {
    return [
      { id: 'silent', label: 'Switch to Silent mode', short: 'Silent', icon: 'moon', run: act('perf.set_mode', { mode: 'silent' }), note: 'Lowers power limits so the CPU runs cooler and quieter.', done: 'Silent mode on' },
      { id: 'why', label: 'Why is it hot?', short: 'Sensors', icon: 'thermometer', run: nav('system', { sheet: 'thermal' }) },
    ];
  }
  if (e.source === 'battery' && /low|below|critical/i.test(t)) {
    return [
      { id: 'silent', label: 'Switch to Silent mode', short: 'Silent', icon: 'moon', run: act('perf.set_mode', { mode: 'silent' }), note: 'Stretches the battery by lowering power limits.', done: 'Silent mode on' },
      { id: 'sleep', label: 'Sleep now', short: 'Sleep', icon: 'sleep', run: act('power.sleep'), done: 'PC is going to sleep' },
    ];
  }
  if (e.source === 'storage') {
    const drive = text.match(/\b([A-Z]):/)?.[1] ?? 'C';
    return [
      { id: 'storage', label: 'Open Storage', short: 'Storage', icon: 'disk', run: nav('files', { sheet: 'storage', drive: `${drive}:` }) },
      { id: 'cleanup', label: 'Free up space', short: 'Clean up', icon: 'trash', run: nav('files', { sheet: 'cleanup' }) },
    ];
  }

  // ---------------------------------------------------------------- privacy
  if (['camera', 'mic', 'screen'].includes(e.source)) {
    const what = e.source === 'mic' ? 'microphone' : e.source;
    const dev = e.device && e.device.kind !== 'unknown' ? e.device.name : null;
    return [
      ...(dev ? [{ id: 'block', label: `Block ${what} for ${dev}`, short: 'Block', icon: 'eye-off' as const, run: act('devices.set_permission', { device: dev, [e.source]: false }, true), note: `${dev} keeps its other permissions.`, done: `${dev} can no longer use the ${what}` }] : []),
      { id: 'lock', label: 'Lock PC', short: 'Lock', icon: 'lock', run: act('power.lock'), done: 'PC locked' },
      ...(e.source === 'camera' ? [{ id: 'privacy', label: 'Camera privacy', short: 'Privacy', icon: 'camera' as const, run: nav('camera', { sheet: 'privacy' }) }] : []),
    ];
  }

  // ---------------------------------------------------------------- apps / CPU
  const proc = typeof d.process === 'string' ? d.process : null;
  if (proc) {
    return [
      { id: 'end', label: `End ${proc.replace(/\.exe$/i, '')}`, short: 'End', icon: 'stop', danger: true, run: act('process.kill_by_name', { name: proc }), note: 'Ends every instance. Apps that own it usually start it again when needed.', done: `Ended ${proc}` },
      { id: 'inspect', label: 'Open in Processes', short: 'Inspect', icon: 'activity', run: nav('processes', { name: proc }) },
    ];
  }

  // ---------------------------------------------------------------- network
  if (e.source === 'network') {
    return [
      { id: 'diagnose', label: 'Diagnose connection', short: 'Diagnose', icon: 'wand', run: nav('network', { diagnose: 'broken' }) },
      { id: 'speed', label: 'Run speed test', short: 'Test', icon: 'speedtest', run: nav('network', { speedtest: 'run' }) },
    ];
  }

  // ---------------------------------------------------------------- anything else: the page it came from
  return s.to && s.open ? [{ id: 'open', label: s.open, short: 'Open', icon: 'external', run: nav(s.to) }] : [];
}

/** The fix a swipe exposes (never "It's mine" / review — that's the second button). */
export const primaryFix = (fixes: Fix[]) => fixes.find((f) => f.run.kind !== 'review') ?? null;
