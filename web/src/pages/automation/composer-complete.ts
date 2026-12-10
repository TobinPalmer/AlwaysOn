// Typing completions for the "Describe it" composer, grounded in this PC.
//
//   loadCompletionData(mode)   one fetch per session (cached ~60 s, shared by every composer): the apps with a window
//                              open (GET /windows), live sensor readings (GET /system: GPU / CPU temp, battery) and the
//                              user's shortcuts (GET /shortcuts). Each source fails soft to [].
//   complete(text, data, mode) 2–4 continuations for what was typed: "…when Valorant opens", "…when GPU is above
//                              85°C", "…then run Movie night". A half-typed word ("when val") completes in place.
//
// Returned items carry the full text to put in the field (`next`), so the composer just assigns it.

import type { ShortcutsTopic } from '$lib/types/extras';
import type { WindowsState } from '$lib/types/desktop';
import { api } from '$lib/core/api';
import { appName, PATH } from './triggers';

export interface CompletionData {
  apps: string[];
  sensors: { label: string; now: number; unit: string; at: number }[];
  shortcuts: string[];
}
export interface Completion {
  /** chip text: the words that will be added */
  label: string;
  /** the whole field after accepting it */
  next: string;
}

const EMPTY: CompletionData = { apps: [], sensors: [], shortcuts: [] };
let cache: { at: number; data: CompletionData } | null = null;
let inflight: Promise<CompletionData> | null = null;

/** system helpers / shells that aren't worth suggesting as "when X opens" */
const NOISE = /^(explorer|applicationframehost|systemsettings|textinputhost|shellexperiencehost|searchhost|startmenuexperiencehost|lockapp|alwayson|code|windowsterminal|cmd|powershell|pwsh|conhost)$/i;

function readPath(root: unknown, path: string): number | null {
  let cur: unknown = root;
  for (const part of path.replace(/^system\./, '').split('.')) {
    if (cur == null || typeof cur !== 'object') return null;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === 'number' && Number.isFinite(cur) ? cur : null;
}

/** a threshold a little above the current reading, rounded to 5 */
const above = (now: number, min: number, max: number) => Math.min(max, Math.max(min, Math.ceil((now + 10) / 5) * 5));

export function loadCompletionData(): Promise<CompletionData> {
  if (cache && Date.now() - cache.at < 60_000) return Promise.resolve(cache.data);
  if (inflight) return inflight;
  const soft = <T>(p: Promise<T>) => p.catch(() => null);
  inflight = Promise.all([
    soft(api.get<WindowsState>('/windows')),
    soft(api.get<Record<string, unknown>>('/system')),
    soft(api.get<ShortcutsTopic>('/shortcuts')),
  ])
    .then(([win, sys, sc]) => {
      const seen = new Set<string>();
      const apps: string[] = [];
      for (const w of win?.windows ?? []) {
        const raw = (w.exe || w.app || '').replace(/\.exe$/i, '').trim();
        if (!raw || NOISE.test(raw)) continue;
        const name = appName(w.app && w.app !== raw ? w.app : raw);
        if (seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        apps.push(name);
      }
      const sensors: CompletionData['sensors'] = [];
      const gpu = readPath(sys, PATH.gpuTemp);
      if (gpu != null) sensors.push({ label: 'GPU', now: gpu, unit: '°C', at: above(gpu, 70, 95) });
      const cpu = readPath(sys, PATH.cpuTemp);
      if (cpu != null) sensors.push({ label: 'CPU', now: cpu, unit: '°C', at: above(cpu, 70, 95) });
      const bat = readPath(sys, PATH.battery);
      if (bat != null) sensors.push({ label: 'battery', now: bat, unit: '%', at: 20 });
      const data = { apps: apps.slice(0, 6), sensors, shortcuts: (sc?.shortcuts ?? []).map((s) => s.name).slice(0, 8) };
      cache = { at: Date.now(), data };
      return data;
    })
    .catch(() => EMPTY)
    .finally(() => (inflight = null));
  return inflight;
}

const TRIGGER = /\b(when|whenever|if|once|after|at|every|on)\b/i;
const ACTION = /\b(then|run|open|launch|start|turn|set|mute|lock|pause|stop|notify|close|switch)\b/i;

function candidates(text: string, d: CompletionData, mode: 'automation' | 'shortcut'): string[] {
  const out: string[] = [];
  const hasTrigger = TRIGGER.test(text);
  const hasAction = ACTION.test(text);
  if (mode === 'automation' && !hasTrigger) {
    for (const a of d.apps.slice(0, 3)) out.push(`when ${a} opens`);
    for (const s of d.sensors) out.push(s.unit === '%' ? `when ${s.label} drops below ${s.at}%` : `when ${s.label} is above ${s.at}${s.unit}`);
    out.push('when I leave the PC');
  }
  if (!hasAction || mode === 'shortcut') {
    const lead = mode === 'automation' && hasTrigger ? 'then ' : '';
    for (const s of d.shortcuts.slice(0, 3)) out.push(`${lead}run ${s}`);
    for (const a of d.apps.slice(0, 2)) out.push(`${lead}open ${a}`);
  }
  if (mode === 'automation' && hasTrigger && hasAction) {
    for (const s of d.shortcuts.slice(0, 2)) out.push(`and run ${s}`);
    out.push('and notify me');
  }
  // the rest of the PC's apps, so a typed name still finds a match
  for (const a of d.apps.slice(3)) out.push(mode === 'automation' && !hasTrigger ? `when ${a} opens` : `open ${a}`);
  return out;
}

/** how much of `cand` the end of `text` already spells out (on a word boundary), case-insensitive */
function overlap(text: string, cand: string): number {
  const t = text.toLowerCase();
  const c = cand.toLowerCase();
  for (let n = Math.min(c.length, t.length); n >= 2; n--) {
    const start = t.length - n;
    if ((start === 0 || /\s/.test(t[start - 1])) && c.startsWith(t.slice(start))) return n;
  }
  return 0;
}

export function complete(text: string, d: CompletionData, mode: 'automation' | 'shortcut', max = 4): Completion[] {
  const t = text.replace(/\s+$/, (m) => (m ? ' ' : ''));
  if (t.trim().length < 2) return [];
  const typingWord = !/\s$/.test(t);
  const last = typingWord ? (t.match(/(\S+)$/)?.[1] ?? '').toLowerCase() : '';
  const scored: { c: Completion; s: number }[] = [];
  const seen = new Set<string>();
  for (const cand of candidates(t, d, mode)) {
    const key = cand.toLowerCase();
    if (seen.has(key) || t.toLowerCase().includes(key)) continue;
    seen.add(key);
    const n = typingWord ? overlap(t, cand) : 0;
    if (n) {
      // completes what's being typed: replace the overlap
      const rest = cand.slice(n);
      if (!rest.trim()) continue;
      scored.push({ c: { label: `…${cand.slice(Math.max(0, n - (t.length - t.trimEnd().length) - last.length))}`.replace(/^…\s*/, '…'), next: t.slice(0, t.length - n) + cand }, s: 2 + n / 100 });
      continue;
    }
    // a half-typed word that matches nothing: no unrelated suggestions
    if (typingWord && last.length >= 3 && !/^(the|and|my|it|me|when|then|run|open)$/.test(last) && !key.includes(last)) continue;
    const join = /\s$/.test(t) ? '' : ' ';
    scored.push({ c: { label: `…${cand}`, next: t + join + cand }, s: key.includes(last) && last ? 1 : 0 });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, max).map((x) => x.c);
}
