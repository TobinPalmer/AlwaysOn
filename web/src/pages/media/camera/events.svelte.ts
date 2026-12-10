// Camera motion-event feed for the page: GET /camera/events, live `camera.events` pushes, and a small
// thumbnail cache (object URLs fetched through the API so auth + the mock both work).
//   const ev = new CameraEvents();  ev.load(device);  ev.list  ev.thumb(id)  ev.dispose()

import { api } from '$lib/core/api';
import { on } from '$lib/core/live.svelte.js';
import { toast } from '$lib/core/toast.svelte.js';
import { timeOfDay } from '$lib/core/format';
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

  /** Optimistic delete with a 5 s Undo; the DELETE only goes out once the undo window closes. */
  remove(e: CameraEvent) {
    const at = this.list.findIndex((x) => x.id === e.id);
    if (at < 0) return;
    this.list = this.list.filter((x) => x.id !== e.id);
    const restore = () => {
      if (this.list.some((x) => x.id === e.id)) return;
      const l = [...this.list];
      l.splice(Math.min(at, l.length), 0, e);
      this.list = l;
    };
    let undone = false;
    toast.undo(`Deleted ${(e.label ?? e.kind).toLowerCase()} clip from ${timeOfDay(e.ts)}`, () => {
      undone = true;
      restore();
    });
    setTimeout(() => {
      if (undone) return;
      void api.del(`/camera/events/${e.id}`).catch((err) => {
        restore();
        toast.error(err);
      });
    }, 5200);
  }

  dispose() {
    this.#off();
    this.#ctl?.abort();
    for (const u of this.#urls) URL.revokeObjectURL(u);
    this.#urls = [];
  }
}
