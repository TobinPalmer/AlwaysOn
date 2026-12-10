// Local signature table: a cached one-liner for well-known executables so the detail sheet can say
// what something is instantly, without an AI round trip. Unknown names (or unsigned binaries that
// aren't listed here) get the streamed AI explanation automatically. `glyph` gives Windows and system
// components a recognisable fallback tile when the agent has no real icon for them.

import type { IconName } from '$lib/ui/icons';

export type GlyphTint = 'accent' | 'neutral' | 'good' | 'cool' | 'warn' | 'bad';

export interface Signature {
  /** product name (FileDescription-style) */
  title: string;
  /** compact name for captions and tight rows ("VS Code", "WSL") */
  short?: string;
  publisher: string;
  /** one-liner shown under "What is this?" */
  blurb: string;
  /** Windows needs it: ending it is refused anyway */
  system?: boolean;
  /** fallback tile when there's no real icon: [glyph, tint] */
  glyph?: [IconName, GlyphTint];
}

const T: Record<string, Signature> = {
  chrome: { title: 'Google Chrome', short: 'Chrome', publisher: 'Google LLC', blurb: 'Web browser. Every tab, extension and the GPU helper run as separate processes, so a dozen entries is normal.' },
  msedge: { title: 'Microsoft Edge', short: 'Edge', publisher: 'Microsoft Corporation', blurb: 'Web browser. Each tab and extension runs in its own process.' },
  msedgewebview2: { title: 'Microsoft Edge WebView2', short: 'WebView2', publisher: 'Microsoft Corporation', blurb: 'The embedded browser engine other apps (widgets, Teams, installers) use to draw their UI.', glyph: ['window', 'accent'] },
  firefox: { title: 'Mozilla Firefox', short: 'Firefox', publisher: 'Mozilla Corporation', blurb: 'Web browser; content, GPU and extension processes are split out.' },
  code: { title: 'Visual Studio Code', short: 'VS Code', publisher: 'Microsoft Corporation', blurb: 'Code editor. Extra processes are the extension host, file watcher, terminals and GPU helper.' },
  'rust-analyzer': { title: 'rust-analyzer', publisher: 'rust-lang', blurb: 'The Rust language server VS Code starts for your workspace. It indexes the crate graph, so 1 GB+ of memory is normal.', glyph: ['terminal', 'neutral'] },
  node: { title: 'Node.js', publisher: 'OpenJS Foundation', blurb: 'JavaScript runtime — here, dev servers and tools you started from a terminal.', glyph: ['terminal', 'good'] },
  bzminer: { title: 'BzMiner', publisher: 'BzMiner', blurb: 'The GPU miner AlwaysOn supervises. Near-100% GPU is expected while it mines; CPU stays low.' },
  vmmem: { title: 'WSL 2 virtual machine', short: 'WSL', publisher: 'Microsoft Windows', blurb: 'Memory and CPU of the Linux VM behind WSL. Everything running inside Ubuntu shows up here.', glyph: ['server', 'neutral'] },
  vmmemwsl: { title: 'WSL 2 virtual machine', short: 'WSL', publisher: 'Microsoft Windows', blurb: 'Memory and CPU of the Linux VM behind WSL. Everything running inside Ubuntu shows up here.', glyph: ['server', 'neutral'] },
  wslservice: { title: 'WSL service', short: 'WSL', publisher: 'Microsoft Windows', blurb: 'Starts and manages the WSL 2 virtual machine.', glyph: ['server', 'neutral'] },
  explorer: { title: 'Windows Explorer', short: 'Explorer', publisher: 'Microsoft Windows', blurb: 'The taskbar, Start menu and File Explorer windows. Restarting it fixes a frozen taskbar.' },
  dwm: { title: 'Desktop Window Manager', short: 'Window Manager', publisher: 'Microsoft Windows', blurb: 'Composites every window on screen with the GPU.', system: true, glyph: ['window', 'neutral'] },
  svchost: { title: 'Service Host', publisher: 'Microsoft Windows', blurb: 'Container for background Windows services (networking, audio, updates…).', system: true, glyph: ['settings', 'neutral'] },
  csrss: { title: 'Client/Server Runtime', short: 'CSRSS', publisher: 'Microsoft Windows', blurb: 'Core Windows subsystem for consoles and shutdown.', system: true, glyph: ['settings', 'neutral'] },
  lsass: { title: 'Local Security Authority', short: 'LSA', publisher: 'Microsoft Windows', blurb: 'Handles sign-in and security policy.', system: true, glyph: ['lock', 'neutral'] },
  services: { title: 'Service Control Manager', short: 'Services', publisher: 'Microsoft Windows', blurb: 'Starts and stops Windows services.', system: true, glyph: ['settings', 'neutral'] },
  wininit: { title: 'Windows Start-Up', publisher: 'Microsoft Windows', blurb: 'Launches core services at boot.', system: true, glyph: ['power', 'neutral'] },
  winlogon: { title: 'Windows Logon', publisher: 'Microsoft Windows', blurb: 'Manages sign-in, lock screen and Ctrl+Alt+Del.', system: true, glyph: ['user', 'neutral'] },
  smss: { title: 'Session Manager', publisher: 'Microsoft Windows', blurb: 'Creates user sessions at start-up.', system: true, glyph: ['settings', 'neutral'] },
  system: { title: 'NT Kernel & System', short: 'System', publisher: 'Microsoft Windows', blurb: 'The Windows kernel: drivers, disk and network I/O are accounted here.', system: true, glyph: ['cpu', 'neutral'] },
  registry: { title: 'Registry', publisher: 'Microsoft Windows', blurb: 'Holds the Windows registry in memory.', system: true, glyph: ['archive', 'neutral'] },
  'memory compression': { title: 'Memory Compression', short: 'Mem. Compression', publisher: 'Microsoft Windows', blurb: 'Compresses rarely used memory instead of paging it to disk.', system: true, glyph: ['memory', 'neutral'] },
  fontdrvhost: { title: 'Font Driver Host', publisher: 'Microsoft Windows', blurb: 'Renders fonts in a sandbox.', system: true, glyph: ['text', 'neutral'] },
  msmpeng: { title: 'Microsoft Defender', short: 'Defender', publisher: 'Microsoft Windows', blurb: 'Antivirus engine. Short CPU and disk spikes are scheduled or on-access scans.', system: true },
  securityhealthservice: { title: 'Windows Security Health', short: 'Security Health', publisher: 'Microsoft Windows', blurb: 'Reports the status shown in Windows Security.', glyph: ['shield', 'good'] },
  audiodg: { title: 'Windows Audio Graph', short: 'Audio Graph', publisher: 'Microsoft Windows', blurb: 'Mixes and applies effects to all sound output.', glyph: ['volume', 'neutral'] },
  sihost: { title: 'Shell Infrastructure Host', short: 'Shell Host', publisher: 'Microsoft Windows', blurb: 'Part of the Windows shell (notifications, Start).', glyph: ['sidebar', 'accent'] },
  taskhostw: { title: 'Task Host', publisher: 'Microsoft Windows', blurb: 'Runs scheduled tasks and DLL-based services.', glyph: ['clock', 'neutral'] },
  ctfmon: { title: 'Text Input (CTF Loader)', short: 'CTF Loader', publisher: 'Microsoft Windows', blurb: 'Keyboard layouts, IME and touch keyboard.', glyph: ['keyboard', 'neutral'] },
  runtimebroker: { title: 'Runtime Broker', publisher: 'Microsoft Windows', blurb: 'Checks permissions for Store apps.', glyph: ['shield', 'neutral'] },
  searchhost: { title: 'Windows Search', publisher: 'Microsoft Windows', blurb: 'The Start menu search UI. Suspended while closed.', glyph: ['search', 'accent'] },
  startmenuexperiencehost: { title: 'Start Menu', publisher: 'Microsoft Windows', blurb: 'Draws the Start menu. Suspended while closed.', glyph: ['apps', 'accent'] },
  shellexperiencehost: { title: 'Windows Shell Experience', short: 'Shell Experience', publisher: 'Microsoft Windows', blurb: 'Action center, clock flyout and other shell pop-ups.', glyph: ['bell', 'accent'] },
  textinputhost: { title: 'Text Input Host', short: 'Text Input', publisher: 'Microsoft Windows', blurb: 'Emoji panel, clipboard history and touch keyboard.', glyph: ['keyboard', 'accent'] },
  conhost: { title: 'Console Window Host', short: 'Console Host', publisher: 'Microsoft Windows', blurb: 'Hosts a command-line program’s console.', glyph: ['terminal', 'neutral'] },
  openconsole: { title: 'Windows Terminal Console', short: 'Console', publisher: 'Microsoft Corporation', blurb: 'Console host bundled with Windows Terminal.', glyph: ['terminal', 'neutral'] },
  windowsterminal: { title: 'Windows Terminal', short: 'Terminal', publisher: 'Microsoft Corporation', blurb: 'Terminal app with tabs for PowerShell, WSL and more.', glyph: ['terminal', 'neutral'] },
  pwsh: { title: 'PowerShell 7', publisher: 'Microsoft Corporation', blurb: 'Command-line shell, usually inside a terminal tab.', glyph: ['terminal', 'cool'] },
  phoneexperiencehost: { title: 'Phone Link', publisher: 'Microsoft Corporation', blurb: 'Syncs notifications and photos with your phone.', glyph: ['phone', 'cool'] },
  onedrive: { title: 'OneDrive', publisher: 'Microsoft Corporation', blurb: 'Syncs your OneDrive files. Disk activity spikes while syncing.' },
  discord: { title: 'Discord', publisher: 'Discord Inc.', blurb: 'Chat and voice app (Electron): UI, voice and GPU helpers run separately.' },
  spotify: { title: 'Spotify', publisher: 'Spotify AB', blurb: 'Music player; playback, UI and cache run as separate processes.' },
  steam: { title: 'Steam', publisher: 'Valve Corp.', blurb: 'Game launcher and store.' },
  steamwebhelper: { title: 'Steam Web Helper', short: 'Steam Helper', publisher: 'Valve Corp.', blurb: 'Renders the Steam store and library pages.', glyph: ['gamepad', 'cool'] },
  obsidian: { title: 'Obsidian', publisher: 'Dynalist Inc.', blurb: 'Markdown notes app (Electron).' },
  '1password': { title: '1Password', publisher: 'AgileBits Inc.', blurb: 'Password manager and its browser helper.' },
  'nvdisplay.container': { title: 'NVIDIA Display Container', short: 'NVIDIA Display', publisher: 'NVIDIA Corporation', blurb: 'Hosts the NVIDIA Control Panel and display services.', glyph: ['gpu', 'good'] },
  nvcontainer: { title: 'NVIDIA Container', short: 'NVIDIA', publisher: 'NVIDIA Corporation', blurb: 'Runs NVIDIA telemetry, overlay and update services.', glyph: ['gpu', 'good'] },
  'armourycrate.service': { title: 'Armoury Crate Service', short: 'Armoury Crate', publisher: 'ASUSTeK Computer Inc.', blurb: 'ASUS fan, lighting and performance-mode service.', glyph: ['fan', 'neutral'] },
  armourycrate: { title: 'Armoury Crate', publisher: 'ASUSTeK Computer Inc.', blurb: 'ASUS control app for fans, lighting and modes.', glyph: ['fan', 'neutral'] },
  asusoptimization: { title: 'ASUS Optimization', short: 'ASUS Optim.', publisher: 'ASUSTeK Computer Inc.', blurb: 'ASUS hotkeys and system optimisation service.', glyph: ['keyboard', 'neutral'] },
  tailscaled: { title: 'Tailscale Daemon', short: 'Tailscale', publisher: 'Tailscale Inc.', blurb: 'Keeps the Tailscale VPN tunnel up — AlwaysOn reaches your PC through it.', glyph: ['tailscale', 'neutral'] },
  'tailscale-ipn': { title: 'Tailscale', publisher: 'Tailscale Inc.', blurb: 'Tailscale tray app.', glyph: ['tailscale', 'neutral'] },
  glazewm: { title: 'GlazeWM', publisher: 'glzr.io', blurb: 'Tiling window manager.', glyph: ['sidebar', 'neutral'] },
  zebar: { title: 'Zebar', publisher: 'glzr.io', blurb: 'Status bar for GlazeWM.', glyph: ['sidebar', 'neutral'] },
  'alwayson-agent': { title: 'AlwaysOn Agent', short: 'AlwaysOn', publisher: 'AlwaysOn', blurb: 'The program this app talks to. Protected so you can’t lock yourself out.', system: true, glyph: ['server', 'accent'] },
  hwinfo64: { title: 'HWiNFO', publisher: 'REALiX', blurb: 'Hardware sensor monitor.', glyph: ['gauge', 'neutral'] },
  ollama: { title: 'Ollama', publisher: 'Ollama Inc.', blurb: 'Local AI model server. Keeps the last model loaded in GPU memory for a few minutes after use.', glyph: ['sparkle', 'neutral'] },
  cloudflared: { title: 'Cloudflare Tunnel', short: 'Cloudflared', publisher: 'Cloudflare, Inc.', blurb: 'Tunnel client that publishes a local service on a public Cloudflare URL.', glyph: ['globe', 'warn'] },
  'cargo-watch': { title: 'cargo-watch', publisher: 'cargo-watch', blurb: 'Rust dev tool that re-runs a cargo command whenever a file changes.', glyph: ['refresh', 'neutral'] },
  'ms-teams': { title: 'Microsoft Teams', short: 'Teams', publisher: 'Microsoft Corporation', blurb: 'Chat, meetings and calls; WebView2 draws its window.' },
  slack: { title: 'Slack', publisher: 'Slack Technologies', blurb: 'Team chat app (Electron).' },
  zoom: { title: 'Zoom Workplace', short: 'Zoom', publisher: 'Zoom Video Communications', blurb: 'Video meetings; runs in the tray to catch incoming calls.' },
};

export function signatureFor(name: string): Signature | null {
  return T[name.toLowerCase().replace(/\.exe$/, '')] ?? null;
}

/** "ASUSTeK Computer Inc." → "ASUSTeK", "Microsoft Corporation" → "Microsoft", "Valve Corp." → "Valve" */
export function shortPublisher(p: string | null | undefined): string | null {
  if (!p) return null;
  const SUFFIX = /[\s,]+(inc\.?|incorporated|corp\.?|corporation|co\.?|company|computer|ltd\.?|limited|llc|l\.l\.c\.|gmbh|ag|ab|s\.?a\.?|b\.?v\.?|pte\.?|pty\.?|plc|software|technologies|communications)$/i;
  let s = p.trim();
  for (let i = 0; i < 4; i++) {
    const n = s.replace(SUFFIX, '').replace(/[\s,]+$/, '');
    if (n === s || !n) break;
    s = n;
  }
  return s || p.trim();
}

/**
 * Friendly display name for an executable: the backend's FileDescription when it sends one,
 * else the local table, else the exe name without `.exe`. `short` picks the compact form for captions.
 */
export function friendlyName(name: string, opts: { description?: string | null; short?: boolean } = {}): string {
  const sig = signatureFor(name);
  if (opts.short && sig?.short) return sig.short;
  // curated titles first ("Node.js", not the FileDescription "Node.js JavaScript Runtime"), then the
  // exe's FileDescription for everything we don't know, then the bare exe name
  if (sig?.title) return sig.title;
  const d = opts.description?.trim();
  return d || name.replace(/\.exe$/i, '');
}
