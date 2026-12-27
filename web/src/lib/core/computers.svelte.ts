// Computers registry: every agent this phone is paired with, which one is on screen, and a light
// status poll for the "Computers" overview and the sidebar.
//
//   computers.list          Computer[] (persisted in localStorage `ao.computers`)
//   computers.active        the computer every api/live/session call goes to
//   computers.switchTo(id)  instant switch (cached /info + topics), then refresh in the background
//   computers.overview      the cold-start "Computers" screen is showing
//   computers.drawer        the sidebar is open
//   computers.watch()       ref-counted status polling (call from an $effect while visible)
//
// The agent that served the PWA ("origin computer") keeps the pre-multi-computer storage exactly as
// it was (`ao.token`, the HttpOnly cookie, `ao.info`, `ao.live-cache`), so upgrading never asks an
// already-paired phone to pair again. Other computers are reached by absolute URL with their own
// bearer token (each agent sends CORS for *.ts.net origins; crates/alwayson/src/multi.rs).
//
// localStorage is per origin. The registry belongs to the normal AlwaysOn app URL, while the saved
// computer entries can point at either computer's Tailscale URL. This lets one hosted PWA be the
// control surface for both machines instead of installing a separate app from each agent.
//
// ── Launch / resume rules ───────────────────────────────────────────────────────────────────────
// 1. Plain resume (app backgrounded, process alive): nothing reloads; in-memory state keeps the
//    current computer and page.
// 2. Reload within the same app session (iOS discards the WebContent process under memory pressure
//    and reloads the page; pull-to-refresh; bfcache misses): sessionStorage `ao.active` survives
//    those, so we reopen that computer in the main UI.
// 3. Real cold start (first launch, or after a force-quit — sessionStorage is gone) checks all saved
//    computers. If exactly one is online it opens that computer. If several are online, it shows the
//    chooser. With no saved choice, the first launch therefore asks only when there is a real choice.
// 4. A soft close records the selected computer in localStorage. Reopening resumes it even when the
//    other computer is also online. The sidebar remains available for switching at any time.
//
// Query hooks (screenshots / links): ?computers=1 (overview), ?drawer=1 (sidebar open),
// ?computer=<id> (enter that one), ?addcomputer=1 (Add Computer sheet), ?manage=<id> (that
// computer's Manage sheet), ?pair=<url>&code=<code> (pair a computer), and with ?mock=1 also
// ?offline=mac (simulate the MacBook being offline).

import type { Info } from '$lib/types/core';
import type { TailscaleStatus } from '$lib/types/extras';
import { untrack } from 'svelte';
import { api, ApiError, setTarget, type ApiTarget } from './api';
import { hub } from './live.svelte.js';
import { session, deviceName, caps } from './session.svelte.js';
import { transport } from './transport';
import { nav } from '$lib/router/router.svelte.js';
import type { TabId } from '$lib/router/routes';

export type Platform = 'windows' | 'macos' | 'linux' | (string & {});

export interface Computer {
  /** Registry key (never changes: storage keys derive from it). */
  id: string;
  /** Agent install id from /health or /info (dedupes the same computer reached via two URLs). */
  machineId?: string;
  name: string;
  /** Origin, e.g. `https://macbook.tail1234.ts.net`. The origin computer has `location.origin`. */
  url: string;
  /** Bearer token for remote computers; null for the origin computer (lives in `ao.token`). */
  token: string | null;
  platform?: Platform;
  /** Hardware hint for the glyph ('laptop' | 'desktop'), from battery presence. */
  form?: 'laptop' | 'desktop';
  lastSeen?: number;
  addedAt: number;
  /** Renamed on this phone: keep the label instead of following the agent's configured name. */
  renamed?: boolean;
  /** MACs to wake it on (from its last /summary), wired first. */
  macs?: string[];
}

/** `GET /summary` — see docs/API.md. */
export interface Summary {
  machine_id: string;
  name: string;
  hostname: string;
  platform: Platform;
  version: string;
  started: number;
  uptime_s: number | null;
  idle_s?: number | null;
  cpu: { usage: number | null; temp_c: number | null; name?: string | null };
  mem: { percent: number | null };
  gpu: { name: string | null; usage: number | null; temp_c: number | null; power_w?: number | null } | null;
  battery: { percent: number; state: string; plugged: boolean; time_to_empty_s?: number | null; time_to_full_s?: number | null } | null;
  miner: { state: string; message?: string | null; power_w?: number | null; coins: { id: string; symbol: string; device: string; state: string; hashrate_text: string | null }[]; net_daily_usd?: number | null } | null;
  /** Preferred Wake-on-LAN MAC (= `wake.macs[0].mac`); null when unknown. Newer agents only. */
  mac?: string | null;
  wake: { macs: { mac: string; kind: string; name?: string }[]; lan_ip: string | null };
  caps: { miner: boolean; battery: boolean; gpu: boolean; wol: boolean };
  ts: number;
}

/** `GET /health` (public). Older agents only send `ok/app/version`. */
export interface Health {
  ok: boolean;
  app?: string;
  version?: string;
  name?: string;
  hostname?: string;
  machine_id?: string;
  platform?: Platform;
  addr?: string | null;
}

export type Reachability = 'unknown' | 'online' | 'offline' | 'unpaired';

export interface ComputerStatus {
  state: Reachability;
  summary?: Summary;
  checkedAt: number;
  ms?: number;
}

/** `POST /find-pc` reply. */
export interface FindResult {
  ok: boolean;
  spoke: boolean;
  notified: boolean;
  flashed: boolean;
  restore: { volume: number; muted: boolean } | null;
}

/** `POST /vpn/tailscale/ping` reply (`path` is `relay` per docs; older agents say `derp`). */
export interface PingResult {
  id: string;
  ip: string;
  latency_ms: number | null;
  path: 'direct' | 'relay' | 'derp' | 'timeout' | (string & {});
  relay: string | null;
  endpoint: string | null;
}

function hostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export interface Candidate {
  url: string;
  name: string;
  platform?: Platform;
  machineId?: string;
  version?: string;
  /** Already in the registry (by machine id or URL). */
  paired: boolean;
  via: 'tailscale' | 'manual';
}

const KEY = 'ao.computers';
const MOCK_KEY = 'ao.mock.computers';
const ACTIVE_KEY = 'ao.active';
const LAST_KEY = 'ao.lastActive';
const POLL_MS = 5000;

/** The simulated second computer (?mock=1). lib/mock/computers.ts answers for this origin. */
export const MOCK_MAC_ORIGIN = 'https://macbook-pro.tail4c2e.ts.net';

function query(): URLSearchParams {
  const q = new URLSearchParams(location.search);
  for (const [k, v] of new URLSearchParams(location.hash.split('?')[1] ?? '')) q.set(k, v);
  return q;
}

/** `macbook.tail.ts.net` / `https://macbook.tail.ts.net/#/home` → `https://macbook.tail.ts.net`. */
export function normalizeUrl(input: string): string | null {
  let s = input.trim();
  if (!s) return null;
  if (!/^[a-z]+:\/\//i.test(s)) s = (/^(localhost|127\.|\d+\.\d+\.\d+\.\d+)/.test(s) ? 'http://' : 'https://') + s;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function platformName(p?: Platform): string {
  return p === 'macos' ? 'macOS' : p === 'windows' ? 'Windows' : p === 'linux' ? 'Linux' : 'Computer';
}

function readJson<T>(store: Storage, key: string): T | null {
  try {
    return JSON.parse(store.getItem(key) || 'null') as T | null;
  } catch {
    return null;
  }
}

class Computers {
  list = $state<Computer[]>([]);
  activeId = $state('');
  status = $state<Record<string, ComputerStatus>>({});
  /** The Computers screen is showing (cold start with 2+ computers, the sidebar's "All Computers"). */
  overview = $state(false);
  drawer = $state(false);
  /** Bumped on every switch: App re-keys the page stack on it (fresh pages, switch animation). */
  epoch = $state(0);
  /** Direction hint for the switch animation (+1 = moved down the list). */
  direction = $state(1);
  /** The Add Computer sheet (opened from the sidebar, the overview or a `?pair=` link). */
  adding = $state<{ url?: string; code?: string } | null>(null);
  /** The overview was opened from inside the app (shows a Done button back to the active computer). */
  overviewReturn = $state(false);
  /** Id of the computer whose Manage sheet is open (sidebar ⓘ, a card's context menu, ?manage=). */
  managing = $state<string | null>(null);

  #mock = false;
  #watchers = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #inflight = new Set<string>();
  #initialized = false;

  get active(): Computer | undefined {
    return this.list.find((c) => c.id === this.activeId);
  }
  get multiple(): boolean {
    return this.list.length > 1;
  }
  get mock(): boolean {
    return this.#mock;
  }

  isOrigin(c: Computer): boolean {
    return c.url === location.origin;
  }

  target(c: Computer): ApiTarget {
    return { id: c.id, origin: this.isOrigin(c) ? '' : c.url, token: c.token };
  }

  /** Per-computer storage keys: the origin computer keeps the legacy names (no migration needed). */
  storageKey(base: string, c: Computer): string {
    return this.isOrigin(c) && !this.#mock ? base : `${base}@${c.id}`;
  }

  /** Call once after the transport is chosen and before session.boot(). */
  init() {
    if (this.#initialized) return;
    this.#initialized = true;
    this.#mock = transport().kind === 'mock';
    this.list = this.#load();
    const q = query();

    // offline simulation for screenshots: ?offline=mac (mock only)
    // (handled by lib/mock/computers.ts reading the same query)

    // which computer, and Computers screen or straight in?
    const byId = (id: string | null | undefined) => (id ? this.list.find((c) => c.id === id || c.machineId === id) : undefined);
    const session_ = byId(sessionStorage.getItem(ACTIVE_KEY));
    const last = readJson<{ id: string; hiddenAt: number }>(localStorage, LAST_KEY);
    // A soft close should always resume the last computer. There is no reliable browser API that
    // distinguishes a force-quit from the OS reclaiming a backgrounded PWA, so the persisted choice
    // is the least surprising behavior in both cases. The Computers screen remains one tap away.
    const recent = byId(last?.id);
    const asked = byId(q.get('computer'));
    const fallback = byId(last?.id) ?? this.list.find((c) => this.isOrigin(c)) ?? this.list[0];
    const pick = asked ?? session_ ?? recent ?? fallback;
    // a deep link into a page (notification, shortcut, shared link) opens that page, not the overview
    const deep = /^#\/(?!home(?:[?/]|$))[a-z]/i.test(location.hash) || !!q.get('sheet');
    // ?mock=1: the overview only when asked (?computers=1), so page deep links / screenshots are stable
    const coldMultiple = !this.#mock && !deep && !asked && !session_ && !recent && this.list.length > 1;
    this.overview = q.get('computers') === '1' || coldMultiple;
    this.drawer = q.get('drawer') === '1';
    if (pick) this.#apply(pick);
    if (coldMultiple) void this.#chooseOnlineComputer();

    const pairUrl = q.get('pair');
    if (pairUrl) this.adding = { url: normalizeUrl(pairUrl) ?? pairUrl, code: q.get('code') ?? undefined };
    else if (q.get('addcomputer') === '1') this.adding = {};
    const manage = byId(q.get('manage'));
    if (manage) this.managing = manage.id;

    const remember = () => {
      if (document.visibilityState !== 'hidden' || !this.activeId) return;
      try {
        localStorage.setItem(LAST_KEY, JSON.stringify({ id: this.activeId, hiddenAt: Date.now() }));
      } catch {
        /* ignore */
      }
    };
    document.addEventListener('visibilitychange', remember);
    addEventListener('pagehide', () => {
      try {
        localStorage.setItem(LAST_KEY, JSON.stringify({ id: this.activeId, hiddenAt: Date.now() }));
      } catch {
        /* ignore */
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.#watchers > 0) this.refreshAll();
    });

    session.setUnpairHook(() => this.#onUnpaired());

    // keep the active entry's name/platform/id in step with its /info
    $effect.root(() => {
      $effect(() => {
        const info = session.info;
        if (info) this.#learn(this.activeId, info);
      });
    });
  }

  /** On the first launch, use the only reachable computer without making the user choose it. */
  async #chooseOnlineComputer() {
    await Promise.all(this.list.map((c) => this.refresh(c.id)));
    const online = this.list.filter((c) => this.status[c.id]?.state === 'online');
    if (online.length === 1) {
      this.switchTo(online[0].id);
      return;
    }
    this.overview = true;
  }

  // ───────────── persistence ─────────────

  #load(): Computer[] {
    if (this.#mock) {
      const unpaired = sessionStorage.getItem('ao.mock.unpaired') === '1';
      const saved = readJson<Computer[]>(sessionStorage, MOCK_KEY);
      if (saved?.length) return saved;
      const now = Date.now();
      const seed: Computer[] = [
        { id: 'mock-zephyrus', machineId: '6f1c2a9e-zephyrus', name: 'Zephyrus', url: location.origin, token: null, platform: 'windows', form: 'laptop', addedAt: now - 86400e3 * 40, lastSeen: now, macs: ['3c:7c:3f:1a:92:e4'] },
      ];
      if (!unpaired)
        seed.push({ id: 'mock-macbook', machineId: 'b3e0d4c1-macbook', name: 'MacBook Pro', url: MOCK_MAC_ORIGIN, token: 'mock-token', platform: 'macos', form: 'laptop', addedAt: now - 86400e3 * 2, lastSeen: now - 47 * 60e3, macs: ['f4:d4:88:6a:10:3b'] });
      return seed;
    }
    const saved = readJson<Computer[]>(localStorage, KEY);
    let list = Array.isArray(saved) ? saved.filter((c) => c && typeof c.id === 'string' && typeof c.url === 'string') : [];
    if (!list.some((c) => this.isOrigin(c)) && (!list.length || localStorage.getItem('ao.token') || localStorage.getItem('ao.info'))) {
      // migration (or first launch): the serving agent is computer #1, with its existing pairing
      const info = readJson<Info & { machine_id?: string }>(localStorage, 'ao.info');
      list = [
        {
          id: 'local',
          machineId: info?.machine_id,
          name: info?.name || location.hostname.split('.')[0] || 'This Computer',
          url: location.origin,
          token: null,
          platform: info?.os,
          addedAt: Date.now(),
          lastSeen: info ? Date.now() : undefined,
        },
        ...list,
      ];
    }
    this.#persist(list);
    return list;
  }

  #persist(list = this.list) {
    try {
      const json = JSON.stringify(list);
      if (this.#mock) sessionStorage.setItem(MOCK_KEY, json);
      else localStorage.setItem(KEY, json);
    } catch {
      /* quota */
    }
  }

  #update(id: string, patch: Partial<Computer>, persist = true) {
    const i = this.list.findIndex((c) => c.id === id);
    if (i < 0) return;
    this.list[i] = { ...this.list[i], ...patch };
    if (persist) this.#persist();
  }

  #learn(id: string, info: Info & { machine_id?: string }) {
    const c = this.list.find((x) => x.id === id);
    if (!c) return;
    const patch: Partial<Computer> = {};
    if (info.name && info.name !== c.name && !c.renamed) patch.name = info.name;
    if (info.os && info.os !== c.platform) patch.platform = info.os;
    if (info.machine_id && info.machine_id !== c.machineId) patch.machineId = info.machine_id;
    const form = info.caps?.battery ? 'laptop' : info.caps && 'battery' in info.caps ? 'desktop' : undefined;
    if (form && form !== c.form) patch.form = form;
    if (Object.keys(patch).length) this.#update(id, patch);
  }

  // ───────────── switching ─────────────

  /** Point api/live/session at `c` (no network; everything paints from that computer's cache). */
  #apply(c: Computer) {
    this.activeId = c.id;
    try {
      sessionStorage.setItem(ACTIVE_KEY, c.id);
    } catch {
      /* ignore */
    }
    setTarget(this.target(c), (id, token) => this.#update(id, { token }));
    hub.switchTo(this.storageKey('ao.live-cache', c));
    session.switchInfo(this.storageKey('ao.info', c), c.platform);
  }

  /** Enter a computer (from the overview, the sidebar, or a card). Instant from cache. */
  switchTo(id: string) {
    const c = this.list.find((x) => x.id === id);
    this.drawer = false;
    if (!c) return;
    if (id === this.activeId) {
      this.overview = false;
      this.overviewReturn = false;
      // a previously rejected token on screen: let the user pair again
      if (this.status[id]?.state === 'unpaired') this.adding = { url: c.url };
      return;
    }
    const from = this.list.findIndex((x) => x.id === this.activeId);
    const to = this.list.findIndex((x) => x.id === id);
    this.direction = to >= from ? 1 : -1;
    this.#apply(c);
    this.#resetStacks();
    this.epoch++;
    this.overview = false;
    this.overviewReturn = false;
    // (while the launch boot is still in flight it finishes on its own; refresh the new one anyway)
    const wasUnpaired = session.state === 'unpaired';
    if (wasUnpaired) session.state = 'paired';
    if (wasUnpaired) hub.start();
    session.refresh().catch(() => {
      /* offline: cached /info + stale topics; 401 is handled by the session */
    });
    if (this.status[id]?.state === 'unpaired') this.adding = { url: c.url };
  }

  /** The sidebar's "All Computers": the overview, with a way back to the current computer. */
  openOverview() {
    this.drawer = false;
    this.overviewReturn = true;
    this.overview = true;
  }

  /** Back from the overview to the computer that was on screen. */
  closeOverview() {
    this.overview = false;
    this.overviewReturn = false;
  }

  /** Every tab back to its root; keep the current tab when the new computer can show it. */
  #resetStacks() {
    let tab: TabId = nav.activeTab;
    if ((tab === 'miner' && !caps.has('miner')) || (tab === 'assistant' && !caps.has('ai') && caps.known)) tab = 'home';
    for (const t of Object.keys(nav.stacks) as TabId[]) {
      const root = nav.stacks[t][0];
      nav.stacks[t] = [{ ...root, params: {} }];
      nav.visited[t] = t === tab;
    }
    nav.leaving = null;
    nav.activeTab = tab;
    try {
      history.replaceState({ ao: 0 }, '', `${location.pathname}${location.search}#/${tab}`);
    } catch {
      /* ignore */
    }
  }

  #onUnpaired(): boolean {
    const c = this.active;
    if (!c) return false;
    this.status[c.id] = { ...(this.status[c.id] ?? { checkedAt: Date.now() }), state: 'unpaired' };
    if (this.list.length < 2) return false;
    // keep the entry so its card can offer "Pair Again"; show every computer
    this.overview = true;
    return true;
  }

  // ───────────── manage ─────────────

  rename(id: string, name: string) {
    const n = name.trim();
    if (n) this.#update(id, { name: n, renamed: true });
  }

  /** Unpair (best effort: revoke our token on that computer) and forget it. */
  async remove(id: string) {
    const c = this.list.find((x) => x.id === id);
    if (!c) return;
    const wasActive = id === this.activeId;
    if (this.status[id]?.state !== 'offline') await api.post('/auth/logout', {}, { target: this.target(c), retries: 0, timeoutMs: 4000 }).catch(() => {});
    if (this.isOrigin(c) && !this.#mock) {
      localStorage.removeItem('ao.token');
    }
    for (const k of ['ao.info', 'ao.live-cache']) localStorage.removeItem(this.storageKey(k, c));
    this.list = this.list.filter((x) => x.id !== id);
    delete this.status[id];
    this.#persist();
    if (!this.list.length) {
      // nothing left: back to pairing the agent that serves this page
      this.list = this.#load();
      session.state = 'unpaired';
      this.#apply(this.list[0]);
      hub.stop();
      return;
    }
    if (wasActive) {
      const next = this.list[0];
      this.#apply(next);
      this.#resetStacks();
      this.epoch++;
      this.overview = this.list.length > 1;
      session.refresh().catch(() => {});
    }
  }

  // ───────────── status polling ─────────────

  /** Start polling every computer while something that shows status is visible. Returns stop. */
  watch(): () => void {
    this.#watchers++;
    if (this.#watchers === 1) {
      // untracked: callers run this inside an $effect, which must not re-run (stop + restart the
      // poll) every time a refresh writes `status`
      untrack(() => this.refreshAll());
      this.#timer = setInterval(() => {
        if (document.visibilityState === 'visible') this.refreshAll();
      }, POLL_MS);
    }
    return () => {
      this.#watchers--;
      if (this.#watchers <= 0) {
        this.#watchers = 0;
        clearInterval(this.#timer);
      }
    };
  }

  refreshAll() {
    for (const c of this.list) void this.refresh(c.id);
  }

  async refresh(id: string): Promise<ComputerStatus | undefined> {
    const c = this.list.find((x) => x.id === id);
    if (!c || this.#inflight.has(id)) return this.status[id];
    this.#inflight.add(id);
    const t0 = performance.now();
    const prev = this.status[id];
    try {
      const s = await this.#summary(c);
      const st: ComputerStatus = { state: 'online', summary: s, checkedAt: Date.now(), ms: Math.round(performance.now() - t0) };
      this.status[id] = st;
      const patch: Partial<Computer> = { lastSeen: Date.now() };
      if (s.machine_id && s.machine_id !== c.machineId) patch.machineId = s.machine_id;
      if (s.platform && s.platform !== c.platform) patch.platform = s.platform;
      if (s.name && s.name !== c.name && !this.isOrigin(c) && !c.renamed) patch.name = s.name;
      if (s.caps) patch.form = s.caps.battery ? 'laptop' : 'desktop';
      const macs = s.wake?.macs?.map((m) => m.mac) ?? [];
      if (macs.length && macs.join() !== (c.macs ?? []).join()) patch.macs = macs;
      // lastSeen is persisted at most once a minute (the poll runs every few seconds)
      this.#update(id, patch, !c.lastSeen || Date.now() - c.lastSeen > 60_000 || Object.keys(patch).length > 1);
      return st;
    } catch (e) {
      const err = e as ApiError;
      const st: ComputerStatus = { state: err.unauthorized ? 'unpaired' : 'offline', summary: prev?.summary, checkedAt: Date.now() };
      this.status[id] = st;
      return st;
    } finally {
      this.#inflight.delete(id);
    }
  }

  async #summary(c: Computer): Promise<Summary> {
    const target = this.target(c);
    try {
      return await api.get<Summary>('/summary', { target, retries: 0, timeoutMs: 5000 });
    } catch (e) {
      // agents older than /summary: assemble one from /info + /system
      if ((e as ApiError).status !== 404) throw e;
      const [info, sys] = await Promise.all([
        api.get<Info & { machine_id?: string }>('/info', { target, retries: 0, timeoutMs: 5000 }),
        api.get<{ ts: number; uptime_s: number; cpu: { usage: number; temp_c: number | null }; mem: { percent: number }; gpu: { name: string; usage: number | null; temp_c: number | null }[]; battery: Summary['battery'] }>('/system', { target, retries: 0, timeoutMs: 5000 }).catch(() => null),
      ]);
      const g = sys?.gpu?.[0];
      return {
        machine_id: info.machine_id ?? '',
        name: info.name,
        hostname: info.hostname,
        platform: info.os,
        version: info.version,
        started: info.started,
        uptime_s: sys?.uptime_s ?? null,
        cpu: { usage: sys?.cpu.usage ?? null, temp_c: sys?.cpu.temp_c ?? null },
        mem: { percent: sys?.mem.percent ?? null },
        gpu: g ? { name: g.name, usage: g.usage, temp_c: g.temp_c } : null,
        battery: sys?.battery ?? null,
        miner: null,
        wake: { macs: [], lan_ip: null },
        caps: { miner: !!info.caps.miner, battery: !!info.caps.battery, gpu: !!info.caps.gpu, wol: !!info.caps.wol },
        ts: sys?.ts ?? Date.now(),
      };
    }
  }

  // ───────────── wake ─────────────

  /** An online computer that can send a magic packet for `c` (same LAN is up to the user). */
  wakeRelay(c: Computer): Computer | undefined {
    if (!c.macs?.length) return undefined;
    return this.list.find((x) => x.id !== c.id && this.status[x.id]?.state === 'online' && this.status[x.id]?.summary?.caps?.wol);
  }

  async wake(id: string): Promise<string> {
    const c = this.list.find((x) => x.id === id);
    const relay = c && this.wakeRelay(c);
    if (!c || !relay) throw new Error('No computer can wake it right now');
    for (const mac of c.macs ?? []) await api.post('/network/wol', { mac }, { target: this.target(relay), retries: 0 });
    // poll it a little faster for the next minute so the card flips to Online as soon as it answers
    for (const t of [8, 16, 30, 45, 60]) setTimeout(() => void this.refresh(id), t * 1000);
    return relay.name;
  }

  // ───────────── remote actions (any paired computer, not just the one on screen) ─────────────

  /** `POST /find-pc` on `id`: unmute, speak, toast and flash its windows so you can find it. */
  async find(id: string, message?: string): Promise<FindResult> {
    const c = this.list.find((x) => x.id === id);
    if (!c) throw new Error('Unknown computer');
    return api.post<FindResult>('/find-pc', { message, volume: 1, flash: true }, { target: this.target(c), retries: 0, timeoutMs: 20_000 });
  }

  /** `POST /power/{lock|sleep}` on `id` (immediate). Sleeping marks it offline right away. */
  async power(id: string, action: 'lock' | 'sleep'): Promise<void> {
    const c = this.list.find((x) => x.id === id);
    if (!c) throw new Error('Unknown computer');
    await api.post('/power/' + action, {}, { target: this.target(c), retries: 0, timeoutMs: 8000 });
    if (action === 'sleep' && id !== this.activeId) {
      const prev = this.status[id];
      this.status[id] = { state: 'offline', summary: prev?.summary, checkedAt: Date.now() };
      this.#update(id, { lastSeen: Date.now() });
    }
  }

  /** Another reachable computer that can `tailscale ping` `c` (the one on screen first). */
  pingRelay(c: Computer): Computer | undefined {
    const ok = (x: Computer) => x.id !== c.id && !!x.url && /\.ts\.net$/i.test(hostname(c.url)) && this.status[x.id]?.state !== 'offline' && this.status[x.id]?.state !== 'unpaired';
    const active = this.active;
    return active && ok(active) ? active : this.list.find(ok);
  }

  /** `POST /vpn/tailscale/ping {id: <its tailnet name>}` from `pingRelay(c)`: direct or relayed, and how fast. */
  async ping(id: string): Promise<PingResult & { via: string }> {
    const c = this.list.find((x) => x.id === id);
    const relay = c && this.pingRelay(c);
    if (!c || !relay) throw new Error('No other computer can test the connection right now');
    const r = await api.post<PingResult>('/vpn/tailscale/ping', { id: hostname(c.url).split('.')[0] }, { target: this.target(relay), retries: 0, timeoutMs: 20_000 });
    return { ...r, via: relay.name };
  }

  // ───────────── add / pair ─────────────

  /** Public GET /health on any origin (CORS). Throws when it isn't an AlwaysOn agent. */
  async probe(url: string, timeoutMs = 3500): Promise<Health> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const u = url === location.origin ? '/api/v1/health' : `${url}/api/v1/health`;
      const res = await transport().fetch(u, { signal: ctl.signal, mode: 'cors', credentials: 'omit' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const h = (await res.json()) as Health;
      if (!h?.ok || (h.app && h.app !== 'alwayson')) throw new Error('Not an AlwaysOn agent');
      return h;
    } finally {
      clearTimeout(timer);
    }
  }

  findExisting(url: string, machineId?: string): Computer | undefined {
    return this.list.find((c) => (machineId && c.machineId === machineId) || c.url === url);
  }

  /** Tailnet peers of every reachable paired computer that answer /health as AlwaysOn. */
  async discover(): Promise<Candidate[]> {
    const sources = this.list.filter((c) => this.status[c.id]?.state !== 'offline');
    const seen = new Set<string>();
    const peers: { url: string; name: string; os: string }[] = [];
    await Promise.all(
      sources.map(async (c) => {
        const ts = await api.get<TailscaleStatus>('/vpn/tailscale', { target: this.target(c), retries: 0, timeoutMs: 6000 }).catch(() => null);
        for (const p of ts?.peers ?? []) {
          if (!p.online || !p.dns || /ios|android/i.test(p.os)) continue;
          const url = `https://${p.dns.replace(/\.$/, '')}`;
          if (seen.has(url)) continue;
          seen.add(url);
          peers.push({ url, name: p.name, os: p.os });
        }
      }),
    );
    const found = await Promise.all(
      peers.map(async (p): Promise<Candidate | null> => {
        try {
          const h = await this.probe(p.url);
          return { url: p.url, name: h.name || p.name, platform: h.platform ?? p.os, machineId: h.machine_id, version: h.version, paired: !!this.findExisting(p.url, h.machine_id), via: 'tailscale' };
        } catch {
          return null;
        }
      }),
    );
    return found.filter((x): x is Candidate => !!x).sort((a, b) => Number(a.paired) - Number(b.paired) || a.name.localeCompare(b.name));
  }

  /** Phone-initiated pairing, step 1: that computer shows a 6-digit code. */
  async requestPair(url: string) {
    return api.post<{ request_id: string; expires_in: number }>('/pair/request', { device: deviceName() }, { target: this.#pairTarget(url), retries: 0, timeoutMs: 8000 });
  }

  /** Step 2 (or a code from `alwayson pair`): exchange the code for a token and add the computer. */
  async confirmPair(url: string, code: string, requestId?: string): Promise<Computer> {
    const res = await api.post<{ token: string; device: { id: string; name: string } }>('/pair/confirm', { code, device: deviceName(), request_id: requestId }, { target: this.#pairTarget(url), retries: 0, timeoutMs: 8000 });
    const h = await this.probe(url).catch((): Health => ({ ok: true }));
    const origin = url === location.origin;
    if (origin && !this.#mock) localStorage.setItem('ao.token', res.token);
    const existing = this.findExisting(url, h.machine_id);
    let c: Computer;
    if (existing) {
      this.#update(existing.id, { url, token: origin ? null : res.token, machineId: h.machine_id ?? existing.machineId, lastSeen: Date.now() });
      c = this.list.find((x) => x.id === existing.id)!;
    } else {
      c = {
        id: h.machine_id ? `m-${h.machine_id.slice(0, 12)}` : `c-${Math.random().toString(36).slice(2, 10)}`,
        machineId: h.machine_id,
        name: h.name || new URL(url).hostname.split('.')[0],
        url,
        token: origin ? null : res.token,
        platform: h.platform,
        addedAt: Date.now(),
        lastSeen: Date.now(),
      };
      this.list = [...this.list, c];
      this.#persist();
    }
    if (c.id === this.activeId) setTarget(this.target(c));
    delete this.status[c.id];
    void this.refresh(c.id);
    return c;
  }

  #pairTarget(url: string): ApiTarget {
    return { id: 'pairing', origin: url === location.origin ? '' : url, token: null };
  }
}

export const computers = new Computers();
