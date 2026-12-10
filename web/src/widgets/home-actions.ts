// Client-built actions shared by Home widgets (Briefing chips, Updates widget, widget long-press menu).
//
//   const s = await scheduleUpdatesTonight()   → one-shot automation at 2:00 AM tonight → { id, at_ms }
//   await cancelAutomation(s.id)               → Undo (DELETE /automations/{id})
//   await upgradeAllNow()                      → POST /packages/upgrade_all (dangerous: confirm first)
//   await createMetricAlert(METRIC_ALERTS.gpu_temp) → "Alert me when GPU > 85°C" automation
//
// BACKEND GAP: automations have no one-shot trigger. "Tonight" is a schedule trigger with a cron pinned to
// tonight's date (`0 2 <day> <month> *`) so it fires exactly once this year, plus `once: true` and
// `delete_after_run: true` (ignored by today's agent; suggested shape for a real one-shot trigger:
// `trigger: { type: 'once', at_ms }`).

import { api } from '$lib/core/api';
import { runAction } from '$lib/core/actions';
import { runProposed, type ProposedAction } from '$lib/core/ai';
import { timeOfDay } from '$lib/core/format';
import type { Automation } from '$lib/types/extras';

/** Local hour the "tonight" one-shot runs at. */
export const TONIGHT_HOUR = 2;

/** The next 2:00 AM (today if it's still before 2 am, otherwise the early hours of tomorrow). */
export function tonightAt(now = new Date()): Date {
  const d = new Date(now);
  if (d.getHours() >= TONIGHT_HOUR) d.setDate(d.getDate() + 1);
  d.setHours(TONIGHT_HOUR, 0, 0, 0);
  return d;
}
export const tonightLabel = () => timeOfDay(tonightAt().getTime());

export interface Scheduled {
  id: string;
  at_ms: number;
}

export async function scheduleUpdatesTonight(): Promise<Scheduled> {
  const d = tonightAt();
  const at = timeOfDay(d.getTime());
  const r = await api.post<{ id?: string; automation?: { id: string } }>('/automations', {
    name: `Install updates at ${at}`,
    description: `One-time: created from Home. Installs every pending update at ${at} on ${d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}.`,
    enabled: true,
    trigger: { type: 'schedule', cron: `0 ${TONIGHT_HOUR} ${d.getDate()} ${d.getMonth() + 1} *` },
    actions: [{ action: 'packages.upgrade_all', args: {} }],
    allow_dangerous: true,
    notify: true,
    cooldown_s: 3600,
    // backend gap: one-shot semantics (see header)
    once: true,
    delete_after_run: true,
  });
  return { id: r?.id ?? r?.automation?.id ?? '', at_ms: d.getTime() };
}

/**
 * When updates are already scheduled as a one-shot (an enabled automation whose cron is pinned to a date and
 * whose first step is packages.upgrade_all), the time it will run; otherwise null.
 */
export function scheduledUpdatesAt(list: Automation[] | null | undefined, now = Date.now()): { id: string; at_ms: number } | null {
  for (const a of list ?? []) {
    if (!a.enabled || a.trigger.type !== 'schedule' || !a.trigger.cron) continue;
    if (!a.actions.some((s) => s.action === 'packages.upgrade_all')) continue;
    const m = a.trigger.cron.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+\*$/);
    if (!m) continue;
    const d = new Date(now);
    d.setMonth(Number(m[4]) - 1, Number(m[3]));
    d.setHours(Number(m[2]), Number(m[1]), 0, 0);
    if (d.getTime() > now && d.getTime() - now < 36 * 3600e3) return { id: a.id, at_ms: d.getTime() };
  }
  return null;
}

export async function cancelAutomation(id: string): Promise<void> {
  if (id) await api.del(`/automations/${encodeURIComponent(id)}`);
}

export async function upgradeAllNow(): Promise<unknown> {
  try {
    return await api.post('/packages/upgrade_all', {});
  } catch (e) {
    // agents without the REST route still expose the action
    if ((e as { status?: number }).status === 404) return runAction('packages.upgrade_all', {}, { silent: true });
    throw e;
  }
}

// ------------------------------------------------------------------ per-metric threshold alerts
export interface MetricAlert {
  id: string;
  /** menu label, e.g. "Alert me when GPU > 85°C" */
  label: string;
  name: string;
  path: string;
  op: '>' | '<' | '>=' | '<=';
  value: number;
  for_s: number;
  title: string;
}

export const METRIC_ALERTS: Record<string, MetricAlert> = {
  gpu_temp: { id: 'gpu_temp', label: 'Alert Me When GPU > 85°', name: 'Alert when GPU is over 85°C', path: 'system.gpu.0.temp_c', op: '>', value: 85, for_s: 60, title: 'GPU is running hot' },
  cpu_temp: { id: 'cpu_temp', label: 'Alert Me When CPU > 90°', name: 'Alert when CPU is over 90°C', path: 'system.cpu.temp_c', op: '>', value: 90, for_s: 60, title: 'CPU is running hot' },
  mem: { id: 'mem', label: 'Alert Me When Memory > 90%', name: 'Alert when memory is over 90%', path: 'system.mem.percent', op: '>', value: 90, for_s: 120, title: 'Memory is almost full' },
  battery: { id: 'battery', label: 'Alert Me at 20% Battery', name: 'Alert at 20% battery', path: 'system.battery.percent', op: '<=', value: 20, for_s: 0, title: 'Battery is at 20%' },
  hashrate: { id: 'hashrate', label: 'Alert Me If the Miner Stops', name: 'Alert if the miner stops', path: 'miner.state', op: '>', value: 0, for_s: 120, title: 'The miner stopped' },
  updates: { id: 'updates', label: 'Alert Me at 10+ Updates', name: 'Alert on 10+ pending updates', path: 'packages.total_updates', op: '>=', value: 10, for_s: 0, title: 'Updates are piling up' },
};

/** Widget id → the threshold alerts its long-press menu offers. */
export const WIDGET_ALERTS: Record<string, string[]> = {
  system: ['gpu_temp', 'cpu_temp', 'mem'],
  battery: ['battery'],
  miner: ['hashrate'],
  updates: ['updates'],
};

export async function createMetricAlert(a: MetricAlert): Promise<Scheduled> {
  // miner "stopped" is an event-style condition: state != mining
  const trigger =
    a.id === 'hashrate'
      ? { type: 'metric', path: 'miner.state', op: '!=', value: 'mining', for_s: a.for_s }
      : { type: 'metric', path: a.path, op: a.op, value: a.value, for_s: a.for_s };
  const r = await api.post<{ id?: string }>('/automations', {
    name: a.name,
    description: 'Created from a Home widget.',
    enabled: true,
    cooldown_s: 900,
    trigger,
    actions: [{ action: 'alert.send', args: { title: a.title, level: 'warning' } }],
    notify: true,
  });
  return { id: r?.id ?? '', at_ms: Date.now() };
}

/** ProposalChips runner: client-side chip ids map to multi-step calls, everything else → runProposed. */
export function homeRunner(a: ProposedAction): Promise<unknown> {
  if (a.id === 'updates-tonight') return scheduleUpdatesTonight();
  if (a.id === 'updates-now') return upgradeAllNow();
  return runProposed(a);
}
