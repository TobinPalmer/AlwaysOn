// Mock extension for the monitor area (System, Processes, Battery, Network, Timeline).
// Each page's mock lives next to the page in `pages/monitor/mock/<page>.ts`; this file only merges
// them into the shape ext.ts expects (see ../ext.ts).

import type { Body, MockExt } from '../ext';
import type { Proposal } from '$lib/types/ai';
import * as system from '$pages/monitor/mock/system';
import * as processes from '$pages/monitor/mock/processes';
import * as battery from '$pages/monitor/mock/battery';
import * as network from '$pages/monitor/mock/network';
import * as timeline from '$pages/monitor/mock/timeline';

/** Page modules may also export `askActions`: proposals for `/ai/ask` by topic prefix (longest wins).
 *  Not yet consumed by ext.ts/index.ts (shared change requested); merged here so it lights up then. */
type Part = MockExt & { askActions?: Record<string, (body: Body) => Proposal[]> };
const parts: Part[] = [system, processes, battery, network, timeline];

export const routes = parts.flatMap((p) => p.routes ?? []);
export const raw = parts.flatMap((p) => p.raw ?? []);
export const actions = parts.flatMap((p) => p.actions ?? []);
export const sockets = parts.flatMap((p) => p.sockets ?? []);
export const topics = Object.assign({}, ...parts.map((p) => p.topics ?? {})) as Record<string, () => unknown>;
export const cadence = Object.assign({}, ...parts.map((p) => p.cadence ?? {})) as Record<string, number>;
export const caps = Object.assign({}, ...parts.map((p) => p.caps ?? {})) as Record<string, boolean>;
export const ask = Object.assign({}, ...parts.map((p) => p.ask ?? {})) as NonNullable<MockExt['ask']>;
export const askActions = Object.assign({}, ...parts.map((p) => p.askActions ?? {})) as Record<string, (body: Body) => Proposal[]>;
