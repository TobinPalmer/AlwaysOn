// "Heard 14 min ago" → that moment on the camera: the motion clip covering it if the camera
// recorded one (Camera `?event=<id>`), otherwise the recorded-footage scrubber at that time
// (Camera `?scrub=<minutes ago>`; `at=<epoch ms>` rides along for an absolute seek once Camera
// supports it). Read-only use of the camera API (GET /camera/events).

import { api } from '$lib/core/api';
import { nav } from '$lib/router/router.svelte.js';
import type { CameraEvent } from '../camera/types';

/** a clip "covers" a sound when it was rolling within this slack of the sound */
const SLACK = 20_000;

export async function findClip(ts: number, signal?: AbortSignal): Promise<CameraEvent | null> {
  try {
    const r = await api.get<{ events: CameraEvent[] }>('/camera/events', { query: { limit: 50 }, signal, timeoutMs: 2500, retries: 0 });
    return r.events.find((e) => ts >= e.ts - SLACK && ts <= e.ts + e.duration_s * 1000 + SLACK) ?? null;
  } catch {
    return null;
  }
}

export async function openMoment(ts: number): Promise<void> {
  const clip = await findClip(ts);
  if (clip) nav.push('camera', { event: clip.id });
  else nav.push('camera', { scrub: Math.max(1, Math.round((Date.now() - ts) / 60_000)), at: ts });
}
