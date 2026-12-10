// Alert inbox state shared by the tab bar (More badge), More, Settings › Notifications and the Alerts page.
// Alerts = warning/error timeline entries (GET /timeline?level=warning,error + live `timeline` emits).
// "Read" is per phone: the newest alert timestamp this phone has seen, kept in localStorage
// (the agent has no per-device ack yet — backend gap).
//
// "Needs attention" is ONE number used everywhere (More tab badge, More's Alerts row, Inbox header):
//   unread warning/error alerts + pending security/critical updates.
// Routine updates never count (the tab shows a quiet dot for them; the Updates row shows the total).

import { getTimeline, needsAttention } from '$lib/core/timeline';
import { on } from '$lib/core/live.svelte.js';
import type { TimelineEntry } from '$lib/types/core';
import type { PackagesTopic, PackageUpdate } from '$lib/types/packages';
import type { IconName } from '$lib/ui/icons';

const KEY = 'ao.inbox.seen';
const DAY = 86_400_000;

function readSeen(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    if (v > 0) return v;
  } catch {
    /* private mode */
  }
  // first launch: treat the last day as new so the inbox isn't empty-but-silent
  return Date.now() - DAY;
}

class Inbox {
  /** newest alert ts this phone has seen */
  seen = $state(readSeen());
  /** unread warning/error alerts (ts > seen), capped at 99 */
  unread = $state(0);
  /** any error among the unread */
  urgent = $state(false);
  /** newest unread alert that isn't about package updates (those have their own row), or null */
  top = $state.raw<TimelineEntry | null>(null);
  #loading: Promise<void> | null = null;
  #last = 0;
  #watchers = 0;
  #unwatch: (() => void) | null = null;

  /** Refresh the unread count (coalesced; at most every 20 s unless forced). */
  refresh(force = false): Promise<void> {
    if (this.#loading) return this.#loading;
    if (!force && Date.now() - this.#last < 20_000) return Promise.resolve();
    this.#loading = getTimeline({ level: ['warning', 'error'], since: this.seen, limit: 100 })
      .then((es) => {
        const fresh = es.filter((e) => e.ts > this.seen && needsAttention(e.level));
        this.unread = Math.min(99, fresh.length);
        this.urgent = fresh.some((e) => e.level === 'error');
        this.top = fresh.filter((e) => e.source !== 'packages').sort((a, b) => b.ts - a.ts)[0] ?? null;
        this.#last = Date.now();
      })
      .catch(() => {})
      .finally(() => (this.#loading = null));
    return this.#loading;
  }

  /** Mark everything up to `ts` as read. */
  markSeen(ts = Date.now()) {
    if (ts <= this.seen) return;
    this.seen = ts;
    this.unread = 0;
    this.urgent = false;
    this.top = null;
    try {
      localStorage.setItem(KEY, String(ts));
    } catch {
      /* private mode */
    }
  }

  /**
   * Live: bump the count when the PC raises a new warning/error. Returns unsubscribe.
   * Ref-counted: the tab bar, More and Settings may all watch at once without double counting.
   */
  watch(): () => void {
    if (this.#watchers++ === 0) {
      this.#unwatch = on<TimelineEntry>('timeline', (d) => {
        if (!d || !needsAttention(d.level) || d.ts <= this.seen) return;
        this.unread = Math.min(99, this.unread + 1);
        if (d.level === 'error') this.urgent = true;
        if (d.source !== 'packages' && (!this.top || d.ts >= this.top.ts)) this.top = d;
      });
    }
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (--this.#watchers === 0) {
        this.#unwatch?.();
        this.#unwatch = null;
      }
    };
  }
}

export const inbox = new Inbox();

// ------------------------------------------------------------------ needs attention
const SECURITY = /secur|critical|cve-|\bsecurity\b/i;
/** Security/critical package update (by source, detail or name). */
export const isSecurityUpdate = (u: PackageUpdate) => SECURITY.test(`${u.source ?? ''} ${u.detail ?? ''} ${u.name}`);
/** Pending security/critical updates in a `packages` topic value. */
export function securityUpdates(pkg: PackagesTopic | undefined): number {
  if (!pkg?.total_updates) return 0;
  return (pkg.managers ?? []).reduce((n, m) => n + (m.updates ?? []).filter(isSecurityUpdate).length, 0);
}

export interface Attention {
  /** unread warning/error alerts */
  alerts: number;
  /** pending security/critical updates */
  security: number;
  /** alerts + security — the one badge number */
  total: number;
  /** plain-words breakdown, e.g. "3 alerts · 4 security updates" ('' when nothing) */
  summary: string;
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The single "needs attention" count (pass the live `packages` topic value, or undefined without the cap). */
export function attention(pkg: PackagesTopic | undefined): Attention {
  const alerts = inbox.unread;
  const security = securityUpdates(pkg);
  const parts = [alerts ? plural(alerts, 'unread alert') : '', security ? plural(security, 'security update') : ''].filter(Boolean);
  return { alerts, security, total: Math.min(99, alerts + security), summary: parts.join(' · ') };
}

/** Where an alert from a timeline source should take you. */
export const SOURCE_ROUTE: Record<string, string> = {
  miner: 'miner',
  packages: 'packages',
  network: 'network',
  battery: 'battery',
  power: 'power',
  perf: 'performance',
  processes: 'processes',
  camera: 'camera',
  mic: 'talkback',
  screen: 'screen',
  files: 'files',
  auth: 'settings/devices',
  agent: 'settings/agent',
  automations: 'automations',
  vpn: 'vpn',
  airpods: 'airpods',
};

export const SOURCE_LABEL: Record<string, string> = {
  miner: 'Miner',
  packages: 'Updates',
  network: 'Network',
  battery: 'Battery',
  power: 'Power',
  perf: 'Performance',
  processes: 'Processes',
  camera: 'Camera',
  mic: 'Microphone',
  screen: 'Screen',
  files: 'Files',
  auth: 'Security',
  agent: 'Agent',
  ai: 'Assistant',
  reliability: 'Reliability',
  automations: 'Automations',
  system: 'System',
};

export const SOURCE_ICON: Record<string, IconName> = {
  miner: 'pickaxe',
  packages: 'package',
  network: 'network',
  battery: 'battery',
  power: 'power',
  perf: 'gauge',
  processes: 'activity',
  camera: 'camera',
  mic: 'mic',
  screen: 'screen',
  files: 'folder',
  auth: 'shield',
  agent: 'server',
  ai: 'sparkle',
  reliability: 'warning',
  automations: 'automation',
  system: 'cpu',
};
