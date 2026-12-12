// Lazy page loading with a cache so revisits (and pushes after a prefetch) render synchronously.
import type { Component } from 'svelte';
import { findRoute, ROUTES, type PageProps, type RouteDef } from './routes';

const cache = new Map<string, Component<PageProps>>();
const inflight = new Map<string, Promise<Component<PageProps> | null>>();

const errors = new Map<string, unknown>();

/** The error from the last failed load of this route's chunk (cleared when a retry starts). */
export function loadError(route: RouteDef): unknown {
  return errors.get(route.path);
}

export function cached(route: RouteDef): Component<PageProps> | undefined {
  return cache.get(route.path);
}

export function load(route: RouteDef): Promise<Component<PageProps> | null> {
  const hit = cache.get(route.path);
  if (hit) return Promise.resolve(hit);
  if (!route.load) return Promise.resolve(null);
  let p = inflight.get(route.path);
  if (!p) {
    errors.delete(route.path);
    p = route
      .load()
      .then((m) => {
        cache.set(route.path, m.default);
        return m.default;
      })
      .catch((e) => {
        console.error('page load failed', route.path, e);
        inflight.delete(route.path);
        errors.set(route.path, e);
        return null;
      });
    inflight.set(route.path, p);
  }
  return p;
}

/** Warm a page's chunk (called on press-down of links). */
export function preload(path: string) {
  const r = findRoute(path);
  if (r) void load(r);
}

/** Warm every tab root's chunk once the app is idle, one at a time, so switching tabs never shows the
 *  lazy-load skeleton. Skipped on Save-Data / 2G connections. Safe to call more than once. */
let tabsWarmed = false;
export function preloadTabs() {
  if (tabsWarmed || typeof window === 'undefined') return;
  tabsWarmed = true;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData || /2g/.test(conn?.effectiveType ?? '')) return;
  const idle = (fn: () => void) =>
    'requestIdleCallback' in window ? window.requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 1200);
  const queue = ROUTES.filter((r) => r.tab && r.load && !cache.has(r.path));
  const next = () => {
    const r = queue.shift();
    if (r) idle(() => void load(r).then(next));
  };
  idle(next);
}
