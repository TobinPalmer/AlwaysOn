// Screenshots and screen clips taken from the Screen page, kept on this phone (IndexedDB, newest
// first, at most MAX). Module state, so the strip survives leaving and re-opening the page.
//
//   captures.list                → Capture[] (object URLs ready for <img>/<video>)
//   await captures.add(blob, {kind:'shot', width, height})
//   captures.remove(id)

export interface Capture {
  id: string;
  kind: 'shot' | 'clip';
  ts: number;
  blob: Blob;
  url: string;
  name: string;
  width?: number;
  height?: number;
  /** clip length in seconds */
  duration?: number;
  /** clip poster (first frame), JPEG */
  poster?: string;
}
type Stored = Omit<Capture, 'url' | 'poster'> & { posterBlob?: Blob };

const MAX = 16;
const DB = 'ao-screen';
const STORE = 'captures';

let dbp: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  if (dbp) return dbp;
  dbp = new Promise((resolve) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    } catch {
      resolve(null); // private mode / no IDB → memory only
    }
  });
  return dbp;
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const req = fn(d.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

const two = (n: number) => String(n).padStart(2, '0');
export function captureName(kind: Capture['kind'], ts: number, ext: string) {
  const d = new Date(ts);
  return `${kind === 'clip' ? 'Screen clip' : 'Screenshot'} ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} at ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}.${ext}`;
}

class Captures {
  list = $state<Capture[]>([]);
  loaded = $state(false);
  #loading: Promise<void> | null = null;

  load(): Promise<void> {
    this.#loading ??= (async () => {
      const rows = ((await tx<Stored[]>('readonly', (s) => s.getAll() as IDBRequest<Stored[]>)) ?? []).sort((a, b) => b.ts - a.ts);
      const fromDb = rows.map((r) => ({ ...r, url: URL.createObjectURL(r.blob), poster: r.posterBlob ? URL.createObjectURL(r.posterBlob) : undefined }));
      // keep anything added while IDB was opening
      const ids = new Set(this.list.map((c) => c.id));
      this.list = [...this.list, ...fromDb.filter((c) => !ids.has(c.id))].sort((a, b) => b.ts - a.ts).slice(0, MAX);
      this.loaded = true;
    })();
    return this.#loading;
  }

  async add(blob: Blob, meta: { kind: Capture['kind']; width?: number; height?: number; duration?: number; poster?: Blob; ts?: number }): Promise<Capture> {
    const ts = meta.ts ?? Date.now();
    const ext = meta.kind === 'clip' ? (blob.type.includes('mp4') ? 'mp4' : 'webm') : 'jpg';
    const c: Capture = {
      id: `${ts.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      kind: meta.kind,
      ts,
      blob,
      url: URL.createObjectURL(blob),
      name: captureName(meta.kind, ts, ext),
      width: meta.width,
      height: meta.height,
      duration: meta.duration,
      poster: meta.poster ? URL.createObjectURL(meta.poster) : undefined,
    };
    const next = [c, ...this.list].sort((a, b) => b.ts - a.ts);
    for (const old of next.slice(MAX)) this.#forget(old);
    this.list = next.slice(0, MAX);
    const { url: _u, poster: _p, ...rest } = c;
    void tx('readwrite', (s) => s.put({ ...rest, posterBlob: meta.poster } satisfies Stored));
    return c;
  }

  /** Removes it from the strip; the object URLs stay valid for a few seconds so `restore` (undo) works. */
  remove(id: string): Capture | null {
    const c = this.list.find((x) => x.id === id);
    if (!c) return null;
    this.list = this.list.filter((x) => x.id !== id);
    void tx('readwrite', (s) => s.delete(c.id));
    this.#revokeT.set(c.id, setTimeout(() => this.#revoke(c), 8000));
    return c;
  }

  restore(c: Capture) {
    clearTimeout(this.#revokeT.get(c.id));
    this.#revokeT.delete(c.id);
    if (this.list.some((x) => x.id === c.id)) return;
    this.list = [c, ...this.list].sort((a, b) => b.ts - a.ts).slice(0, MAX);
    void (async () => {
      const posterBlob = c.poster ? await fetch(c.poster).then((r) => r.blob()).catch(() => undefined) : undefined;
      const { url: _u, poster: _p, ...rest } = c;
      void tx('readwrite', (s) => s.put({ ...rest, posterBlob } satisfies Stored));
    })();
  }

  #revokeT = new Map<string, ReturnType<typeof setTimeout>>();
  #revoke(c: Capture) {
    this.#revokeT.delete(c.id);
    URL.revokeObjectURL(c.url);
    if (c.poster) URL.revokeObjectURL(c.poster);
  }
  #forget(c: Capture) {
    this.#revoke(c);
    void tx('readwrite', (s) => s.delete(c.id));
  }
}

export const captures = new Captures();
