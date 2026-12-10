// Home widget registry. A widget is a Svelte component that renders ONE <Card> (or a bare grid of
// tiles) and pulls its own data from live topics. To add one: create `src/widgets/Foo.svelte`,
// register it here, and (optionally) add its id to DEFAULT_ORDER / DEFAULT_HIDDEN. Users can hide,
// reorder, resize and stack widgets in Home's jiggle mode; the layout persists in settings.widgets.
//
// Widgets receive two optional props: `size` ('small' | 'medium' | 'large' — the user's pick from
// `sizes`) and `params` (the Home route params, for demo states like ?briefing=error).
// `topics` lists the live topics the widget reads: "Explain"/"Ask about this" send their current
// values as the AI context, not just the visible text.

import type { Component } from 'svelte';
import type { IconName } from '$lib/ui/icons';
import type { WidgetSize } from '$lib/core/settings.svelte.js';
import Briefing from './Briefing.svelte';
import System from './System.svelte';
import Toggles from './Toggles.svelte';
import Media from './Media.svelte';
import Miner from './Miner.svelte';
import Weather from './Weather.svelte';
import Calendar from './Calendar.svelte';
import Battery from './Battery.svelte';
import Updates from './Updates.svelte';
import Network from './Network.svelte';
import Storage from './Storage.svelte';
import Processes from './Processes.svelte';
import Alerts from './Alerts.svelte';
import Camera from './Camera.svelte';

export type { WidgetSize };
export interface WidgetProps {
  size?: WidgetSize;
  params?: Record<string, string>;
}

export interface WidgetDef {
  id: string;
  title: string;
  icon: IconName;
  /** default footprint: full = spans both columns; half = one column (pairs up with the next half widget) */
  size: 'full' | 'half';
  /** sizes the user can pick in the Add sheet (first = default). small = half column, medium/large = full width */
  sizes?: WidgetSize[];
  /** hide when the PC doesn't report this capability */
  cap?: string;
  /** live topics this widget reads (Explain / Ask context snapshot) */
  topics?: string[];
  /** one-line description for the Add sheet */
  blurb?: string;
  component: Component<WidgetProps>;
}

export const WIDGETS: WidgetDef[] = [
  { id: 'briefing', title: 'Briefing', icon: 'sparkle', size: 'full', cap: 'ai', topics: ['system', 'miner', 'packages', 'calendar'], blurb: 'Your AI summary, written from live stats', component: Briefing },
  { id: 'system', title: 'System', icon: 'cpu', size: 'full', sizes: ['medium', 'large'], cap: 'system', topics: ['system'], blurb: 'CPU, GPU and memory with trends', component: System },
  { id: 'toggles', title: 'Quick Controls', icon: 'control', size: 'full', sizes: ['medium', 'small'], topics: ['power', 'audio', 'perf', 'vpn', 'miner'], blurb: 'Your pick of Control’s toggles: 4 small, 8 medium', component: Toggles },
  { id: 'media', title: 'Now Playing', icon: 'music', size: 'full', cap: 'media', topics: ['media', 'audio'], blurb: 'Playback, scrubbing, volume and output', component: Media },
  { id: 'miner', title: 'Miner', icon: 'miner', size: 'full', cap: 'miner', topics: ['miner'], blurb: 'Hashrate, earnings and holds', component: Miner },
  { id: 'weather', title: 'Weather', icon: 'cloud-sun', size: 'half', sizes: ['small', 'medium'], cap: 'weather', topics: ['weather'], blurb: 'Now, plus an hourly forecast at medium size', component: Weather },
  { id: 'calendar', title: 'Up Next', icon: 'calendar', size: 'half', sizes: ['small', 'medium'], cap: 'calendar', topics: ['calendar'], blurb: 'Your next event, with progress while it runs', component: Calendar },
  { id: 'battery', title: 'Battery', icon: 'battery', size: 'half', sizes: ['small', 'medium'], cap: 'battery', topics: ['system', 'perf'], blurb: 'Charge, time left and the charge limit', component: Battery },
  { id: 'updates', title: 'Updates', icon: 'package', size: 'half', sizes: ['small', 'medium'], cap: 'packages', topics: ['packages'], blurb: 'Pending updates per source', component: Updates },
  { id: 'network', title: 'Network', icon: 'network', size: 'half', sizes: ['small', 'medium'], cap: 'network', topics: ['system', 'network'], blurb: 'Live download and upload throughput', component: Network },
  { id: 'storage', title: 'Storage', icon: 'disk', size: 'half', sizes: ['small', 'medium'], cap: 'system', topics: ['system'], blurb: 'Free space on every drive', component: Storage },
  { id: 'processes', title: 'Top Processes', icon: 'activity', size: 'full', cap: 'processes', topics: ['system'], blurb: 'What is using CPU and memory right now', component: Processes },
  { id: 'alerts', title: 'Recent Alerts', icon: 'bell', size: 'full', blurb: 'Warnings and errors from the timeline', component: Alerts },
  { id: 'camera', title: 'Camera', icon: 'camera', size: 'full', sizes: ['medium', 'small'], cap: 'camera', blurb: 'A fresh webcam snapshot', component: Camera },
];

export const DEFAULT_ORDER = WIDGETS.map((w) => w.id);
/** New widgets start in the Add sheet instead of lengthening everyone's Home. */
export const DEFAULT_HIDDEN = ['processes', 'alerts', 'camera'];
export const widgetById = new Map(WIDGETS.map((w) => [w.id, w]));

export const sizesOf = (w: WidgetDef): WidgetSize[] => w.sizes ?? [w.size === 'half' ? 'small' : 'medium'];
/** grid footprint for a size */
export const spanOf = (s: WidgetSize): 'full' | 'half' => (s === 'small' ? 'half' : 'full');
export const SIZE_LABEL: Record<WidgetSize, string> = { small: 'Small', medium: 'Medium', large: 'Large' };
