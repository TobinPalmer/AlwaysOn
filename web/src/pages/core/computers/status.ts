// Presentation helpers shared by the Computers screen, its cards and the sidebar.
import { computers, platformName, type Computer, type ComputerStatus, type Summary } from '$lib/core/computers.svelte.js';
import { hub } from '$lib/core/live.svelte.js';
import { ago } from '$lib/core/format';

export type Tone = 'good' | 'warn' | 'bad' | 'neutral';

export interface Presence {
  tone: Tone;
  /** "Online" / "Offline" / "Checking…" / "Needs pairing" */
  label: string;
  online: boolean;
  /** "Last seen 12 min ago" (offline), null otherwise */
  seen: string | null;
}

/** Reachability of `c`, preferring the live socket for the computer on screen. */
export function presence(c: Computer, now = Date.now()): Presence {
  const st: ComputerStatus | undefined = computers.status[c.id];
  const active = c.id === computers.activeId && !computers.overview;
  const seen = c.lastSeen ? `Last seen ${ago(c.lastSeen, Math.max(now, c.lastSeen))}` : 'Not seen yet';
  if (st?.state === 'unpaired') return { tone: 'warn', label: 'Needs pairing', online: false, seen: null };
  if (active && hub.status === 'live') return { tone: 'good', label: 'Online', online: true, seen: null };
  if (st?.state === 'online') return { tone: 'good', label: 'Online', online: true, seen: null };
  if (st?.state === 'offline') return { tone: 'neutral', label: 'Offline', online: false, seen };
  return { tone: 'neutral', label: 'Checking…', online: false, seen: null };
}

/** Seconds without keyboard/mouse input that still count as someone at the computer. */
const IN_USE_S = 120;

/**
 * Is someone at it? From `/summary.idle_s` (null on Linux / older agents → null).
 * "In use" under two minutes idle, else "Idle 14m" / "Idle 2h 5m".
 */
export function activity(s: Summary | undefined): { label: string; inUse: boolean } | null {
  const idle = s?.idle_s;
  if (idle == null || !Number.isFinite(idle)) return null;
  if (idle < IN_USE_S) return { label: 'In use', inUse: true };
  const m = Math.floor(idle / 60);
  const label = m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${Math.floor(m / 1440)}d`;
  return { label: `Idle ${label}`, inUse: false };
}

/** "macOS · Laptop" */
export function kindLine(c: Computer): string {
  const form = c.form === 'desktop' ? 'Desktop' : c.form === 'laptop' ? 'Laptop' : null;
  return [platformName(c.platform), form].filter(Boolean).join(' · ');
}

/** "macbook-pro.tail4c2e.ts.net" */
export function hostOf(c: Computer): string {
  try {
    return new URL(c.url).host;
  } catch {
    return c.url;
  }
}
