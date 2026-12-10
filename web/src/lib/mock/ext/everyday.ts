// Mock data for the "everyday" pages: Files, Updates (packages), VPN, Send to PC, Weather, Calendar.
// Each page's mock lives in `pages/everyday/mock/<page>.ts` (one owner per file); this merges them.

import type { MockExt, MockRoute } from '$lib/mock/ext';
import { ext as files } from '$pages/everyday/mock/files';
import { ext as packages } from '$pages/everyday/mock/packages';
import { ext as vpn } from '$pages/everyday/mock/vpn';
import { ext as notify } from '$pages/everyday/mock/notify';
import { ext as weather } from '$pages/everyday/mock/weather';
import { ext as calendar } from '$pages/everyday/mock/calendar';

const all: MockExt[] = [files, packages, vpn, notify, weather, calendar];

// Two modules may serve the same route (e.g. Calendar's meeting docs as a /files/search fallback).
// The first one answers; when it comes back with an empty `results` list, the next one gets a turn.
function compose(list: MockRoute[]): MockRoute[] {
  const out: MockRoute[] = [];
  const seen = new Map<string, MockRoute[]>();
  for (const r of list) {
    const key = `${r[0]} ${r[1].source}`;
    const same = seen.get(key);
    if (same) {
      same.push(r);
      continue;
    }
    const group = [r];
    seen.set(key, group);
    out.push([
      r[0],
      r[1],
      async (...args) => {
        let res: unknown;
        for (const [, , h] of group) {
          res = await h(...args);
          const results = (res as { results?: unknown[] } | null)?.results;
          if (!Array.isArray(results) || results.length) return res;
        }
        return res;
      },
    ]);
  }
  return out;
}

export const routes = compose(all.flatMap((m) => m.routes ?? []));
export const raw = all.flatMap((m) => m.raw ?? []);
export const topics = Object.assign({}, ...all.map((m) => m.topics ?? {}));
export const cadence = Object.assign({}, ...all.map((m) => m.cadence ?? {}));
export const actions = all.flatMap((m) => m.actions ?? []);
export const sockets = all.flatMap((m) => m.sockets ?? []);
export const caps = Object.assign({}, ...all.map((m) => m.caps ?? {}));
export const ask = Object.assign({}, ...all.map((m) => m.ask ?? {}));
