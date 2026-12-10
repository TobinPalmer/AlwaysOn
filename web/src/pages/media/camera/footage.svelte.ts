// Recorded footage on the PC: coverage for the 24 h scrubber and single frames for scrubbing and
// clip playback. Frames are fetched through the API (auth + mock both work) and cached as object URLs.
//   const f = new Footage();  f.load(device);  f.segments  f.has(ts)  await f.frame(device, ts)  f.dispose()
// Backend gap: GET /camera/recordings?device=&from=&to= and GET /camera/recordings/frame?device=&ts=&w=.

import { api } from '$lib/core/api';
import type { RecordingSpan, Recordings } from './types';

const CAP = 260;

export class Footage {
  segments = $state<RecordingSpan[] | null>(null);
  /** recording isn't available on this PC (endpoint missing / turned off) */
  unavailable = $state(false);
  retention = $state(24);

  #urls = new Map<string, string>();
  #pending = new Map<string, Promise<string | null>>();
  #ctl: AbortController | null = null;

  async load(device: number) {
    this.#ctl?.abort();
    const ctl = (this.#ctl = new AbortController());
    const to = Date.now();
    try {
      const r = await api.get<Recordings>('/camera/recordings', { query: { device, from: to - 24 * 3_600_000, to }, signal: ctl.signal, retries: 1 });
      if (ctl.signal.aborted) return;
      this.segments = r.segments;
      this.retention = r.retention_h;
      this.unavailable = false;
    } catch {
      if (ctl.signal.aborted) return;
      this.segments = [];
      this.unavailable = true;
    }
  }

  has(ts: number) {
    return !!this.segments?.some((s) => ts >= s.start_ms && ts <= s.end_ms);
  }

  /** cached object URL for the frame nearest `ts` (rounded to `step` ms), or null if nothing was recorded */
  frame(device: number, ts: number, w = 640, step = 1000): Promise<string | null> {
    const t = Math.round(ts / step) * step;
    const key = `${device}:${t}:${w}`;
    const have = this.#urls.get(key);
    if (have) return Promise.resolve(have);
    const p0 = this.#pending.get(key);
    if (p0) return p0;
    const p = api
      .get<Response>('/camera/recordings/frame', { query: { device, ts: t, w }, raw: true, retries: 0 })
      .then((r) => r.blob())
      .then((b) => {
        const u = URL.createObjectURL(b);
        this.#urls.set(key, u);
        if (this.#urls.size > CAP) {
          const [k, old] = this.#urls.entries().next().value as [string, string];
          this.#urls.delete(k);
          setTimeout(() => URL.revokeObjectURL(old), 2000);
        }
        return u;
      })
      .catch(() => null)
      .finally(() => this.#pending.delete(key));
    this.#pending.set(key, p);
    return p;
  }

  dispose() {
    this.#ctl?.abort();
    for (const u of this.#urls.values()) URL.revokeObjectURL(u);
    this.#urls.clear();
  }
}
