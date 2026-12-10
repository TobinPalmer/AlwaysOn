// Camera motion-event feed for the page: GET /camera/events, live `camera.events` pushes, and a small
// thumbnail cache (object URLs fetched through the API so auth + the mock both work).
//   const ev = new CameraEvents();  ev.load(device);  ev.list  ev.thumb(id)  ev.dispose()

import { api } from '$lib/core/api';
import { on } from '$lib/core/live.svelte';
import type { CameraEvent } from './types';

export class CameraEvents {
  list = $state<CameraEvent[]>([]);
  loading = $state(true);
  error = $state<string | null>(null);
  /** id of an event that arrived live (for a highlight) */
  fresh = $state<string | null>(null);
  thumbs = $state<Record<string, string>>({});

  #device = -1;
  #ctl: AbortController | null = null;
  #pending = new Set<string>();
  #urls: string[] = [];
  #off: () => void;

  constructor() {
    this.#off = on<{ event: CameraEvent }>('camera.events', (d) => {
      const e = d?.event;
      if (!e || e.device !== this.#device || this.list.some((x) => x.id === e.id)) return;
      this.list = [e, ...this.list];
      this.fresh = e.id;
      setTimeout(() => this.fresh === e.id && (this.fresh = null), 4000);
    });
  }

  async load(device: number, quiet = false) {
    this.#ctl?.abort();
    const ctl = (this.#ctl = new AbortController());
    if (device !== this.#device) this.list = [];
    this.#device = device;
    if (!quiet) this.loading = true;
    this.error = null;
    try {
      const r = await api.get<{ events: CameraEvent[] }>('/camera/events', { query: { device, limit: 50 }, signal: ctl.signal });
      if (ctl.signal.aborted) return;
      this.list = r.events;
    } catch (e) {
      if (ctl.signal.aborted) return;
      this.error = (e as Error).message || "Couldn't load activity";
    } finally {
      if (!ctl.signal.aborted) this.loading = false;
    }
  }

  /** object URL for an event's keyframe (fetched once; `w` = requested width) */
  thumb(e: CameraEvent, w = 320): string | null {
    const key = `${e.id}@${w}`;
    const have = this.thumbs[key];
    if (have) return have;
    if (!this.#pending.has(key)) {
      this.#pending.add(key);
      void api
        .get<Response>(e.thumb_url, { query: { w }, raw: true, retries: 1 })
        .then((r) => r.blob())
        .then((b) => {
          const u = URL.createObjectURL(b);
          this.#urls.push(u);
          this.thumbs = { ...this.thumbs, [key]: u };
        })
        .catch(() => {
          /* the row keeps its placeholder */
        })
        .finally(() => this.#pending.delete(key));
    }
    return null;
  }

  /** the keyframe as a Blob (AI vision / save) */
  async blob(e: CameraEvent, w = 960): Promise<Blob | null> {
    try {
      const r = await api.get<Response>(e.thumb_url, { query: { w }, raw: true, retries: 1 });
      return await r.blob();
    } catch {
      return null;
    }
  }

  dispose() {
    this.#off();
    this.#ctl?.abort();
    for (const u of this.#urls) URL.revokeObjectURL(u);
    this.#urls = [];
  }
}
