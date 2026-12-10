// Lazy page loading with a cache so revisits (and pushes after a prefetch) render synchronously.
import type { Component } from 'svelte';
import { findRoute, type PageProps, type RouteDef } from './routes';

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
