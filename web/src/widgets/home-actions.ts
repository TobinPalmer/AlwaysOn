// Client-built actions shared by Home widgets (Briefing chips, Updates widget, Up Next chip).
//
//   await scheduleUpdatesTonight()   → one automation "Install updates tonight" at 03:00 tomorrow
//   await upgradeAllNow()            → POST /packages/upgrade_all (dangerous: confirm with HoldButton first)
//
// BACKEND GAP: there is no one-shot schedule trigger, so "tonight" is a schedule automation pinned to
// the next weekday at 03:00 (the user can delete it afterwards from Automations).

import { api } from '$lib/core/api';
import { runAction } from '$lib/core/actions';
import { runProposed, type ProposedAction } from '$lib/core/ai';

const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export const TONIGHT_AT = '3:00 AM';

export async function scheduleUpdatesTonight(): Promise<unknown> {
  const d = new Date();
  // 03:00 belongs to "tonight" = the early hours of tomorrow (or today when it's before 3am)
  if (d.getHours() >= 3) d.setDate(d.getDate() + 1);
  return api.post('/automations', {
    name: 'Install updates tonight',
    description: 'Created from Home. Runs every package manager upgrade at 3:00 AM.',
    enabled: true,
    trigger: { type: 'schedule', time: '03:00', weekdays: [DOW[d.getDay()]] },
    actions: [{ action: 'packages.upgrade_all', args: {} }],
    allow_dangerous: true,
    notify: true,
  });
}

export async function upgradeAllNow(): Promise<unknown> {
  try {
    return await api.post('/packages/upgrade_all', {});
  } catch (e) {
    // agents without the REST route still expose the action
    if ((e as { status?: number }).status === 404) return runAction('packages.upgrade_all', {}, { silent: true });
    throw e;
  }
}

/** ProposalChips runner: client-side chip ids map to multi-step calls, everything else → runProposed. */
export function homeRunner(a: ProposedAction): Promise<unknown> {
  if (a.id === 'updates-tonight') return scheduleUpdatesTonight();
  if (a.id === 'updates-now') return upgradeAllNow();
  return runProposed(a);
}
