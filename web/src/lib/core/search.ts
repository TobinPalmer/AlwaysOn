// Shared "search everything" index: pages (ROUTES), deep links into pages (JUMPS) and no-arg quick
// actions (GET /actions). Used by the command bar and by More's search field so both find the same
// things in the same order.
//
// Matching is tight (word prefix / contiguous substring / initials, see fuzzy.ts) and widened only
// by an explicit synonym table ('fan' → Fans, Fan Curves, Boost Fans, Silent Mode; 'loud' → fans,
// silent…). Opt-in `presets` adds quick actions with fixed args ('Switch to Silent', 'Boost Fans');
// run any action hit with `runHit(h)` so preset args are sent.

import { getTarget } from './api';
import { rank, fold, type Ranked } from './fuzzy';
import { listActions, runAction, type RunOptions } from './actions';
import { caps } from './session.svelte.js';
import { ROUTES, GROUPS, type RouteDef } from '$lib/router/routes';
import type { ActionSpec } from '$lib/types/core';
import type { IconName } from '$lib/ui/icons';

/** A deep link into a page (tab roots take params too). */
export interface Jump {
  title: string;
  icon: IconName;
  path: string;
  params?: Record<string, string>;
  keywords?: string;
  cap?: string;
}

export const JUMPS: Jump[] = [
  { title: 'Choose Mining Coins', icon: 'coin', path: 'miner', params: { sheet: 'coins' }, keywords: 'coin pearl switch', cap: 'miner' },
  { title: 'Auto-Connect VPN Before Mining', icon: 'vpn', path: 'miner/config', params: { section: 'mining' }, keywords: 'cyberghost ipvanish vpn mining autostart', cap: 'miner' },
  { title: 'CyberGhost Settings', icon: 'shield', path: 'vpn', params: { sheet: 'cyberghost' }, keywords: 'cyberghost vpn openvpn credentials profile', cap: 'vpn' },
  { title: 'Chat History', icon: 'history', path: 'assistant', params: { threads: '1' }, keywords: 'threads conversations' },
  { title: 'Choose AI Model', icon: 'sparkle', path: 'assistant', params: { sheet: 'model' }, keywords: 'gemini claude model' },
  { title: 'Account defaults', icon: 'settings', path: 'settings/accounts', keywords: 'profile signup first last name username birthday phone newsletter' },
  { title: 'Your PC', icon: 'laptop', path: 'settings/agent', keywords: 'agent version hostname about pc computer' },
  { title: 'Paired Devices', icon: 'devices', path: 'settings/devices', keywords: 'phones pair revoke devices' },
  { title: 'API Tokens', icon: 'key', path: 'settings/tokens', keywords: 'api tokens scopes credentials revoke' },
  { title: 'Fan Curves', icon: 'fan', path: 'performance', keywords: 'fan fans curve cooling rpm noise', cap: 'perf' },
  { title: 'Design a Fan Curve', icon: 'sparkle', path: 'performance', params: { sheet: 'design' }, keywords: 'fan fans curve quiet cooling ai', cap: 'perf' },
];

/** Quick actions with fixed args (not in GET /actions as no-arg specs). Opt in with `presets: true`. */
export interface Preset {
  id: string;
  action: string;
  title: string;
  args: Record<string, unknown>;
  keywords: string;
  cap?: string;
}
export const PRESETS: Preset[] = [
  { id: 'preset.silent', action: 'perf.set_mode', title: 'Switch to Silent', args: { mode: 'silent' }, keywords: 'silent mode quiet fans loud noise cool', cap: 'perf' },
  { id: 'preset.boost', action: 'perf.set_mode', title: 'Boost Fans', args: { mode: 'turbo' }, keywords: 'boost fans turbo cooling performance hot', cap: 'perf' },
  { id: 'preset.balanced', action: 'perf.set_mode', title: 'Switch to Balanced', args: { mode: 'balanced' }, keywords: 'balanced mode fans normal', cap: 'perf' },
];

/**
 * What people type → what they mean. Each query word also searches its synonyms (scored a little
 * lower than a direct hit), so 'fan' finds Fans, Fan Curves, Boost Fans and Silent Mode, and
 * 'loud' finds them without ever matching 'Notifications'.
 */
export const SYNONYMS: Record<string, string[]> = {
  fan: ['fans', 'fan curves', 'boost fans', 'silent', 'performance'],
  fans: ['fan curves', 'boost fans', 'silent', 'performance'],
  loud: ['fans', 'silent', 'performance'],
  noisy: ['fans', 'silent'],
  noise: ['fans', 'silent'],
  quiet: ['silent', 'fan curves'],
  hot: ['temperature', 'boost fans', 'silent', 'system'],
  heat: ['temperature', 'boost fans', 'system'],
  temp: ['temperature', 'system'],
  temps: ['temperature', 'system'],
  cool: ['boost fans', 'fan curves'],
  slow: ['processes', 'performance', 'system'],
  lag: ['processes', 'performance'],
  update: ['packages', 'updates'],
  upgrade: ['packages', 'updates'],
  wifi: ['network'],
  internet: ['network'],
  music: ['media'],
  song: ['media'],
  webcam: ['camera'],
  reboot: ['restart'],
  shutdown: ['shut down'],
  off: ['shut down', 'turn display off'],
  mining: ['miner'],
  mine: ['miner'],
  battery: ['charge'],
};
const SYN_WEIGHT = 0.86;

/** query variants: the query itself plus every synonym of each of its words */
function variants(q: string): string[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  const out = new Set<string>();
  for (const w of words) for (const s of SYNONYMS[w] ?? []) out.add(s);
  if (words.length > 1) for (const s of SYNONYMS[words.join(' ')] ?? []) out.add(s);
  out.delete(fold(q));
  return [...out];
}

/** rank with the query and its synonyms; best score per item wins (synonym hits weigh less, no highlight) */
function rankWide<T>(items: T[], q: string, fields: (it: T) => (string | undefined | null)[], limit: number): Ranked<T>[] {
  const best = new Map<T, Ranked<T>>();
  for (const r of rank(items, q, fields)) best.set(r.item, r);
  for (const v of variants(q)) {
    for (const r of rank(items, v, fields)) {
      const s = r.score * SYN_WEIGHT;
      const cur = best.get(r.item);
      if (!cur || s > cur.score) best.set(r.item, { ...r, score: s, hits: cur?.hits ?? [], subHits: cur?.subHits ?? [] });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Extra words people type for a page that aren't in its title/summary. */
const KEYWORDS: Record<string, string> = {
  system: 'cpu memory ram gpu disk temperature sensors',
  processes: 'tasks kill apps task manager',
  battery: 'charge power health',
  network: 'wifi ip speed test internet',
  performance: 'fan fans silent turbo balanced quiet cooling',
  power: 'sleep restart shutdown lock reboot',
  apps: 'windows launch focus',
  input: 'mouse trackpad keyboard remote',
  packages: 'updates winget apt npm upgrade',
  terminal: 'shell command console',
  media: 'music spotify volume now playing',
  screen: 'display desktop mirror',
  camera: 'webcam',
  talkback: 'microphone listen speak',
  automations: 'rules triggers',
  shortcuts: 'routines scripts',
  notify: 'notification say speak message',
  settings: 'preferences appearance theme haptics',
  usage: 'quota spend tokens cost',
  vpn: 'cyberghost ipvanish tailscale openvpn exit node settings',
  miner: 'mining pearl bzminer hashrate earnings vpn cyberghost',
};

/**
 * iOS-Settings-style tile colour per page: every destination gets its own hue (semantic where it
 * can be — power red, battery green, updates teal) so the More list scans by colour. Unlisted
 * routes fall back to their `tint`.
 */
export const ROUTE_COLORS: Record<string, string> = {
  miner: 'oklch(0.72 0.16 70)',
  system: 'oklch(0.6 0.17 255)',
  processes: 'oklch(0.64 0.12 190)',
  battery: 'oklch(0.68 0.17 145)',
  network: 'oklch(0.66 0.13 225)',
  timeline: 'oklch(0.56 0.05 250)',
  usage: 'oklch(0.57 0.17 295)',
  performance: 'oklch(0.69 0.18 45)',
  power: 'oklch(0.62 0.21 25)',
  apps: 'oklch(0.57 0.19 265)',
  input: 'oklch(0.5 0.02 260)',
  files: 'oklch(0.67 0.14 235)',
  clipboard: 'oklch(0.6 0.09 60)',
  packages: 'oklch(0.64 0.14 165)',
  terminal: 'oklch(0.33 0.01 260)',
  vpn: 'oklch(0.52 0.16 275)',
  media: 'oklch(0.64 0.21 10)',
  screen: 'oklch(0.65 0.12 205)',
  camera: 'oklch(0.52 0.03 250)',
  talkback: 'oklch(0.7 0.16 55)',
  airpods: 'oklch(0.64 0.01 260)',
  automations: 'oklch(0.56 0.2 290)',
  shortcuts: 'oklch(0.61 0.2 345)',
  notify: 'oklch(0.65 0.19 32)',
  weather: 'oklch(0.68 0.14 240)',
  calendar: 'oklch(0.62 0.21 22)',
  settings: 'oklch(0.56 0.012 260)',
  'settings/agent': 'oklch(0.6 0.17 255)',
  'settings/devices': 'oklch(0.64 0.14 165)',
  assistant: 'oklch(0.6 0.18 270)',
};
export const routeColor = (path: string): string | undefined => ROUTE_COLORS[path];

export const allowed = (cap?: string) => caps.allows(cap);
export const groupTitle = (g?: string) => GROUPS.find((x) => x.id === g)?.title;

/** Pages a user can open from search (everything routable except public / tab-internal pages). */
export const searchablePages = () => ROUTES.filter((r) => !r.public && r.path !== '404' && allowed(r.cap));

let cachedTarget: ReturnType<typeof getTarget>;
let actionsCache: ActionSpec[] | null = null;
const availableAction = (a: ActionSpec) => !a.id.startsWith('miner.') || (!caps.isMac && (!caps.known || caps.has('miner')));
/** No-arg actions, deduped by id (cached after the first successful fetch). */
export async function loadActions(): Promise<ActionSpec[]> {
  const target = getTarget();
  if (actionsCache && target === cachedTarget) return cachedActions();
  const a = await listActions();
  if (target !== getTarget()) return [];
  cachedTarget = target;
  actionsCache = [...new Map(a.map((s) => [s.id, s])).values()];
  return actionsCache.filter(availableAction);
}
export const cachedActions = () => cachedTarget === getTarget() ? (actionsCache ?? []).filter(availableAction) : [];

export type Hit =
  | { kind: 'page'; r: RouteDef; hits: number[]; score: number; subHits?: number[] }
  | { kind: 'jump'; j: Jump; hits: number[]; score: number; subHits?: number[] }
  | { kind: 'action'; a: ActionSpec; hits: number[]; score: number; subHits?: number[]; preset?: Record<string, unknown> };

export interface SearchResult {
  /** pages and deep links, interleaved by score */
  nav: Hit[];
  /** quick actions (no-arg, plus fixed-arg presets when asked for) */
  actions: Hit[];
  /** the top page match is confident enough that return should open it */
  strong: boolean;
  /** the best quick action matches at least as well as the best page → list actions first */
  actionsFirst?: boolean;
}

export const hitKey = (h: Hit) =>
  h.kind === 'page' ? 'p:' + h.r.path : h.kind === 'jump' ? 'j:' + h.j.title : 'a:' + h.a.id + (h.preset ? ':' + JSON.stringify(h.preset) : '');
export const hitTitle = (h: Hit) => (h.kind === 'page' ? h.r.title : h.kind === 'jump' ? h.j.title : h.a.title);
export const hitIcon = (h: Hit): IconName => (h.kind === 'page' ? h.r.icon : h.kind === 'jump' ? h.j.icon : h.a.dangerous ? 'warning' : 'bolt');

/** Run an action hit (sends preset args when it's a preset quick action). */
export function runHit(h: Hit, opts: RunOptions = {}) {
  if (h.kind !== 'action') return Promise.resolve(undefined);
  return runAction(h.a.id, h.preset ?? {}, opts);
}

export function search(
  q: string,
  specs: ActionSpec[] = cachedActions(),
  limits: { pages?: number; jumps?: number; actions?: number; filter?: (r: RouteDef) => boolean; presets?: boolean } = {},
): SearchResult {
  const n = q.trim();
  if (!n) return { nav: [], actions: [], strong: false };
  const pages = rankWide(
    searchablePages().filter(limits.filter ?? (() => true)),
    n,
    (r) => [r.title, r.summary, KEYWORDS[r.path], r.path.replace(/\//g, ' '), groupTitle(r.group)],
    limits.pages ?? 6,
  );
  const jumps = rankWide(JUMPS.filter((j) => allowed(j.cap)), n, (j) => [j.title, j.keywords], limits.jumps ?? 2);
  type Act = { a: ActionSpec; preset?: Record<string, unknown>; kw?: string };
  const pool: Act[] = specs.filter((a) => availableAction(a) && (!a.args || Object.keys(a.args).length === 0)).map((a) => ({ a }));
  if (limits.presets) {
    const ids = new Set(specs.map((s) => s.id));
    for (const p of PRESETS) {
      if (!allowed(p.cap) || (specs.length && !ids.has(p.action))) continue;
      pool.push({ a: { id: p.action, title: p.title, args: null, dangerous: false }, preset: p.args, kw: p.keywords });
    }
  }
  const acts = rankWide(pool, n, (x) => [x.a.title, x.kw, x.a.id.replace(/[._]/g, ' ')], limits.actions ?? 4);
  const nav: Hit[] = [
    ...pages.map((p) => ({ kind: 'page', r: p.item, hits: p.hits, subHits: p.subHits, score: p.score }) as Hit),
    ...jumps.map((j) => ({ kind: 'jump', j: j.item, hits: j.hits, score: j.score }) as Hit),
  ].sort((a, b) => b.score - a.score);
  const actions = acts.map((x) => ({ kind: 'action', a: x.item.a, preset: x.item.preset, hits: x.hits, score: x.score }) as Hit);
  // quick actions win ties against pages ("fan" → Boost Fans / Switch to Silent before Performance)
  const top = actions[0]?.score ?? 0;
  const actionsFirst = top >= 60 && top >= (nav[0]?.score ?? 0) - 20;
  return {
    nav,
    actions,
    strong: nav.length > 0 && (pages[0]?.score ?? 0) >= 85 && !actionsFirst,
    actionsFirst,
  };
}
