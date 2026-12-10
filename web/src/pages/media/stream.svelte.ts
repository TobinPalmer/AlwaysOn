// Streaming WebSocket client for /stream/{screen,camera,mic,talk,input}.
//
//   const s = new StreamClient({ path: '/stream/camera', kind: 'image', onjson: (m) => ... });
//   s.open({ device: 0 });  s.frame (object URL of the latest JPEG)  s.status  s.close()
//
// Handles: token auth, keepalive pings (server closes after 25 s of silence), Blob/ArrayBuffer
// binary frames, object-URL lifetime, a small reconnect budget and a measured fps.

import { transport, type SocketLike } from '$lib/core/transport';
import { wsUrl as apiWsUrl } from '$lib/core/api';

export type StreamStatus = 'idle' | 'connecting' | 'live' | 'error';
type Query = Record<string, string | number | boolean | undefined | null>;

/** ws(s):// URL on the active computer (absolute for a remote computer), token in the query. */
export function wsUrl(path: string, query?: Query): string {
  return apiWsUrl(path, query);
}

export interface StreamOptions<M> {
  path: string;
  /** image: binary frames are JPEGs exposed as `frame`; raw: handed to `onbinary` */
  kind: 'image' | 'raw' | 'none';
  onjson?: (m: M) => void;
  onbinary?: (data: ArrayBuffer) => void;
  onopen?: () => void;
  /** reconnect attempts after an unexpected close (default 4) */
  retries?: number;
}

export class StreamClient<M extends { type?: string } = { type?: string }> {
  status = $state<StreamStatus>('idle');
  error = $state<string | null>(null);
  /** object URL of the latest frame (kind: 'image') */
  frame = $state<string | null>(null);
  fps = $state(0);
  /** bytes per second received (rough) */
  bps = $state(0);
  /** the latest frame as a Blob (snapshots, AI vision) */
  lastBlob: Blob | null = null;

  #o: StreamOptions<M>;
  #ws: SocketLike | null = null;
  #query: Query = {};
  #want = false;
  #attempt = 0;
  #ping: ReturnType<typeof setInterval> | undefined;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #meter: ReturnType<typeof setInterval> | undefined;
  #frames = 0;
  #bytes = 0;
  #urls: string[] = [];
  #gen = 0;

  constructor(o: StreamOptions<M>) {
    this.#o = o;
  }

  /** open() was called and close() wasn't */
  get wanted(): boolean {
    return this.#want;
  }

  open(query: Query = {}) {
    this.#query = query;
    this.#want = true;
    this.#attempt = 0;
    this.#connect();
  }

  /** Reopen with new query parameters (e.g. another device). */
  reopen(query: Query) {
    this.#teardown();
    this.open(query);
  }

  /** Update the query used for future reconnects (live config is sent as a message). */
  setQuery(query: Query) {
    this.#query = query;
  }

  close() {
    this.#want = false;
    this.#teardown();
    this.status = 'idle';
    this.error = null;
    this.fps = 0;
    this.bps = 0;
  }

  /** Release the last frame too (page unmount). */
  dispose() {
    this.close();
    for (const u of this.#urls) URL.revokeObjectURL(u);
    this.#urls = [];
    this.frame = null;
    this.lastBlob = null;
  }

  send(data: unknown) {
    const ws = this.#ws;
    if (!ws || ws.readyState !== 1) return false;
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) (ws as unknown as WebSocket).send(data as ArrayBuffer);
    else ws.send(typeof data === 'string' ? data : JSON.stringify(data));
    return true;
  }

  get ready() {
    return this.#ws?.readyState === 1;
  }

  #connect() {
    const gen = ++this.#gen;
    this.status = 'connecting';
    let ws: SocketLike;
    try {
      ws = transport().socket(wsUrl(this.#o.path, this.#query));
    } catch (e) {
      this.status = 'error';
      this.error = (e as Error).message;
      return;
    }
    this.#ws = ws;
    if ('binaryType' in ws) (ws as unknown as WebSocket).binaryType = 'arraybuffer';
    ws.onopen = () => {
      if (gen !== this.#gen) return;
      this.#attempt = 0;
      this.status = 'live';
      this.error = null;
      this.#ping = setInterval(() => this.send({ type: 'ping' }), 8000);
      this.#meter = setInterval(() => {
        this.fps = this.#frames;
        this.bps = this.#bytes;
        this.#frames = 0;
        this.#bytes = 0;
      }, 1000);
      this.#o.onopen?.();
    };
    ws.onmessage = (ev) => {
      if (gen !== this.#gen) return;
      const d = ev.data as unknown;
      if (typeof d === 'string') {
        let m: M;
        try {
          m = JSON.parse(d);
        } catch {
          return;
        }
        if (m.type === 'pong') return;
        if (m.type === 'error') this.error = (m as unknown as { error: string }).error;
        this.#o.onjson?.(m);
        return;
      }
      this.#frames++;
      if (d instanceof Blob) {
        this.#bytes += d.size;
        if (this.#o.kind === 'image') this.#setFrame(d.type ? d : new Blob([d], { type: 'image/jpeg' }));
        else if (this.#o.kind === 'raw') void d.arrayBuffer().then((b) => gen === this.#gen && this.#o.onbinary?.(b));
      } else if (d instanceof ArrayBuffer) {
        this.#bytes += d.byteLength;
        if (this.#o.kind === 'image') this.#setFrame(new Blob([d], { type: 'image/jpeg' }));
        else if (this.#o.kind === 'raw') this.#o.onbinary?.(d);
      }
    };
    ws.onerror = () => {
      /* onclose follows */
    };
    ws.onclose = (ev) => {
      if (gen !== this.#gen) return;
      this.#stopTimers();
      this.#ws = null;
      if (!this.#want) return;
      const max = this.#o.retries ?? 4;
      if (this.#attempt < max && ev.code !== 4401 && ev.code !== 1008) {
        this.#attempt++;
        this.status = 'connecting';
        this.#retry = setTimeout(() => this.#want && this.#connect(), Math.min(8000, 600 * 2 ** this.#attempt));
      } else {
        this.status = 'error';
        this.error ??= ev.reason || "Couldn't connect to the stream";
      }
    };
  }

  #setFrame(b: Blob) {
    this.lastBlob = b;
    const u = URL.createObjectURL(b);
    this.#urls.push(u);
    // keep the previous frame alive until the new one has painted
    while (this.#urls.length > 3) URL.revokeObjectURL(this.#urls.shift()!);
    this.frame = u;
  }

  #stopTimers() {
    clearInterval(this.#ping);
    clearInterval(this.#meter);
    clearTimeout(this.#retry);
  }

  #teardown() {
    this.#gen++;
    this.#stopTimers();
    const ws = this.#ws;
    this.#ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close(1000);
      } catch {
        /* closed */
      }
    }
  }
}

/** Blob → base64 (no data: prefix) for POST /ai/vision. */
export function blobToBase64(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] ?? '');
    r.onerror = () => rej(r.error);
    r.readAsDataURL(b);
  });
}

/** Share an image (iOS share sheet → Save Image) or fall back to a download. */
export async function shareImage(b: Blob, name: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([b], name, { type: b.type || 'image/jpeg' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: name });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled';
    }
  }
  download(b, name);
  return 'downloaded';
}

function download(b: Blob, name: string) {
  const u = URL.createObjectURL(b);
  const a = document.createElement('a');
  a.href = u;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 4000);
}

/** iPhone / iPad (incl. iPadOS reporting as a Mac) */
export const isIos = () => typeof navigator !== 'undefined' && (/iP(hone|ad|od)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

/**
 * "Save to Photos": iOS only lets a web app reach Photos through the share sheet (its first row is
 * Save Image / Save Video), so open that there; everywhere else save straight to Downloads.
 */
export async function saveImage(b: Blob, name: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  if (isIos()) return shareImage(b, name);
  download(b, name);
  return 'downloaded';
}

export const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
};
