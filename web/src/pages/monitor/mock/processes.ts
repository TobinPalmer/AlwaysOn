// Mock: a realistic Windows process table (sort/filter/group/kill/priority) plus the backend-gap
// endpoints the Processes page degrades without: per-process GPU / disk / network, details
// (command line, signer), 60 s history, per-app baselines, suspend/resume and restart, FileDescription
// names, app icons, efficiency mode (EcoQoS) and startup-app management.
// Helpers from $lib/mock/ext are only touched inside functions (ext.ts imports the monitor mock
// eagerly, so module-level use would hit the circular import).

import type { Body, MockAction, MockRaw, MockRoute } from '$lib/mock/ext';
import type { KillResult, ProcGroup } from '$lib/types/system';
import type { Proposal } from '$lib/types/ai';
import type { Baseline, HistPoint, Priority, ProcDetails, ProcInfoX } from '../processes/model';
import { S } from '$lib/mock/sim';
import * as X from '$lib/mock/ext';
import { GB, MB, lc, now, rnd, round } from './shared';
import { addTimeline } from './timeline';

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
  /** relative share of the non-miner GPU load */
  gpu: number;
  /** typical disk bytes/s */
  disk: number;
  /** typical network bytes/s (rx, tx) */
  net: [number, number];
  prio: Priority;
  signer: string | null;
  cmd: string | null;
  threads: number;
  suspended?: boolean;
  /** efficiency mode (EcoQoS) */
  eco?: boolean;
}

/** FileDescription / product names as Windows reports them (keyed by lower-case exe name, no .exe) */
const DESC: Record<string, string> = {
  chrome: 'Google Chrome',
  code: 'Visual Studio Code',
  steam: 'Steam',
  steamwebhelper: 'Steam Web Helper',
  msedgewebview2: 'Microsoft Edge WebView2',
  phoneexperiencehost: 'Phone Link',
  windowsterminal: 'Windows Terminal',
  openconsole: 'Windows Terminal Console',
  startmenuexperiencehost: 'Start',
  searchhost: 'Search',
  shellexperiencehost: 'Windows Shell Experience Host',
  textinputhost: 'Windows Input Experience',
  'alwayson-agent': 'AlwaysOn Agent',
  discord: 'Discord',
  spotify: 'Spotify',
  obsidian: 'Obsidian',
  '1password': '1Password',
  onedrive: 'Microsoft OneDrive',
  explorer: 'Windows Explorer',
  msmpeng: 'Antimalware Service Executable',
  securityhealthservice: 'Windows Security Health Service',
  audiodg: 'Windows Audio Device Graph Isolation',
  'nvdisplay.container': 'NVIDIA Display Container LS',
  nvcontainer: 'NVIDIA Container',
  'armourycrate.service': 'Armoury Crate Service',
  armourycrate: 'Armoury Crate',
  asusoptimization: 'ASUS Optimization',
  tailscaled: 'Tailscale',
  'tailscale-ipn': 'Tailscale',
  glazewm: 'GlazeWM',
  zebar: 'Zebar',
  ollama: 'Ollama',
  node: 'Node.js JavaScript Runtime',
  pwsh: 'PowerShell 7',
  wslservice: 'Windows Subsystem for Linux',
  sihost: 'Shell Infrastructure Host',
  taskhostw: 'Host Process for Windows Tasks',
  ctfmon: 'CTF Loader',
  runtimebroker: 'Runtime Broker',
  conhost: 'Console Window Host',
  svchost: 'Host Process for Windows Services',
  dwm: 'Desktop Window Manager',
  lsass: 'Local Security Authority Process',
  csrss: 'Client Server Runtime Process',
  services: 'Services and Controller app',
  wininit: 'Windows Start-Up Application',
  winlogon: 'Windows Logon Application',
  smss: 'Windows Session Manager',
  fontdrvhost: 'Usermode Font Driver Host',
  bzminer: 'BzMiner',
  cloudflared: 'Cloudflare Tunnel',
};
const descOf = (name: string) => DESC[lc(name).replace(/\.exe$/, '')] ?? null;

/** apps Windows already runs in efficiency mode (Store apps in the background) */
const ECO_DEFAULT = new Set(['msedgewebview2.exe', 'phoneexperiencehost.exe', 'searchhost.exe', 'startmenuexperiencehost.exe', 'textinputhost.exe', 'steamwebhelper.exe']);

const PROTECTED = new Set(['system', 'system idle process', 'registry', 'memory compression', 'secure system', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'lsaiso', 'fontdrvhost', 'dwm', 'svchost']);
const AGENT_PID = 18244;
const isProtected = (p: { pid: number; name: string }) =>
  p.pid <= 4 ? 'system process' : p.pid === AGENT_PID ? "that's the AlwaysOn agent itself" : PROTECTED.has(lc(p.name)) ? 'critical system process' : null;

const W = 'C:\\Windows\\System32\\';
const PF = 'C:\\Program Files\\';
const LA = 'C:\\Users\\tobin\\AppData\\Local\\';
const MSW = 'Microsoft Windows';
const MSC = 'Microsoft Corporation';

let procs: P[] | null = null;
let nextPid = 30000;

interface AddOpts {
  pid?: number;
  parent?: number | null;
  spike?: number;
  age?: number;
  n?: number;
  status?: string;
  gpu?: number;
  /** KB/s */
  disk?: number;
  /** KB/s rx, tx */
  net?: [number, number];
  prio?: Priority;
  signer?: string | null;
  cmd?: string | null | ((i: number) => string);
  threads?: number;
}

function seedProcs(): P[] {
  const boot = now() - (3 * 86400 + 7 * 3600 + 22 * 60) * 1000;
  const out: P[] = [];
  let pid = 600;
  // explicit PIDs below must never be handed out to generated processes (deep links rely on them)
  const RESERVED = new Set([4, 140, 512, 760, 852, 980, 1004, 1088, 1460, 3012, 4120, 6240, AGENT_PID]);
  const bump = (lo: number, hi: number) => {
    do pid += 4 * Math.round(rnd(lo, hi));
    while (RESERVED.has(pid));
    return pid;
  };
  const add = (name: string, exe: string | null, user: string | null, w: number, memMb: number, o: AddOpts = {}) => {
    const n = o.n ?? 1;
    const first = o.pid ?? bump(20, 90);
    const signer = o.signer !== undefined ? o.signer : exe?.startsWith('C:\\Windows') ? MSW : null;
    for (let i = 0; i < n; i++) {
      const id = i === 0 ? first : bump(3, 40);
      const k = i === 0 ? 1 : rnd(0.15, 0.7);
      out.push({
        pid: id,
        parent: i === 0 ? (o.parent ?? null) : first,
        name,
        exe,
        user,
        w: w * k,
        spike: o.spike ?? 0.2,
        mem: Math.round((i === 0 ? memMb : memMb * rnd(0.2, 0.9)) * MB),
        start: o.age === undefined ? boot + rnd(5, 40) * 1000 : now() - o.age * 60e3 - i * rnd(2, 30) * 1000,
        status: o.status ?? 'run',
        gpu: (o.gpu ?? 0) * (i === 0 ? 1 : i === 1 ? 0.8 : 0.05),
        disk: (o.disk ?? 0) * 1024 * k,
        net: o.net ? [o.net[0] * 1024 * k, o.net[1] * 1024 * k] : [0, 0],
        prio: o.prio ?? 'normal',
        signer,
        cmd: typeof o.cmd === 'function' ? o.cmd(i) : (o.cmd === undefined ? (exe ? `"${exe}"` : null) : o.cmd),
        threads: Math.round(rnd(4, 40) * (i === 0 ? 1.6 : 0.7)),
        eco: ECO_DEFAULT.has(lc(name)),
      });
    }
    return first;
  };
  add('System', null, null, 0.4, 0.2, { pid: 4, parent: 0, disk: 180, net: [0, 0], signer: MSW, prio: 'high', cmd: null });
  add('Registry', null, null, 0.01, 62, { pid: 140, parent: 4, signer: MSW, cmd: null });
  add('smss.exe', W + 'smss.exe', 'SYSTEM', 0, 1.2, { pid: 512, parent: 4, prio: 'high' });
  add('Memory Compression', null, null, 0.05, 412, { pid: 3012, parent: 4, disk: 40, signer: MSW, cmd: null });
  add('csrss.exe', W + 'csrss.exe', 'SYSTEM', 0.08, 6, { pid: 760, n: 2, prio: 'high' });
  add('wininit.exe', W + 'wininit.exe', 'SYSTEM', 0, 7, { pid: 852, prio: 'high' });
  const services = add('services.exe', W + 'services.exe', 'SYSTEM', 0.03, 11, { pid: 980, parent: 852 });
  add('lsass.exe', W + 'lsass.exe', 'SYSTEM', 0.04, 24, { pid: 1004, parent: 852 });
  add('winlogon.exe', W + 'winlogon.exe', 'SYSTEM', 0, 12, { pid: 1088, prio: 'high' });
  add('fontdrvhost.exe', W + 'fontdrvhost.exe', 'UMFD-0', 0, 9, { n: 2 });
  add('dwm.exe', W + 'dwm.exe', 'DWM-1', 0.6, 182, { pid: 1460, parent: 1088, spike: 0.4, gpu: 2.5, prio: 'high' });
  const svc: [string, number, number, string][] = [
    ['SYSTEM', 48, 0.12, 'netsvcs -p'],
    ['NETWORK SERVICE', 22, 0.06, 'NetworkService -p'],
    ['LOCAL SERVICE', 31, 0.05, 'LocalServiceNetworkRestricted -p'],
    ['SYSTEM', 96, 0.18, 'wusvcs -p'],
    ['tobin', 28, 0.03, 'UnistackSvcGroup'],
    ['SYSTEM', 14, 0.01, 'DcomLaunch -p'],
    ['LOCAL SERVICE', 19, 0.04, 'LocalService -p'],
    ['SYSTEM', 61, 0.09, 'LocalSystemNetworkRestricted -p'],
    ['NETWORK SERVICE', 12, 0.02, 'RPCSS -p'],
    ['SYSTEM', 8, 0.01, 'appmodel -p'],
    ['tobin', 17, 0.02, 'ClipboardSvcGroup -p'],
    ['LOCAL SERVICE', 9, 0.01, 'LocalServiceNoNetwork -p'],
    ['SYSTEM', 33, 0.05, 'utcsvc -p'],
    ['SYSTEM', 140, 0.11, 'netsvcs -p -s wuauserv'],
  ];
  for (const [u, m, w, k] of svc) add('svchost.exe', W + 'svchost.exe', u, w, m, { parent: services, disk: 6, net: [1, 0.5], cmd: `${W}svchost.exe -k ${k}` });
  add('MsMpEng.exe', 'C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\4.18.24090.11-0\\MsMpEng.exe', 'SYSTEM', 0.25, 262, { parent: services, spike: 0.5, disk: 220, signer: MSW });
  add('SecurityHealthService.exe', W + 'SecurityHealthService.exe', 'SYSTEM', 0, 14, { parent: services });
  add('audiodg.exe', W + 'audiodg.exe', 'LOCAL SERVICE', 0.15, 21, { parent: services, prio: 'high' });
  add('NVDisplay.Container.exe', W + 'DriverStore\\FileRepository\\nv_dispig.inf_amd64\\Display.NvContainer\\NVDisplay.Container.exe', 'SYSTEM', 0.05, 38, { n: 2, parent: services, signer: 'NVIDIA Corporation', gpu: 0.2 });
  add('nvcontainer.exe', PF + 'NVIDIA Corporation\\NvContainer\\nvcontainer.exe', 'SYSTEM', 0.03, 44, { n: 2, parent: services, signer: 'NVIDIA Corporation', net: [0.4, 0.2] });
  add('ArmouryCrate.Service.exe', PF + 'ASUS\\ARMOURY CRATE Lite Service\\ArmouryCrate.Service.exe', 'SYSTEM', 0.06, 58, { parent: services, signer: 'ASUSTeK Computer Inc.' });
  add('AsusOptimization.exe', PF + 'ASUS\\ASUS System Analysis\\AsusOptimization.exe', 'SYSTEM', 0.02, 19, { parent: services, signer: 'ASUSTeK Computer Inc.' });
  add('tailscaled.exe', PF + 'Tailscale\\tailscaled.exe', 'SYSTEM', 0.04, 46, { parent: services, signer: 'Tailscale Inc.', net: [28, 22] });
  add('alwayson-agent.exe', LA + 'AlwaysOn\\alwayson-agent.exe', 'tobin', 0.35, 64, { pid: AGENT_PID, parent: services, age: 3 * 1440 + 7 * 60, signer: 'AlwaysOn', net: [14, 46], disk: 8, cmd: `"${LA}AlwaysOn\\alwayson-agent.exe" --service` });
  const explorer = add('explorer.exe', 'C:\\Windows\\explorer.exe', 'tobin', 0.4, 214, { pid: 6240, spike: 0.4, gpu: 0.3, disk: 4 });
  add('sihost.exe', W + 'sihost.exe', 'tobin', 0.02, 29, {});
  add('taskhostw.exe', W + 'taskhostw.exe', 'tobin', 0.01, 18, {});
  add('ctfmon.exe', W + 'ctfmon.exe', 'tobin', 0.02, 22, {});
  add('StartMenuExperienceHost.exe', 'C:\\Windows\\SystemApps\\Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy\\StartMenuExperienceHost.exe', 'tobin', 0, 78, { status: 'stop' });
  add('SearchHost.exe', 'C:\\Windows\\SystemApps\\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\\SearchHost.exe', 'tobin', 0, 164, { status: 'stop' });
  add('ShellExperienceHost.exe', 'C:\\Windows\\SystemApps\\ShellExperienceHost_cw5n1h2txyewy\\ShellExperienceHost.exe', 'tobin', 0, 61, { status: 'stop' });
  add('TextInputHost.exe', 'C:\\Windows\\SystemApps\\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\\TextInputHost.exe', 'tobin', 0.01, 47, {});
  add('RuntimeBroker.exe', W + 'RuntimeBroker.exe', 'tobin', 0.01, 24, { n: 4, cmd: `${W}RuntimeBroker.exe -Embedding` });
  add('PhoneExperienceHost.exe', 'C:\\Program Files\\WindowsApps\\Microsoft.YourPhone_1.24092.180.0_x64__8wekyb3d8bbwe\\PhoneExperienceHost.exe', 'tobin', 0.02, 96, { signer: MSC, net: [0.6, 0.3] });
  add('OneDrive.exe', LA + 'Microsoft\\OneDrive\\OneDrive.exe', 'tobin', 0.05, 118, { parent: explorer, signer: MSC, disk: 30, net: [6, 18], cmd: `"${LA}Microsoft\\OneDrive\\OneDrive.exe" /background` });
  add('ArmouryCrate.exe', 'C:\\Program Files\\WindowsApps\\B9ECED6F.ArmouryCrate_5.9.10.0_x64__qmba6cd70vzyy\\ArmouryCrate.exe', 'tobin', 0.03, 142, { parent: explorer, age: 3 * 1440, signer: 'ASUSTeK Computer Inc.' });
  add('glazewm.exe', PF + 'glzr.io\\GlazeWM\\glazewm.exe', 'tobin', 0.12, 36, { parent: explorer, signer: 'Glzr Software Pte. Ltd.' });
  add('zebar.exe', PF + 'glzr.io\\Zebar\\zebar.exe', 'tobin', 0.18, 88, { parent: explorer, n: 2, signer: 'Glzr Software Pte. Ltd.', gpu: 0.2 });
  add('tailscale-ipn.exe', PF + 'Tailscale\\tailscale-ipn.exe', 'tobin', 0.01, 31, { parent: explorer, signer: 'Tailscale Inc.' });
  add('1Password.exe', LA + '1Password\\app\\8\\1Password.exe', 'tobin', 0.06, 210, { parent: explorer, n: 3, signer: 'AgileBits Inc.', net: [0.4, 0.2] });
  add('chrome.exe', PF + 'Google\\Chrome\\Application\\chrome.exe', 'tobin', 2.2, 640, {
    parent: explorer,
    n: 11,
    spike: 0.8,
    age: 312,
    gpu: 3,
    disk: 60,
    net: [420, 38],
    signer: 'Google LLC',
    cmd: (i) =>
      i === 0
        ? `"${PF}Google\\Chrome\\Application\\chrome.exe" --profile-directory=Default`
        : i === 1
          ? `"${PF}Google\\Chrome\\Application\\chrome.exe" --type=gpu-process --gpu-preferences=UAAAAAAAAADgAAAEAAAAAAAAAAAAAAAAAABgAAEAAAA --field-trial-handle=1880`
          : `"${PF}Google\\Chrome\\Application\\chrome.exe" --type=renderer --renderer-client-id=${20 + i} --field-trial-handle=1880`,
  });
  add('Code.exe', LA + 'Programs\\Microsoft VS Code\\Code.exe', 'tobin', 1.6, 520, {
    parent: explorer,
    n: 7,
    spike: 0.6,
    age: 186,
    gpu: 1.2,
    disk: 40,
    net: [3, 1],
    signer: MSC,
    cmd: (i) => (i === 0 ? `"${LA}Programs\\Microsoft VS Code\\Code.exe" D:\\code\\alwayson` : `"${LA}Programs\\Microsoft VS Code\\Code.exe" --type=${['gpu-process', 'utility', 'renderer', 'utility', 'renderer', 'utility'][i - 1]}`),
  });
  add('rust-analyzer.exe', 'C:\\Users\\tobin\\.vscode\\extensions\\rust-lang.rust-analyzer-0.3.2146-win32-x64\\server\\rust-analyzer.exe', 'tobin', 0.3, 1180, { spike: 0.2, age: 184, disk: 380, signer: null, cmd: 'rust-analyzer.exe --stdio' });
  add('node.exe', PF + 'nodejs\\node.exe', 'tobin', 0.5, 210, { n: 2, spike: 0.7, age: 92, disk: 12, net: [6, 9], signer: 'OpenJS Foundation', cmd: (i) => (i === 0 ? `"${PF}nodejs\\node.exe" D:\\code\\alwayson\\web\\node_modules\\vite\\bin\\vite.js` : `"${PF}nodejs\\node.exe" D:\\code\\alwayson\\web\\node_modules\\esbuild\\bin\\esbuild --service=0.24.0 --ping`) });
  add('WindowsTerminal.exe', 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.21.2911.0_x64__8wekyb3d8bbwe\\WindowsTerminal.exe', 'tobin', 0.08, 124, { parent: explorer, age: 140, signer: MSC, gpu: 0.4 });
  add('OpenConsole.exe', 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.21.2911.0_x64__8wekyb3d8bbwe\\OpenConsole.exe', 'tobin', 0.01, 9, { n: 2, age: 140, signer: MSC });
  add('pwsh.exe', PF + 'PowerShell\\7\\pwsh.exe', 'tobin', 0.02, 96, { n: 2, age: 138, signer: MSC, cmd: `"${PF}PowerShell\\7\\pwsh.exe" -NoLogo` });
  add('vmmemWSL', null, 'tobin', 0.5, 1840, { spike: 0.3, age: 3 * 1440, disk: 90, net: [12, 4], signer: MSW, cmd: null });
  add('wslservice.exe', PF + 'WSL\\wslservice.exe', 'SYSTEM', 0.02, 22, { parent: services, signer: MSC });
  add('bzminer.exe', LA + 'AlwaysOn\\miner\\bzminer\\bzminer.exe', 'tobin', 3.1, 920, {
    pid: 4120,
    parent: AGENT_PID,
    spike: 0.1,
    age: 118,
    net: [3.2, 1.4],
    disk: 2,
    prio: 'below_normal',
    signer: 'BzMiner',
    cmd: `"${LA}AlwaysOn\\miner\\bzminer\\bzminer.exe" -a pearl -w prl1q8w3…k2x.rig4070 -p stratum+ssl://pearl.herominers.com:1190 --http_port 4014 --nc 1`,
  });
  add('ollama.exe', LA + 'Programs\\Ollama\\ollama.exe', 'tobin', 0.08, 380, { age: 3 * 1440, gpu: 0.6, net: [0.2, 0.1], signer: 'Ollama Inc.', cmd: `"${LA}Programs\\Ollama\\ollama.exe" serve` });
  add('cargo-watch.exe', 'C:\\Users\\tobin\\.cargo\\bin\\cargo-watch.exe', 'tobin', 0.06, 18, { age: 74, disk: 6, signer: null, cmd: 'cargo-watch.exe -x "check -p ao-system"' });
  add('cloudflared.exe', 'C:\\Users\\tobin\\tools\\cloudflared.exe', 'tobin', 0.04, 34, { age: 410, net: [22, 31], signer: null, cmd: 'C:\\Users\\tobin\\tools\\cloudflared.exe tunnel run dev-preview' });
  add('Discord.exe', LA + 'Discord\\app-1.0.9172\\Discord.exe', 'tobin', 0.5, 290, { parent: explorer, n: 5, spike: 0.5, age: 3 * 1440, gpu: 0.6, net: [24, 6], signer: 'Discord Inc.' });
  add('Spotify.exe', 'C:\\Users\\tobin\\AppData\\Roaming\\Spotify\\Spotify.exe', 'tobin', 0.35, 220, { parent: explorer, n: 4, age: 96, gpu: 0.3, net: [44, 2], disk: 20, signer: 'Spotify AB' });
  add('steam.exe', 'C:\\Program Files (x86)\\Steam\\steam.exe', 'tobin', 0.06, 128, { parent: explorer, age: 3 * 1440, net: [2, 1], signer: 'Valve Corp.', cmd: '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent' });
  add('steamwebhelper.exe', 'C:\\Program Files (x86)\\Steam\\bin\\cef\\cef.win7x64\\steamwebhelper.exe', 'tobin', 0.04, 160, { n: 5, age: 3 * 1440, signer: 'Valve Corp.' });
  add('msedgewebview2.exe', 'C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\131.0.2903.70\\msedgewebview2.exe', 'tobin', 0.04, 84, { n: 6, signer: MSC });
  add('Obsidian.exe', LA + 'Programs\\Obsidian\\Obsidian.exe', 'tobin', 0.05, 180, { parent: explorer, n: 3, age: 640, signer: 'Dynalist Inc.' });
  add('conhost.exe', W + 'conhost.exe', 'tobin', 0, 8, { n: 3 });
  return out;
}

const all = () => (procs ??= seedProcs());

/** rust-analyzer is re-indexing after a big cargo change: well above its own baseline */
const RA_BUSY = () => rnd(8.5, 12.5);

function liveProcs(): ProcInfoX[] {
  const list = all();
  const raw = list.map((p) => {
    if (p.suspended) return 0;
    if (p.name === 'bzminer.exe' && !S.minerOn) return 0;
    const burst = Math.random() < p.spike * 0.12 ? rnd(2, 4) : 1;
    return p.w * rnd(0.6, 1.4) * burst;
  });
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  const scale = S.cpu / sum;
  // the miner takes what the GPU is busy with beyond the desktop's own share
  const gpuOther = list.reduce((a, p) => a + (p.suspended ? 0 : p.gpu), 0);
  const minerGpu = S.minerOn ? Math.max(0, S.gpu - gpuOther * 1.1) : 0;
  return list.map((p, i) => {
    const off = p.suspended || (p.name === 'bzminer.exe' && !S.minerOn);
    const busy = p.disk > 0 && Math.random() < 0.18 ? rnd(2, 6) : 1;
    const disk = off ? 0 : p.disk * rnd(0.3, 1.4) * busy;
    const ra = p.name === 'rust-analyzer.exe' && !off;
    return {
      pid: p.pid,
      parent: p.parent,
      name: p.name,
      cpu: round(Math.min(100, ra ? RA_BUSY() : raw[i] * scale), 1),
      mem: Math.max(0, Math.round(p.mem * rnd(0.985, 1.015))),
      user: p.user,
      exe: p.exe,
      start_time_ms: p.start,
      status: p.suspended ? 'stop' : p.status,
      // Start, Search and Shell Experience are parked by Windows itself while closed
      suspended_by: p.suspended ? 'user' : p.status === 'stop' ? 'system' : null,
      gpu: off ? 0 : round(p.name === 'bzminer.exe' ? minerGpu : p.gpu * rnd(0.6, 1.4), 1),
      disk_read_bytes_s: Math.round(disk * 0.62),
      disk_write_bytes_s: Math.round(disk * 0.38),
      priority: p.prio,
      description: descOf(p.name),
      efficiency: !!p.eco,
    };
  });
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
  const key = (p: ProcInfoX): number | string =>
    sort === 'mem' ? p.mem : sort === 'name' ? p.name.toLowerCase() : sort === 'pid' ? p.pid : sort === 'start' ? (p.start_time_ms ?? 0) : p.cpu;
  list.sort((a, b) => (key(a) < key(b) ? -dir : key(a) > key(b) ? dir : a.pid - b.pid));
  return { total: list.length, grouped: false, processes: limit ? list.slice(0, limit) : list };
}

function find(pid: number): P {
  const p = all().find((x) => x.pid === pid);
  if (!p) X.fail(404, `No process with pid ${pid}`);
  return p!;
}

function killPid(pid: number): KillResult {
  const p = find(pid);
  const why = isProtected(p);
  if (why) X.fail(400, `Refusing to end ${p.name}: ${why}`);
  procs = all().filter((x) => x.pid !== pid);
  // Explorer comes straight back, like on Windows.
  if (lc(p.name) === 'explorer') setTimeout(() => procs?.push({ ...p, pid: (nextPid += 4), start: now() }), 2500);
  return { pid, name: p.name, killed: true, error: null };
}

function killName(name: string) {
  const n = lc(name);
  const hits = all().filter((p) => lc(p.name) === n);
  if (!hits.length) X.fail(404, `No process named ${name}`);
  if (isProtected(hits[0])) X.fail(400, `Refusing to end ${hits[0].name}: critical system process`);
  const results = hits.map((p) => killPid(p.pid));
  return { name: hits[0].name, killed: results.length, results };
}

const PRIOS: Priority[] = ['idle', 'below_normal', 'normal', 'above_normal', 'high', 'realtime'];

function setPriority(pid: number, priority: unknown) {
  const p = find(pid);
  if (!PRIOS.includes(priority as Priority)) X.fail(400, `Unknown priority ${String(priority)}`);
  const why = isProtected(p);
  if (why) X.fail(400, `Refusing to change ${p.name}: ${why}`);
  p.prio = priority as Priority;
  return { pid, name: p.name, priority: p.prio };
}

function setSuspended(pid: number, on: boolean) {
  const p = find(pid);
  const why = isProtected(p);
  if (why) X.fail(400, `Refusing to ${on ? 'suspend' : 'resume'} ${p.name}: ${why}`);
  p.suspended = on;
  return { pid, name: p.name, suspended: on };
}

function restart(pid: number) {
  const p = find(pid);
  const why = isProtected(p);
  if (why) X.fail(400, `Refusing to restart ${p.name}: ${why}`);
  const n = lc(p.name);
  const family = all().filter((x) => lc(x.name) === n);
  procs = all().filter((x) => lc(x.name) !== n);
  const t = now();
  const fresh = family.map((x, i) => ({ ...x, pid: (nextPid += 4 * (i + 1)), start: t, suspended: false }));
  const main = fresh[0];
  for (const f of fresh.slice(1)) f.parent = main.pid;
  setTimeout(() => procs?.push(...fresh), 1200);
  return { pid: main.pid, name: p.name, restarted: true, previous_pid: pid };
}

function details(pid: number): ProcDetails {
  const p = find(pid);
  const live = liveProcs().find((x) => x.pid === pid);
  const parent = p.parent != null ? all().find((x) => x.pid === p.parent) : null;
  const off = p.suspended;
  return {
    pid,
    name: p.name,
    parent: p.parent,
    parent_name: parent?.name ?? (p.parent === 0 ? 'System Idle Process' : null),
    cmdline: p.cmd,
    exe: p.exe,
    user: p.user,
    start_time_ms: p.start,
    status: off ? 'stop' : p.status,
    threads: p.threads,
    handles: Math.round(p.threads * rnd(18, 34)),
    gpu: live?.gpu ?? null,
    disk_read_bytes_s: live?.disk_read_bytes_s ?? null,
    disk_write_bytes_s: live?.disk_write_bytes_s ?? null,
    net_rx_bytes_s: off ? 0 : Math.round(p.net[0] * rnd(0.4, 1.6)),
    net_tx_bytes_s: off ? 0 : Math.round(p.net[1] * rnd(0.4, 1.6)),
    signer: p.signer,
    description: descOf(p.name),
    priority: p.prio,
  };
}

function setEfficiency(pid: number, on: boolean) {
  const p = find(pid);
  const why = isProtected(p);
  if (why) X.fail(400, `Refusing to change ${p.name}: ${why}`);
  p.eco = on;
  return { pid, name: p.name, efficiency: on };
}

// ------------------------------------------------------------------------------------------ icons

/** tiny brand-colour SVG app icons (the real agent would extract the exe's icon as a PNG) */
const svg = (body: string) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">${body}</svg>`);
function sector(a0: number, a1: number, r: number) {
  const pt = (a: number) => `${(24 + r * Math.cos((a * Math.PI) / 180)).toFixed(2)} ${(24 + r * Math.sin((a * Math.PI) / 180)).toFixed(2)}`;
  return `M24 24 L${pt(a0)} A${r} ${r} 0 0 1 ${pt(a1)} Z`;
}
const ICONS: Record<string, string> = {
  chrome: svg(
    `<path d="${sector(210, 330, 22)}" fill="#DB4437"/><path d="${sector(330, 450, 22)}" fill="#F4B400"/><path d="${sector(90, 210, 22)}" fill="#0F9D58"/><circle cx="24" cy="24" r="10" fill="#fff"/><circle cx="24" cy="24" r="7.6" fill="#4285F4"/>`,
  ),
  code: svg(
    `<rect x="3" y="3" width="42" height="42" rx="10" fill="#0065A9"/><path fill="#fff" fill-rule="evenodd" d="M32.5 9 37 11.2v25.6L32.5 39 19.6 27.4l-6.3 4.8L11 31V17l2.3-1.2 6.3 4.8zm0 8.6L24.4 24l8.1 6.4zM13.6 20v8l4-4z"/>`,
  ),
  steam: svg(
    `<circle cx="24" cy="24" r="21" fill="#1B2838"/><circle cx="30" cy="18.5" r="6.6" fill="none" stroke="#fff" stroke-width="2.6"/><circle cx="30" cy="18.5" r="3.2" fill="#fff"/><path d="M8 27.5 17 31.4" stroke="#fff" stroke-width="3" stroke-linecap="round"/><circle cx="18.5" cy="31.5" r="4.6" fill="#fff"/><circle cx="18.5" cy="31.5" r="2.2" fill="#1B2838"/><path d="M21.5 28.5 26 22.6" stroke="#fff" stroke-width="3" stroke-linecap="round"/>`,
  ),
  discord: svg(
    `<rect x="3" y="3" width="42" height="42" rx="12" fill="#5865F2"/><path fill="#fff" d="M33.6 15.4a20 20 0 0 0-5-1.6l-.6 1.3a18.6 18.6 0 0 0-5.6 0l-.6-1.3a20 20 0 0 0-5 1.6C13.6 20.1 12.8 24.7 13.2 29.2a20.2 20.2 0 0 0 6.1 3.1l1.3-2.1c-.7-.3-1.4-.6-2-1l.5-.4a14.4 14.4 0 0 0 12.4 0l.5.4c-.6.4-1.3.7-2 1l1.3 2.1a20.1 20.1 0 0 0 6.1-3.1c.5-5.2-.8-9.8-3.8-13.8z"/><ellipse cx="20.3" cy="25.4" rx="2.1" ry="2.3" fill="#5865F2"/><ellipse cx="27.7" cy="25.4" rx="2.1" ry="2.3" fill="#5865F2"/>`,
  ),
  spotify: svg(
    `<circle cx="24" cy="24" r="21" fill="#1DB954"/><g fill="none" stroke="#121212" stroke-linecap="round"><path d="M13 18.6c7.4-2.3 15.6-1.6 22 2" stroke-width="3.4"/><path d="M14.4 24.6c6.2-1.8 12.8-1.2 18.2 1.8" stroke-width="2.8"/><path d="M15.6 30.2c5-1.3 10-.9 14.4 1.4" stroke-width="2.3"/></g>`,
  ),
};
ICONS.steamwebhelper = ICONS.steam;
function icons(q: URLSearchParams) {
  const names = (q.get('names') ?? '').split(',').map((n) => n.trim().toLowerCase()).filter(Boolean).slice(0, 64);
  return { icons: Object.fromEntries(names.map((n) => [n, ICONS[n.replace(/\.exe$/, '')] ?? null])) };
}

// ------------------------------------------------------------------------------------------ startup apps

interface StartupItem {
  id: string;
  name: string;
  publisher: string | null;
  command: string;
  location: 'registry' | 'folder' | 'task';
  enabled: boolean;
  /** always 'none' / null from the real agent: Windows has no supported API for Task Manager's numbers */
  impact: 'high' | 'medium' | 'low' | 'none';
  delay_ms: number | null;
  /** 'machine' = HKLM / all-users folder / system task: changing it needs an elevated agent */
  scope: 'user' | 'machine';
}
let startup: StartupItem[] | null = null;
/** the mock agent runs unelevated, like a normal sign-in session */
const ELEVATED = false;
function seedStartup(): StartupItem[] {
  const RO = 'C:\\Users\\tobin\\AppData\\Roaming\\';
  const it = (id: string, name: string, publisher: string | null, command: string, location: StartupItem['location'], enabled: boolean, scope: StartupItem['scope'] = 'user'): StartupItem => ({
    id,
    name,
    publisher,
    command,
    location,
    enabled,
    impact: 'none',
    delay_ms: null,
    scope,
  });
  return [
    it('registry-steam-4f1c2a', 'Steam', 'Valve Corp.', '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent', 'registry', true),
    it('registry-discord-9b07e3', 'Discord', 'Discord Inc.', `"${LA}Discord\\Update.exe" --processStart Discord.exe`, 'registry', true),
    it('task-armourycrate-27d5c0', 'Armoury Crate', 'ASUSTeK Computer Inc.', 'C:\\Program Files\\WindowsApps\\B9ECED6F.ArmouryCrate_5.9.10.0_x64__qmba6cd70vzyy\\ArmouryCrate.exe', 'task', true, 'machine'),
    it('registry-spotify-e3a810', 'Spotify', 'Spotify AB', `"${RO}Spotify\\Spotify.exe" --autostart --minimized`, 'registry', true),
    it('registry-onedrive-5c62f9', 'Microsoft OneDrive', MSC, `"${LA}Microsoft\\OneDrive\\OneDrive.exe" /background`, 'registry', true),
    it('folder-ollama-71be04', 'Ollama', 'Ollama Inc.', `"${LA}Programs\\Ollama\\ollama app.exe"`, 'folder', true),
    it('registry-teams-0d93aa', 'Microsoft Teams', MSC, 'ms-teams.exe msteams:system-initiated', 'registry', false),
    it('registry-1password-c4e217', '1Password', 'AgileBits Inc.', `"${LA}1Password\\app\\8\\1Password.exe" --silent`, 'registry', true),
    it('registry-tailscale-8a5d31', 'Tailscale', 'Tailscale Inc.', `"${PF}Tailscale\\tailscale-ipn.exe"`, 'registry', true, 'machine'),
    it('folder-glazewm-3f0b6e', 'GlazeWM', 'Glzr Software Pte. Ltd.', `"${PF}glzr.io\\GlazeWM\\glazewm.exe"`, 'folder', true),
    it('registry-nvidiabroadcast-b2c94d', 'NVIDIA Broadcast', 'NVIDIA Corporation', `"${PF}NVIDIA Corporation\\NVIDIA Broadcast\\NVIDIA Broadcast.exe" --process-start-args "--startup"`, 'registry', false, 'machine'),
    it('registry-securityhealth-6e18f2', 'Windows Security notification icon', MSW, '%windir%\\system32\\SecurityHealthSystray.exe', 'registry', true, 'machine'),
    it('registry-slack-a90c57', 'Slack', 'Slack Technologies, LLC', `"${LA}slack\\slack.exe" --process-start-args --startup`, 'registry', false),
    it('registry-zoom-15f7d8', 'Zoom Workplace', 'Zoom Video Communications, Inc.', `"${RO}Zoom\\bin\\Zoom.exe" --background`, 'registry', false),
    it('registry-microsoftedgeautolaunch-d41a7b', 'Microsoft Edge', MSC, '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --no-startup-window --win-session-start', 'registry', false),
    it('task-alwayson-agent-2e7c90', 'AlwaysOn Agent', 'AlwaysOn', `"${LA}AlwaysOn\\alwayson-agent.exe" --service`, 'task', true),
    it('folder-zebar-f86b13', 'Zebar', 'Glzr Software Pte. Ltd.', `"${PF}glzr.io\\Zebar\\zebar.exe"`, 'folder', true),
  ];
}
const allStartup = () => (startup ??= seedStartup());
const startupBy = (slug: string) => allStartup().find((x) => x.id.split('-').slice(1, -1).join('-') === slug);
function setStartup(id: string, enabled: unknown) {
  const it = allStartup().find((x) => x.id === id);
  if (!it) X.fail(404, `No startup entry ${id}`);
  if (typeof enabled !== 'boolean') X.fail(400, 'enabled must be true or false');
  if (/alwayson/i.test(`${it!.id} ${it!.command}`) && !enabled) X.fail(400, "AlwaysOn can't disable its own agent: you'd lose remote access after the next restart");
  if (it!.scope === 'machine' && !ELEVATED) X.fail(400, `${it!.name} starts for every user on this PC. Changing it needs AlwaysOn running as administrator.`);
  it!.enabled = enabled as boolean;
  return it!;
}

/** 60 s (default) of 2 s samples around the process's current values. */
function history(pid: number, windowMs: number) {
  const p = find(pid);
  const live = liveProcs().find((x) => x.pid === pid)!;
  const step = 2000;
  const n = Math.max(2, Math.min(180, Math.round(windowMs / step)));
  const t = now();
  const pts: HistPoint[] = [];
  let c = live.cpu * rnd(0.6, 1.2);
  let m = p.mem * rnd(0.97, 1);
  for (let i = n - 1; i >= 0; i--) {
    c = Math.max(0, c + (live.cpu - c) * 0.25 + rnd(-1, 1) * Math.max(0.3, live.cpu * 0.25) + (Math.random() < p.spike * 0.08 ? live.cpu * 1.5 : 0));
    m = m + (p.mem - m) * 0.1 + rnd(-1, 1) * p.mem * 0.004;
    pts.push({ ts: t - i * step, cpu: round(i === 0 ? live.cpu : c, 1), mem: Math.round(i === 0 ? live.mem : m), gpu: live.gpu ?? null });
  }
  return { interval_ms: step, points: pts };
}

/** Rolling per-app percentiles (whole app = all its processes), keyed by lower-case exe name. */
function baselines(): Record<string, Baseline> {
  const list = all();
  const totalW = list.reduce((a, p) => a + p.w, 0) || 1;
  const m = new Map<string, P[]>();
  for (const p of list) m.set(p.name.toLowerCase(), [...(m.get(p.name.toLowerCase()) ?? []), p]);
  const out: Record<string, Baseline> = {};
  for (const [k, ps] of m) {
    const w = ps.reduce((a, p) => a + p.w, 0);
    const spike = Math.max(...ps.map((p) => p.spike));
    const p50 = (w / totalW) * S.cpuTarget;
    out[k] = {
      cpu_p50: round(p50, 2),
      cpu_p95: round(p50 * (1.8 + spike * 3) + 0.3, 2),
      mem_p50: Math.round(ps.reduce((a, p) => a + p.mem, 0)),
      gpu_p50: ps[0].name === 'bzminer.exe' ? 95 : round(ps.reduce((a, p) => a + p.gpu, 0), 1),
      samples: 8640,
    };
  }
  // rust-analyzer normally idles once the workspace is indexed
  out['rust-analyzer.exe'] = { cpu_p50: 0.9, cpu_p95: 3.6, mem_p50: 1080 * MB, gpu_p50: 0, samples: 8640 };
  return out;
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
    safe: 'Safe to end — VS Code restarts it automatically within a few seconds. Do it if it stays pinned after a big `cargo` change.',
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
  'cargo-watch': {
    what: '**cargo-watch**, a Rust dev tool installed with `cargo install`. It re-runs `cargo check -p ao-system` whenever a file changes — you started it from a terminal about an hour ago.',
    safe: "It's unsigned because locally built crates never are; the path (`.cargo\\bin`) and command line match a normal install. Safe to end — your build just stops re-running.",
    kill: true,
  },
  cloudflared: {
    what: '**cloudflared**, the Cloudflare Tunnel client. The command line runs a tunnel named `dev-preview`, which exposes a local dev server on a public URL.',
    safe: "Unsigned copy in `C:\\Users\\tobin\\tools` rather than an installer path — worth a look if you don't remember starting it. Ending it closes the public tunnel.",
    kill: true,
  },
  ollama: { what: '**Ollama**, a local LLM server. It keeps a model loaded in VRAM, which competes with the miner for GPU memory.', safe: 'Safe to end; it restarts with the tray app.', kill: true },
};

const memStr = (b: number) => (b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.round(b / MB)} MB`);

function insight(body: Body): { text: string; proposals: Proposal[]; info: ProcInfoX | null } {
  const list = liveProcs();
  const pid = Number(body.pid);
  const p = list.find((x) => x.pid === pid) ?? null;
  const name = p?.name ?? String(body.name ?? 'this process');
  const k = KNOWN[lc(name)];
  const siblings = list.filter((x) => x.name === name);
  const mem = siblings.reduce((a, b) => a + b.mem, 0);
  const cpu = siblings.reduce((a, b) => a + b.cpu, 0);
  const gpu = siblings.reduce((a, b) => a + (b.gpu ?? 0), 0);
  const base = (body.baseline as Baseline | null | undefined) ?? baselines()[name.toLowerCase()];
  let usage = `Right now ${siblings.length > 1 ? `its ${siblings.length} processes use` : 'it uses'} **${cpu.toFixed(1)}% CPU**${gpu >= 5 ? `, **${Math.round(gpu)}% GPU**` : ''} and **${memStr(mem)}** of memory`;
  if (base) {
    const high = cpu > Math.max(base.cpu_p95 * 1.5, base.cpu_p50 + 5);
    // Same statistic (the median) the card and headline quote, so the AI never contradicts them.
    const typical = base.cpu_p50 < 1 ? 'under 1%' : `about ${base.cpu_p50.toFixed(base.cpu_p50 >= 9.95 ? 0 : 1)}%`;
    usage += high
      ? ` — **unusual**: over the last month it usually sits ${typical} CPU.`
      : `, in line with its usual ${typical} CPU / ${memStr(base.mem_p50)}.`;
    if (high && lc(name) === 'rust-analyzer') usage += ' That pattern matches a re-index after a `Cargo.lock` change; it normally settles within a few minutes.';
  } else usage += cpu > 5 ? ' — noticeably busy.' : '.';
  const what = k?.what ?? `**${name}**${p?.exe ? `, running from \`${p.exe}\`` : ''}. I don't recognise it as a Windows component, so it's most likely part of an app you installed.`;
  const safe = k?.safe ?? (p && isProtected(p) ? 'Protected by Windows — it cannot be ended.' : 'Probably safe to end, but save your work in the app it belongs to first.');
  const text = `${what}\n\n${usage}\n\n**Safe to end?** ${safe}`;
  const proposals: Proposal[] = [];
  const short = name.replace(/\.exe$/i, '');
  const prop = (o: Omit<Proposal, 'proposal_id' | 'status' | 'source' | 'created_ms'>) =>
    proposals.push(X.registerProposal({ proposal_id: '', status: 'proposed', source: 'process', created_ms: now(), ...o }));
  if (p && lc(name) === 'rust-analyzer' && p.priority !== 'idle')
    prop({ action: 'process.set_priority', title: 'Lower rust-analyzer to Idle priority', args: { pid, priority: 'idle' }, reason: 'Keeps indexing going without slowing the miner or your editor.', dangerous: false });
  if (p && k?.kill && !isProtected(p))
    prop({
      action: siblings.length > 1 ? 'process.kill_by_name' : 'process.kill',
      title: siblings.length > 1 ? `End all ${siblings.length} ${short} processes` : `End ${short}`,
      args: siblings.length > 1 ? { name } : { pid },
      reason: 'Frees the CPU and memory listed above.',
      dangerous: true,
    });
  return { text, proposals, info: p };
}

export const routes: MockRoute[] = [
  ['GET', /^\/processes$/, (_b, _m, q) => listProcs(q)],
  ['GET', /^\/processes\/icons$/, (_b, _m, q) => icons(q)],
  ['GET', /^\/processes\/baselines$/, () => ({ window_days: 30, baselines: baselines() })],
  ['GET', /^\/processes\/(\d+)$/, (_b, m) => details(Number(m[1]))],
  ['GET', /^\/processes\/(\d+)\/history$/, (_b, m, q) => history(Number(m[1]), Number(q.get('window_ms') ?? 60000))],
  [
    'GET',
    /^\/processes\/(\d+)\/priority$/,
    (_b, m) => {
      const p = find(Number(m[1]));
      return { pid: p.pid, name: p.name, priority: p.prio };
    },
  ],
  [
    'POST',
    /^\/processes\/(\d+)\/priority$/,
    async (b, m) => {
      await X.sleep(220);
      const r = setPriority(Number(m[1]), b.priority);
      addTimeline('processes', 'info', `${r.name} priority → ${String(r.priority).replace('_', ' ')}`, `pid ${r.pid} · from this device`);
      return r;
    },
  ],
  [
    'POST',
    /^\/processes\/(\d+)\/(suspend|resume)$/,
    async (_b, m) => {
      await X.sleep(200);
      const r = setSuspended(Number(m[1]), m[2] === 'suspend');
      addTimeline('processes', 'info', `${r.suspended ? 'Suspended' : 'Resumed'} ${r.name}`, `pid ${r.pid} · from this device`);
      return r;
    },
  ],
  [
    'POST',
    /^\/processes\/(\d+)\/efficiency$/,
    async (b, m) => {
      await X.sleep(180);
      const r = setEfficiency(Number(m[1]), b.on === true);
      addTimeline('processes', 'info', `Efficiency mode ${r.efficiency ? 'on' : 'off'} for ${r.name}`, `pid ${r.pid} · from this device`);
      return r;
    },
  ],
  ['GET', /^\/startup$/, async () => (await X.sleep(260), { items: allStartup().map((x) => ({ ...x })) })],
  [
    'POST',
    /^\/startup\/([\w.-]+)$/,
    async (b, m) => {
      await X.sleep(240);
      const r = setStartup(m[1], b.enabled);
      addTimeline('processes', 'info', `${r.enabled ? 'Enabled' : 'Disabled'} ${r.name} at startup`, 'from this device');
      return { ...r };
    },
  ],
  [
    'POST',
    /^\/processes\/(\d+)\/restart$/,
    async (_b, m) => {
      await X.sleep(420);
      const r = restart(Number(m[1]));
      addTimeline('processes', 'info', `Restarted ${r.name}`, `pid ${r.previous_pid} → ${r.pid} · from this device`);
      return r;
    },
  ],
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
];

/** topic `processes`: the top 150 by CPU with each system sample (same entry shape as GET /processes) */
export const topics = {
  processes: () => {
    const list = liveProcs().sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
    return { ts: now(), total: list.length, processes: list.slice(0, 150) };
  },
};
export const cadence = { processes: 2000 };

export const actions: MockAction[] = [
  { id: 'process.kill', title: 'End process', args: { pid: 'number', force: 'boolean?' }, dangerous: true, run: (a) => killPid(Number(a.pid)) },
  { id: 'process.kill_by_name', title: 'End all processes by name', args: { name: 'string', force: 'boolean?' }, dangerous: true, run: (a) => killName(String(a.name)) },
  { id: 'process.set_priority', title: 'Set process priority', args: { pid: 'number', priority: 'string' }, dangerous: false, run: (a) => setPriority(Number(a.pid), a.priority) },
  { id: 'process.suspend', title: 'Suspend process', args: { pid: 'number' }, dangerous: false, run: (a) => setSuspended(Number(a.pid), true) },
  { id: 'process.resume', title: 'Resume process', args: { pid: 'number' }, dangerous: false, run: (a) => setSuspended(Number(a.pid), false) },
  { id: 'process.set_efficiency', title: 'Set efficiency mode', args: { pid: 'number', on: 'boolean' }, dangerous: false, run: (a) => setEfficiency(Number(a.pid), a.on === true) },
  { id: 'startup.set_enabled', title: 'Enable or disable a startup app', args: { id: 'string', enabled: 'boolean' }, dangerous: false, run: (a) => setStartup(String(a.id), a.enabled) },
];

export const ask: Record<string, (body: Body) => string> = {
  processes: () =>
    "**rust-analyzer** is the one outlier: it's at about 10% CPU against its usual 1%, which looks like a re-index after a cargo change. **bzminer** owns the GPU as expected, and **Chrome** and **VS Code** are the biggest memory users, which is normal for them.\n\nIf the editor feels slow, set rust-analyzer to Idle priority rather than ending it.",
  startup: () => {
    const off = ['steam', 'discord', 'spotify', 'ollama'].map(startupBy).filter((x): x is StartupItem => !!x && x.enabled);
    const names = off.map((x) => x.name);
    if (!names.length) return "Your startup list is already lean. What's left (**Tailscale**, **1Password**, **GlazeWM** and the **AlwaysOn Agent**) is either needed for remote access or light enough not to matter.";
    return `You can safely turn off **${names.join('**, **')}**. None of them need to be running before you open them, and each one loads its own updater and background helpers at sign-in.\n\n- **Steam** and **Discord** are the heaviest. Both open in a few seconds when you start them yourself.\n- **Armoury Crate** is worth keeping on this laptop: it applies your fan and performance profile.\n- Keep **Tailscale** and the **AlwaysOn Agent**. Without them you can't reach this PC remotely after a restart.`;
  },
};

export const askActions: Record<string, (body: Body) => Proposal[]> = {
  processes: () => {
    const ra = all().find((p) => p.name === 'rust-analyzer.exe');
    return ra && ra.prio !== 'idle'
      ? [X.registerProposal({ proposal_id: '', action: 'process.set_priority', title: 'Lower rust-analyzer to Idle priority', args: { pid: ra.pid, priority: 'idle' }, reason: 'It keeps indexing without competing with your editor.', dangerous: false, status: 'proposed', source: 'ask', created_ms: now() })]
      : [];
  },
  // one proposal per app the answer recommends; the Startup page turns them into "Turn off X" chips
  startup: () => {
    const why: Record<string, string> = { steam: 'Updates games and opens the store at every sign-in', discord: 'Loads its updater and voice engine before you need them', spotify: 'Starts the player and its helpers in the background', ollama: 'Holds GPU memory for a model you may not use today' };
    return Object.keys(why)
      .map((slug) => [slug, startupBy(slug)] as const)
      .filter((e): e is readonly [string, StartupItem] => !!e[1] && e[1].enabled)
      .map(([slug, x]) =>
        X.registerProposal({
          proposal_id: '',
          action: 'startup.set_enabled',
          title: `Turn off ${x.name}`,
          args: { id: x.id, enabled: false },
          reason: why[slug],
          dangerous: false,
          status: 'proposed',
          source: 'ask',
          created_ms: now(),
        }),
      );
  },
};
