// ?mock=1 multi-computer simulation: wraps the single simulated agent (Zephyrus, served from this
// origin) so a few tailnet origins answer as other AlwaysOn computers with their own identity and
// capabilities. Only the identity/telemetry endpoints are rewritten; everything else is delegated to
// the base mock so every page still works on the simulated Mac.
//
//   https://macbook-pro.tail4c2e.ts.net  paired MacBook Pro (Apple M3 Pro, battery, no miner/fans/dGPU)
//   https://macbook-air.tail4c2e.ts.net  unpaired MacBook Air (shows up in Add Computer discovery)
//   https://homelab.tail4c2e.ts.net      unpaired Linux box (discovery)
//
// `?offline=mac` (or `zephyrus`, `air`, `homelab`) makes that computer unreachable, for screenshots of
// the honest offline state. Persisted for the tab session; `?offline=` clears it.
// Putting a sibling to sleep (POST /power/sleep) takes it offline until it's woken: POST /network/wol
// from another computer with its MAC brings it back a few seconds later (or it wakes after 5 min).
// POST /vpn/tailscale/ping on any computer answers for the siblings' tailnet names.

import type { SocketLike, Transport } from '$lib/core/transport';
import type { SystemSample } from '$lib/types/system';

type Profile = 'zephyrus' | 'mac' | 'air' | 'homelab';

const TAILNET = 'tail4c2e.ts.net';
const HOSTS: Record<string, Profile> = {
  [`macbook-pro.${TAILNET}`]: 'mac',
  [`macbook-air.${TAILNET}`]: 'air',
  [`homelab.${TAILNET}`]: 'homelab',
};

const GiB = 2 ** 30;
const OFFLINE_KEY = 'ao.mock.offline';
const T0 = Date.now();

function offlineSet(): Set<Profile> {
  const q = new URLSearchParams(location.search);
  const hq = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const v = q.get('offline') ?? hq.get('offline');
  if (v !== null) {
    if (v) sessionStorage.setItem(OFFLINE_KEY, v);
    else sessionStorage.removeItem(OFFLINE_KEY);
  }
  const raw = sessionStorage.getItem(OFFLINE_KEY) ?? '';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .map((s) => (s === 'macbook' || s === 'macbook-pro' ? 'mac' : s === 'macbook-air' ? 'air' : s === 'windows' || s === 'pc' ? 'zephyrus' : s))
      .filter((s): s is Profile => ['zephyrus', 'mac', 'air', 'homelab'].includes(s)),
  );
}

interface Identity {
  name: string;
  hostname: string;
  platform: 'windows' | 'macos' | 'linux';
  machine_id: string;
  addr: string;
}

const ID: Record<Profile, Identity> = {
  zephyrus: { name: 'Zephyrus', hostname: 'ZEPHYRUS-G16', platform: 'windows', machine_id: '6f1c2a9e-zephyrus', addr: '192.168.1.23' },
  mac: { name: 'MacBook Pro', hostname: 'Tobins-MacBook-Pro', platform: 'macos', machine_id: 'b3e0d4c1-macbook', addr: '192.168.1.42' },
  air: { name: 'MacBook Air', hostname: 'Tobins-MacBook-Air', platform: 'macos', machine_id: '91aa07f2-air', addr: '192.168.1.57' },
  homelab: { name: 'homelab', hostname: 'homelab', platform: 'linux', machine_id: '0c5d33e8-homelab', addr: '192.168.1.10' },
};

const MAC_CAPS_OFF = ['miner', 'fans', 'fan_curves', 'gpu_mode', 'perf', 'gpu', 'charge_limit', 'airpods', 'wsl'];
const LINUX_CAPS_OFF = ['miner', 'battery', 'charge_limit', 'gpu_mode', 'perf', 'fan_curves', 'airpods', 'camera', 'mic', 'talkback', 'brightness'];

const wobble = (period: number, amp: number) => Math.sin((Date.now() - T0) / period) * amp;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** The simulated Mac: Apple silicon, unified memory, on battery, quiet. */
function macSystem(s: SystemSample, air = false): SystemSample {
  const usage = round1(Math.max(3, s.cpu.usage * 0.55 + wobble(9000, 3)));
  const cores = air ? 8 : 12;
  const total = (air ? 16 : 36) * GiB;
  const memPct = round1((air ? 58 : 64) + wobble(20000, 2));
  // ~1% per 6 minutes, from 82% when the demo started
  const pct = Math.max(12, Math.round((air ? 47 : 82) - (Date.now() - T0) / 360_000));
  return {
    ...s,
    cpu: { usage, per_core: Array.from({ length: cores }, (_, i) => round1(Math.max(0, usage + (i < 4 ? 8 : -4) + wobble(3000 + i * 700, 6)))), freq_mhz: 3200, name: air ? 'Apple M2' : 'Apple M3 Pro', cores, threads: cores, temp_c: Math.round((air ? 41 : 46) + usage * 0.2) },
    mem: { used: Math.round(total * (memPct / 100)), total, available: Math.round(total * (1 - memPct / 100)), percent: memPct, swap_used: 0.6 * GiB, swap_total: 2 * GiB },
    gpu: [],
    disks: [{ name: 'Macintosh HD', mount: '/', used: (air ? 188 : 412) * GiB, total: (air ? 460 : 994) * GiB, fs: 'apfs', removable: false, read_bytes_s: Math.round(Math.abs(wobble(4000, 1.2e6))), write_bytes_s: Math.round(Math.abs(wobble(5000, 4e5))) }],
    battery: {
      percent: pct,
      state: air ? 'charging' : 'discharging',
      plugged: air,
      time_to_empty_s: air ? null : Math.round(pct * 230),
      time_to_full_s: air ? Math.round((100 - pct) * 80) : null,
      power_w: air ? 28 : round1(7.8 + usage * 0.12),
      health_pct: air ? 91 : 96,
      cycles: air ? 412 : 87,
      design_wh: air ? 52.6 : 72.4,
      full_wh: air ? 47.9 : 69.5,
      energy_wh: round1(((air ? 47.9 : 69.5) * pct) / 100),
      voltage_v: 12.6,
      temp_c: 30,
      vendor: 'Apple',
      model: air ? 'bq40z651' : 'bq40z755',
    },
    fans: [],
    uptime_s: Math.round((air ? 11 : 3.2) * 86400 + (Date.now() - T0) / 1000),
    process_count: air ? 402 : 588,
    load: { one: round1(usage / 12 + 1.1), five: round1(usage / 12 + 1.4), fifteen: 1.6 },
    // the Pro is being typed on; the Air on the sofa was last touched a while ago
    idle_s: air ? 2460 + Math.round((Date.now() - T0) / 1000) : Math.round(((Date.now() - T0) / 1000) % 45),
    top: {
      cpu: [
        { pid: 812, name: 'Xcode', cpu: round1(usage * 0.32), mem: 2.4 * GiB },
        { pid: 1290, name: 'Safari', cpu: round1(usage * 0.18), mem: 1.6 * GiB },
        { pid: 402, name: 'WindowServer', cpu: round1(usage * 0.12), mem: 0.5 * GiB },
        { pid: 2210, name: 'Music', cpu: 1.1, mem: 0.3 * GiB },
        { pid: 3301, name: 'Slack', cpu: 0.8, mem: 0.7 * GiB },
      ],
      mem: [
        { pid: 812, name: 'Xcode', cpu: round1(usage * 0.32), mem: 2.4 * GiB },
        { pid: 1290, name: 'Safari', cpu: round1(usage * 0.18), mem: 1.6 * GiB },
        { pid: 3301, name: 'Slack', cpu: 0.8, mem: 0.7 * GiB },
        { pid: 402, name: 'WindowServer', cpu: round1(usage * 0.12), mem: 0.5 * GiB },
        { pid: 2210, name: 'Music', cpu: 1.1, mem: 0.3 * GiB },
      ],
    },
  };
}

function linuxSystem(s: SystemSample): SystemSample {
  const usage = round1(Math.max(2, 9 + wobble(7000, 4)));
  return {
    ...s,
    cpu: { usage, per_core: Array.from({ length: 16 }, (_, i) => round1(Math.max(0, usage + wobble(2500 + i * 500, 5)))), freq_mhz: 3800, name: 'AMD Ryzen 7 5700G', cores: 8, threads: 16, temp_c: Math.round(44 + usage * 0.3) },
    mem: { used: 21 * GiB, total: 64 * GiB, available: 43 * GiB, percent: 32.8, swap_used: 0, swap_total: 8 * GiB },
    gpu: [],
    disks: [{ name: 'root', mount: '/', used: 1.4e12, total: 3.6e12, fs: 'ext4', removable: false }],
    battery: null,
    fans: [{ name: 'CPU', rpm: 840 }],
    uptime_s: Math.round(41 * 86400 + (Date.now() - T0) / 1000),
    load: { one: 0.6, five: 0.7, fifteen: 0.8 },
    idle_s: null,
    top: { cpu: [{ pid: 1442, name: 'jellyfin', cpu: 4.2, mem: 1.1 * GiB }, { pid: 991, name: 'dockerd', cpu: 1.3, mem: 0.4 * GiB }], mem: [{ pid: 1442, name: 'jellyfin', cpu: 4.2, mem: 1.1 * GiB }] },
  };
}

function transformSystem(p: Profile, s: SystemSample): SystemSample {
  return p === 'mac' ? macSystem(s) : p === 'air' ? macSystem(s, true) : p === 'homelab' ? linuxSystem(s) : s;
}

const DROPPED: Record<Profile, Set<string>> = {
  zephyrus: new Set(),
  mac: new Set(['miner', 'perf', 'airpods']),
  air: new Set(['miner', 'perf', 'airpods']),
  homelab: new Set(['miner', 'perf', 'airpods', 'media', 'audio', 'camera', 'mic']),
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Socket wrapper: rewrites frames for another computer (system → its hardware, drop miner...). */
class ProfileSocket implements SocketLike {
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  #inner: SocketLike | null;
  #state = 0;

  constructor(inner: SocketLike | null, profile: Profile) {
    this.#inner = inner;
    if (!inner) {
      // unreachable computer: fail like a real socket would
      setTimeout(() => {
        this.#state = 3;
        this.onerror?.(new Event('error'));
        this.onclose?.(new CloseEvent('close', { code: 1006 }));
      }, 900);
      return;
    }
    inner.onopen = (e) => this.onopen?.(e);
    inner.onclose = (e) => this.onclose?.(e);
    inner.onerror = (e) => this.onerror?.(e);
    inner.onmessage = (ev) => {
      let f: { t: string; d: unknown; ts?: number };
      try {
        f = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (DROPPED[profile].has(f.t)) return;
      if (f.t === 'system' && f.d) f = { ...f, d: transformSystem(profile, f.d as SystemSample) };
      this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(f) }));
    };
  }
  get readyState() {
    return this.#inner ? this.#inner.readyState : this.#state;
  }
  send(data: string) {
    this.#inner?.send(data);
  }
  close(code?: number, reason?: string) {
    if (this.#inner) this.#inner.close(code, reason);
    else this.#state = 3;
  }
}

export function withMockComputers(base: Transport): Transport {
  const offline = offlineSet();
  /** Siblings put to sleep from the phone: unreachable until this time (or a magic packet). */
  const asleep = new Map<Profile, number>();
  const down = (p: Profile) => offline.has(p) || (asleep.get(p) ?? 0) > Date.now();
  const MACS: Partial<Record<Profile, string>> = { zephyrus: '3c:7c:3f:1a:92:e4', mac: 'f4:d4:88:6a:10:3b' };
  const PEERS: Record<string, Profile> = { 'macbook-pro': 'mac', 'macbook-air': 'air', homelab: 'homelab', zephyrus: 'zephyrus' };

  /** `tailscale ping` from `from` to a sibling: direct on the LAN, one relayed. */
  async function tsPing(from: Profile, to: Profile) {
    const id = ID[to];
    const ip = `100.101.${to === 'mac' ? 9 : to === 'air' ? 12 : to === 'homelab' ? 3 : 1}.40`;
    if (down(to)) {
      await sleep(2600);
      return { id: to, ip, latency_ms: null, path: 'timeout', relay: null, endpoint: null };
    }
    await sleep(700 + Math.random() * 400);
    const relayed = to === 'homelab' || from === 'homelab';
    const base_ = relayed ? 38 : to === 'mac' || from === 'mac' ? 4 : 7;
    return { id: to, ip, latency_ms: Math.max(1, Math.round(base_ + Math.random() * base_ * 0.3)), path: relayed ? 'relay' : 'direct', relay: relayed ? 'sea' : null, endpoint: relayed ? null : `${id.addr}:41641` };
  }

  /** Shared by every profile: answers for siblings before falling through to the base mock. */
  async function common(p: Profile, method: string, path: string, init: RequestInit): Promise<Response | null> {
    if (method === 'POST' && path === '/vpn/tailscale/ping') {
      const b = JSON.parse(String(init.body ?? '{}'));
      const to = PEERS[String(b.id ?? '').toLowerCase()];
      if (to && to !== p) return json(await tsPing(p, to));
    }
    if (method === 'POST' && path === '/network/wol') {
      const b = JSON.parse(String(init.body ?? '{}'));
      const target = (Object.keys(MACS) as Profile[]).find((k) => MACS[k] === String(b.mac ?? '').toLowerCase());
      if (target && asleep.has(target)) setTimeout(() => asleep.delete(target), 6000);
    }
    if (method === 'POST' && path === '/find-pc' && p !== 'zephyrus') {
      // macOS / Linux agents speak and notify but can't flash windows (FlashWindowEx is Windows-only)
      await sleep(900);
      return json({ ok: true, spoke: true, notified: true, flashed: false, restore: { volume: 0.35, muted: p === 'air' } });
    }
    if (method === 'POST' && path === '/power/sleep' && p !== 'zephyrus') {
      setTimeout(() => asleep.set(p, Date.now() + 5 * 60_000), 600);
      return json({ ok: true, action: 'sleep', scheduled: false });
    }
    return null;
  }

  const profileOf = (input: string): Profile | null => {
    const u = new URL(input, location.origin);
    if (u.origin === location.origin) return 'zephyrus';
    return HOSTS[u.host] ?? null;
  };
  const baseGet = async (path: string) => (await base.fetch(`/api/v1${path}`)).json();

  async function summary(p: Profile) {
    const raw = (await baseGet('/system')) as SystemSample;
    const s = transformSystem(p, raw);
    const id = ID[p];
    const miner = p === 'zephyrus' ? await baseGet('/miner').catch(() => null) : null;
    const g = s.gpu[0];
    return {
      machine_id: id.machine_id,
      name: id.name,
      hostname: id.hostname,
      platform: id.platform,
      version: '0.9.0',
      started: Date.now() - 26 * 3600e3,
      uptime_s: s.uptime_s,
      idle_s: s.idle_s ?? null,
      cpu: { usage: s.cpu.usage, temp_c: s.cpu.temp_c, name: s.cpu.name },
      mem: { percent: s.mem.percent },
      gpu: g ? { name: g.name, usage: g.usage, temp_c: g.temp_c, power_w: g.power_w } : null,
      battery: s.battery ? { percent: s.battery.percent, state: s.battery.state, plugged: s.battery.plugged, time_to_empty_s: s.battery.time_to_empty_s, time_to_full_s: s.battery.time_to_full_s } : null,
      miner: miner
        ? {
            state: miner.state,
            message: miner.message ?? null,
            power_w: miner.power_w ?? null,
            coins: (miner.coins ?? []).map((c: { id: string; symbol: string; device: string; state: string; hashrate_text: string | null }) => ({ id: c.id, symbol: c.symbol, device: c.device, state: c.state, hashrate_text: c.hashrate_text })),
            net_daily_usd: miner.earnings?.net_daily_usd ?? null,
          }
        : null,
      mac: MACS[p] ?? null,
      wake: { macs: p === 'mac' ? [{ mac: 'f4:d4:88:6a:10:3b', kind: 'wifi', name: 'Wi-Fi' }] : p === 'zephyrus' ? [{ mac: '3c:7c:3f:1a:92:e4', kind: 'ethernet', name: 'Ethernet' }] : [], lan_ip: id.addr },
      caps: { miner: p === 'zephyrus', battery: !!s.battery, gpu: s.gpu.length > 0, wol: p !== 'air' },
      ts: Date.now(),
    };
  }

  return {
    kind: base.kind,
    async fetch(input, init = {}) {
      const p = profileOf(input);
      const u = new URL(input, location.origin);
      const path = u.pathname.replace(/^\/api\/v1/, '');
      if (!p) {
        await sleep(600);
        throw new TypeError('Failed to fetch');
      }
      if (down(p)) {
        await sleep(1200);
        throw new TypeError('Failed to fetch');
      }
      const id = ID[p];
      const method = (init.method ?? 'GET').toUpperCase();
      if (method === 'GET' && path === '/health') {
        await sleep(p === 'zephyrus' ? 60 : 140 + Math.random() * 120);
        return json({ ok: true, app: 'alwayson', version: '0.9.0', name: id.name, hostname: id.hostname, addr: id.addr, machine_id: id.machine_id, platform: id.platform });
      }
      const shared = await common(p, method, path, init);
      if (shared) return shared;
      if (p === 'zephyrus') {
        if (method === 'GET' && path === '/summary') return json(await summary(p));
        if (method === 'GET' && path === '/info') {
          const res = await base.fetch(input, init);
          if (!res.ok) return res;
          return json({ ...(await res.json()), machine_id: id.machine_id });
        }
        if (method === 'GET' && path === '/vpn/tailscale') {
          const res = await base.fetch(input, init);
          if (!res.ok) return res;
          const ts = await res.json();
          const mac = { id: 'n9', name: 'macbook-pro', os: 'macOS', ip: '100.101.9.40', online: !down('mac'), last_seen_ms: Date.now(), relay: null, exit_node_option: false, is_exit_node: false, rx_bytes: 4.2e9, tx_bytes: 1.1e9, dns: `macbook-pro.${TAILNET}` };
          return json({ ...ts, peers: [mac, ...(ts.peers ?? [])] });
        }
        return base.fetch(input, init);
      }
      // another computer: its own identity and hardware, the shared simulation for everything else
      await sleep(40 + Math.random() * 80); // a little extra tailnet latency
      const rel = `/api/v1${path}${u.search}`;
      if (method === 'GET' && path === '/summary') return json(await summary(p));
      if (method === 'GET' && path === '/info') {
        const res = await base.fetch(rel, init);
        if (!res.ok) return res;
        const info = await res.json();
        const caps = { ...info.caps };
        for (const c of p === 'homelab' ? LINUX_CAPS_OFF : MAC_CAPS_OFF) caps[c] = false;
        caps.battery = p !== 'homelab';
        return json({ ...info, name: id.name, hostname: id.hostname, os: id.platform, machine_id: id.machine_id, started: Date.now() - 3.2 * 86400e3, caps, wsl: { enabled: false } });
      }
      if (method === 'GET' && path === '/system') return json(transformSystem(p, (await baseGet('/system')) as SystemSample));
      if (method === 'GET' && path === '/system/static') {
        const st = await baseGet('/system/static');
        const mac = p === 'mac' || p === 'air';
        return json({
          ...st,
          hostname: id.hostname,
          os: mac ? { family: 'macos', name: 'macOS Tahoe', version: '26.1', build: '25B78', kernel: '25.1.0', arch: 'aarch64', wsl: false } : { family: 'linux', name: 'Ubuntu 24.04.1 LTS', version: '24.04', build: null, kernel: '6.8.0-49-generic', arch: 'x86_64', wsl: false },
          machine: mac ? { vendor: 'Apple', model: p === 'air' ? 'MacBook Air (M2, 2022)' : 'MacBook Pro (14-inch, M3 Pro, 2023)', family: p === 'air' ? 'Mac14,2' : 'Mac15,6', bios: null } : { vendor: 'ASRock', model: 'B550M Pro4', family: null, bios: 'P3.10' },
          cpu: mac ? { name: p === 'air' ? 'Apple M2' : 'Apple M3 Pro', vendor: 'Apple', cores: p === 'air' ? 8 : 12, threads: p === 'air' ? 8 : 12 } : { name: 'AMD Ryzen 7 5700G', vendor: 'AuthenticAMD', cores: 8, threads: 16 },
          memory: { total: (p === 'air' ? 16 : p === 'mac' ? 36 : 64) * GiB, swap_total: 2 * GiB },
          gpus: [],
        });
      }
      // pairing state of the simulated siblings must not touch the origin agent's mock session
      if (method === 'POST' && path === '/auth/logout') return json({ ok: true });
      if (method === 'POST' && path === '/pair/confirm') {
        await sleep(500);
        const b = JSON.parse(String(init.body ?? '{}'));
        const code = String(b.code ?? '');
        if (!/^\d{6}$/.test(code) || code === '000000') return json({ error: `That code didn't match. Check the code on ${id.name} and try again.`, code: 'bad_request' }, 400);
        return json({ token: `mock-token-${p}`, device_id: 'd_iphone', device: { id: 'd_iphone', name: String(b.device ?? 'iPhone') } });
      }
      if (path === '/miner' || path.startsWith('/miner/') || path === '/perf' || path.startsWith('/perf/') || path.startsWith('/fans')) {
        return json({ error: `Not supported on ${id.name}`, code: 'unsupported' }, 501);
      }
      return base.fetch(rel, init);
    },
    socket(url: string) {
      const p = profileOf(url.replace(/^ws/, 'http'));
      if (!p || down(p)) return new ProfileSocket(null, p ?? 'mac');
      if (p === 'zephyrus') return base.socket(url);
      const u = new URL(url.replace(/^ws/, 'http'));
      const local = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${u.pathname}${u.search}`;
      return new ProfileSocket(base.socket(local), p);
    },
  };
}
