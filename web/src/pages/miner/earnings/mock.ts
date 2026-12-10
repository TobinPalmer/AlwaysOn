// Mock handlers for the Earnings page's proposed endpoints (backend gaps — see report):
//   GET /miner/prices?range=24h|7d|all       price history + change per coin (`all` = daily closes, 1 year)
//   GET /miner/import-legacy/preview          dry run of POST /miner/import-legacy
// Wired into lib/mock/ext/miner.ts routes. Deterministic so screenshots are stable.
// Scenario: `mock_prices=down` in the hash query → the price feed is unavailable (503 here, and
// `/miner/earnings` reports no prices + a market_error).

import { fail } from '$lib/mock/ext';
import type { MinerPrices } from './data';

const BASE: Record<string, { now: number; change: number; vol: number; yearAgo: number }> = {
  prl: { now: 0.3125, change: 3.8, vol: 0.012, yearAgo: 0.21 },
  xmr: { now: 168.4, change: -1.2, vol: 0.004, yearAgo: 142 },
  erg: { now: 0.84, change: 0.6, vol: 0.008, yearAgo: 1.32 },
};

const wave = (i: number, seed: number) => Math.sin(i * 0.37 + seed) * 0.6 + Math.sin(i * 0.11 + seed * 2.3) * 0.4;

/** `mock_prices=down` screenshot scenario. */
export const pricesDown = () => new URLSearchParams(location.hash.split('?')[1] ?? '').get('mock_prices') === 'down';

export function prices(range: string): MinerPrices {
  if (pricesDown()) fail(503, 'Price feed unavailable (CoinGecko rate limit)', 'unavailable');
  const now = Date.now();
  const all = range === 'all';
  const spanH = all ? 365 * 24 : range === '7d' ? 168 : 24;
  const n = all ? 366 : range === '7d' ? 84 : 48;
  const coins: MinerPrices['coins'] = {};
  Object.entries(BASE).forEach(([id, b], k) => {
    const start = all ? b.yearAgo : b.now / (1 + b.change / 100);
    const points: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1);
      const trend = start + (b.now - start) * f;
      const jitter = i === n - 1 || i === 0 ? 0 : wave(i, k + 1) * b.vol * (all ? 6 : 1) * b.now;
      points.push([now - (1 - f) * spanH * 3600e3, +(trend + jitter).toFixed(b.now < 1 ? 5 : 2)]);
    }
    coins[id] = { price_usd: b.now, change_pct: all ? +(((b.now - start) / start) * 100).toFixed(1) : b.change, points };
  });
  return { range, updated_ms: now - 212e3, coins };
}

/** What `POST /miner/import-legacy {force:true}` would add, without writing anything. */
export function legacyPreview(imported: boolean) {
  return {
    found: true,
    dir: 'C:\\Users\\tobin\\pearl',
    already_imported: imported,
    coins: ['prl'],
    fields: 7,
    mining_seconds: 1204380,
    history_points: 6120,
    /** history points not already in the agent's database (re-import skips duplicates) */
    new_history_points: imported ? 0 : 6120,
    first_ms: Date.now() - 96 * 86400e3,
    last_ms: Date.now() - 41 * 86400e3,
  };
}
