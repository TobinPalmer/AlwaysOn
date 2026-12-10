// What changed when a proposal ran ("Volume 60 → 30%", "Mode Balanced → Silent") and long-running
// jobs that keep going on the PC ("Installing updates · about 20 min").
//
// The agent may report either in the action result (backend gap):
//   result.delta = { label: 'Fans', from: 2400, to: 1600, unit: 'rpm' }
//   result.job   = { id, label: 'Installing 9 updates', eta_ms: 1200000 }
// Otherwise the delta is derived from the state captured before running + the action's args, and
// finally from the proposal's `effect` line ("60% → 20%").

import type { Snapshot } from './undo';

export interface Delta {
  label: string;
  from: string;
  to: string;
  unit?: string;
}

export interface Job {
  id: string;
  label: string;
  started_ms: number;
  eta_ms: number;
  done?: boolean;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const pct = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v <= 1 ? v * 100 : v)) : null);

/** Long-running actions: the run call returns once they've *started*. */
export const LONG_RUNNING = /^(packages\.(install|upgrade|upgrade_all)|power\.(restart|shutdown)|windows\.update)/;

export function deltaFor(action: string, args: Record<string, unknown>, before: Snapshot, result: unknown, effect?: string): Delta | undefined {
  const r = (result && typeof result === 'object' ? result : {}) as { delta?: Partial<Delta> & { from?: unknown; to?: unknown } };
  if (r.delta && r.delta.label && r.delta.from != null && r.delta.to != null) {
    return { label: String(r.delta.label), from: String(r.delta.from), to: String(r.delta.to), unit: r.delta.unit ? String(r.delta.unit) : undefined };
  }
  switch (action) {
    case 'perf.set_mode':
      if (before.perfMode && typeof args.mode === 'string' && before.perfMode !== args.mode) return { label: 'Mode', from: cap(before.perfMode), to: cap(args.mode) };
      break;
    case 'audio.set_volume': {
      const a = pct(before.volume);
      const b = pct(args.value);
      if (a && b && a !== b) return { label: 'Volume', from: a, to: b, unit: '%' };
      break;
    }
    case 'display.set_brightness': {
      const a = pct(before.brightness ?? undefined);
      const b = pct(args.value);
      if (a && b && a !== b) return { label: 'Brightness', from: a, to: b, unit: '%' };
      break;
    }
    case 'miner.stop':
      if (before.mining) return { label: 'Miner', from: 'Mining', to: 'Paused' };
      break;
    case 'miner.start':
      if (before.mining === false) return { label: 'Miner', from: 'Paused', to: 'Mining' };
      break;
  }
  // "60% → 20%" / "GPU 74 → 68°C" in the expected-effect line
  const m = effect?.match(/(?:^|·\s*)([A-Za-z][\w ]{0,14}?)?\s*~?(\d[\d.,]*)\s*(%|°C|rpm|W)?\s*→\s*~?(\d[\d.,]*)\s*(%|°C|rpm|W)?/);
  if (m) return { label: (m[1] ?? '').trim() || labelFor(action), from: m[2], to: m[4], unit: m[5] ?? m[3] };
  return undefined;
}

function labelFor(action: string): string {
  if (action.startsWith('audio')) return 'Volume';
  if (action.startsWith('display')) return 'Brightness';
  if (action.startsWith('perf')) return 'Mode';
  return 'Now';
}

export function jobFor(action: string, title: string, result: unknown): Job | undefined {
  const r = (result && typeof result === 'object' ? result : {}) as { job?: { id?: unknown; label?: unknown; eta_ms?: unknown } };
  if (r.job) {
    return { id: String(r.job.id ?? action), label: String(r.job.label ?? title), started_ms: Date.now(), eta_ms: Math.max(1000, Number(r.job.eta_ms) || 60000) };
  }
  if (!LONG_RUNNING.test(action)) return undefined;
  // agents that don't report a job yet: assume a typical duration so the progress line still means something
  const eta = action.startsWith('power.') ? 60e3 : 20 * 60e3;
  return { id: action, label: title, started_ms: Date.now(), eta_ms: eta };
}

/** 0…1 progress of a job by its expected duration (eases out near the end instead of sitting at 100%). */
export function jobProgress(j: Job, at = Date.now()): number {
  if (j.done) return 1;
  const x = Math.max(0, (at - j.started_ms) / j.eta_ms);
  return x < 0.9 ? x : 0.9 + 0.09 * (1 - Math.exp(-(x - 0.9) * 4));
}

/** A local notification when allowed (never asks: the run tap is long gone by the time a job ends). */
export async function notifyLocal(title: string, body: string, tag?: string): Promise<void> {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker?.getRegistration?.();
    if (reg) await reg.showNotification(title, { body, tag, icon: '/icons/icon-192.png' });
    else new Notification(title, { body, tag });
  } catch {
    /* not supported */
  }
}
