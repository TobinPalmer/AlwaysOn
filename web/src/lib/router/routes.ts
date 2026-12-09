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
  { path: 'miner', title: 'Miner', icon: 'miner', tab: 'miner', cap: 'miner', summary: 'Hashrate, earnings and thermals' },
  { path: 'assistant', title: 'Assistant', icon: 'assistant', tab: 'assistant', cap: 'ai', summary: 'Ask anything about your PC' },
  { path: 'more', title: 'More', icon: 'more', tab: 'more', load: () => import('$pages/More.svelte') },

  // ----- monitor -----
  { path: 'system', title: 'System', icon: 'cpu', group: 'monitor', cap: 'system', tint: 'accent', summary: 'CPU, memory, GPU, disks and sensors' },
  { path: 'processes', title: 'Processes', icon: 'activity', group: 'monitor', cap: 'processes', tint: 'accent', summary: 'Top apps by CPU and memory' },
  { path: 'battery', title: 'Battery', icon: 'battery', group: 'monitor', cap: 'battery', tint: 'good', summary: 'Health, cycles and charge limit' },
  { path: 'network', title: 'Network', icon: 'network', group: 'monitor', cap: 'network', tint: 'cool', summary: 'Interfaces, IPs and speed test' },
  { path: 'timeline', title: 'Timeline', icon: 'timeline', group: 'monitor', tint: 'neutral', summary: 'Everything that happened on your PC' },
  { path: 'usage', title: 'AI Usage', icon: 'chart', group: 'monitor', cap: 'usage', tint: 'neutral', summary: 'Assistant quota and spend' },

  // ----- control -----
  { path: 'performance', title: 'Performance', icon: 'gauge', group: 'control', cap: 'perf', tint: 'warn', summary: 'Modes, fan curves and GPU mode' },
  { path: 'power', title: 'Power', icon: 'power', group: 'control', cap: 'power', tint: 'bad', summary: 'Sleep, restart, shut down, schedules' },
  { path: 'apps', title: 'Apps & Windows', icon: 'window', group: 'control', cap: 'windows', tint: 'accent', summary: 'Launch, focus and close windows' },
  { path: 'input', title: 'Trackpad & Keyboard', icon: 'keyboard', group: 'control', cap: 'input', tint: 'neutral', summary: 'Use your phone as a remote' },
  { path: 'files', title: 'Files', icon: 'folder', group: 'control', cap: 'files', tint: 'cool', summary: 'Browse, send and receive files' },
  { path: 'clipboard', title: 'Clipboard', icon: 'clipboard', group: 'control', cap: 'clipboard', tint: 'neutral', summary: 'Copy between phone and PC' },
  { path: 'packages', title: 'Updates', icon: 'package', group: 'control', cap: 'packages', tint: 'good', summary: 'winget, apt, npm and more' },
  { path: 'terminal', title: 'Terminal', icon: 'terminal', group: 'control', cap: 'shell', tint: 'neutral', summary: 'Run commands on your PC' },
  { path: 'vpn', title: 'VPN', icon: 'vpn', group: 'control', cap: 'vpn', tint: 'good', summary: 'Connection and exit node' },

  // ----- screen & media -----
  { path: 'media', title: 'Now Playing', icon: 'music', group: 'media', cap: 'media', tint: 'bad', summary: 'Playback and volume' },
  { path: 'screen', title: 'Screen', icon: 'screen', group: 'media', cap: 'screen', tint: 'accent', summary: 'View your screen live' },
  { path: 'camera', title: 'Camera', icon: 'camera', group: 'media', cap: 'camera', tint: 'neutral', summary: 'Peek through the webcam' },
  { path: 'talkback', title: 'Talk & Listen', icon: 'mic', group: 'media', cap: 'mic', tint: 'warn', summary: 'Hear the room, speak through the PC' },
  { path: 'airpods', title: 'AirPods', icon: 'airpods', group: 'media', cap: 'airpods', tint: 'neutral', summary: 'Battery and noise control' },

  // ----- automation -----
  { path: 'automations', title: 'Automations', icon: 'automation', group: 'automation', cap: 'automations', tint: 'accent', summary: 'When this happens, do that' },
  { path: 'shortcuts', title: 'Shortcuts', icon: 'shortcut', group: 'automation', cap: 'shortcuts', tint: 'warn', summary: 'One-tap routines' },
  { path: 'notify', title: 'Send to PC', icon: 'send', group: 'automation', cap: 'notify', tint: 'cool', summary: 'Notifications and speech' },

  // ----- everyday -----
  { path: 'weather', title: 'Weather', icon: 'cloud-sun', group: 'life', cap: 'weather', tint: 'cool', summary: 'Forecast where your PC is' },
  { path: 'calendar', title: 'Calendar', icon: 'calendar', group: 'life', cap: 'calendar', tint: 'bad', summary: 'Your next events' },

  // ----- app -----
  { path: 'settings', title: 'Settings', icon: 'settings', group: 'app', tint: 'neutral', summary: 'Appearance, haptics, devices', load: () => import('$pages/Settings.svelte') },
  { path: 'settings/devices', title: 'Devices', icon: 'devices', homeTab: 'more', load: () => import('$pages/Devices.svelte') },
  { path: 'settings/agent', title: 'Your PC', icon: 'laptop', homeTab: 'more', load: () => import('$pages/AgentInfo.svelte') },

  // ----- public -----
  { path: 'pair', title: 'Pair', icon: 'qr', public: true, load: () => import('$pages/Pair.svelte') },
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
