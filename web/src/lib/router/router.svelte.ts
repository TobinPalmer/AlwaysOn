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

import { findRoute, ROUTES, TABS, type RouteDef, type TabId } from './routes';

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
    addEventListener('popstate', () => this.#fromUrl(false));
    addEventListener('hashchange', () => this.#fromUrl(false));
  }

  push(path: string, params: Record<string, string | number | undefined> = {}) {
    const route = findRoute(path) ?? NOT_FOUND;
    if (route.tab) return this.tab(route.tab);
    const p = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    const tab = this.activeTab;
    const from = this.current;
    if (from.route.path === route.path && JSON.stringify(from.params) === JSON.stringify(p)) return;
    const to: Entry = { key: keySeq++, route, params: p };
    this.stacks[tab] = [...this.stacks[tab], to];
    history.pushState({ ao: this.stacks[tab].length - 1 }, '', hrefFor(route.path, p));
    this.event = { type: 'push', tab, from, to };
  }

  /** Pop the top page. `gesture` = the swipe already animated it out. */
  back(gesture = false) {
    if (this.depth === 0) return;
    if (history.state?.ao > 0) {
      this.#pendingGesture = gesture;
      history.back();
    } else {
      this.#pop(gesture);
      history.replaceState({ ao: this.depth }, '', hrefFor(this.current.route.path, this.current.params));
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
    history.replaceState({ ao: 0 }, '', hrefFor(this.current.route.path, this.current.params));
  }

  tab(id: TabId) {
    if (id === this.activeTab) {
      this.popToRoot();
      return;
    }
    const from = this.activeTab;
    this.activeTab = id;
    this.visited[id] = true;
    this.leaving = null;
    const top = this.current;
    history.replaceState({ ao: this.depth }, '', hrefFor(top.route.path, top.params));
    this.event = { type: 'tab', from, to: id };
  }

  replace(path: string, params: Record<string, string> = {}) {
    const route = findRoute(path) ?? NOT_FOUND;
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
    const s = this.stack;
    // back to the previous entry → pop
    if (s.length > 1) {
      const prev = s[s.length - 2];
      if (prev.route.path === route.path && JSON.stringify(prev.params) === JSON.stringify(params)) {
        this.#pop(gesture);
        return;
      }
    }
    // already showing it
    const cur = this.current;
    if (cur.route.path === route.path && JSON.stringify(cur.params) === JSON.stringify(params)) return;

    if (route.tab) {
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
      const extra: Entry[] = [];
      if (route.path.startsWith('settings/')) extra.push({ key: keySeq++, route: findRoute('settings')!, params: {} });
      this.stacks[tab] = [rootEntry, ...extra, { key: keySeq++, route, params }];
      history.replaceState({ ao: 0 }, '', hrefFor(rootEntry.route.path));
      for (let i = 0; i < extra.length; i++) history.pushState({ ao: i + 1 }, '', hrefFor(extra[i].route.path));
      history.pushState({ ao: this.stacks[tab].length - 1 }, '', hrefFor(route.path, params));
      return;
    }
    // a link (href) to a new page → push (pushState already happened via the hash change)
    const from = this.current;
    const to: Entry = { key: keySeq++, route, params };
    this.stacks[this.activeTab] = [...s, to];
    history.replaceState({ ao: this.stacks[this.activeTab].length - 1 }, '', location.hash);
    this.event = { type: 'push', tab: this.activeTab, from, to };
  }
}

export const nav = new Router();
export { ROUTES, TABS };
