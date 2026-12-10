// POST with upload progress. `fetch` can't report upload progress (and Safari has no streaming
// request bodies), so the real agent gets an XMLHttpRequest; the mock transport, which only
// intercepts fetch, gets the normal api call with progress paced to a realistic Wi-Fi speed.

import { api, ApiError, getToken, url, type RequestOptions } from '$lib/core/api';
import { transport } from '$lib/core/transport';

export interface ProgressOptions {
  query?: RequestOptions['query'];
  signal?: AbortSignal;
  /** 0…1 */
  onprogress?: (fraction: number, sent: number, total: number) => void;
}

const sizeOf = (body: FormData | object): number => {
  if (body instanceof FormData) {
    let n = 0;
    for (const v of body.values()) n += typeof v === 'string' ? v.length : v.size;
    return n;
  }
  return JSON.stringify(body).length;
};

export async function postWithProgress<T>(path: string, body: FormData | object, opts: ProgressOptions = {}): Promise<T> {
  const total = Math.max(1, sizeOf(body));
  const report = (sent: number) => opts.onprogress?.(Math.min(1, sent / total), Math.min(sent, total), total);
  report(0);

  if (transport().kind === 'mock') {
    // ~5 MB/s (phone on home Wi-Fi), at least 700 ms so small items still show the bar move
    const ms = Math.max(700, (total / (5 * 1024 * 1024)) * 1000);
    const t0 = performance.now();
    const tick = setInterval(() => report(Math.min(0.94, (performance.now() - t0) / ms) * total), 80);
    try {
      const r = await api.post<T>(path, body, { query: opts.query, signal: opts.signal, timeoutMs: 0 });
      const left = ms - (performance.now() - t0);
      if (left > 0) await new Promise((res) => setTimeout(res, left));
      report(total);
      return r;
    } finally {
      clearInterval(tick);
    }
  }

  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url(path, opts.query));
    const tok = getToken();
    if (tok) xhr.setRequestHeader('Authorization', `Bearer ${tok}`);
    xhr.setRequestHeader('Accept', 'application/json');
    const isForm = body instanceof FormData;
    if (!isForm) xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.upload.onprogress = (e) => report(e.loaded);
    xhr.onload = () => {
      let j: { error?: string; code?: string } | null = null;
      try {
        j = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        /* not json */
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        report(total);
        resolve((j ?? { ok: true }) as T);
      } else {
        const code = (j?.code ?? (xhr.status === 404 ? 'not_found' : xhr.status === 501 ? 'unsupported' : xhr.status >= 500 ? 'internal' : 'bad_request')) as ApiError['code'];
        reject(new ApiError(xhr.status, code, j?.error ?? xhr.statusText ?? 'Upload failed', j ?? undefined));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, 'network', 'Can’t reach your PC'));
    xhr.onabort = () => reject(new ApiError(0, 'aborted', 'Cancelled'));
    opts.signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(isForm ? body : JSON.stringify(body));
  });
}
