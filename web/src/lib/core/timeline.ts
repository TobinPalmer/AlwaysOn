// Timeline + severity helpers. The agent sends `{entries:[...]}` with level `warning`;
// older agents (and the old mock) sent a bare array and `warn`. These accept both.

import { api } from './api';
import type { Level, TimelineEntry, TimelineResponse } from '$lib/types/core';

/** Canonical severity (no `warn`). */
export type Severity = Exclude<Level, 'warn'>;

/** Fold any level spelling into `info|success|warning|error` (unknown → info). */
export function normLevel(l: string | null | undefined): Severity {
  switch (l) {
    case 'warning':
    case 'warn':
      return 'warning';
    case 'error':
    case 'critical':
    case 'fatal':
      return 'error';
    case 'success':
    case 'ok':
      return 'success';
    default:
      return 'info';
  }
}

/** warning or error. */
export const needsAttention = (l: string | null | undefined) => {
  const s = normLevel(l);
  return s === 'warning' || s === 'error';
};

/** UI tone for a level (Badge/ListRow/Card tints). */
export const levelTone = (l: string | null | undefined): 'neutral' | 'good' | 'warn' | 'bad' =>
  ({ info: 'neutral', success: 'good', warning: 'warn', error: 'bad' } as const)[normLevel(l)];

/** Normalise a `/timeline` reply (array or `{entries}`) into entries with canonical levels. */
export function timelineEntries(r: TimelineResponse | TimelineEntry[] | null | undefined): (TimelineEntry & { level: Severity })[] {
  const list = Array.isArray(r) ? r : (r?.entries ?? []);
  return list.map((e) => ({ ...e, level: normLevel(e.level) }));
}

export interface TimelineQuery {
  limit?: number;
  since?: number;
  before?: number;
  /** Comma list or array. */
  source?: string | string[];
  level?: string | string[];
  q?: string;
}

/** GET /timeline, newest first, levels normalised. */
export async function getTimeline(query: TimelineQuery = {}, signal?: AbortSignal) {
  const qs: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(query)) {
    if (v == null || v === '') continue;
    qs[k] = Array.isArray(v) ? v.join(',') : v;
  }
  const r = await api.get<TimelineResponse | TimelineEntry[]>('/timeline', { query: qs, signal });
  return timelineEntries(r);
}
