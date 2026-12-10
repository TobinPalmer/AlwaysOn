// Shared "search everything" index: pages (ROUTES), deep links into pages (JUMPS) and no-arg quick
// actions (GET /actions). Used by the command bar and by More's search field so both find the same
// things in the same order.

import { rank } from './fuzzy';
import { listActions } from './actions';
import { caps } from './session.svelte';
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
  { title: 'Choose Mining Coins', icon: 'coin', path: 'miner', params: { sheet: 'coins' }, keywords: 'coin pearl monero ergo switch', cap: 'miner' },
  { title: 'Chat History', icon: 'history', path: 'assistant', params: { threads: '1' }, keywords: 'threads conversations' },
  { title: 'Choose AI Model', icon: 'sparkle', path: 'assistant', params: { sheet: 'model' }, keywords: 'gemini claude model' },
  { title: 'Your PC', icon: 'laptop', path: 'settings/agent', keywords: 'agent version hostname about pc computer' },
  { title: 'Paired Devices', icon: 'devices', path: 'settings/devices', keywords: 'phones pair revoke devices' },
];

/** Extra words people type for a page that aren't in its title/summary. */
const KEYWORDS: Record<string, string> = {
  system: 'cpu memory ram gpu disk temperature sensors',
  processes: 'tasks kill apps task manager',
  battery: 'charge power health',
  network: 'wifi ip speed test internet',
  performance: 'fan silent turbo balanced quiet',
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
  miner: 'mining hashrate earnings',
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

export const allowed = (cap?: string) => !cap || !caps.known || caps.has(cap);
export const groupTitle = (g?: string) => GROUPS.find((x) => x.id === g)?.title;

/** Pages a user can open from search (everything routable except public / tab-internal pages). */
export const searchablePages = () => ROUTES.filter((r) => !r.public && r.path !== '404' && allowed(r.cap));

let actionsCache: ActionSpec[] | null = null;
/** No-arg actions, deduped by id (cached after the first successful fetch). */
export async function loadActions(): Promise<ActionSpec[]> {
  if (actionsCache) return actionsCache;
  const a = await listActions();
  actionsCache = [...new Map(a.map((s) => [s.id, s])).values()];
  return actionsCache;
}
export const cachedActions = () => actionsCache ?? [];

export type Hit =
  | { kind: 'page'; r: RouteDef; hits: number[]; score: number }
  | { kind: 'jump'; j: Jump; hits: number[]; score: number }
  | { kind: 'action'; a: ActionSpec; hits: number[]; score: number };

export interface SearchResult {
  /** pages and deep links, interleaved by score */
  nav: Hit[];
  /** quick actions (no-arg) */
  actions: Hit[];
  /** the top page match is confident enough that return should open it */
  strong: boolean;
}

export const hitKey = (h: Hit) => (h.kind === 'page' ? 'p:' + h.r.path : h.kind === 'jump' ? 'j:' + h.j.title : 'a:' + h.a.id);
export const hitTitle = (h: Hit) => (h.kind === 'page' ? h.r.title : h.kind === 'jump' ? h.j.title : h.a.title);
export const hitIcon = (h: Hit): IconName => (h.kind === 'page' ? h.r.icon : h.kind === 'jump' ? h.j.icon : h.a.dangerous ? 'warning' : 'bolt');

export function search(
  q: string,
  specs: ActionSpec[] = cachedActions(),
  limits: { pages?: number; jumps?: number; actions?: number; filter?: (r: RouteDef) => boolean } = {},
): SearchResult {
  const n = q.trim();
  if (!n) return { nav: [], actions: [], strong: false };
  const pages = rank(
    searchablePages().filter(limits.filter ?? (() => true)),
    n,
    (r) => [r.title, r.summary, KEYWORDS[r.path], r.path.replace(/\//g, ' '), groupTitle(r.group)],
    limits.pages ?? 6,
  );
  const jumps = rank(JUMPS.filter((j) => allowed(j.cap)), n, (j) => [j.title, j.keywords], limits.jumps ?? 2);
  const acts = rank(
    specs.filter((a) => !a.args || Object.keys(a.args).length === 0),
    n,
    (a) => [a.title, a.id.replace(/[._]/g, ' ')],
    limits.actions ?? 4,
  );
  const nav: Hit[] = [
    ...pages.map((p) => ({ kind: 'page', r: p.item, hits: p.hits, score: p.score }) as Hit),
    ...jumps.map((j) => ({ kind: 'jump', j: j.item, hits: j.hits, score: j.score }) as Hit),
  ].sort((a, b) => b.score - a.score);
  return {
    nav,
    actions: acts.map((a) => ({ kind: 'action', a: a.item, hits: a.hits, score: a.score }) as Hit),
    strong: nav.length > 0 && (pages[0]?.score ?? 0) >= 85,
  };
}
