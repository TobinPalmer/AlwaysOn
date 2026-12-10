// Shared helpers for the everyday mock modules (see lib/mock/ext/everyday.ts, which merges them).
export const now = () => Date.now();
export const MIN = 60e3;
export const HOUR = 3600e3;
export const DAY = 86400e3;

export function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
export const rnd = (seed: string, lo: number, hi: number) => lo + (hash(seed) % 10000) / 10000 * (hi - lo);
export const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const iso = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
