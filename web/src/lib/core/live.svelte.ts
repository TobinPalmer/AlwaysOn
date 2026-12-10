// Live hub client over /api/v1/ws: ref-counted topic subscriptions, auto-reconnect with backoff,
// connection status, last-known values cached to localStorage for instant first paint.
//
//   const sys = topic<SystemTopic>('system');   // in a component (or any reactive context)
//   sys.value      -> latest data (undefined until first frame), reactive
//   sys.ts         -> server timestamp of the latest frame
//   sys.stale      -> true while disconnected / value came from the offline cache
//
//   on('alert', (d) => ...)  // event topics (emit-only, not cached); returns unsubscribe

import { createSubscriber } from 'svelte/reactivity';
import type { WsFrame } from '$lib/types/core';
import { wsUrl } from './api';
import { transport, type SocketLike } from './transport';

export type ConnStatus = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline';

const CACHE_KEY = 'ao.live-cache';
const CACHE_TOPICS = new Set(['system', 'perf', 'media', 'audio', 'display', 'miner', 'packages', 'weather', 'calendar', 'ai.briefing', 'network', 'camera', 'mic', 'screen', 'vpn', 'airpods', 'usage.ai']);

class Hub {
  status = $state<ConnStatus>('idle');
  /** ms timestamp of the last frame from the server */
  lastFrame = $state(0);
  attempts = $state(0);

  #ws: SocketLike | null = null;
  #refs = new Map<string, number>();
  #listeners = new Map<string, Set<(d: unknown, ts: number, topic: string) => void>>();
  #topics = new Map<string, Topic<unknown>>();
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #pingTimer: ReturnType<typeof setInterval> | undefined;
  #started = false;
  #cacheTimer: ReturnType<typeof setTimeout> | undefined;
  #cache: Record<string, { d: unknown; ts: number }> = {};
  /** localStorage key of the active computer's offline cache (`ao.live-cache` = the serving agent). */
  #cacheKey = CACHE_KEY;

  constructor() {
    this.#cache = this.#load();
  }

  #load(): Record<string, { d: unknown; ts: number }> {
    try {
      return JSON.parse(localStorage.getItem(this.#cacheKey) || '{}');
    } catch {
      return {};
    }
  }

  /**
   * Switch computers (lib/core/computers): drop the socket, flush the old computer's cache, re-seed
   * every topic from the new computer's cache (instant, honest-stale paint) and reconnect.
   */
  switchTo(cacheKey: string) {
    if (cacheKey === this.#cacheKey) return;
    this.#flush();
    this.#cacheKey = cacheKey;
    this.#cache = this.#load();
    for (const [name, t] of this.#topics) {
      const c = this.#cache[name];
      if (c) t._seed(c.d, c.ts);
      else t._clear();
    }
    clearTimeout(this.#retryTimer);
    clearInterval(this.#pingTimer);
    const ws = this.#ws;
    this.#ws = null;
    ws?.close();
    this.lastFrame = 0;
    this.attempts = 0;
    if (this.#started) this.connect(true);
  }

  #flush() {
    if (!this.#cacheTimer) return;
    clearTimeout(this.#cacheTimer);
    this.#cacheTimer = undefined;
    try {
      localStorage.setItem(this.#cacheKey, JSON.stringify(this.#cache));
    } catch {
      /* quota */
    }
  }

  start() {
    if (this.#started) return;
    this.#started = true;
    const kick = () => {
      if (document.visibilityState === 'visible' && this.status !== 'live' && this.status !== 'connecting') this.connect(true);
    };
    document.addEventListener('visibilitychange', kick);
    addEventListener('pageshow', kick);
    addEventListener('online', () => this.connect(true));
    addEventListener('offline', () => {
      this.status = 'offline';
      this.#ws?.close();
    });
    this.connect();
  }

  stop() {
    this.#started = false;
    clearTimeout(this.#retryTimer);
    clearInterval(this.#pingTimer);
    const ws = this.#ws;
    this.#ws = null;
    ws?.close();
    this.status = 'idle';
  }

  /** (Re)connect now. `reset` clears the backoff. */
  connect(reset = false) {
    if (!this.#started) return;
    if (reset) this.attempts = 0;
    clearTimeout(this.#retryTimer);
    if (this.#ws && (this.#ws.readyState === 0 || this.#ws.readyState === 1)) {
      if (!reset) return;
      // a foregrounded iOS app often holds a dead socket: verify with a ping, the watchdog closes it
      this.#send({ op: 'ping' });
      return;
    }
    this.status = this.attempts === 0 && this.lastFrame === 0 ? 'connecting' : 'reconnecting';
    const ws_url = wsUrl('/ws');
    let ws: SocketLike;
    try {
      ws = transport().socket(ws_url);
    } catch {
      this.#scheduleRetry();
      return;
    }
    this.#ws = ws;
    ws.onopen = () => {
      if (this.#ws !== ws) return;
      this.attempts = 0;
      this.status = 'live';
      this.lastFrame = Date.now();
      const topics = [...this.#refs.keys()];
      if (topics.length) this.#send({ op: 'sub', topics });
      clearInterval(this.#pingTimer);
      this.#pingTimer = setInterval(() => {
        if (Date.now() - this.lastFrame > 45_000) ws.close();
        else this.#send({ op: 'ping' });
      }, 20_000);
    };
    ws.onmessage = (ev) => {
      if (this.#ws !== ws) return;
      this.lastFrame = Date.now();
      let f: WsFrame;
      try {
        f = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (f.t === 'pong') return;
      this.#deliver(f.t, f.d, f.ts ?? Date.now());
    };
    ws.onclose = () => {
      if (this.#ws !== ws) return;
      this.#ws = null;
      clearInterval(this.#pingTimer);
      this.#scheduleRetry();
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  #scheduleRetry() {
    if (!this.#started) return;
    this.attempts++;
    this.status = navigator.onLine === false || this.attempts > 6 ? 'offline' : 'reconnecting';
    const base = Math.min(10_000, 400 * 2 ** Math.min(this.attempts - 1, 5));
    this.#retryTimer = setTimeout(() => this.connect(), base * (0.75 + Math.random() * 0.5));
  }

  #send(msg: unknown) {
    if (this.#ws?.readyState === 1) this.#ws.send(JSON.stringify(msg));
  }

  #deliver(topic: string, d: unknown, ts: number) {
    const t = this.#topics.get(topic);
    t?._set(d, ts);
    if (CACHE_TOPICS.has(topic)) {
      this.#cache[topic] = { d, ts };
      this.#persistSoon();
    }
    for (const [pattern, set] of this.#listeners) {
      if (pattern === '*' || pattern === topic || topic.startsWith(pattern + '.')) for (const fn of set) fn(d, ts, topic);
    }
  }

  #persistSoon() {
    if (this.#cacheTimer || transport().kind === 'mock') return; // never mix simulated data into the real cache
    this.#cacheTimer = setTimeout(() => {
      this.#cacheTimer = undefined;
      try {
        localStorage.setItem(this.#cacheKey, JSON.stringify(this.#cache));
      } catch {
        /* quota */
      }
    }, 5000);
  }

  ref(name: string) {
    const n = (this.#refs.get(name) ?? 0) + 1;
    this.#refs.set(name, n);
    if (n === 1) this.#send({ op: 'sub', topics: [name] });
  }

  unref(name: string) {
    const n = (this.#refs.get(name) ?? 1) - 1;
    if (n <= 0) {
      this.#refs.delete(name);
      // keep the latest value (instant paint when coming back), just stop the stream
      this.#send({ op: 'unsub', topics: [name] });
    } else this.#refs.set(name, n);
  }

  topic<T>(name: string): Topic<T> {
    let t = this.#topics.get(name) as Topic<T> | undefined;
    if (!t) {
      t = new Topic<T>(name, this);
      const c = this.#cache[name];
      if (c) t._seed(c.d as T, c.ts);
      this.#topics.set(name, t as Topic<unknown>);
    }
    return t;
  }

  on<T = unknown>(pattern: string, fn: (d: T, ts: number, topic: string) => void): () => void {
    let set = this.#listeners.get(pattern);
    if (!set) this.#listeners.set(pattern, (set = new Set()));
    set.add(fn as (d: unknown, ts: number, topic: string) => void);
    this.ref(pattern);
    return () => {
      set!.delete(fn as (d: unknown, ts: number, topic: string) => void);
      this.unref(pattern);
    };
  }

  /** Inject a frame locally (optimistic updates; mock layer). */
  inject(topic: string, d: unknown) {
    this.#deliver(topic, d, Date.now());
  }
}

export class Topic<T> {
  readonly name: string;
  #value = $state.raw<T | undefined>(undefined);
  #ts = $state(0);
  #fromCache = $state(false);
  #subscribe: () => void;
  #hub: Hub;

  constructor(name: string, hub: Hub) {
    this.name = name;
    this.#hub = hub;
    this.#subscribe = createSubscriber(() => {
      hub.ref(name);
      return () => hub.unref(name);
    });
  }

  get value(): T | undefined {
    this.#subscribe();
    return this.#value;
  }
  get ts(): number {
    this.#subscribe();
    return this.#ts;
  }
  /** Value may be outdated (offline / from cache). Show it dimmed, never blank. */
  get stale(): boolean {
    this.#subscribe();
    return this.#fromCache || this.#hub.status !== 'live';
  }
  /** Locally patch the value (optimistic UI). The next server frame wins. */
  patch(fn: (v: T) => T) {
    if (this.#value === undefined) return;
    this.#value = fn(this.#value);
  }

  _set(d: T, ts: number) {
    this.#value = d;
    this.#ts = ts;
    this.#fromCache = false;
  }
  _seed(d: T, ts: number) {
    this.#value = d;
    this.#ts = ts;
    this.#fromCache = true;
  }
  /** Computer switched and the new one has nothing cached for this topic. */
  _clear() {
    this.#value = undefined;
    this.#ts = 0;
    this.#fromCache = true;
  }
}

export const hub = new Hub();
export const topic = <T>(name: string) => hub.topic<T>(name);
export const on = <T = unknown>(pattern: string, fn: (d: T, ts: number, topic: string) => void) => hub.on<T>(pattern, fn);
