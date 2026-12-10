// Identity for processes that have no window to borrow an icon from ("Using the Most", plan steps
// that act on a background process): a friendly name plus a glyph or monogram tile in the tool's
// own colour, so BzMiner, XMRig or Ollama read at a glance instead of as a generic placeholder.
import type { IconName } from '$lib/ui/icons';

export interface ProcLook {
  /** what people call it ("BzMiner", "WSL") */
  name: string;
  /** one or two letters on the tile (ignored when `icon` is set) */
  mono: string;
  /** tile background (a brand-ish solid; white text/glyph sits on it in both themes) */
  bg: string;
  icon?: IconName;
  /** what the process is, for subtitles / accessibility */
  kind?: string;
}

const KNOWN: Record<string, ProcLook> = {
  bzminer: { name: 'BzMiner', mono: 'Bz', bg: '#e46d1b', kind: 'GPU miner' },
  xmrig: { name: 'XMRig', mono: 'XM', bg: '#f26822', kind: 'CPU miner' },
  lolminer: { name: 'lolMiner', mono: 'lo', bg: '#c8382d', kind: 'GPU miner' },
  't-rex': { name: 'T-Rex', mono: 'TR', bg: '#2f8f3a', kind: 'GPU miner' },
  gminer: { name: 'GMiner', mono: 'GM', bg: '#3a6fd8', kind: 'GPU miner' },
  nbminer: { name: 'NBMiner', mono: 'NB', bg: '#b0352f', kind: 'GPU miner' },
  rigel: { name: 'Rigel', mono: 'Ri', bg: '#7a4cc2', kind: 'GPU miner' },
  ollama: { name: 'Ollama', mono: 'Ol', bg: '#2c2c2e', kind: 'Local AI models' },
  'ollama app': { name: 'Ollama', mono: 'Ol', bg: '#2c2c2e', kind: 'Local AI models' },
  'lm studio': { name: 'LM Studio', mono: 'LM', bg: '#4b4fd6', kind: 'Local AI models' },
  python: { name: 'Python', mono: 'Py', bg: '#3572a5', kind: 'Script' },
  pythonw: { name: 'Python', mono: 'Py', bg: '#3572a5', kind: 'Script' },
  node: { name: 'Node.js', mono: 'JS', bg: '#3c873a', kind: 'Script' },
  vmmem: { name: 'WSL', mono: '', bg: '#4d5866', icon: 'terminal', kind: 'Linux subsystem' },
  vmmemwsl: { name: 'WSL', mono: '', bg: '#4d5866', icon: 'terminal', kind: 'Linux subsystem' },
  wsl: { name: 'WSL', mono: '', bg: '#4d5866', icon: 'terminal', kind: 'Linux subsystem' },
  dwm: { name: 'Desktop Window Manager', mono: '', bg: '#1f6fd1', icon: 'window', kind: 'Windows' },
  explorer: { name: 'File Explorer', mono: '', bg: '#e0a526', icon: 'folder', kind: 'Windows' },
  svchost: { name: 'Service Host', mono: '', bg: '#5e6573', icon: 'settings', kind: 'Windows service' },
  msmpeng: { name: 'Microsoft Defender', mono: '', bg: '#1f6fd1', icon: 'shield', kind: 'Antivirus' },
  audiodg: { name: 'Windows Audio', mono: '', bg: '#5e6573', icon: 'speaker-wave', kind: 'Windows' },
  searchhost: { name: 'Windows Search', mono: '', bg: '#5e6573', icon: 'search', kind: 'Windows' },
  msedgewebview2: { name: 'Edge WebView', mono: 'Wv', bg: '#0f7fa8', kind: 'Embedded browser' },
  'alwayson-agent': { name: 'AlwaysOn Agent', mono: '', bg: '#1f6fd1', icon: 'bolt', kind: 'This agent' },
  ffmpeg: { name: 'FFmpeg', mono: 'FF', bg: '#2e7d32', kind: 'Video encoder' },
  handbrake: { name: 'HandBrake', mono: 'HB', bg: '#b4542a', kind: 'Video encoder' },
};

/** "BzMiner.exe" → "bzminer" */
export const procKey = (name: string) => name.toLowerCase().replace(/\.exe$/, '').trim();

/** Look for a process name; unknown ones get a two-letter monogram on a stable, muted hue. */
export function procLook(name: string): ProcLook {
  const k = procKey(name);
  const hit = KNOWN[k];
  if (hit) return hit;
  const base = name.replace(/\.exe$/i, '');
  const words = base.split(/[\s_.-]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean);
  const mono = (words.length > 1 ? words[0][0] + words[1][0] : base.slice(0, 2)).replace(/^./, (c) => c.toUpperCase());
  let h = 0;
  for (const c of k) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { name: base, mono, bg: `hsl(${h % 360} 34% 42%)` };
}
