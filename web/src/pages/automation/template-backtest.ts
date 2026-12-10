// One-line backtests for template cards: "Would have run 4× this week".
//   schedule triggers   counted locally from the trigger (nextRuns over the last 7 days)
//   numeric metrics     estimateMetric(): POST /automations/estimate (backend gap) or real history
//                       (/miner/history 7 d, /system/history 24 h), counted the way the agent fires
//   anything else       no line (app/event triggers would need the agent's event log; backend gap)

import type { AutomationTrigger } from '$lib/types/extras';
import { canEstimate, estimateMetric, nextRuns } from './editor-insights';

const WEEK = 7 * 86400e3;

/** Can this trigger be backtested at all? Cards reserve the line's height up front when it can. */
export const canBacktest = (t: AutomationTrigger) => t.type === 'schedule' || canEstimate(t);

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n}×`);

function sentence(n: number, span: string): string {
  return n ? `Would have run ${times(n)} ${span}` : `Wouldn’t have run ${span}`;
}

/** schedule: how many times it would have fired in the last 7 days */
function scheduleCount(t: AutomationTrigger, now = Date.now()): number {
  return nextRuns(t, 7 * 24 * 12, new Date(now - WEEK)).filter((d) => d.getTime() <= now).length;
}

export async function backtest(t: AutomationTrigger, cooldownS: number, signal?: AbortSignal): Promise<string | null> {
  if (t.type === 'schedule') {
    const n = scheduleCount(t);
    return n ? sentence(n, 'this week') : null;
  }
  if (!canEstimate(t)) return null;
  const est = await estimateMetric(t, cooldownS, signal);
  if (!est) return null;
  const span = est.windowMs >= 6 * 86400e3 ? 'this week' : est.windowMs >= 20 * 3600e3 ? 'in the last day' : 'today';
  return sentence(est.fires.length, span);
}

/** Backtest many cards with a small concurrency cap; results stream into `onresult`. */
export async function backtestAll(
  cards: { id: string; trigger: AutomationTrigger; cooldown_s?: number }[],
  onresult: (id: string, line: string | null) => void,
  signal?: AbortSignal,
  limit = 3,
): Promise<void> {
  const queue = cards.filter((c) => canBacktest(c.trigger));
  const worker = async () => {
    for (let c = queue.shift(); c && !signal?.aborted; c = queue.shift()) {
      try {
        const line = await backtest(c.trigger, c.cooldown_s ?? 0, signal);
        if (!signal?.aborted) onresult(c.id, line);
      } catch {
        if (!signal?.aborted) onresult(c.id, null);
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
}
