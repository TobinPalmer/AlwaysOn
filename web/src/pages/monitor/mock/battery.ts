// Mock: battery (charge-limit REST route) and the battery AI answer.
// Helpers from $lib/mock/ext are only touched inside functions (ext.ts imports the monitor mock
// eagerly, so module-level use would hit the circular import).

import type { Body, MockRoute } from '$lib/mock/ext';
import { S, perf } from '$lib/mock/sim';
import * as X from '$lib/mock/ext';
import { addTimeline } from './timeline';

export const routes: MockRoute[] = [
  [
    'POST',
    /^\/perf\/charge-limit$/,
    (b) => {
      const limit = Number(b.limit);
      if (!Number.isFinite(limit) || limit < 20 || limit > 100) X.fail(400, 'limit must be 20–100');
      S.chargeLimit = Math.round(limit);
      if (S.battery > S.chargeLimit) S.battery = S.chargeLimit;
      X.publish('perf');
      X.publish('system');
      addTimeline('perf', 'info', `Charge limit set to ${S.chargeLimit}%`, 'ASUS battery care');
      return perf();
    },
  ],
];

export const ask: Record<string, (body: Body) => string> = {
  battery: () =>
    `Battery health is **94%** after 87 cycles — excellent for a laptop this age. It's holding at **${S.chargeLimit}%** because of the charge limit${S.chargeLimit <= 80 ? ", which is the single best thing you can do for longevity while you're mostly plugged in" : ''}.\n\n${S.chargeLimit > 80 ? 'If you rarely travel, set the limit back to **80%**.' : 'Switch to **100%** the night before a trip, then back again.'}`,
};
