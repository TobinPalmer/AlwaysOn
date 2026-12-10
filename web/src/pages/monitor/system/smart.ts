// Drive health in plain language, shared by the Storage card rows and the SMART sheet so both say the
// same thing. The drive's own SMART verdict often still says "passed" while reallocated sectors or a
// worn-out NAND already deserve a look, so those raise the level too.

import type { IconName } from '$lib/ui/icons';
import type { DiskX } from './types';

export type HealthLevel = 'healthy' | 'warning' | 'failing';

export interface Health {
  level: HealthLevel;
  label: string;
  color: string;
  icon: IconName;
  /** reasons the level was raised ("12 reallocated sectors"), empty when healthy */
  why: string[];
  /** one plain-language line: "Healthy · 3% of rated writes used" */
  verdict: string;
  /** what to do about it, only when it isn't healthy */
  advice: string | null;
}

const LEVEL = {
  healthy: { label: 'Healthy', color: 'var(--good)', icon: 'check-circle' },
  warning: { label: 'Needs attention', color: 'var(--warn)', icon: 'warning' },
  failing: { label: 'Failing', color: 'var(--bad)', icon: 'error' },
} as const satisfies Record<HealthLevel, { label: string; color: string; icon: IconName }>;

/** wear above this is worth a look (NVMe "Percentage Used" estimates life from rated writes) */
export const WEAR_WARN = 80;

export function healthOf(d: DiskX): Health | null {
  const m = d.smart;
  if (!m) return null;
  const why: string[] = [];
  if (m.reallocated != null && m.reallocated > 0) why.push(`${m.reallocated.toLocaleString()} reallocated sector${m.reallocated === 1 ? '' : 's'}`);
  if (m.wear_pct != null && m.wear_pct > WEAR_WARN) why.push(`${m.wear_pct}% of rated writes used`);
  const level: HealthLevel = m.status === 'failing' ? 'failing' : m.status === 'warning' || why.length ? 'warning' : 'healthy';
  const base = LEVEL[level];
  let verdict: string;
  if (level === 'healthy') verdict = m.wear_pct != null ? `${base.label} · ${m.wear_pct}% of rated writes used` : base.label;
  else verdict = [base.label, ...(why.length ? why : ['SMART reports a problem'])].join(' · ');
  const advice =
    level === 'failing'
      ? 'Back up this drive now and replace it. It can stop working without further warning.'
      : level === 'warning'
        ? 'Still working, but wearing out. Keep a current backup of anything important and plan a replacement.'
        : null;
  return { level, ...base, why, verdict, advice };
}
