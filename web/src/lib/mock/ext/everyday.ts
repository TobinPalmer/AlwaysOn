// Mock data for the "everyday" pages: Files, Updates (packages), VPN, Send to PC, Weather, Calendar.
// Each page's mock lives in `pages/everyday/mock/<page>.ts` (one owner per file); this merges them.

import type { MockExt } from '$lib/mock/ext';
import { ext as files } from '$pages/everyday/mock/files';
import { ext as packages } from '$pages/everyday/mock/packages';
import { ext as vpn } from '$pages/everyday/mock/vpn';
import { ext as notify } from '$pages/everyday/mock/notify';
import { ext as weather } from '$pages/everyday/mock/weather';
import { ext as calendar } from '$pages/everyday/mock/calendar';

const all: MockExt[] = [files, packages, vpn, notify, weather, calendar];

export const routes = all.flatMap((m) => m.routes ?? []);
export const raw = all.flatMap((m) => m.raw ?? []);
export const topics = Object.assign({}, ...all.map((m) => m.topics ?? {}));
export const cadence = Object.assign({}, ...all.map((m) => m.cadence ?? {}));
export const actions = all.flatMap((m) => m.actions ?? []);
export const sockets = all.flatMap((m) => m.sockets ?? []);
export const caps = Object.assign({}, ...all.map((m) => m.caps ?? {}));
export const ask = Object.assign({}, ...all.map((m) => m.ask ?? {}));
