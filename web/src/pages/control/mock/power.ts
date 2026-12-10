// Mock for Power: scheduling, keep-awake.
import type { PowerOp, PowerState } from '$lib/types/system';
import { EXT, publish, sleep, sseText, type Body, type MockAction, type MockRaw, type MockRoute, type MockSocketFactory } from '$lib/mock/ext';
import * as sim from '$lib/mock/sim';
import { S } from '$lib/mock/sim';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const later = (fn: () => void, ms = 60) => setTimeout(fn, ms);

let awakeDisplay = false;
function power(): PowerState {
  const base = sim.power();
  return {
    ...base,
    scheduled: S.scheduled ? { ...S.scheduled, in_s: Math.max(0, Math.round((S.scheduled.at_ms - Date.now()) / 1000)) } : null,
    keep_awake: { ...base.keep_awake, display: S.keepAwake && awakeDisplay },
  };
}
function powerOp(op: PowerOp, b: Body) {
  const delay = Number(b.delay_s ?? 0);
  if (delay > 0) {
    if (delay > 7 * 86400) throw new Error('Pick a time within 7 days');
    S.scheduled = { action: op, at_ms: Date.now() + delay * 1000, in_s: delay };
    later(() => publish('power'));
    return { ...power(), ok: true };
  }
  return { ok: true, action: op, scheduled: false };
}

export const topics = { power };
export const routes: MockRoute[] = [
  ['GET', /^\/power$/, () => power()],
  ['POST', /^\/power\/(lock|sleep|hibernate|display_off|restart|shutdown|logout)$/, (b, m) => powerOp(m[1] as PowerOp, b)],
  ['POST', /^\/power\/cancel$/, () => ((S.scheduled = null), later(() => publish('power')), power())],
  ['POST', /^\/power\/keep-awake$/, (b) => {
    S.keepAwake = !!b.enabled;
    S.keepAwakeSince = S.keepAwake ? Date.now() : null;
    S.keepAwakeUntil = S.keepAwake && b.minutes ? Date.now() + Number(b.minutes) * 60e3 : null;
    awakeDisplay = S.keepAwake && !!b.display;
    later(() => publish('power'));
    return power();
  }],
];
