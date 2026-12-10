// Mock for Input: fake /stream/input socket, monitors.
import type { SocketLike } from '$lib/core/transport';
import { EXT, publish, sleep, sseText, type Body, type MockAction, type MockRaw, type MockRoute, type MockSocketFactory } from '$lib/mock/ext';
import * as sim from '$lib/mock/sim';
import { S } from '$lib/mock/sim';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const later = (fn: () => void, ms = 60) => setTimeout(fn, ms);

class InputSocket implements SocketLike {
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  constructor() {
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.(new Event('open'));
    }, 160);
  }
  send(raw: string) {
    if (this.readyState !== 1) return;
    try {
      const m = JSON.parse(raw) as { type?: string };
      if (m.type === 'ping') queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: '{"type":"pong"}' })));
    } catch {
      /* ignore */
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close', { code: 1000 }));
  }
}

export const routes: MockRoute[] = [
  ['GET', /^\/screen\/monitors$/, () => ({ monitors: [{ index: 0, name: 'Built-in Display', x: 0, y: 0, width: 2560, height: 1600, primary: true }, { index: 1, name: 'DELL U2723QE', x: 2560, y: 0, width: 3840, height: 2160, primary: false }] })],
  ['POST', /^\/input\/(text|key)$/, () => ({ ok: true })],
  ['POST', /^\/input$/, () => ({ ok: true })],
];
export const sockets: MockSocketFactory[] = [[/\/stream\/input/, () => new InputSocket()]];
