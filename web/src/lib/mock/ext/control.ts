// Mock data for the `control` area. Each page keeps its own mock module under
// `pages/control/mock/<page>.ts` (so page work stays isolated); this file just merges them.
import type { MockExt } from '$lib/mock/ext';
import * as perf from '$pages/control/mock/perf';
import * as power from '$pages/control/mock/power';
import * as apps from '$pages/control/mock/apps';
import * as input from '$pages/control/mock/input';
import * as clipboard from '$pages/control/mock/clipboard';
import * as shell from '$pages/control/mock/shell';
import * as extras from '$pages/control/mock/extras';

const mods: MockExt[] = [perf, power, apps, input, clipboard, shell, extras];
const merge = <K extends keyof MockExt>(k: K) => Object.assign({}, ...mods.map((m) => m[k] ?? {}));

export const routes = mods.flatMap((m) => m.routes ?? []);
export const raw = mods.flatMap((m) => m.raw ?? []);
export const actions = mods.flatMap((m) => m.actions ?? []);
export const sockets = mods.flatMap((m) => m.sockets ?? []);
export const topics = merge('topics');
export const cadence = merge('cadence');
export const caps = merge('caps');
export const ask = merge('ask');
