// THE routes file. Page agents: add your page by setting `load` on its entry (or adding an entry).
// Entries without `load` render a tasteful placeholder, so links work before the page exists.
//
//   { path: 'processes', title: 'Processes', icon: 'list', group: 'monitor', cap: 'processes',
//     summary: 'Top apps by CPU and memory', load: () => import('$pages/Processes.svelte') }
//
// Navigation: `nav.push('processes')`, `nav.push('processes', { pid: '42' })`, <Link to="processes">,
// or plain hrefs `#/processes?pid=42`.

import type { Component } from 'svelte';
import type { IconName } from '$lib/ui/icons';

export type TabId = 'home' | 'control' | 'miner' | 'assistant' | 'more';

export type Group = 'monitor' | 'control' | 'media' | 'automation' | 'life' | 'app';

export interface PageProps {
  params: Record<string, string>;
}

export interface RouteDef {
  /** URL path segment(s), no leading slash: `settings`, `miner/coin` */
  path: string;
  title: string;
  icon: IconName;
  /** This route is the root of a tab. */
  tab?: TabId;
  /** Tab a pushed page belongs to when opened directly by URL (default 'more'). */
  homeTab?: TabId;
  /** Section in the More index; omit to hide from it. */
  group?: Group;
  /** Hide from More when the PC doesn't report this capability (caps from /info). */
  cap?: string;
  /** One-line description (More index + placeholder). */
  summary?: string;
  /** Lazy page component. Missing → placeholder. */
  load?: () => Promise<{ default: Component<PageProps> }>;
  /** Reachable without pairing (pair page). */
  public?: boolean;
  /** Accent tint for the More-list icon chip (semantic, optional). */
  tint?: 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral';
  /** Lazy-load placeholder shown after 150 ms: 'page' (title + card/rows/card, default), 'list'
   *  (title + grouped rows, for settings-style pages) or 'none' (blank; pages with their own top bar
   *  or a centred layout, e.g. Assistant, Pair). */
  skeleton?: 'page' | 'list' | 'none';
}

export const GROUPS: { id: Group; title: string }[] = [
  { id: 'monitor', title: 'Monitor' },
  { id: 'control', title: 'Control' },
  { id: 'media', title: 'Screen & Media' },
  { id: 'automation', title: 'Automation' },
  { id: 'life', title: 'Everyday' },
  { id: 'app', title: 'App' },
];

export const ROUTES: RouteDef[] = [
  // ----- tab roots -----
  { path: 'home', title: 'Home', icon: 'home', tab: 'home', load: () => import('$pages/Home.svelte') },
  { path: 'control', title: 'Control', icon: 'control', tab: 'control', load: () => import('$pages/Control.svelte') },
  { path: 'miner', title: 'Miner', icon: 'miner', tab: 'miner', cap: 'miner', summary: 'Hashrate, earnings and thermals', load: () => import('$pages/Miner.svelte') },
  { path: 'miner/log', title: 'Miner Log', icon: 'terminal', homeTab: 'miner', cap: 'miner', load: () => import('$pages/miner/Log.svelte') },
  { path: 'miner/history', title: 'Miner History', icon: 'chart', homeTab: 'miner', cap: 'miner', load: () => import('$pages/miner/History.svelte') },
  { path: 'miner/earnings', title: 'Earnings', icon: 'dollar', homeTab: 'miner', cap: 'miner', load: () => import('$pages/miner/Earnings.svelte') },
  { path: 'miner/config', title: 'Miner Settings', icon: 'settings', homeTab: 'miner', cap: 'miner', load: () => import('$pages/miner/Config.svelte') },
  { path: 'miner/advanced', title: 'Advanced', icon: 'sliders', homeTab: 'miner', cap: 'miner', load: () => import('$pages/miner/Advanced.svelte') },
  { path: 'miner/config/thermal', title: 'Thermal Guard', icon: 'shield', homeTab: 'miner', cap: 'miner', load: () => import('$pages/miner/Thermal.svelte') },
  { path: 'miner/optimize', title: 'Optimize', icon: 'wand', homeTab: 'miner', cap: 'miner', load: () => import('$pages/miner/Optimize.svelte') },
  { path: 'assistant', title: 'Assistant', icon: 'assistant', tab: 'assistant', cap: 'ai', summary: 'Ask anything about your PC', skeleton: 'none', load: () => import('$pages/Assistant.svelte') },
  { path: 'more', title: 'More', icon: 'more', tab: 'more', load: () => import('$pages/More.svelte') },

  // ----- monitor -----
  { path: 'system', title: 'System', icon: 'cpu', group: 'monitor', cap: 'system', tint: 'accent', summary: 'CPU, memory, GPU, disks and sensors', load: () => import('$pages/System.svelte') },
  { path: 'processes', title: 'Processes', icon: 'activity', group: 'monitor', cap: 'processes', tint: 'accent', summary: 'Top apps by CPU and memory', load: () => import('$pages/Processes.svelte') },
  { path: 'processes/startup', title: 'Startup Apps', icon: 'power', homeTab: 'more', cap: 'processes', summary: 'Apps that open when you sign in', load: () => import('$pages/monitor/processes/Startup.svelte') },
  { path: 'battery', title: 'Battery', icon: 'battery', group: 'monitor', cap: 'battery', tint: 'good', summary: 'Health, cycles and charge limit', load: () => import('$pages/Battery.svelte') },
  { path: 'network', title: 'Network', icon: 'network', group: 'monitor', cap: 'network', tint: 'cool', summary: 'Interfaces, IPs and speed test', load: () => import('$pages/Network.svelte') },
  { path: 'timeline', title: 'Timeline', icon: 'timeline', group: 'monitor', tint: 'neutral', summary: 'Everything that happened on your PC', load: () => import('$pages/Timeline.svelte') },
  { path: 'usage', title: 'AI Usage', icon: 'chart', group: 'monitor', cap: 'usage', tint: 'neutral', summary: 'Assistant usage, CPX vault sync and Codex account sign-in', load: () => import('$pages/Usage.svelte') },
  { path: 'usage/advanced', title: 'Advanced', icon: 'chart', homeTab: 'more', cap: 'usage', summary: 'Reply speed, models and sessions', load: () => import('$pages/assistant/usage/Advanced.svelte') },

  // ----- control -----
  { path: 'performance', title: 'Performance', icon: 'gauge', group: 'control', cap: 'perf', tint: 'warn', summary: 'Modes, fan curves and GPU mode', load: () => import('$pages/Performance.svelte') },
  { path: 'performance/profiles', title: 'Profiles', icon: 'gauge', cap: 'perf', summary: 'Per-game and scheduled performance', load: () => import('$pages/control/perf/Profiles.svelte') },
  { path: 'performance/display', title: 'Display', icon: 'screen', summary: 'Brightness, refresh rate, HDR and graphics', load: () => import('$pages/control/extras/Display.svelte') },
  { path: 'performance/lighting', title: 'Lighting', icon: 'keyboard', summary: 'Keyboard backlight and lid lighting', load: () => import('$pages/control/extras/Lighting.svelte') },
  { path: 'power', title: 'Power', icon: 'power', group: 'control', cap: 'power', tint: 'bad', summary: 'Sleep, restart, shut down, schedules', load: () => import('$pages/Power.svelte') },
  { path: 'apps', title: 'Apps & Windows', icon: 'window', group: 'control', cap: 'windows', tint: 'accent', summary: 'Launch, focus and close windows', load: () => import('$pages/Apps.svelte') },
  { path: 'input', title: 'Trackpad & Keyboard', icon: 'keyboard', group: 'control', cap: 'input', tint: 'neutral', summary: 'Use your phone as a remote', load: () => import('$pages/Input.svelte') },
  { path: 'files', title: 'Files', icon: 'folder', group: 'control', cap: 'files', tint: 'cool', summary: 'Browse, send and receive files', load: () => import('$pages/Files.svelte') },
  { path: 'clipboard', title: 'Clipboard', icon: 'clipboard', group: 'control', cap: 'clipboard', tint: 'neutral', summary: 'Copy between phone and PC', load: () => import('$pages/Clipboard.svelte') },
  { path: 'packages', title: 'Updates', icon: 'package', group: 'control', cap: 'packages', tint: 'good', summary: 'winget, apt, npm and more', load: () => import('$pages/Packages.svelte') },
  { path: 'terminal', title: 'Terminal', icon: 'terminal', group: 'control', cap: 'shell', tint: 'neutral', summary: 'Run commands on your PC', load: () => import('$pages/Terminal.svelte') },
  { path: 'vpn', title: 'VPN', icon: 'vpn', group: 'control', cap: 'vpn', tint: 'good', summary: 'Connection and exit node', load: () => import('$pages/Vpn.svelte') },

  // ----- screen & media -----
  { path: 'media', title: 'Now Playing', icon: 'music', group: 'media', cap: 'media', tint: 'bad', summary: 'Playback and volume', load: () => import('$pages/Media.svelte') },
  { path: 'screen', title: 'Screen', icon: 'screen', group: 'media', cap: 'screen', tint: 'accent', summary: 'View your screen live', load: () => import('$pages/Screen.svelte') },
  { path: 'camera', title: 'Camera', icon: 'camera', group: 'media', cap: 'camera', tint: 'neutral', summary: 'Peek through the webcam', load: () => import('$pages/Camera.svelte') },
  { path: 'talkback', title: 'Talk & Listen', icon: 'mic', group: 'media', cap: 'mic', tint: 'warn', summary: 'Hear the room, speak through the PC', load: () => import('$pages/Talkback.svelte') },
  { path: 'airpods', title: 'Bluetooth', icon: 'airpods', group: 'media', cap: 'airpods', tint: 'neutral', summary: 'AirPods, devices and battery', load: () => import('$pages/Airpods.svelte') },

  // ----- automation -----
  { path: 'automations', title: 'Automations', icon: 'automation', group: 'automation', cap: 'automations', tint: 'accent', summary: 'When this happens, do that', load: () => import('$pages/Automations.svelte') },
  { path: 'shortcuts', title: 'Shortcuts', icon: 'shortcut', group: 'automation', cap: 'shortcuts', tint: 'warn', summary: 'One-tap routines', load: () => import('$pages/Shortcuts.svelte') },
  { path: 'notify', title: 'Send to PC', icon: 'send', group: 'automation', cap: 'notify', tint: 'cool', summary: 'Notifications and speech', load: () => import('$pages/Notify.svelte') },

  // ----- everyday -----
  { path: 'weather', title: 'Weather', icon: 'cloud-sun', group: 'life', cap: 'weather', tint: 'cool', summary: 'Forecast where your PC is', load: () => import('$pages/Weather.svelte') },
  { path: 'calendar', title: 'Calendar', icon: 'calendar', group: 'life', cap: 'calendar', tint: 'bad', summary: 'Your next events', load: () => import('$pages/Calendar.svelte') },

  // ----- app -----
  { path: 'settings', title: 'Settings', icon: 'settings', group: 'app', tint: 'neutral', summary: 'Appearance, haptics, devices', load: () => import('$pages/Settings.svelte') },
  { path: 'settings/tracker', title: 'BoilerTracker Reminders', icon: 'bell', homeTab: 'more', cap: 'tracker_reminders', summary: 'Assignment alerts before deadlines', load: () => import('$pages/Tracker.svelte') },
  { path: 'stats', title: 'Stats & Wrapped', icon: 'chart', group: 'app', tint: 'cool', summary: 'Visits, accounts and your year in AlwaysOn', load: () => import('$pages/Stats.svelte') },
  { path: 'android', title: 'Android Simulator', icon: 'devices', group: 'app', tint: 'accent', summary: 'Create and control fresh Android devices', load: () => import('$pages/Android.svelte') },
  { path: 'coffeebean', title: 'Coffee Bean', icon: 'coffee', group: 'app', tint: 'warn', summary: 'Create an account and retrieve its verification email', load: () => import('$pages/CoffeeBean.svelte') },
  { path: 'saltstraw', title: 'Salt & Straw', icon: 'sparkle', group: 'app', tint: 'cool', summary: 'Create an account and open the Android app', load: () => import('$pages/SaltStraw.svelte') },
  { path: 'insomnia', title: 'Insomnia Cookies', icon: 'moon', group: 'app', tint: 'warn', summary: 'Accounts, inboxes and SMS verification', load: () => import('$pages/Insomnia.svelte') },
  { path: 'settings/devices', title: 'Devices', icon: 'devices', homeTab: 'more', skeleton: 'list', load: () => import('$pages/Devices.svelte') },
  { path: 'settings/tokens', title: 'API Tokens', icon: 'key', homeTab: 'more', skeleton: 'list', load: () => import('$pages/ApiTokens.svelte') },
  { path: 'settings/accounts', title: 'Account defaults', icon: 'settings', homeTab: 'more', load: () => import('$pages/core/settings/AccountDefaults.svelte') },
  { path: 'settings/agent', title: 'Your PC', icon: 'laptop', homeTab: 'more', skeleton: 'list', load: () => import('$pages/AgentInfo.svelte') },
  { path: 'settings/logs', title: 'Agent Logs', icon: 'terminal', homeTab: 'more', load: () => import('$pages/core/settings/Logs.svelte') },
  { path: 'settings/notifications', title: 'Notifications', icon: 'bell', homeTab: 'more', load: () => import('$pages/core/settings/Notifications.svelte') },
  { path: 'settings/ai', title: 'Assistant & Privacy', icon: 'sparkle', homeTab: 'more', load: () => import('$pages/core/settings/AiPrivacy.svelte') },
  { path: 'settings/security', title: 'Face ID & Security', icon: 'lock', homeTab: 'more', load: () => import('$pages/core/settings/Security.svelte') },
  { path: 'settings/connection', title: 'Connection', icon: 'network', homeTab: 'more', load: () => import('$pages/core/settings/Connection.svelte') },
  { path: 'inbox', title: 'Alerts', icon: 'bell', homeTab: 'more', summary: 'What your PC flagged while you were away', load: () => import('$pages/core/settings/Inbox.svelte') },

  // ----- public -----
  { path: 'pair', title: 'Pair', icon: 'qr', public: true, skeleton: 'none', load: () => import('$pages/Pair.svelte') },
];

export const TABS: { id: TabId; title: string; icon: IconName }[] = [
  { id: 'home', title: 'Home', icon: 'home' },
  { id: 'control', title: 'Control', icon: 'control' },
  { id: 'miner', title: 'Miner', icon: 'miner' },
  { id: 'assistant', title: 'Assistant', icon: 'assistant' },
  { id: 'more', title: 'More', icon: 'more' },
];

const byPath = new Map(ROUTES.map((r) => [r.path, r]));
export function findRoute(path: string): RouteDef | undefined {
  return byPath.get(path.replace(/^\/+|\/+$/g, ''));
}
