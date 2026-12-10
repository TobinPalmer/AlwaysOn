// Remembers the schedules this phone created ({at_ms → scheduled_ms, delay_s}) so the progress bar
// works even when the agent's `power.scheduled` omits delay_s/scheduled_ms (older agents / mocks).
const KEY = 'ao.control.sched';

interface Rec {
  at_ms: number;
  scheduled_ms: number;
  delay_s: number;
}

function load(): Rec[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '[]') as Rec[];
  } catch {
    return [];
  }
}

export function remember(delay_s: number, scheduled_ms = Date.now()) {
  const recs = load().filter((r) => r.at_ms > Date.now());
  recs.push({ at_ms: scheduled_ms + delay_s * 1000, scheduled_ms, delay_s });
  try {
    localStorage.setItem(KEY, JSON.stringify(recs.slice(-5)));
  } catch {
    /* private mode */
  }
}

/** The record whose deadline matches `at_ms` (±5 s of clock/latency slack). */
export function recalled(at_ms: number): Rec | null {
  return load().find((r) => Math.abs(r.at_ms - at_ms) < 5000) ?? null;
}
