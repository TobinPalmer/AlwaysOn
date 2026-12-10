// Camera snapshots + recorded clips kept on this phone (IndexedDB), so they survive leaving the page or
// closing the app.
//   const all = await snaps.list();   await snaps.put({ id, at, device, blob });   await snaps.remove(id)
//   clips: { kind: 'clip', blob: <video>, poster: <jpeg>, duration }
// Falls back to an in-memory list when IndexedDB is unavailable (private mode, old WebKit).

export interface Snap {
  id: string;
  at: number;
  /** camera name at the time */
  device: string;
  blob: Blob;
  /** night enhancement was baked in */
  night?: boolean;
  /** photo (default) or a short clip recorded on this phone (`blob` is then video/mp4 or webm) */
  kind?: 'photo' | 'clip';
  /** clip length, seconds */
  duration?: number;
  /** clip poster frame (JPEG) */
  poster?: Blob;
  /** AI description ("Describe with AI"), kept with the snapshot */
  caption?: string;
}

const DB = 'ao-camera';
const STORE = 'snaps';
export const MAX_SNAPS = 60;

let dbp: Promise<IDBDatabase | null> | null = null;
const memory: Snap[] = [];

function open(): Promise<IDBDatabase | null> {
  if (dbp) return dbp;
  dbp = new Promise((res) => {
    if (typeof indexedDB === 'undefined') return res(null);
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        const s = r.result.createObjectStore(STORE, { keyPath: 'id' });
        s.createIndex('at', 'at');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
      r.onblocked = () => res(null);
    } catch {
      res(null);
    }
  });
  return dbp;
}

function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => res(req ? req.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}

export const snaps = {
  async list(): Promise<Snap[]> {
    const db = await open();
    if (!db) return [...memory];
    const all = ((await tx(db, 'readonly', (s) => s.getAll())) ?? []) as Snap[];
    return all.sort((a, b) => b.at - a.at);
  },
  async put(s: Snap): Promise<void> {
    const db = await open();
    if (!db) {
      memory.unshift(s);
      memory.splice(MAX_SNAPS);
      return;
    }
    await tx(db, 'readwrite', (st) => st.put(s));
    // keep the newest MAX_SNAPS
    const all = await snaps.list();
    for (const old of all.slice(MAX_SNAPS)) await snaps.remove(old.id);
  },
  async remove(id: string): Promise<void> {
    const db = await open();
    if (!db) {
      const i = memory.findIndex((m) => m.id === id);
      if (i >= 0) memory.splice(i, 1);
      return;
    }
    await tx(db, 'readwrite', (st) => st.delete(id));
  },
};

/** Bake a CSS filter (night enhancement) into a JPEG; returns the original when canvas filters aren't supported. */
export async function bakeFilter(b: Blob, filter: string): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(b);
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const g = c.getContext('2d');
    if (!g || !('filter' in g)) return b;
    g.filter = filter;
    g.drawImage(bmp, 0, 0);
    bmp.close();
    return await new Promise<Blob>((res) => c.toBlob((x) => res(x ?? b), 'image/jpeg', 0.9));
  } catch {
    return b;
  }
}

/** Average luminance 0..1 of a frame (tiny downscale), for low-light hints and frame-aware AI suggestions. */
export async function luma(b: Blob): Promise<number | null> {
  try {
    const bmp = await createImageBitmap(b, { resizeWidth: 32, resizeHeight: 18 });
    const c = document.createElement('canvas');
    c.width = 32;
    c.height = 18;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(bmp, 0, 0);
    bmp.close();
    const d = g.getImageData(0, 0, 32, 18).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    return sum / (d.length / 4) / 255;
  } catch {
    return null;
  }
}
