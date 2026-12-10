// Monthly net-earnings goal: the Earnings page's one per-page preference (this phone only).

const KEY = 'ao.miner.earningsGoal';

function read(): number | null {
  try {
    const v = (JSON.parse(localStorage.getItem(KEY) ?? 'null') as { usd?: number } | null)?.usd;
    return typeof v === 'number' && v > 0 ? v : null;
  } catch {
    return null;
  }
}

class EarningsGoal {
  /** monthly net (after electricity) target in USD, or null when not set */
  usd = $state<number | null>(read());
  set(v: number | null) {
    this.usd = v;
    try {
      if (v == null) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, JSON.stringify({ usd: v }));
    } catch {
      /* private mode: keeps working for this session */
    }
  }
}

export const earningsGoal = new EarningsGoal();
