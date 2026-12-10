// Mock extensions: each feature area drops a file in `lib/mock/ext/<area>.ts` exporting any of the
// fields of `MockExt` below. They're merged automatically (import.meta.glob) so page authors never
// need to edit index.ts / sim.ts and can work in parallel without conflicts.
//
//   export const routes: MockRoute[] = [['GET', /^\/processes$/, () => ({ processes: [...] })]];
//   export const topics = { 'network.speedtest': () => ({...}) };
//   export const cadence = { 'camera': 0 };            // ms between publishes (multiple of 2000), 0 = never
//   export const actions = [{ id: 'process.kill', title: 'Kill', args: null, dangerous: true, run: (a) => ({ok:true}) }];
//   export const raw = [['POST', /^\/ai\/chat$/, (body, init) => new Response(stream)]];   // SSE / binary
//   export const sockets = [[/\/stream\/camera/, (url) => new MyFakeSocket(url)]];        // WS streams
//   export const caps = { wol: true };
//
// Helpers for extension authors are exported from here too (publish, sleep, fail, sse, S).

import type { SocketLike } from '$lib/core/transport';
import type { ActionSpec } from '$lib/types/core';
import type { Proposal } from '$lib/types/ai';

export type Body = Record<string, unknown>;
export type Handler = (body: Body, m: RegExpMatchArray, q: URLSearchParams) => unknown | Promise<unknown>;
export type MockRoute = [method: string, re: RegExp, handler: Handler];
export type RawHandler = (body: Body, init: RequestInit, m: RegExpMatchArray, q: URLSearchParams) => Response | Promise<Response>;
export type MockRaw = [method: string, re: RegExp, handler: RawHandler];
export type MockAction = ActionSpec & { run?: (a: Body) => unknown };
export type MockSocketFactory = [re: RegExp, make: (url: string) => SocketLike];

export interface MockExt {
  routes?: MockRoute[];
  raw?: MockRaw[];
  topics?: Record<string, () => unknown>;
  cadence?: Record<string, number>;
  actions?: MockAction[];
  sockets?: MockSocketFactory[];
  caps?: Record<string, boolean>;
  /** Mock `/ai/ask` answers by topic prefix (longest prefix wins), e.g. `{ 'miner.optimize': (b) => '…' }`. */
  ask?: Record<string, (body: Body) => string>;
  /** Mock `/ai/ask` proposals by topic prefix (longest prefix wins) — sent as the SSE `actions` event. */
  askActions?: Record<string, (body: Body) => Proposal[]>;
}

const mods = import.meta.glob<MockExt>('./ext/*.ts', { eager: true });
export const EXT: Required<MockExt> = { routes: [], raw: [], topics: {}, cadence: {}, actions: [], sockets: [], caps: {}, ask: {}, askActions: {} };
for (const m of Object.values(mods)) {
  EXT.routes.push(...(m.routes ?? []));
  EXT.raw.push(...(m.raw ?? []));
  Object.assign(EXT.topics, m.topics ?? {});
  Object.assign(EXT.cadence, m.cadence ?? {});
  EXT.actions.push(...(m.actions ?? []));
  EXT.sockets.push(...(m.sockets ?? []));
  Object.assign(EXT.caps, m.caps ?? {});
  Object.assign(EXT.ask, m.ask ?? {});
  Object.assign(EXT.askActions, m.askActions ?? {});
}

// ---------------------------------------------------------------- helpers for extension files

// ---------------------------------------------------------------- shared proposal registry
// One store for every mock AI proposal (assistant chat, /ai/command, /ai/ask, process insight,
// vision, automation drafts…) so the confirm/reject endpoints find them all. It lives on
// globalThis so ext/assistant.ts (`registerProposal`) and index.ts share it regardless of load order.

const G = globalThis as unknown as { __aoProposals?: Map<string, Proposal> };
export const proposals: Map<string, Proposal> = (G.__aoProposals ??= new Map());
let propSeq = 1;

const isProposal = (v: unknown): v is Proposal =>
  !!v && typeof v === 'object' && typeof (v as Proposal).action === 'string' && 'proposal_id' in (v as object);

/** Store one proposal (an empty/missing id gets one) so /ai/actions/confirm can run it. */
export function registerProposal<P extends Proposal>(p: P): P {
  if (!p.proposal_id) p.proposal_id = `px${propSeq++}${Math.random().toString(36).slice(2, 6)}`;
  p.status ??= 'proposed';
  p.created_ms ??= Date.now();
  proposals.set(p.proposal_id, p);
  return p;
}

/**
 * Register every proposal found in a reply: a proposal, an array of them, or an object with
 * `actions` / `executed` / `proposal` / `proposals` (checked one level deep). Mutates objects
 * missing an id so the id the client sees is the one stored. Returns the value for chaining.
 */
export function rememberProposals<T>(v: T): T {
  const visit = (x: unknown, depth: number) => {
    if (!x || typeof x !== 'object' || depth > 2) return;
    if (Array.isArray(x)) return x.forEach((y) => visit(y, depth));
    if (isProposal(x)) return void (proposals.has(x.proposal_id) || registerProposal(x));
    const o = x as Record<string, unknown>;
    for (const k of ['actions', 'executed', 'proposal', 'proposals']) if (k in o) visit(o[k], depth + 1);
  };
  visit(v, 0);
  return v;
}

export class HttpError {
  constructor(
    readonly status: number,
    readonly error: string,
    readonly code: string,
  ) {}
}
export const fail = (status: number, error: string, code = status === 501 ? 'unsupported' : status === 404 ? 'not_found' : status === 401 ? 'unauthorized' : status === 409 ? 'conflict' : 'bad_request'): never => {
  throw new HttpError(status, error, code);
};

export const sleep = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      rej(new DOMException('Aborted', 'AbortError'));
    });
  });

/** Push a topic value to every subscribed mock socket (set by index.ts). */
export let publish: (topic: string, data?: unknown) => void = () => {};
export function _setPublish(f: typeof publish) {
  publish = f;
}

/** Build an SSE Response from an async generator of [event, data] pairs. */
export function sse(gen: (signal?: AbortSignal | null) => AsyncGenerator<[string, unknown]>, signal?: AbortSignal | null): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(ctl) {
      try {
        for await (const [event, data] of gen(signal)) {
          rememberProposals(data); // so streamed `actions` can be confirmed
          ctl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        }
      } catch {
        /* aborted */
      }
      try {
        ctl.close();
      } catch {
        /* closed */
      }
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

/** Stream text word-by-word as `delta` events then `done` (the shape ao-ai uses). */
export function sseText(text: string, signal?: AbortSignal | null, extra: Record<string, unknown> = {}): Response {
  return sse(async function* (sig) {
    yield ['meta', { request_id: 'r' + Date.now(), model: 'gemini-3.8-flash-medium', ...extra }];
    await sleep(420, sig);
    const words = text.match(/\S+\s*/g) ?? [text];
    for (let i = 0; i < words.length; i += 2) {
      yield ['delta', { text: words.slice(i, i + 2).join('') }];
      await sleep(25 + Math.random() * 35, sig);
    }
    yield ['done', { text, model: 'gemini-3.8-flash-medium', latency_ms: 1800, warm: true, actions: [] }];
  }, signal);
}
