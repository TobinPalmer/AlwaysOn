// The single seam between the app and "the agent". Real mode uses fetch/WebSocket; mock mode swaps in
// a simulated agent (lib/mock) behind the exact same interfaces, so pages never know the difference.

export interface SocketLike {
  readonly readyState: number;
  onopen: ((ev: Event) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface Transport {
  kind: 'real' | 'mock';
  fetch(input: string, init?: RequestInit): Promise<Response>;
  socket(url: string): SocketLike;
}

const real: Transport = {
  kind: 'real',
  fetch: (input, init) => fetch(input, init),
  socket: (url) => new WebSocket(url),
};

let current: Transport = real;

export function transport(): Transport {
  return current;
}

export function useTransport(t: Transport) {
  current = t;
}

const MOCK_KEY = 'ao.mock';

/** `?mock=1` (search or hash query) turns the simulated agent on for this tab; `?mock=0` turns it off. */
export function mockRequested(): boolean | null {
  const q = new URLSearchParams(location.search);
  const hq = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const v = q.get('mock') ?? hq.get('mock');
  if (v === '1' || v === 'true') {
    sessionStorage.setItem(MOCK_KEY, '1');
    return true;
  }
  if (v === '0' || v === 'false') {
    sessionStorage.removeItem(MOCK_KEY);
    return false;
  }
  return sessionStorage.getItem(MOCK_KEY) === '1' ? true : null;
}

/** Decide real vs mock at boot. In dev, fall back to mock when no agent answers quickly. */
export async function chooseTransport(): Promise<Transport['kind']> {
  let want = mockRequested();
  if (want === null && import.meta.env.DEV) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 900);
      const res = await fetch('/api/v1/health', { signal: ctl.signal });
      clearTimeout(t);
      want = !res.ok;
    } catch {
      want = true;
    }
  }
  if (want) {
    const [{ createMockTransport }, { withMockComputers }] = await Promise.all([import('../mock'), import('../mock/computers')]);
    useTransport(withMockComputers(createMockTransport()));
    return 'mock';
  }
  return 'real';
}
