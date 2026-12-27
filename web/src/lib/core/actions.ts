// Actions registry helpers (GET /api/v1/actions, POST /api/v1/actions/{id}).
//
//   await runAction('power.lock')
//   await runAction('audio.set_volume', { volume: 0.4 }, { silent: true })
//   optimistic({ apply: () => t.patch(...), rollback: () => t.patch(...), run: () => runAction(...) })

import type { ActionResult, ActionSpec } from '$lib/types/core';
import { api, ApiError, getTarget } from './api';
import { haptic } from './haptics';
import { toast } from './toast.svelte.js';
import { caps } from './session.svelte.js';

export interface RunOptions {
  /** Don't toast on errors (caller handles them). */
  silent?: boolean;
  /** Toast this message on success. */
  success?: string;
  signal?: AbortSignal;
}

export async function runAction<T = unknown>(id: string, args: Record<string, unknown> = {}, opts: RunOptions = {}): Promise<T | undefined> {
  if (id.startsWith('miner.') && (caps.isMac || (caps.known && !caps.has('miner')))) {
    const error = new Error('Mining is disabled on this computer.');
    if (!opts.silent) toast.error(error);
    throw error;
  }
  try {
    const res = await api.post<ActionResult<T>>(`/actions/${encodeURIComponent(id)}`, args, { signal: opts.signal });
    if (opts.success) toast.success(opts.success);
    return res?.result;
  } catch (e) {
    if (!opts.silent && !(e instanceof ApiError && e.code === 'aborted')) {
      toast.error(e);
    }
    throw e;
  }
}

let cachedTarget: ReturnType<typeof getTarget>;
let specsCache: Promise<ActionSpec[]> | null = null;
const available = (spec: ActionSpec) => !spec.id.startsWith('miner.') || (!caps.isMac && (!caps.known || caps.has('miner')));
export function listActions(force = false): Promise<ActionSpec[]> {
  const target = getTarget();
  if (!specsCache || force || target !== cachedTarget) {
    cachedTarget = target;
    specsCache = api
      .get<{ actions: ActionSpec[] }>('/actions')
      .then((r) => r.actions ?? [])
      .catch((e) => {
        if (target === cachedTarget) specsCache = null;
        throw e;
      });
  }
  return specsCache.then((specs) => target === getTarget() ? specs.filter(available) : []);
}

/**
 * Optimistic update: apply immediately, run the request, roll back + toast on failure.
 * Use for toggles and sliders (they should feel instant).
 */
export async function optimistic<T>(o: {
  apply: () => void;
  rollback: () => void;
  run: () => Promise<T>;
  errorMessage?: string;
}): Promise<T | undefined> {
  o.apply();
  try {
    return await o.run();
  } catch (e) {
    o.rollback();
    haptic('error');
    if (!(e instanceof ApiError && e.code === 'aborted')) toast.error(o.errorMessage ?? e);
    return undefined;
  }
}

/** Coalesce rapid calls (slider drags) into at most one in-flight + one trailing request. */
export function coalesce<A extends unknown[]>(fn: (...args: A) => Promise<unknown>, minIntervalMs = 120) {
  let pending: A | null = null;
  let busy = false;
  let last = 0;
  const pump = async () => {
    if (busy || !pending) return;
    const wait = last + minIntervalMs - Date.now();
    if (wait > 0) {
      setTimeout(pump, wait);
      return;
    }
    busy = true;
    const args = pending;
    pending = null;
    last = Date.now();
    try {
      await fn(...args);
    } catch {
      /* caller-level handling */
    } finally {
      busy = false;
      if (pending) pump();
    }
  };
  return (...args: A) => {
    pending = args;
    pump();
  };
}
