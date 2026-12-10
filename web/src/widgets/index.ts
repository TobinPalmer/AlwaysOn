// Home widget registry. A widget is a Svelte component that renders ONE <Card> (or a bare grid of
// tiles) and pulls its own data from live topics. To add one: create `src/widgets/Foo.svelte`,
// register it here, and (optionally) add its id to DEFAULT_ORDER. Users can hide/reorder widgets
// in Home's jiggle mode; the layout persists in settings.widgets.

import type { Component } from 'svelte';
import type { IconName } from '$lib/ui/icons';
import Briefing from './Briefing.svelte';
import System from './System.svelte';
import Toggles from './Toggles.svelte';
import Media from './Media.svelte';
import Miner from './Miner.svelte';
import Weather from './Weather.svelte';
import Calendar from './Calendar.svelte';
import Battery from './Battery.svelte';
import Updates from './Updates.svelte';

export interface WidgetDef {
  id: string;
  title: string;
  icon: IconName;
  /** full = spans both columns; half = one column (pairs up with the next half widget) */
  size: 'full' | 'half';
  /** hide when the PC doesn't report this capability */
  cap?: string;
  component: Component;
}

export const WIDGETS: WidgetDef[] = [
  { id: 'briefing', title: 'Briefing', icon: 'sparkle', size: 'full', cap: 'ai', component: Briefing },
  { id: 'system', title: 'System', icon: 'cpu', size: 'full', cap: 'system', component: System },
  { id: 'toggles', title: 'Quick Controls', icon: 'control', size: 'full', component: Toggles },
  { id: 'media', title: 'Now Playing', icon: 'music', size: 'full', cap: 'media', component: Media },
  { id: 'miner', title: 'Miner', icon: 'miner', size: 'full', cap: 'miner', component: Miner },
  { id: 'weather', title: 'Weather', icon: 'cloud-sun', size: 'half', cap: 'weather', component: Weather },
  { id: 'calendar', title: 'Up Next', icon: 'calendar', size: 'half', cap: 'calendar', component: Calendar },
  { id: 'battery', title: 'Battery', icon: 'battery', size: 'half', cap: 'battery', component: Battery },
  { id: 'updates', title: 'Updates', icon: 'package', size: 'half', cap: 'packages', component: Updates },
];

export const DEFAULT_ORDER = WIDGETS.map((w) => w.id);
export const widgetById = new Map(WIDGETS.map((w) => [w.id, w]));
