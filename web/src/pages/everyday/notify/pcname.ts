// Last known name of each paired computer, so "To Zephyrus" paints on the first frame instead of
// flipping from "To your PC" once /info answers. Keyed by the computers store's id.
const KEY = 'ao.everyday.notify.pcname';

function read(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export function cachedPcName(id: string | null | undefined): string | null {
  const m = read();
  return (id && m[id]) || m._last || null;
}

export function rememberPcName(id: string | null | undefined, name: string) {
  const n = name.trim();
  if (!n) return;
  const m = read();
  if (m._last === n && (!id || m[id] === n)) return;
  m._last = n;
  if (id) m[id] = n;
  try {
    localStorage.setItem(KEY, JSON.stringify(m));
  } catch {
    /* private mode */
  }
}
