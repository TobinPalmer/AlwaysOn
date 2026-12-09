// Typed fetch client for /api/v1. Token from localStorage (Bearer) with the HttpOnly cookie as a
// fallback; typed errors; retries for idempotent requests on network errors / 5xx.

import type { ErrorCode } from '$lib/types/core';
import { transport } from './transport';

export const BASE = '/api/v1';
const TOKEN_KEY = 'ao.token';

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | 'network' | 'timeout' | 'aborted';
  readonly body?: unknown;
  constructor(status: number, code: ApiError['code'], message: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
  /** The feature isn't available on this PC (HTTP 501) — hide/disable it instead of erroring. */
  get unsupported() {
    return this.code === 'unsupported';
  }
  get unauthorized() {
    return this.code === 'unauthorized';
  }
  get offline() {
    return this.code === 'network' || this.code === 'timeout';
  }
}

type Listener = (e: ApiError) => void;
const unauthorizedListeners = new Set<Listener>();
/** Called whenever any request returns 401 (auth store uses it to route to pairing). */
export function onUnauthorized(fn: Listener) {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  signal?: AbortSignal;
  /** Retries on network errors / 5xx (default 2 for GET, 0 otherwise). */
  retries?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** Return the raw Response (streams, blobs). */
  raw?: boolean;
}

export function url(path: string, query?: RequestOptions['query']): string {
  let u = path.startsWith('http') || path.startsWith('/api') ? path : BASE + (path.startsWith('/') ? path : '/' + path);
  if (query) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) q.set(k, String(v));
    const s = q.toString();
    if (s) u += (u.includes('?') ? '&' : '?') + s;
  }
  return u;
}

/** URL usable in <img src> / <video src> / WebSocket (token in the query, since headers aren't possible). */
export function authedUrl(path: string, query?: RequestOptions['query']): string {
  const t = getToken();
  return url(path, t ? { ...query, token: t } : query);
}

function headers(extra?: Record<string, string>, json = false): Headers {
  const h = new Headers(extra);
  const t = getToken();
  if (t) h.set('Authorization', `Bearer ${t}`);
  if (json) h.set('Content-Type', 'application/json');
  h.set('Accept', 'application/json');
  return h;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function request<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET');
  const retries = opts.retries ?? (method === 'GET' ? 2 : 0);
  const isJson = opts.body !== undefined && !(opts.body instanceof FormData) && !(opts.body instanceof Blob);
  let attempt = 0;
  for (;;) {
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = opts.timeoutMs !== 0 ? setTimeout(() => ctl.abort('timeout'), opts.timeoutMs ?? 15000) : 0;
    try {
      const res = await transport().fetch(url(path, opts.query), {
        method,
        headers: headers(opts.headers, isJson),
        body: isJson ? JSON.stringify(opts.body) : (opts.body as BodyInit | undefined),
        credentials: 'same-origin',
        signal: ctl.signal,
      });
      if (!res.ok) {
        let body: { error?: string; code?: ErrorCode } | undefined;
        try {
          body = await res.json();
        } catch {
          /* not json */
        }
        const code: ErrorCode =
          body?.code ??
          (res.status === 401 ? 'unauthorized' : res.status === 404 ? 'not_found' : res.status === 501 ? 'unsupported' : res.status === 409 ? 'conflict' : res.status >= 500 ? 'internal' : 'bad_request');
        const err = new ApiError(res.status, code, body?.error ?? res.statusText ?? 'Request failed', body);
        if (code === 'unauthorized') unauthorizedListeners.forEach((f) => f(err));
        if (res.status >= 500 && res.status !== 501 && attempt < retries) throw err;
        throw Object.assign(err, { final: true });
      }
      if (opts.raw) return res as unknown as T;
      if (res.status === 204) return undefined as T;
      const ct = res.headers.get('content-type') ?? '';
      return (ct.includes('json') ? await res.json() : await res.text()) as T;
    } catch (e) {
      const final = (e as { final?: boolean }).final;
      let err: ApiError;
      if (e instanceof ApiError) err = e;
      else if (opts.signal?.aborted) err = new ApiError(0, 'aborted', 'Cancelled');
      else if (ctl.signal.aborted) err = new ApiError(0, 'timeout', 'Your PC took too long to answer');
      else err = new ApiError(0, 'network', "Can't reach your PC");
      if (final || err.code === 'aborted' || attempt >= retries) throw err;
      attempt++;
      await sleep(300 * 2 ** (attempt - 1) + Math.random() * 150);
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }
}

export const api = {
  get: <T>(path: string, opts?: Omit<RequestOptions, 'method' | 'body'>) => request<T>(path, { ...opts, method: 'GET' }),
  post: <T>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...opts, method: 'POST', body: body ?? {} }),
  put: <T>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...opts, method: 'PUT', body: body ?? {} }),
  patch: <T>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...opts, method: 'PATCH', body: body ?? {} }),
  del: <T>(path: string, opts?: Omit<RequestOptions, 'method' | 'body'>) => request<T>(path, { ...opts, method: 'DELETE' }),
};
