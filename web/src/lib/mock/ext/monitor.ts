// Mock extension for the monitor area (System, Processes, Battery, Network, Timeline).
// Adds what index.ts doesn't simulate: a realistic Windows process table (sort/filter/group/kill),
// LAN devices + ping + Wake-on-LAN, an animated speed test, the charge-limit REST route, a rich
// two-day timeline in the agent's `{entries}` shape, and SSE answers for process insight and the
// timeline digest. Helpers from ../ext are only touched inside functions (ext.ts imports this file
// eagerly, so module-level use would hit the circular import).

import type { Body, MockAction, MockRaw, MockRoute } from '../ext';
import type { ArpEntry, KillResult, NetworkStatus, PingResult, ProcGroup, ProcInfo, SpeedState } from '$lib/types/system';
import type { Proposal } from '$lib/types/ai';
import { S, network as baseNetwork, perf } from '../sim';
import * as X from '../ext';

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const now = () => Date.now();
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const lc = (s: string) => s.toLowerCase().replace(/\.exe$/, '');

// ------------------------------------------------------------------------------------------ processes

interface P {
  pid: number;
  parent: number | null;
  name: string;
  exe: string | null;
  user: string | null;
  /** relative CPU weight (scaled so the table sums to the live CPU %) */
  w: number;
  /** spikiness 0..1 */
  spike: number;
  mem: number;
  start: number | null;
  status: string;
}

const PROTECTED = new Set(['system', 'system idle process', 'registry', 'memory compression', 'secure system', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'lsaiso', 'fontdrvhost', 'dwm', 'svchost']);
const AGENT_PID = 18244;
const isProtected = (p: { pid: number; name: string }) =>
  p.pid <= 4 ? 'system process' : p.pid === AGENT_PID ? "that's the AlwaysOn agent itself" : PROTECTED.has(lc(p.name)) ? 'critical system process' : null;

const W = 'C:\\Windows\\System32\\';
const PF = 'C:\\Program Files\\';
const LA = 'C:\\Users\\tobin\\AppData\\Local\\';

let procs: P[] | null = null;
let nextPid = 30000;

function seedProcs(): P[] {
  const boot = now() - (3 * 86400 + 7 * 3600 + 22 * 60) * 1000;
  const out: P[] = [];
  let pid = 600;
  const add = (name: string, exe: string | null, user: string | null, w: number, memMb: number, o: { pid?: number; parent?: number | null; spike?: number; age?: number; n?: number; status?: string } = {}) => {
    const n = o.n ?? 1;
    const first = o.pid ?? (pid += 4 * Math.round(rnd(20, 90)));
    for (let i = 0; i < n; i++) {
      const id = i === 0 ? first : (pid += 4 * Math.round(rnd(3, 40)));
      out.push({
        pid: id,
        parent: i === 0 ? (o.parent ?? null) : first,
        name,
        exe,
        user,
        w: i === 0 ? w : w * rnd(0.15, 0.7),
        spike: o.spike ?? 0.2,
        mem: Math.round((i === 0 ? memMb : memMb * rnd(0.2, 0.9)) * MB),
        start: o.age === undefined ? boot + rnd(5, 40) * 1000 : now() - o.age * 60e3 - i * rnd(2, 30) * 1000,
        status: o.status ?? 'run',
      });
    }
    return first;
  };
  add('System', null, null, 0.4, 0.2, { pid: 4, parent: 0 });
  add('Registry', null, null, 0.01, 62, { pid: 140, parent: 4 });
  add('smss.exe', W + 'smss.exe', 'SYSTEM', 0, 1.2, { pid: 512, parent: 4 });
  add('Memory Compression', null, null, 0.05, 412, { pid: 3012, parent: 4 });
  add('csrss.exe', W + 'csrss.exe', 'SYSTEM', 0.08, 6, { pid: 760, n: 2 });
  add('wininit.exe', W + 'wininit.exe', 'SYSTEM', 0, 7, { pid: 852 });
  const services = add('services.exe', W + 'services.exe', 'SYSTEM', 0.03, 11, { pid: 980, parent: 852 });
  add('lsass.exe', W + 'lsass.exe', 'SYSTEM', 0.04, 24, { pid: 1004, parent: 852 });
  add('winlogon.exe', W + 'winlogon.exe', 'SYSTEM', 0, 12, { pid: 1088 });
  add('fontdrvhost.exe', W + 'fontdrvhost.exe', 'UMFD-0', 0, 9, { n: 2 });
  add('dwm.exe', W + 'dwm.exe', 'DWM-1', 0.6, 182, { pid: 1460, parent: 1088, spike: 0.4 });
  for (const [u, m, w] of [
    ['SYSTEM', 48, 0.12],
    ['NETWORK SERVICE', 22, 0.06],
    ['LOCAL SERVICE', 31, 0.05],
    ['SYSTEM', 96, 0.18],
    ['tobin', 28, 0.03],
    ['SYSTEM', 14, 0.01],
    ['LOCAL SERVICE', 19, 0.04],
    ['SYSTEM', 61, 0.09],
    ['NETWORK SERVICE', 12, 0.02],
    ['SYSTEM', 8, 0.01],
    ['tobin', 17, 0.02],
    ['LOCAL SERVICE', 9, 0.01],
    ['SYSTEM', 33, 0.05],
    ['SYSTEM', 140, 0.11],
  ] as const)
    add('svchost.exe', W + 'svchost.exe', u, w, m, { parent: services });
  add('MsMpEng.exe', 'C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\4.18.24090.11-0\\MsMpEng.exe', 'SYSTEM', 0.25, 262, { parent: services, spike: 0.5 });
  add('SecurityHealthService.exe', W + 'SecurityHealthService.exe', 'SYSTEM', 0, 14, { parent: services });
  add('audiodg.exe', W + 'audiodg.exe', 'LOCAL SERVICE', 0.15, 21, { parent: services });
  add('NVDisplay.Container.exe', W + 'DriverStore\\FileRepository\\nv_dispig.inf_amd64\\Display.NvContainer\\NVDisplay.Container.exe', 'SYSTEM', 0.05, 38, { n: 2, parent: services });
  add('nvcontainer.exe', PF + 'NVIDIA Corporation\\NvContainer\\nvcontainer.exe', 'SYSTEM', 0.03, 44, { n: 2, parent: services });
  add('ArmouryCrate.Service.exe', PF + 'ASUS\\ARMOURY CRATE Lite Service\\ArmouryCrate.Service.exe', 'SYSTEM', 0.06, 58, { parent: services });
  add('AsusOptimization.exe', PF + 'ASUS\\ASUS System Analysis\\AsusOptimization.exe', 'SYSTEM', 0.02, 19, { parent: services });
  add('tailscaled.exe', PF + 'Tailscale\\tailscaled.exe', 'SYSTEM', 0.04, 46, { parent: services });
  add('alwayson-agent.exe', LA + 'AlwaysOn\\alwayson-agent.exe', 'tobin', 0.35, 64, { pid: AGENT_PID, parent: services, age: 3 * 1440 + 7 * 60 });
  const explorer = add('explorer.exe', 'C:\\Windows\\explorer.exe', 'tobin', 0.4, 214, { pid: 6240, spike: 0.4 });
  add('sihost.exe', W + 'sihost.exe', 'tobin', 0.02, 29, {});
  add('taskhostw.exe', W + 'taskhostw.exe', 'tobin', 0.01, 18, {});
  add('ctfmon.exe', W + 'ctfmon.exe', 'tobin', 0.02, 22, {});
  add('StartMenuExperienceHost.exe', 'C:\\Windows\\SystemApps\\Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy\\StartMenuExperienceHost.exe', 'tobin', 0, 78, { status: 'sleep' });
  add('SearchHost.exe', 'C:\\Windows\\SystemApps\\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\\SearchHost.exe', 'tobin', 0, 164, { status: 'sleep' });
  add('ShellExperienceHost.exe', 'C:\\Windows\\SystemApps\\ShellExperienceHost_cw5n1h2txyewy\\ShellExperienceHost.exe', 'tobin', 0, 61, { status: 'sleep' });
  add('TextInputHost.exe', 'C:\\Windows\\SystemApps\\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\\TextInputHost.exe', 'tobin', 0.01, 47, {});
  add('RuntimeBroker.exe', W + 'RuntimeBroker.exe', 'tobin', 0.01, 24, { n: 4 });
  add('PhoneExperienceHost.exe', 'C:\\Program Files\\WindowsApps\\Microsoft.YourPhone_1.24092.180.0_x64__8wekyb3d8bbwe\\PhoneExperienceHost.exe', 'tobin', 0.02, 96, {});
  add('OneDrive.exe', LA + 'Microsoft\\OneDrive\\OneDrive.exe', 'tobin', 0.05, 118, { parent: explorer });
  add('ArmouryCrate.exe', 'C:\\Program Files\\WindowsApps\\B9ECED6F.ArmouryCrate_5.9.10.0_x64__qmba6cd70vzyy\\ArmouryCrate.exe', 'tobin', 0.03, 142, { parent: explorer, age: 3 * 1440 });
  add('glazewm.exe', PF + 'glzr.io\\GlazeWM\\glazewm.exe', 'tobin', 0.12, 36, { parent: explorer });
  add('zebar.exe', PF + 'glzr.io\\Zebar\\zebar.exe', 'tobin', 0.18, 88, { parent: explorer, n: 2 });
  add('tailscale-ipn.exe', PF + 'Tailscale\\tailscale-ipn.exe', 'tobin', 0.01, 31, { parent: explorer });
  add('1Password.exe', LA + '1Password\\app\\8\\1Password.exe', 'tobin', 0.06, 210, { parent: explorer, n: 3 });
  add('chrome.exe', PF + 'Google\\Chrome\\Application\\chrome.exe', 'tobin', 2.2, 640, { parent: explorer, n: 11, spike: 0.8, age: 312 });
  add('Code.exe', LA + 'Programs\\Microsoft VS Code\\Code.exe', 'tobin', 1.6, 520, { parent: explorer, n: 7, spike: 0.6, age: 186 });
  add('rust-analyzer.exe', 'C:\\Users\\tobin\\.vscode\\extensions\\rust-lang.rust-analyzer-0.3.2146-win32-x64\\server\\rust-analyzer.exe', 'tobin', 1.1, 1180, { spike: 1, age: 184 });
  add('node.exe', PF + 'nodejs\\node.exe', 'tobin', 0.5, 210, { n: 2, spike: 0.7, age: 92 });
  add('WindowsTerminal.exe', 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.21.2911.0_x64__8wekyb3d8bbwe\\WindowsTerminal.exe', 'tobin', 0.08, 124, { parent: explorer, age: 140 });
  add('OpenConsole.exe', 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.21.2911.0_x64__8wekyb3d8bbwe\\OpenConsole.exe', 'tobin', 0.01, 9, { n: 2, age: 140 });
  add('pwsh.exe', PF + 'PowerShell\\7\\pwsh.exe', 'tobin', 0.02, 96, { n: 2, age: 138 });
  add('vmmemWSL', null, 'tobin', 0.5, 1840, { spike: 0.3, age: 3 * 1440 });
  add('wslservice.exe', PF + 'WSL\\wslservice.exe', 'SYSTEM', 0.02, 22, { parent: services });
  add('bzminer.exe', LA + 'AlwaysOn\\miner\\bzminer\\bzminer.exe', 'tobin', 3.1, 920, { pid: 4120, spike: 0.1, age: 118 });
  add('Discord.exe', LA + 'Discord\\app-1.0.9172\\Discord.exe', 'tobin', 0.5, 290, { parent: explorer, n: 5, spike: 0.5, age: 3 * 1440 });
  add('Spotify.exe', 'C:\\Users\\tobin\\AppData\\Roaming\\Spotify\\Spotify.exe', 'tobin', 0.35, 220, { parent: explorer, n: 4, age: 96 });
  add('steam.exe', 'C:\\Program Files (x86)\\Steam\\steam.exe', 'tobin', 0.06, 128, { parent: explorer, age: 3 * 1440 });
  add('steamwebhelper.exe', 'C:\\Program Files (x86)\\Steam\\bin\\cef\\cef.win7x64\\steamwebhelper.exe', 'tobin', 0.04, 160, { n: 5, age: 3 * 1440 });
  add('msedgewebview2.exe', 'C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\131.0.2903.70\\msedgewebview2.exe', 'tobin', 0.04, 84, { n: 6 });
  add('Obsidian.exe', LA + 'Programs\\Obsidian\\Obsidian.exe', 'tobin', 0.05, 180, { parent: explorer, n: 3, age: 640 });
  add('conhost.exe', W + 'conhost.exe', 'tobin', 0, 8, { n: 3 });
  return out;
}

function liveProcs(): ProcInfo[] {
  procs ??= seedProcs();
  const raw = procs.map((p) => {
    if (p.name === 'bzminer.exe' && !S.minerOn) return 0;
    const burst = Math.random() < p.spike * 0.12 ? rnd(2, 6) : 1;
    return p.w * rnd(0.55, 1.45) * burst;
  });
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  const scale = S.cpu / sum;
  return procs.map((p, i) => ({
    pid: p.pid,
    parent: p.parent,
    name: p.name,
    cpu: round(Math.min(100, raw[i] * scale), 1),
    mem: Math.max(0, Math.round(p.mem * rnd(0.985, 1.015))),
    user: p.user,
    exe: p.exe,
    start_time_ms: p.start,
    status: p.status,
  }));
}

function listProcs(q: URLSearchParams) {
  const sort = q.get('sort') ?? 'cpu';
  const order = q.get('order') ?? (sort === 'name' ? 'asc' : 'desc');
  const filter = (q.get('filter') ?? '').toLowerCase();
  const limit = Number(q.get('limit') ?? 0);
  const group = q.get('group') === 'true' || q.get('group') === '1';
  let list = liveProcs();
  if (filter) list = list.filter((p) => p.name.toLowerCase().includes(filter) || p.exe?.toLowerCase().includes(filter) || String(p.pid) === filter);
  const dir = order === 'asc' ? 1 : -1;
  if (group) {
    const m = new Map<string, ProcGroup>();
    for (const p of list) {
      const g = m.get(p.name) ?? { name: p.name, count: 0, cpu: 0, mem: 0, pids: [], exe: p.exe, user: p.user };
      g.count++;
      g.cpu = round(g.cpu + p.cpu, 1);
      g.mem += p.mem;
      g.pids.push(p.pid);
      m.set(p.name, g);
    }
    let groups = [...m.values()];
    const key = (g: ProcGroup): number | string => (sort === 'mem' ? g.mem : sort === 'name' ? g.name.toLowerCase() : sort === 'count' ? g.count : g.cpu);
    groups.sort((a, b) => (key(a) < key(b) ? -dir : key(a) > key(b) ? dir : a.name.localeCompare(b.name)));
    if (limit) groups = groups.slice(0, limit);
    return { total: list.length, grouped: true, groups };
  }
  const key = (p: ProcInfo): number | string =>
    sort === 'mem' ? p.mem : sort === 'name' ? p.name.toLowerCase() : sort === 'pid' ? p.pid : sort === 'start' ? (p.start_time_ms ?? 0) : p.cpu;
  list.sort((a, b) => (key(a) < key(b) ? -dir : key(a) > key(b) ? dir : a.pid - b.pid));
  return { total: list.length, grouped: false, processes: limit ? list.slice(0, limit) : list };
}

function killPid(pid: number): KillResult {
  procs ??= seedProcs();
  const p = procs.find((x) => x.pid === pid);
  if (!p) X.fail(404, `No process with pid ${pid}`);
  const why = isProtected(p!);
  if (why) X.fail(400, `Refusing to end ${p!.name}: ${why}`);
  procs = procs.filter((x) => x.pid !== pid);
  // Explorer comes straight back, like on Windows.
  if (lc(p!.name) === 'explorer') setTimeout(() => procs?.push({ ...p!, pid: (nextPid += 4), start: now() }), 2500);
  return { pid, name: p!.name, killed: true, error: null };
}

function killName(name: string) {
  procs ??= seedProcs();
  const n = lc(name);
  const hits = procs.filter((p) => lc(p.name) === n);
  if (!hits.length) X.fail(404, `No process named ${name}`);
  if (isProtected(hits[0])) X.fail(400, `Refusing to end ${hits[0].name}: critical system process`);
  const results = hits.map((p) => killPid(p.pid));
  return { name: hits[0].name, killed: results.length, results };
}

// ------------------------------------------------------------------------------------------ timeline

type Raw = { id: string; ts: number; source: string; level: string; title: string; detail?: string };
let tl: Raw[] | null = null;
let tlId = 1000;

function seedTimeline(): Raw[] {
  const e = (min: number, source: string, level: string, title: string, detail?: string): Raw => ({ id: `m${min}`, ts: now() - min * 60e3, source, level, title, detail });
  return [
    e(2, 'ai', 'info', 'Briefing refreshed', 'gemini-3-flash · 1.4 s'),
    e(9, 'camera', 'info', 'Camera viewed from iPhone', 'Live view · 1 min 40 s'),
    e(14, 'packages', 'info', '11 updates available', 'winget 5 · apt 3 · npm 1 · Windows Update 1'),
    e(31, 'network', 'success', 'Speed test finished', '912 Mbps down · 41 Mbps up · 12 ms'),
    e(47, 'processes', 'info', 'Ended chrome.exe', '3 processes · from iPhone'),
    e(52, 'auth', 'success', 'iPhone connected', 'Tailscale · 100.88.12.4'),
    e(66, 'ai', 'warning', 'Unusual CPU use', 'rust-analyzer.exe held 38% CPU for 6 min while you were away'),
    e(118, 'miner', 'success', 'Miner started', 'Pearl · RTX 4070 Laptop · 28.4 MH/s'),
    e(124, 'perf', 'info', 'Charge limit set to 80%', 'ASUS battery care'),
    e(170, 'miner', 'warning', 'Miner paused by thermal guard', 'GPU reached 83°C — resumed at 74°C after 3 min'),
    e(240, 'perf', 'info', 'Performance mode → Balanced'),
    e(262, 'screen', 'info', 'Screen shared to iPad', '12 min · view only'),
    e(318, 'files', 'success', 'Received 3 files from iPhone', 'IMG_2214.HEIC, IMG_2215.HEIC, Receipt.pdf → Downloads'),
    e(380, 'power', 'info', 'Woke from sleep', 'Lid opened · slept 7 h 12 min'),
    e(381, 'network', 'success', 'Wi-Fi reconnected', 'Lighthouse 5G · 6 GHz'),
    e(822, 'power', 'info', 'Went to sleep', 'Lid closed'),
    e(850, 'miner', 'info', 'Miner stopped', 'Session 4 h 06 min · 0.18 PRL'),
    e(910, 'camera', 'warning', 'Camera accessed while locked', 'Snapshot from MacBook Air'),
    e(1010, 'agent', 'success', 'Agent updated to 0.9.2', 'Restarted in 1.8 s'),
    e(1180, 'auth', 'error', 'Pairing code rejected', '3 wrong attempts from 192.168.1.77 · locked for 10 min'),
    e(1310, 'packages', 'success', 'Upgraded 4 packages', 'winget · Node.js LTS, PowerToys, 7-Zip, Git'),
    e(1440, 'mic', 'info', 'Microphone streamed to iPhone', '2 min'),
    e(1530, 'network', 'warning', 'Internet connection lost', 'Back after 48 s · gateway 192.168.1.1 unreachable'),
    e(1620, 'processes', 'success', 'Ended Steam', '6 processes · from iPhone'),
    e(1760, 'ai', 'info', 'Fan curve suggested', 'Quieter CPU curve for Balanced · applied'),
    e(1905, 'perf', 'info', 'Performance mode → Turbo', 'From Control Center'),
    e(2040, 'miner', 'success', 'Miner started', 'Scheduled · idle for 20 min'),
    e(2220, 'power', 'warning', 'Battery below 20%', 'Unplugged · about 35 min left'),
    e(2232, 'power', 'success', 'Charger connected', '240 W · ASUS'),
    e(2400, 'auth', 'success', 'MacBook Air paired', 'Safari · macOS 15'),
    e(2580, 'packages', 'error', 'Windows Update failed', 'KB5046633 · 0x800f0922 — retry tonight'),
    e(2700, 'agent', 'info', 'Agent started', 'v0.9.1 · 41 capabilities'),
  ];
}

function timeline(): Raw[] {
  tl ??= seedTimeline();
  return tl;
}

function addTimeline(source: string, level: string, title: string, detail?: string) {
  const entry: Raw = { id: `m${tlId++}`, ts: now(), source, level, title, detail };
  timeline().unshift(entry);
  X.publish('timeline', entry);
}

// ------------------------------------------------------------------------------------------ network

const DEVICES: ArpEntry[] = [
  { ip: '192.168.1.1', mac: '04:D9:F5:3A:11:C0', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.10', mac: '00:11:32:9C:4E:21', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.12', mac: 'A4:83:E7:2B:90:5D', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.20', mac: 'DC:A6:32:71:0E:8A', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.23', mac: '00:D9:D1:6F:A2:14', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.31', mac: '48:A6:B8:05:77:E2', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.38', mac: 'F4:F5:D8:C1:3B:60', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.44', mac: '3C:22:FB:8E:19:A7', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.57', mac: '24:0A:C4:D2:6B:13', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.255', mac: 'FF:FF:FF:FF:FF:FF', kind: 'static', iface: 'Wi-Fi' },
  { ip: '224.0.0.22', mac: '01:00:5E:00:00:16', kind: 'static', iface: 'Wi-Fi' },
  { ip: '172.24.168.5', mac: '00:15:5D:E1:7A:02', kind: 'dynamic', iface: 'vEthernet (WSL)' },
];

function network(): NetworkStatus {
  const n = baseNetwork();
  const [wifi, ...rest] = n.interfaces;
  return {
    ...n,
    interfaces: [
      wifi,
      { name: 'Ethernet', description: 'Realtek Gaming 2.5GbE Family Controller', kind: 'ethernet', up: false, mac: '9C:6B:00:41:2E:7F', ipv4: [], ipv6: [], gateway: null, dns: [], speed_mbps: null, default: false },
      { name: 'Tailscale', description: 'Tailscale Tunnel', kind: 'vpn', up: true, mac: null, ipv4: ['100.101.7.42/32'], ipv6: ['fd7a:115c:a1e0::6a01:72a/128'], gateway: null, dns: ['100.100.100.100'], speed_mbps: 100, default: false },
      ...rest,
    ],
  };
}

async function ping(body: Body): Promise<PingResult> {
  const host = String(body.host ?? '').trim();
  const count = Math.max(1, Math.min(10, Number(body.count ?? 4)));
  if (!host) X.fail(400, 'host is required');
  if (!/^[a-z0-9.:-]+$/i.test(host) || (!host.includes('.') && !host.includes(':') && host !== 'localhost')) X.fail(400, `Couldn't resolve ${host}`);
  const known: Record<string, [string, number]> = {
    '1.1.1.1': ['1.1.1.1', 12],
    '8.8.8.8': ['8.8.8.8', 15],
    'google.com': ['142.250.72.14', 14],
    'cloudflare.com': ['104.16.132.229', 12],
    'github.com': ['140.82.112.4', 21],
    localhost: ['127.0.0.1', 0.1],
  };
  const lan = /^192\.168\./.test(host) || /^10\./.test(host);
  const [ip, base] = known[host] ?? [lan || /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : `93.184.${Math.round(rnd(1, 254))}.${Math.round(rnd(1, 254))}`, lan ? 2.4 : rnd(18, 60)];
  const dead = lan && !DEVICES.some((d) => d.ip === host);
  const times: number[] = [];
  for (let i = 0; i < count; i++) {
    await X.sleep(dead ? 400 : 160 + base * 2);
    if (!dead && Math.random() > 0.02) times.push(round(Math.max(0.1, base + (Math.random() - 0.3) * Math.max(1, base * 0.25)), 1));
  }
  const avg = times.length ? round(times.reduce((a, b) => a + b, 0) / times.length, 1) : null;
  return { host, sent: count, received: times.length, loss_pct: round(((count - times.length) / count) * 100, 0), times_ms: times, min_ms: times.length ? Math.min(...times) : null, avg_ms: avg, max_ms: times.length ? Math.max(...times) : null, ip: dead ? null : ip };
}

function wol(body: Body) {
  const mac = String(body.mac ?? '').trim().toUpperCase().replace(/-/g, ':');
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) X.fail(400, 'Invalid MAC address');
  addTimeline('network', 'info', 'Sent Wake-on-LAN packet', mac);
  return { ok: true as const, mac, broadcast: String(body.broadcast ?? '255.255.255.255'), port: Number(body.port ?? 9) };
}

const speedIdle = (): SpeedState => ({ running: false, phase: 'idle', ping_ms: null, jitter_ms: null, down_mbps: null, up_mbps: null, progress: 0, server: null, error: null, started_ms: null, finished_ms: null });
let speed: SpeedState = speedIdle();

async function runSpeed() {
  const put = (p: Partial<SpeedState>) => {
    speed = { ...speed, ...p };
    X.publish('network.speedtest', speed);
  };
  put({ running: true, phase: 'ping', ping_ms: null, jitter_ms: null, down_mbps: null, up_mbps: null, progress: 0, server: 'Cloudflare SJC', error: null, started_ms: now(), finished_ms: null });
  for (let i = 1; i <= 6; i++) {
    await X.sleep(220);
    put({ progress: (i / 6) * 0.1, ping_ms: round(rnd(10, 14), 1), jitter_ms: round(rnd(0.8, 2.4), 1) });
  }
  const downTarget = rnd(820, 940);
  put({ phase: 'down' });
  for (let i = 1; i <= 28; i++) {
    await X.sleep(220);
    const ramp = 1 - Math.exp(-i / 5);
    put({ progress: 0.1 + (i / 28) * 0.5, down_mbps: round(downTarget * ramp * rnd(0.94, 1.04), 1) });
  }
  put({ down_mbps: round(downTarget, 1) });
  const upTarget = rnd(36, 44);
  put({ phase: 'up' });
  for (let i = 1; i <= 22; i++) {
    await X.sleep(220);
    const ramp = 1 - Math.exp(-i / 4);
    put({ progress: 0.6 + (i / 22) * 0.4, up_mbps: round(upTarget * ramp * rnd(0.92, 1.05), 1) });
  }
  put({ running: false, phase: 'done', up_mbps: round(upTarget, 1), progress: 1, finished_ms: now() });
  addTimeline('network', 'success', 'Speed test finished', `${Math.round(speed.down_mbps ?? 0)} Mbps down · ${Math.round(speed.up_mbps ?? 0)} Mbps up · ${Math.round(speed.ping_ms ?? 0)} ms`);
}

// ------------------------------------------------------------------------------------------ AI

const KNOWN: Record<string, { what: string; safe: string; kill?: boolean }> = {
  chrome: {
    what: '**Google Chrome**. Chrome runs every tab, extension and GPU task in its own process, so a dozen `chrome.exe` entries is normal.',
    safe: "Safe to end, but you'll lose unsaved form data. Ending a single child usually just crashes one tab — ending the main process closes the whole browser.",
    kill: true,
  },
  code: {
    what: '**Visual Studio Code**. The extra processes are the extension host, file watcher, terminal and GPU helpers.',
    safe: 'Safe to end — VS Code restores open files on relaunch, though unsaved changes in untitled tabs may be lost.',
    kill: true,
  },
  'rust-analyzer': {
    what: '**rust-analyzer**, the Rust language server VS Code starts for your workspace. It indexes the whole crate graph, which is why it holds over a gigabyte of memory.',
    safe: 'Safe to end — VS Code restarts it automatically within a few seconds. Do it if it gets stuck at 100% after a big `cargo` change.',
    kill: true,
  },
  bzminer: {
    what: "**BzMiner**, the GPU miner AlwaysOn supervises. It's mining Pearl on the RTX 4070.",
    safe: 'Ending it here works, but the supervisor will treat it as a crash and restart it. Use **Stop miner** on the Miner tab instead.',
  },
  vmmemwsl: {
    what: '**vmmemWSL** is the memory and CPU of the WSL 2 virtual machine (Ubuntu). Everything running inside Linux shows up here as one process.',
    safe: "Don't end it from here — it would hard-stop every Linux process. Run `wsl --shutdown` if you need the memory back.",
  },
  msmpeng: { what: '**Microsoft Defender Antivirus** (Antimalware Service Executable). Short CPU spikes are scheduled or on-access scans.', safe: 'Windows protects it — it cannot be ended, and you should leave it running.' },
  svchost: { what: '**Service Host**. Windows groups background services (networking, audio, updates, …) into these containers.', safe: "Protected. Ending one can take down networking or audio, so AlwaysOn won't do it." },
  dwm: { what: '**Desktop Window Manager**. It composites every window on screen and draws animations with the GPU.', safe: 'Protected — ending it blanks the screen until Windows restarts it.' },
  explorer: { what: '**Windows Explorer** — the taskbar, Start menu and File Explorer windows.', safe: 'Safe to end: it restarts automatically, which is a quick fix for a frozen taskbar.', kill: true },
  discord: { what: '**Discord**, an Electron app — separate processes for the UI, voice and GPU.', safe: "Safe to end. You'll drop out of any voice channel.", kill: true },
  spotify: { what: '**Spotify**. Several processes handle playback, the UI and caching.', safe: 'Safe to end — playback stops.', kill: true },
  node: { what: '**Node.js** — here, the Vite dev server you started from the terminal.', safe: 'Safe to end, but the dev server stops until you run it again.', kill: true },
  steamwebhelper: { what: "**Steam's web helper**, which renders the store and library pages.", safe: 'Safe to end; Steam restarts it when you open the window.', kill: true },
  'alwayson-agent': { what: '**The AlwaysOn agent** — the program this app talks to.', safe: 'Protected. Ending it would disconnect this app; restart it from Settings → Agent instead.' },
};

function insight(body: Body): { text: string; proposals: Proposal[]; info: ProcInfo | null } {
  const list = liveProcs();
  const pid = Number(body.pid);
  const p = list.find((x) => x.pid === pid) ?? null;
  const name = p?.name ?? String(body.name ?? 'this process');
  const k = KNOWN[lc(name)];
  const siblings = list.filter((x) => x.name === name);
  const mem = siblings.reduce((a, b) => a + b.mem, 0);
  const cpu = siblings.reduce((a, b) => a + b.cpu, 0);
  const memStr = mem >= GB ? `${(mem / GB).toFixed(1)} GB` : `${Math.round(mem / MB)} MB`;
  const usage = `Right now ${siblings.length > 1 ? `its ${siblings.length} processes use` : 'it uses'} **${cpu.toFixed(1)}% CPU** and **${memStr}** of memory${cpu > 5 ? ' — noticeably busy' : mem > 1.5 * GB ? ' — a lot of memory, but not unusual for it' : ', which is normal'}.`;
  const what = k?.what ?? `**${name}**${p?.exe ? `, running from \`${p.exe}\`` : ''}. I don't recognise it as a Windows component, so it's most likely part of an app you installed.`;
  const safe = k?.safe ?? (p && isProtected(p) ? 'Protected by Windows — it cannot be ended.' : 'Probably safe to end, but save your work in the app it belongs to first.');
  const text = `${what}\n\n${usage}\n\n**Safe to end?** ${safe}`;
  const proposals: Proposal[] = [];
  const short = name.replace(/\.exe$/i, '');
  if (p && k?.kill && !isProtected(p))
    proposals.push({
      proposal_id: `pm${now()}`,
      action: siblings.length > 1 ? 'process.kill_by_name' : 'process.kill',
      title: siblings.length > 1 ? `End all ${siblings.length} ${short} processes` : `End ${short}`,
      args: siblings.length > 1 ? { name } : { pid },
      reason: 'Frees the CPU and memory listed above.',
      dangerous: true,
      status: 'proposed',
      source: 'process',
      created_ms: now(),
    });
  return { text, proposals, info: p };
}

function digest(hours: number): string {
  const since = now() - hours * 3600e3;
  const es = timeline().filter((e) => e.ts >= since);
  const bad = es.filter((e) => e.level === 'warning' || e.level === 'warn' || e.level === 'error');
  const cam = es.filter((e) => e.source === 'camera');
  const miner = es.filter((e) => e.source === 'miner');
  return [
    `A quiet ${hours <= 24 ? 'day' : 'stretch'} overall — **${es.length} events**, ${bad.length ? `**${bad.length} worth a look**` : 'nothing that needs you'}.`,
    '',
    `- **Miner** ran for most of it${miner.some((e) => /thermal/i.test(e.title)) ? ' and the thermal guard paused it once when the GPU touched 83°C; it resumed on its own' : ''}.`,
    cam.length ? `- **Camera** was opened ${cam.length}×${cam.some((e) => e.level === 'warning') ? ', once while the PC was locked (from your MacBook Air)' : ''}.` : '- **Camera** was never accessed.',
    '- **rust-analyzer** spiked to 38% CPU while you were away — it settled after re-indexing.',
    '- **11 updates** are waiting, including a Windows cumulative update that needs a restart.',
    '',
    '**Suggestion:** install the updates tonight and let the miner keep the GPU busy in the meantime.',
  ].join('\n');
}

// ------------------------------------------------------------------------------------------ exports

export const routes: MockRoute[] = [
  ['GET', /^\/processes$/, (_b, _m, q) => listProcs(q)],
  [
    'POST',
    /^\/processes\/(\d+)\/kill$/,
    async (_b, m) => {
      await X.sleep(260);
      const r = killPid(Number(m[1]));
      addTimeline('processes', 'info', `Ended ${r.name}`, `pid ${r.pid} · from this device`);
      return r;
    },
  ],
  [
    'POST',
    /^\/processes\/kill-by-name$/,
    async (b) => {
      await X.sleep(320);
      const r = killName(String(b.name ?? ''));
      addTimeline('processes', 'info', `Ended ${r.name}`, `${r.killed} process${r.killed === 1 ? '' : 'es'} · from this device`);
      return r;
    },
  ],
  ['GET', /^\/timeline$/, (_b, _m, q) => ({ entries: timeline().slice(0, Number(q.get('limit') ?? 200)) })],
  ['GET', /^\/network\/devices$/, () => ({ devices: DEVICES })],
  ['POST', /^\/network\/ping$/, (b) => ping(b)],
  ['POST', /^\/network\/wol$/, (b) => wol(b)],
  ['GET', /^\/network\/speedtest$/, () => speed],
  [
    'POST',
    /^\/network\/speedtest$/,
    () => {
      if (speed.running) X.fail(409, 'A speed test is already running');
      void runSpeed();
      return { ok: true, started: true };
    },
  ],
  [
    'POST',
    /^\/perf\/charge-limit$/,
    (b) => {
      const limit = Number(b.limit);
      if (!Number.isFinite(limit) || limit < 20 || limit > 100) X.fail(400, 'limit must be 20–100');
      S.chargeLimit = Math.round(limit);
      if (S.battery > S.chargeLimit) S.battery = S.chargeLimit;
      X.publish('perf');
      X.publish('system');
      addTimeline('perf', 'info', `Charge limit set to ${S.chargeLimit}%`, 'ASUS battery care');
      return perf();
    },
  ],
];

export const raw: MockRaw[] = [
  [
    'POST',
    /^\/ai\/process-insight$/,
    (body, init) => {
      const { text, proposals, info } = insight(body);
      return X.sse(async function* (sig) {
        yield ['meta', { request_id: 'r' + now(), model: 'gemini-3-flash', feature: 'process-insight', pid: Number(body.pid), info }];
        await X.sleep(650, sig);
        const words = text.match(/\S+\s*/g) ?? [text];
        for (let i = 0; i < words.length; i += 2) {
          yield ['delta', { text: words.slice(i, i + 2).join('') }];
          await X.sleep(24 + Math.random() * 34, sig);
        }
        if (proposals.length) yield ['actions', proposals];
        yield ['done', { request_id: 'r', text, model: 'gemini-3-flash', usage: { input_tokens: 640, output_tokens: 120, thinking_tokens: 0, cache_read_tokens: 0 }, latency_ms: 1700, first_delta_ms: 650, warm: true, actions: proposals }];
      }, init.signal);
    },
  ],
  ['POST', /^\/ai\/summarize-timeline$/, (body, init) => X.sseText(digest(Number(body.hours ?? 24)), init.signal, { feature: 'summarize-timeline' })],
];

export const topics = {
  network,
  'network.speedtest': () => speed,
};

export const cadence = { 'network.speedtest': 0 };

export const actions: MockAction[] = [
  { id: 'process.kill', title: 'End process', args: { pid: 'number', force: 'boolean?' }, dangerous: true, run: (a) => killPid(Number(a.pid)) },
  { id: 'process.kill_by_name', title: 'End all processes by name', args: { name: 'string', force: 'boolean?' }, dangerous: true, run: (a) => killName(String(a.name)) },
  { id: 'network.wol', title: 'Wake device', args: { mac: 'string' }, dangerous: false, run: (a) => wol(a) },
];

export const ask: Record<string, (body: Body) => string> = {
  system: () =>
    `Your PC is **comfortably loaded**. CPU sits at ${Math.round(S.cpu)}% and ${Math.round(S.cpuTemp)}°C, well below the 95°C throttle point. The GPU is ${S.minerOn ? `pinned near ${Math.round(S.gpu)}% because the miner is running — that's expected` : 'idle'}, at ${Math.round(S.gpuTemp)}°C.\n\nMemory is ${Math.round(S.mem * 100)}% used with plenty available, and the C: drive has about 340 GB free. Nothing needs your attention.`,
  battery: () =>
    `Battery health is **94%** after 87 cycles — excellent for a laptop this age. It's holding at **${S.chargeLimit}%** because of the charge limit${S.chargeLimit <= 80 ? ", which is the single best thing you can do for longevity while you're mostly plugged in" : ''}.\n\n${S.chargeLimit > 80 ? 'If you rarely travel, set the limit back to **80%**.' : 'Switch to **100%** the night before a trip, then back again.'}`,
  network: () =>
    'Your connection looks **healthy**: Wi-Fi 6E on the 6 GHz band, 12 ms to Cloudflare, and the last speed test hit roughly 900 Mbps down / 40 Mbps up.\n\nUpload is the bottleneck — that\'s your ISP plan, not the Wi-Fi. If video calls stutter, plug in the 2.5 GbE port; it\'s currently unplugged.',
  processes: () =>
    'Nothing looks wrong. **Chrome** and **VS Code** are the biggest memory users, which is normal for them, and **vmmemWSL** is the Linux VM behind WSL.\n\nIf you want memory back, closing unused Chrome tabs helps most.',
  timeline: (b) => digest(Number((b.data as { hours?: number } | null)?.hours ?? 24)),
  'timeline.event': (b) => explainEvent((b.data ?? {}) as { source?: string; level?: string; title?: string; detail?: string | null }),
};

function explainEvent(e: { source?: string; level?: string; title?: string; detail?: string | null }): string {
  const t = e.title ?? 'This event';
  const bad = e.level === 'warn' || e.level === 'warning' || e.level === 'error';
  const why: Record<string, string> = {
    camera: 'Someone opened the webcam through AlwaysOn. Only paired devices can do that, and the camera light on the PC turns on while it streams.',
    mic: 'A paired device listened through the PC microphone. The stream ends as soon as that device leaves the page.',
    screen: 'A paired device viewed your screen. Viewing is read-only unless remote input was turned on.',
    auth: 'This is about which devices can control your PC. Pairing needs the 6-digit code shown on the PC; repeated wrong codes lock pairing for 10 minutes.',
    miner: 'The miner runs on the GPU when the PC is idle or on schedule. The thermal guard pauses it automatically if the GPU gets too hot.',
    packages: 'Package managers (winget, apt, npm, Windows Update) were checked or updated by the agent.',
    power: 'The PC changed power state — sleep, wake, charger or battery level.',
    perf: 'The ASUS performance profile or battery care setting changed.',
    network: 'Your network connection changed or a test finished.',
    processes: 'An app was ended from AlwaysOn.',
    ai: 'The assistant did some background work, like refreshing your briefing.',
    agent: 'The AlwaysOn agent itself started, restarted or updated.',
    files: 'Files were transferred between a paired device and this PC.',
  };
  return [
    `**${t}**${e.detail ? ` — ${e.detail}` : ''}.`,
    '',
    why[e.source ?? ''] ?? 'The agent logged this so you have a record of what happened on your PC.',
    '',
    bad
      ? "**Worth a look.** If you didn't expect this, check **Devices** in Settings and remove anything you don't recognise."
      : '**Nothing to do** — this is just for your records.',
  ].join('\n');
}
