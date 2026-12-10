// Capability catalogue for Your PC: label, icon, what it lets the phone do, what the PC needs, and
// (when relevant) the phone permission it relies on. `phonePermission()` reads the live state.

import type { IconName } from '$lib/ui/icons';
import { transport } from '$lib/core/transport';

export type PhonePerm = 'microphone' | 'notifications' | 'camera' | 'clipboard';

export interface CapInfo {
  label: string;
  icon: IconName;
  /** What this unlocks in the app. */
  what: string;
  /** What the PC side needs (driver, service, admin rights…). */
  pc: string;
  /** Phone permission this feature asks for, if any. */
  phone?: PhonePerm;
  /** App route that uses it. */
  route?: string;
  /** Sensitive: covered by "Confirm power & camera actions". */
  sensitive?: boolean;
}

const C: Record<string, CapInfo> = {
  system: { label: 'System', icon: 'cpu', what: 'Live CPU, memory, disk and network readings.', pc: 'Built in; no extra permissions.', route: 'system' },
  gpu: { label: 'GPU', icon: 'gpu', what: 'GPU load, temperature, power and VRAM.', pc: 'NVIDIA driver with NVML (or nvidia-smi).', route: 'gpu' },
  battery: { label: 'Battery', icon: 'battery', what: 'Charge, health and time remaining.', pc: 'A laptop battery reported by Windows.' },
  fans: { label: 'Fans', icon: 'fan', what: 'Fan speeds in RPM.', pc: 'ASUS ACPI / vendor sensor access.' },
  perf: { label: 'Performance Mode', icon: 'gauge', what: 'Switch Silent / Balanced / Turbo.', pc: 'ASUS Armoury service or Windows power modes.', route: 'perf' },
  fan_curves: { label: 'Fan Curves', icon: 'fan', what: 'Edit custom fan curves per mode.', pc: 'ASUS ACPI driver; agent runs as administrator.' },
  charge_limit: { label: 'Charge Limit', icon: 'battery', what: 'Cap charging at 60–100% to protect the battery.', pc: 'ASUS battery health charging support.' },
  gpu_mode: { label: 'GPU Mode', icon: 'gpu', what: 'Eco / Standard / Ultimate GPU switching.', pc: 'ASUS MUX switch support; some changes need a reboot.' },
  processes: { label: 'Processes', icon: 'activity', what: 'See and end running apps.', pc: 'Ending elevated processes needs the agent to run as administrator.', route: 'processes', sensitive: true },
  power: { label: 'Power', icon: 'power', what: 'Sleep, restart, shut down and lock the PC.', pc: 'Windows shutdown privilege (granted to the agent).', route: 'power', sensitive: true },
  files: { label: 'Files', icon: 'folder', what: 'Browse, download and send files.', pc: 'Only folders you allow in the agent config.', route: 'files' },
  network: { label: 'Network', icon: 'network', what: 'Interfaces, Wi-Fi, IPs and latency.', pc: 'Built in.', route: 'network' },
  speedtest: { label: 'Speed Test', icon: 'speedtest', what: 'Measure the PC’s internet speed.', pc: 'Outbound internet access.' },
  wol: { label: 'Wake-on-LAN', icon: 'power', what: 'Wake the PC from sleep from your phone.', pc: 'Magic packet enabled on the network adapter (and in BIOS).' },
  media: { label: 'Media', icon: 'play', what: 'Now Playing and playback controls.', pc: 'Windows media session (SMTC).', route: 'media' },
  audio: { label: 'Audio', icon: 'volume', what: 'Volume, outputs and per-app mixing.', pc: 'Windows Core Audio.' },
  brightness: { label: 'Brightness', icon: 'sun', what: 'Display brightness.', pc: 'WMI or DDC/CI monitor support.' },
  clipboard: { label: 'Clipboard', icon: 'clipboard', what: 'Copy between phone and PC.', pc: 'Built in.', phone: 'clipboard' },
  notify: { label: 'Notifications', icon: 'bell', what: 'Show notifications on the PC from your phone.', pc: 'Windows notifications allowed for the agent.' },
  tts: { label: 'Speech', icon: 'volume', what: 'Speak text out loud on the PC.', pc: 'Windows speech voices.' },
  screen: { label: 'Screenshots', icon: 'image', what: 'Capture the PC screen.', pc: 'Desktop capture (works while signed in).', sensitive: true },
  screen_stream: { label: 'Screen Stream', icon: 'screen', what: 'Watch the PC screen live.', pc: 'Desktop duplication API; signed-in session.', sensitive: true },
  camera: { label: 'PC Camera', icon: 'camera', what: 'See through the PC webcam and get motion alerts.', pc: 'Windows camera privacy setting must allow desktop apps.', route: 'camera', sensitive: true },
  mic: { label: 'PC Microphone', icon: 'mic', what: 'Listen to the room through the PC microphone.', pc: 'Windows microphone privacy setting must allow desktop apps.', sensitive: true },
  talkback: { label: 'Talk Back', icon: 'mic', what: 'Speak through the PC speakers from your phone.', pc: 'Audio output device.', phone: 'microphone' },
  input: { label: 'Remote Input', icon: 'keyboard', what: 'Trackpad and keyboard for the PC.', pc: 'Input injection (agent runs in your session).', sensitive: true },
  windows: { label: 'Windows', icon: 'window', what: 'Switch, close and arrange windows.', pc: 'Signed-in desktop session.' },
  apps: { label: 'Apps', icon: 'apps', what: 'Launch installed apps.', pc: 'Start menu shortcuts.' },
  miner: { label: 'Miner', icon: 'pickaxe', what: 'Start, stop and tune the miner.', pc: 'Miner binary configured in the agent.', route: 'miner' },
  packages: { label: 'Updates', icon: 'download', what: 'Check and install app updates.', pc: 'winget / Scoop available to the agent.', route: 'updates' },
  ai: { label: 'AI', icon: 'sparkle', what: 'Assistant, explanations and briefings.', pc: 'A Gemini API key in the agent config.', route: 'assistant' },
  weather: { label: 'Weather', icon: 'cloud', what: 'Forecast for the PC’s location.', pc: 'Location set in the agent config.' },
  calendar: { label: 'Calendar', icon: 'calendar', what: 'Today’s events in briefings.', pc: 'A calendar feed (ICS) in the agent config.' },
  usage: { label: 'AI Usage', icon: 'chart', what: 'Token and cost usage for AI providers.', pc: 'Provider usage APIs.' },
  vpn: { label: 'VPN', icon: 'tailscale', what: 'Tailscale status, peers and exit nodes.', pc: 'Tailscale installed and signed in.', route: 'vpn' },
  airpods: { label: 'AirPods', icon: 'airpods', what: 'AirPods battery and connection.', pc: 'Bluetooth helper running.' },
  automations: { label: 'Automations', icon: 'automation', what: 'Rules that run actions on triggers.', pc: 'Built in.', route: 'automations' },
  shortcuts: { label: 'Shortcuts', icon: 'shortcut', what: 'One-tap action shortcuts.', pc: 'Built in.' },
  shell: { label: 'Terminal', icon: 'terminal', what: 'Run commands on the PC.', pc: 'Enabled explicitly in the agent config.', sensitive: true },
  glazewm: { label: 'GlazeWM', icon: 'window', what: 'Tiling window manager workspaces.', pc: 'GlazeWM running.' },
};

export function capInfo(key: string): CapInfo {
  return (
    C[key] ?? {
      label: key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' '),
      icon: 'info',
      what: 'Reported by the agent.',
      pc: 'Provided by the agent.',
    }
  );
}

export type PermState = 'granted' | 'denied' | 'prompt' | 'unsupported';

/** Live phone-side permission state (best effort; Safari lacks some names). */
export async function phonePermission(p: PhonePerm): Promise<PermState> {
  if (transport().kind === 'mock') return p === 'notifications' ? 'prompt' : 'granted';
  try {
    if (p === 'notifications') {
      if (!('Notification' in window)) return 'unsupported';
      return Notification.permission === 'default' ? 'prompt' : (Notification.permission as PermState);
    }
    if (p === 'clipboard') return navigator.clipboard ? (isSecureContext ? 'granted' : 'unsupported') : 'unsupported';
    const name = (p === 'microphone' ? 'microphone' : 'camera') as PermissionName;
    const r = await navigator.permissions.query({ name });
    return r.state as PermState;
  } catch {
    return 'prompt';
  }
}

export const PERM_WORDS: Record<PermState, string> = {
  granted: 'Allowed',
  denied: 'Blocked',
  prompt: 'Asks first time',
  unsupported: 'Not available here',
};
