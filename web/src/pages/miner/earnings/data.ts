// Earnings-page data helpers: per-day earnings from /miner/history, the all-time cumulative curve
// from pool payouts, block-explorer links, price-history types and CSV export (taxes).

import type { MinerEarningsCoin, MinerHistory, MinerPayment } from '$lib/types/miner';

// ------------------------------------------------------------------------------------ explorers

/**
 * Block-explorer transaction URL per coin. The agent doesn't expose explorer URLs yet (backend gap:
 * `explorer_tx` template on each `/miner/earnings` coin); a template from the API wins when present.
 */
const EXPLORER: Record<string, { name: string; tx: string }> = {
  prl: { name: 'PRLScan', tx: 'https://prlscan.com/tx/{tx}' },
  erg: { name: 'Ergo Explorer', tx: 'https://explorer.ergoplatform.com/en/transactions/{tx}' },
  xmr: { name: 'XMRChain', tx: 'https://xmrchain.net/tx/{tx}' },
};

/** Optional fields a newer agent may add to `/miner/earnings` coins (see report). */
export type EarningsCoinExt = MinerEarningsCoin & {
  explorer_tx?: string | null;
  /** coins not yet confirmed by the pool (counted in `balance` by some pools) */
  immature?: number | null;
};

/**
 * Payout with the value recorded when the agent first saw it (backend gap: `usd` / `price_usd` on each
 * `/miner/earnings` payment). Absent on older agents — the UI then labels today's value as "now".
 */
export type PaymentExt = MinerPayment & { usd?: number | null; price_usd?: number | null };

/** USD value of a payout at receipt, or null when the agent didn't record one. */
export function receiptUsd(p: PaymentExt): number | null {
  if (p.usd != null && Number.isFinite(p.usd)) return p.usd;
  if (p.price_usd != null && p.price_usd > 0) return p.amount * p.price_usd;
  return null;
}

export function explorerOf(c: EarningsCoinExt): { name: string; url: (tx: string) => string } | null {
  const tpl = c.explorer_tx ?? EXPLORER[c.id]?.tx;
  if (!tpl) return null;
  const name = EXPLORER[c.id]?.name ?? 'Explorer';
  return { name, url: (tx) => tpl.replace('{tx}', encodeURIComponent(tx)) };
}

// ------------------------------------------------------------------------------------ prices

/** `GET /miner/prices?range=24h|7d|all` (backend gap; mocked). `all` = daily closes since the first payout. */
export interface PriceSeries {
  price_usd: number | null;
  change_pct: number | null;
  points: [ts: number, usd: number][];
}
export interface MinerPrices {
  range: string;
  updated_ms: number;
  coins: Record<string, PriceSeries>;
}

/** `GET /miner/import-legacy/preview` (backend gap; mocked): dry run of the legacy import. */
export interface LegacyPreview {
  found: boolean;
  dir: string | null;
  already_imported: boolean;
  coins: string[];
  fields: number;
  mining_seconds: number | null;
  history_points: number;
  new_history_points: number | null;
  first_ms?: number | null;
  last_ms?: number | null;
}

// ------------------------------------------------------------------------------------ time of use

/** Time-of-use window (same shape as configStore's `TouRate`). */
export interface Tou {
  from: string;
  to: string;
  price: number;
}
const hm = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
export const touContains = (r: Tou, m: number) => {
  const a = hm(r.from);
  const b = hm(r.to);
  return a === b ? false : a < b ? m >= a && m < b : m >= a || m < b;
};
/** Price at minute-of-day `m`: first matching window wins, else the standard rate. */
export const touRateAt = (rates: Tou[], standard: number, m: number) => rates.find((r) => touContains(r, m))?.price ?? standard;
/** 24-hour average price (the miner runs around the clock, so each minute weighs the same). */
export function touAverage(rates: Tou[], standard: number): number {
  if (!rates.length) return standard;
  let s = 0;
  for (let m = 0; m < 1440; m += 5) s += touRateAt(rates, standard, m);
  return s / 288;
}

// ------------------------------------------------------------------------------------ daily

export interface DayBar {
  /** local midnight (ms) */
  day: number;
  gross: number;
  power: number;
  net: number;
  /** minutes with a non-zero hashrate */
  minutes: number;
  /** today, still accumulating */
  partial: boolean;
  /** no samples at all (agent off / before install) */
  empty: boolean;
  /** 'pool' when gross came from pool-credited coins (`earned`), else the hashrate estimate */
  source: 'pool' | 'estimate';
}

const midnight = (ts: number) => {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const nextDay = (day: number) => {
  const d = new Date(day);
  d.setDate(d.getDate() + 1);
  return d.getTime();
};

/**
 * Bucket history points into local days. Gross = Σ est_daily_usd × (step / 1 day); power =
 * Σ (est − net) × step (the agent's own electricity model), falling back to power_w × price.
 * When the history carries `earned` (pool balance+paid per coin), the day's gross is the pool-credited
 * delta at today's price instead of the estimate.
 */
export function dailyBars(h: MinerHistory, days: number, prices: Record<string, number | null | undefined>, kwh: number, todayUsd?: number | null): DayBar[] {
  const today = midnight(Date.now());
  const first = (() => {
    const d = new Date(today);
    d.setDate(d.getDate() - (days - 1));
    return d.getTime();
  })();
  const map = new Map<number, DayBar>();
  for (let d = first; d <= today; d = nextDay(d)) map.set(d, { day: d, gross: 0, power: 0, net: 0, minutes: 0, partial: d === today, empty: true, source: 'estimate' });
  const frac = h.step_s / 86400;
  // last `earned` per coin per day, for pool-credited gross
  const lastEarned = new Map<number, Record<string, number>>();
  for (const p of h.points) {
    const day = midnight(p.ts);
    const b = map.get(day);
    if (!b) continue;
    b.empty = false;
    const est = p.est_daily_usd ?? 0;
    const hs = Object.values(p.hashrate ?? {}).reduce((s, v) => s + (v ?? 0), 0);
    if (hs > 0) b.minutes += h.step_s / 60;
    b.gross += est * frac;
    if (p.net_daily_usd != null && p.est_daily_usd != null) b.power += Math.max(0, est - p.net_daily_usd) * frac;
    else if (p.power_w != null && hs > 0) b.power += ((p.power_w * 24 * kwh) / 1000) * frac;
    if (p.earned) lastEarned.set(day, { ...(lastEarned.get(day) ?? {}), ...p.earned });
  }
  // pool-credited gross: delta of earned between consecutive day ends
  if (lastEarned.size >= 2) {
    let prev: Record<string, number> | null = null;
    for (const b of map.values()) {
      const cur = lastEarned.get(b.day);
      if (cur && prev) {
        let usd = 0;
        for (const [coin, v] of Object.entries(cur)) {
          const d = v - (prev[coin] ?? v);
          if (d > 0) usd += d * (prices[coin] ?? 0);
        }
        b.gross = usd;
        b.source = 'pool';
      }
      if (cur) prev = { ...(prev ?? {}), ...cur };
    }
  }
  // today's bar is seeded from the agent's own "earned today" (the hero's Today figure), so the two
  // never disagree: net = today_usd − the power used so far
  const t = map.get(today);
  if (t && todayUsd != null && todayUsd > 0) {
    t.gross = todayUsd;
    t.source = 'pool';
    t.empty = false;
  }
  const out = [...map.values()];
  for (const b of out) b.net = b.gross - b.power;
  return out;
}

/**
 * Money axis labels shared by every earnings chart: "$0" (never "$0.0"), whole dollars once the axis
 * reaches $100 or the step is ≥ $1, else one decimal.
 */
export function moneyAxis(v: number, max = v): string {
  const a = Math.abs(v);
  const sign = v < 0 ? '−' : '';
  if (a < 1e-9) return '$0';
  if (max >= 10 || a >= 10) return `${sign}$${Math.round(a)}`;
  return `${sign}$${a.toFixed(1).replace(/\.0$/, '')}`;
}

// ------------------------------------------------------------------------------------ all time

export interface Cumulative {
  values: number[];
  times: number[];
  /** first payout across coins (ms) */
  since: number | null;
}

/**
 * All-time cumulative earnings (USD at today's prices). Between payouts the pool balance grows
 * roughly linearly to the threshold, so each coin's curve interpolates linearly between its payout
 * totals and ends at paid + balance now. Summed across coins on an even time grid.
 */
export function cumulative(coins: MinerEarningsCoin[], n = 72): Cumulative {
  const now = Date.now();
  const curves: { t: number[]; v: number[] }[] = [];
  let since: number | null = null;
  for (const c of coins) {
    const a = c.account;
    const price = c.price_usd ?? 0;
    if (!a || !price || (!a.payments.length && !a.balance)) continue;
    const pays: MinerPayment[] = [...a.payments].sort((x, y) => x.ts - y.ts);
    const t: number[] = [];
    const v: number[] = [];
    let total = 0;
    if (pays.length) {
      const gaps = pays.slice(1).map((p, i) => p.ts - pays[i].ts);
      const lead = gaps.length ? gaps.reduce((s, g) => s + g, 0) / gaps.length : 7 * 86400;
      t.push((pays[0].ts - lead) * 1000);
      v.push(0);
      for (const p of pays) {
        total += p.amount;
        t.push(p.ts * 1000);
        v.push(total * price);
      }
      since = Math.min(since ?? Infinity, t[0]);
    }
    t.push(now);
    v.push((total + a.balance) * price);
    curves.push({ t, v });
  }
  if (!curves.length || since == null) return { values: [], times: [], since: null };
  const t0 = since;
  const times = Array.from({ length: n }, (_, i) => t0 + ((now - t0) * i) / (n - 1));
  const at = (cv: { t: number[]; v: number[] }, x: number) => {
    if (x <= cv.t[0]) return 0;
    for (let i = 1; i < cv.t.length; i++) {
      if (x <= cv.t[i]) {
        const f = (x - cv.t[i - 1]) / Math.max(1, cv.t[i] - cv.t[i - 1]);
        return cv.v[i - 1] + (cv.v[i] - cv.v[i - 1]) * f;
      }
    }
    return cv.v[cv.v.length - 1];
  };
  return { values: times.map((x) => curves.reduce((s, cv) => s + at(cv, x), 0)), times, since };
}

/**
 * The one lifetime figure the page shows (Lifetime tile and All Time › Total Earned): pool payouts +
 * unpaid balance, valued at today's prices — the end of the cumulative curve. Falls back to the
 * status's own lifetime figure until the pool report has loaded.
 */
export function lifetimeUsd(coins: MinerEarningsCoin[] | null | undefined, fallback: number | null | undefined): number | null {
  const v = coins?.length ? cumulative(coins, 2).values : [];
  return v.length ? v[v.length - 1] : (fallback ?? null);
}

// ------------------------------------------------------------------------------------ CSV

const esc = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: unknown[][]) => rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';

const isoDay = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/**
 * Price closest to `ms` from a `[ts, usd][]` series (sorted ascending), or null when the nearest
 * sample is further than `tolMs` away (no history covering that moment).
 */
export function priceAt(points: [number, number][] | undefined, ms: number, tolMs = 36 * 3600e3): number | null {
  if (!points?.length) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] < ms) lo = mid + 1;
    else hi = mid;
  }
  const cands = [points[lo], points[lo - 1]].filter(Boolean) as [number, number][];
  const best = cands.reduce((a, b) => (Math.abs(b[0] - ms) < Math.abs(a[0] - ms) ? b : a));
  return Math.abs(best[0] - ms) <= tolMs ? best[1] : null;
}

/**
 * Tax export: one row per payout with its USD value *at receipt*: the price the agent recorded with the
 * payout (`price_usd`), else the daily close from `/miner/prices?range=all` nearest the payment time.
 * Without either, the current price is used and the row is flagged as an estimate.
 */
export function payoutsCsv(coins: EarningsCoinExt[], history?: Record<string, PriceSeries> | null): { csv: string; count: number; estimated: number } {
  const rows: unknown[][] = [['Date (UTC)', 'Coin', 'Amount', 'Fee', 'Price USD at receipt', 'Value USD at receipt', 'Price source', 'Transaction ID', 'Explorer']];
  const all: { c: EarningsCoinExt; p: MinerPayment }[] = [];
  for (const c of coins) for (const p of c.account?.payments ?? []) all.push({ c, p });
  all.sort((a, b) => b.p.ts - a.p.ts);
  let estimated = 0;
  for (const { c, p } of all) {
    const ex = explorerOf(c);
    const pe = p as PaymentExt;
    const recorded = pe.price_usd != null && pe.price_usd > 0 ? pe.price_usd : null;
    const then = recorded ?? priceAt(history?.[c.id]?.points, p.ts * 1000);
    const price = then ?? c.price_usd;
    const source = recorded != null ? 'Recorded at receipt' : then != null ? 'Historical (daily close)' : price != null ? 'Estimate (current price)' : 'Unavailable';
    if (then == null) estimated++;
    const value = recorded != null && pe.usd != null ? pe.usd : price != null ? p.amount * price : null;
    rows.push([
      new Date(p.ts * 1000).toISOString().replace('.000Z', 'Z'),
      c.symbol,
      p.amount,
      p.fee,
      price ?? '',
      value != null ? value.toFixed(2) : '',
      source,
      p.tx,
      ex ? ex.url(p.tx) : '',
    ]);
  }
  return { csv: toCsv(rows), count: all.length, estimated };
}

// ------------------------------------------------------------------------------------ last known prices

/** Last price seen per coin (localStorage), shown with its timestamp when the market feed is down. */
export type KnownPrices = Record<string, { usd: number; ms: number }>;
const KNOWN_KEY = 'ao.miner.lastPrices';
export function readKnown(): KnownPrices {
  try {
    return JSON.parse(localStorage.getItem(KNOWN_KEY) ?? '{}') as KnownPrices;
  } catch {
    return {};
  }
}
export function writeKnown(k: KnownPrices) {
  try {
    localStorage.setItem(KNOWN_KEY, JSON.stringify(k));
  } catch {
    /* private mode */
  }
}

export function dailyCsv(bars: DayBar[]): string {
  const rows: unknown[][] = [['Date', 'Gross USD', 'Electricity USD', 'Net USD', 'Mining hours', 'Source', 'Note']];
  for (const b of bars) {
    if (b.empty) continue;
    rows.push([isoDay(b.day), b.gross.toFixed(4), b.power.toFixed(4), b.net.toFixed(4), (b.minutes / 60).toFixed(2), b.source === 'pool' ? 'pool-credited' : 'estimate', b.partial ? 'partial day' : '']);
  }
  return toCsv(rows);
}

/** iOS share sheet with the file (Save to Files / Mail), or a plain download elsewhere. */
export async function shareFile(text: string, name: string, type = 'text/csv'): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const blob = new Blob([text], { type });
  const file = new File([blob], name, { type });
  const n = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (n.share && n.canShare?.({ files: [file] })) {
    try {
      await n.share({ files: [file], title: name });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled';
    }
  }
  const u = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = u;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 4000);
  return 'downloaded';
}

export const fileStamp = () => isoDay(Date.now());

/** "7.06 PRL + 0.0041 XMR" — zero amounts dropped. */
export function sumText(parts: { amount: number | null | undefined; symbol: string }[], fmt: (v: number) => string): string {
  const nz = parts.filter((p) => p.amount != null && Math.abs(p.amount) > 1e-12);
  return nz.length ? nz.map((p) => `${fmt(p.amount!)} ${p.symbol}`).join(' + ') : '–';
}
