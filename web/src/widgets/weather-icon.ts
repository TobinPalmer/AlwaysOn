import type { IconName } from '$lib/ui/icons';

/** Map the agent's weather icon keys ("partly-cloudy-day", "rain", …) onto our icon set. */
export function weatherIcon(key: string | undefined, isDay = true): IconName {
  const k = (key ?? '').toLowerCase();
  if (/thunder|storm|rain|drizzle|shower|sleet|snow/.test(k)) return 'cloud-rain';
  if (/partly|few/.test(k)) return isDay ? 'cloud-sun' : 'cloud';
  if (/cloud|overcast|fog|mist|haze/.test(k)) return 'cloud';
  if (/clear|sun/.test(k)) return isDay ? 'sun' : 'moon';
  return isDay ? 'cloud-sun' : 'moon';
}
