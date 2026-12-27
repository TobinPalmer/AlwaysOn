// Hash router with per-tab navigation stacks (iOS UINavigationController/UITabBarController model).
//
//   nav.push('settings')                 push onto the current tab's stack (slide in from the right)
//   nav.push('processes', { sort: 'cpu' })
//   nav.back()                           pop (same as the back button / edge swipe)
//   nav.tab('control')                   switch tab (tapping the active tab pops to its root)
//   nav.replace('pair', { code })        replace the top entry
//   nav.current                          { route, params, key }
//
// URL: `#/<path>?<params>`. Pushes add a history entry; tab switches replace it.
//
// Tab roots take params too: `nav.push('miner', { sheet: 'coins' })` or a `#/miner?sheet=coins` link
// switches to the tab and hands `{ sheet: 'coins' }` to the root page's `params` prop (a fresh object
// each time, so `$effect`s re-run even for repeated values). Root params are one-shot: they're in the
// URL only right after that navigation (pages that read `location.hash` / listen for `hashchange`
// still see them), and returning to the tab later writes the plain root URL so a reload won't
// re-trigger them.

import { caps } from '$lib/core/session.svelte.js';
import { findRoute, ROUTES, TABS, type RouteDef, type TabId } from './routes';
import { settings } from '$lib/core/settings.svelte.js';

const RECENTS_MAX = 8;

/** Remember visits to More destinations (settings.recents, newest first) for More's Recent section. */
function track(route: RouteDef) {
  if (!route.group || route.public || route.path === 'settings') return;
  const prev = settings.current.recents ?? [];
  if (prev[0] === route.path) return;
  settings.set('recents', [route.path, ...prev.filter((p) => p !== route.path)].slice(0, RECENTS_MAX));
}

export interface Entry {
  key: number;
  route: RouteDef;
  params: Record<string, string>;
}

export type NavEvent =
  | { type: 'push'; tab: TabId; from: Entry; to: Entry }
  | { type: 'pop'; tab: TabId; from: Entry; to: Entry; gesture: boolean }
  | { type: 'tab'; from: TabId; to: TabId }
  | { type: 'replace'; tab: TabId };

let keySeq = 1;
const root = (tab: TabId): Entry => ({ key: keySeq++, route: findRoute(tab)!, params: {} });

const NOT_FOUND: RouteDef = { path: '404', title: 'Not Found', icon: 'warning' };

const clean = (params: Record<string, string | number | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
const same = (a: Record<string, string>, b: Record<string, string>) => JSON.stringify(a) === JSON.stringify(b);
const has = (p: Record<string, string>) => Object.keys(p).length > 0;

/** Registered routes for each path prefix of `path`, outermost first ('a/b/c' → ['a', 'a/b']). */
function ancestors(path: string): RouteDef[] {
  const parts = path.split('/');
  const out: RouteDef[] = [];
  for (let i = 1; i < parts.length; i++) {
    const r = findRoute(parts.slice(0, i).join('/'));
    if (r && !r.public) out.push(r);
  }
  return out;
}

function parseHash(hash = location.hash): { path: string; params: Record<string, string> } {
  const h = hash.replace(/^#\/?/, '');
  const [p, q] = h.split('?');
  const params: Record<string, string> = {};
  if (q) for (const [k, v] of new URLSearchParams(q)) if (k !== 'mock') params[k] = v;
  return { path: decodeURIComponent(p || ''), params };
}

export function hrefFor(path: string, params?: Record<string, string | number | undefined>) {
  const q = new URLSearchParams();
  if (params) for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
  const s = q.toString();
  return `#/${path}${s ? '?' + s : ''}`;
}

class Router {
  activeTab = $state<TabId>('home');
  stacks = $state<Record<TabId, Entry[]>>({
    home: [root('home')],
    control: [root('control')],
    miner: [root('miner')],
    assistant: [root('assistant')],
    more: [root('more')],
  });
  /** Tabs that have been shown at least once (mounted lazily, then kept alive). */
  visited = $state<Record<TabId, boolean>>({ home: true, control: false, miner: false, assistant: false, more: false });
  /** Entry being popped (kept mounted until its exit animation completes). */
  leaving = $state<Entry | null>(null);
  /** Monotonic event for the stack view to animate. */
  event = $state.raw<NavEvent | null>(null);

  #listening = false;
  /** set while we dispatch our own `hashchange` (so pages reading the hash notice root params) */
  #synthetic = false;

  get stack(): Entry[] {
    return this.stacks[this.activeTab];
  }
  get current(): Entry {
    const s = this.stacks[this.activeTab];
    return s[s.length - 1];
  }
  get depth(): number {
    return this.stacks[this.activeTab].length - 1;
  }

  /** Read the initial URL and start following hash changes. */
  start() {
    if (this.#listening) return;
    this.#listening = true;
    this.#fromUrl(true);
    addEventListener('popstate', this.#onPop);
    addEventListener('hashchange', this.#onHash);
  }

  /** Stop following the URL (dev hot-reload hands over to a fresh router). */
  stop() {
    if (!this.#listening) return;
    this.#listening = false;
    removeEventListener('popstate', this.#onPop);
    removeEventListener('hashchange', this.#onHash);
  }

  get started(): boolean {
    return this.#listening;
  }

  #onPop = () => this.#fromUrl(false);
  #onHash = () => {
    if (!this.#synthetic) this.#fromUrl(false);
  };

  /** URL for an entry: tab roots never carry their (one-shot) params. */
  #href(e: Entry) {
    return e.route.tab ? hrefFor(e.route.path) : hrefFor(e.route.path, e.params);
  }

  /** Hand params to a tab's root page (fresh object → the page's effects re-run). */
  #setRootParams(tab: TabId, p: Record<string, string>) {
    this.stacks[tab][0].params = { ...p };
  }

  push(path: string, params: Record<string, string | number | undefined> = {}) {
    const route = findRoute(path) ?? NOT_FOUND;
    if (route.cap === 'miner' && !caps.has('miner')) {
      history.replaceState({ ao: 0 }, '', hrefFor('home'));
      return this.#fromUrl(false);
    }
    const p = clean(params);
    if (route.tab) {
      if (has(p)) this.#setRootParams(route.tab, p);
      this.tab(route.tab);
      if (has(p)) {
        // expose them in the URL for pages that read location.hash, and tell mounted ones
        history.replaceState(history.state, '', hrefFor(route.path, p));
        this.#synthetic = true;
        try {
          dispatchEvent(new HashChangeEvent('hashchange'));
        } finally {
          this.#synthetic = false;
        }
      }
      return;
    }
    const tab = this.activeTab;
    const from = this.current;
    if (from.route.path === route.path && same(from.params, p)) return;
    const to: Entry = { key: keySeq++, route, params: p };
    this.stacks[tab] = [...this.stacks[tab], to];
    history.pushState({ ao: this.stacks[tab].length - 1 }, '', hrefFor(route.path, p));
    this.event = { type: 'push', tab, from, to };
    track(route);
  }

  /** Pop the top page. `gesture` = the swipe already animated it out. */
  back(gesture = false) {
    if (this.depth === 0) return;
    if (history.state?.ao > 0) {
      this.#pendingGesture = gesture;
      history.back();
    } else {
      this.#pop(gesture);
      history.replaceState({ ao: this.depth }, '', this.#href(this.current));
    }
  }

  #pendingGesture = false;

  #pop(gesture: boolean) {
    const tab = this.activeTab;
    const s = this.stacks[tab];
    if (s.length < 2) return;
    const from = s[s.length - 1];
    const to = s[s.length - 2];
    this.leaving = gesture ? null : from;
    this.stacks[tab] = s.slice(0, -1);
    this.event = { type: 'pop', tab, from, to, gesture };
  }

  finishLeave() {
    this.leaving = null;
  }

  popToRoot() {
    const tab = this.activeTab;
    const s = this.stacks[tab];
    if (s.length < 2) return;
    const from = s[s.length - 1];
    this.stacks[tab] = [s[0], from];
    this.#pop(false);
    history.replaceState({ ao: 0 }, '', this.#href(this.current));
  }

  /** Switch tab; switching to the active tab pops to its root. */
  tab(id: TabId) {
    if (id === 'miner' && !caps.has('miner')) id = 'home';
    if (id === this.activeTab) {
      this.popToRoot();
      return;
    }
    const from = this.activeTab;
    this.activeTab = id;
    this.visited[id] = true;
    this.leaving = null;
    history.replaceState({ ao: this.depth }, '', this.#href(this.current));
    this.event = { type: 'tab', from, to: id };
  }

  replace(path: string, params: Record<string, string> = {}) {
    const route = findRoute(path) ?? NOT_FOUND;
    if (route.cap === 'miner' && !caps.has('miner')) {
      history.replaceState({ ao: 0 }, '', hrefFor('home'));
      return this.#fromUrl(false);
    }
    const tab = this.activeTab;
    const s = this.stacks[tab];
    this.stacks[tab] = [...s.slice(0, -1), { key: keySeq++, route, params }];
    history.replaceState({ ao: s.length - 1 }, '', hrefFor(route.path, params));
    this.event = { type: 'replace', tab };
  }

  /** Reconcile state with the URL (initial load, back/forward, manual hash edits, href links). */
  #fromUrl(initial: boolean): void {
    const { path, params } = parseHash();
    const gesture = this.#pendingGesture;
    this.#pendingGesture = false;
    if (!path) {
      history.replaceState({ ao: 0 }, '', hrefFor('home'));
      return this.#fromUrl(initial);
    }
    const route = findRoute(path) ?? NOT_FOUND;
    if (route.cap === 'miner' && !caps.has('miner')) {
      history.replaceState({ ao: 0 }, '', hrefFor('home'));
      return this.#fromUrl(false);
    }
    const s = this.stack;
    // back to the previous entry → pop (tab roots match by path: their params are one-shot)
    if (s.length > 1) {
      const prev = s[s.length - 2];
      if (prev.route.path === route.path && (prev.route.tab || same(prev.params, params))) {
        this.#pop(gesture);
        // the root's history entry may still carry its one-shot params: don't replay them on reload
        if (prev.route.tab && has(params)) history.replaceState(history.state, '', this.#href(prev));
        return;
      }
    }
    // already showing it
    const cur = this.current;
    if (cur.route.path === route.path) {
      if (cur.route.tab) {
        if (has(params)) this.#setRootParams(cur.route.tab, params);
        return;
      }
      if (same(cur.params, params)) return;
    }

    if (route.tab) {
      if (has(params)) this.#setRootParams(route.tab, params);
      if (route.tab !== this.activeTab) {
        const from = this.activeTab;
        this.activeTab = route.tab;
        this.visited[route.tab] = true;
        this.stacks[route.tab] = [this.stacks[route.tab][0]];
        if (!initial) this.event = { type: 'tab', from, to: route.tab };
      } else this.popToRoot();
      if (initial) history.replaceState({ ao: 0 }, '', location.hash);
      return;
    }
    // somewhere deeper in the current stack (forward/back across several entries)
    const idx = s.findIndex((e) => e.route.path === route.path && JSON.stringify(e.params) === JSON.stringify(params));
    if (idx >= 0) {
      this.stacks[this.activeTab] = s.slice(0, idx + 2);
      this.#pop(false);
      return;
    }
    if (initial) {
      // deep link: build [tab root, page]
      const tab = route.public ? this.activeTab : (route.homeTab ?? (route.path.startsWith('settings') ? 'more' : 'more'));
      this.activeTab = tab;
      this.visited[tab] = true;
      const rootEntry = this.stacks[tab][0];
      // parent pages by path ('performance/profiles' → 'performance', 'miner/config/thermal' → 'miner/config'),
      // so the back button reads (and goes to) the parent instead of the tab root
      const extra: Entry[] = ancestors(route.path)
        .filter((r) => r.path !== rootEntry.route.path && !r.tab)
        .map((r) => ({ key: keySeq++, route: r, params: {} }));
      this.stacks[tab] = [rootEntry, ...extra, { key: keySeq++, route, params }];
      history.replaceState({ ao: 0 }, '', hrefFor(rootEntry.route.path));
      for (let i = 0; i < extra.length; i++) history.pushState({ ao: i + 1 }, '', hrefFor(extra[i].route.path));
      history.pushState({ ao: this.stacks[tab].length - 1 }, '', hrefFor(route.path, params));
      track(route);
      return;
    }
    // a link (href) to a new page → push (pushState already happened via the hash change)
    const from = this.current;
    const to: Entry = { key: keySeq++, route, params };
    this.stacks[this.activeTab] = [...s, to];
    history.replaceState({ ao: this.stacks[this.activeTab].length - 1 }, '', location.hash);
    this.event = { type: 'push', tab: this.activeTab, from, to };
    track(route);
  }
}

export const nav = new Router();

// Dev: editing routes.ts (or anything this module imports) re-evaluates it, and components pick up a
// brand-new, never-started router sitting on the Home tab. Hand over: stop the old one, start the
// new one from the current URL so deep links (`#/assistant?thread=…`) survive hot updates.
if (import.meta.hot) {
  const hot = import.meta.hot;
  if (hot.data.started) queueMicrotask(() => nav.start());
  hot.dispose((data) => {
    data.started = nav.started;
    nav.stop();
  });
}
export { ROUTES, TABS };
