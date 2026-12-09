// Server-Sent Events over POST (EventSource can't POST or send headers): fetch + ReadableStream.
//
//   for await (const ev of sse('/ai/ask', { question })) { ev.event; ev.data; ev.json }

import { request } from './api';

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
  /** `data` parsed as JSON when it is JSON, else undefined */
  json?: unknown;
}

export async function* sse(path: string, body: unknown, opts: { signal?: AbortSignal } = {}): AsyncGenerator<SseEvent> {
  const res = await request<Response>(path, {
    method: 'POST',
    body,
    raw: true,
    signal: opts.signal,
    timeoutMs: 0,
    headers: { Accept: 'text/event-stream' },
  });
  const ct = res.headers.get('content-type') ?? '';
  if (!res.body || !ct.includes('event-stream')) {
    // Non-streaming fallback: a plain JSON / text answer.
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      /* text */
    }
    yield { event: 'message', data: text, json };
    yield { event: 'done', data: '' };
    return;
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  let event = 'message';
  let data: string[] = [];
  let id: string | undefined;
  const flush = (): SseEvent | null => {
    if (!data.length) {
      event = 'message';
      return null;
    }
    const d = data.join('\n');
    let json: unknown;
    if (d[0] === '{' || d[0] === '[' || d[0] === '"') {
      try {
        json = JSON.parse(d);
      } catch {
        /* not json */
      }
    }
    const ev: SseEvent = { event, data: d, id, json };
    event = 'message';
    data = [];
    return ev;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let nl: number;
      while ((nl = buf.search(/\r\n|\r|\n/)) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + (buf[nl] === '\r' && buf[nl + 1] === '\n' ? 2 : 1));
        if (line === '') {
          const ev = flush();
          if (ev) yield ev;
          continue;
        }
        if (line[0] === ':') continue;
        const i = line.indexOf(':');
        const field = i < 0 ? line : line.slice(0, i);
        let val = i < 0 ? '' : line.slice(i + 1);
        if (val[0] === ' ') val = val.slice(1);
        if (field === 'event') event = val;
        else if (field === 'data') data.push(val);
        else if (field === 'id') id = val;
      }
    }
    const ev = flush();
    if (ev) yield ev;
  } finally {
    reader.releaseLock();
  }
}
