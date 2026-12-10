// Which forecast the Weather page shows (the PC's, this phone's, or a saved place) + the saved places.
// Persisted on the phone; the PC's own location still comes from the agent (config or IP lookup).
import type { Place } from '../wx';

export type Source = 'pc' | 'phone' | string; // string = saved place id

interface WeatherPrefs {
  source: Source;
  saved: Place[];
  /** last fix from navigator.geolocation */
  phone: (Omit<Place, 'id'> & { at_ms: number }) | null;
}

const KEY = 'ao.everyday.weather';
const DEFAULTS: WeatherPrefs = { source: 'pc', saved: [], phone: null };

function load(): WeatherPrefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export const wxPrefs = $state<WeatherPrefs>(load());

export function saveWxPrefs() {
  try {
    localStorage.setItem(KEY, JSON.stringify(wxPrefs));
  } catch {
    /* private mode */
  }
}

export function addPlace(p: Omit<Place, 'id'>): Place {
  const existing = wxPrefs.saved.find((x) => Math.abs(x.latitude - p.latitude) < 0.01 && Math.abs(x.longitude - p.longitude) < 0.01);
  if (existing) return existing;
  const place: Place = { ...p, id: `p${Date.now().toString(36)}` };
  wxPrefs.saved = [...wxPrefs.saved, place];
  saveWxPrefs();
  return place;
}

export function removePlace(id: string) {
  wxPrefs.saved = wxPrefs.saved.filter((x) => x.id !== id);
  if (wxPrefs.source === id) wxPrefs.source = 'pc';
  saveWxPrefs();
}

export function locate(timeout = 12000): Promise<GeolocationPosition> {
  return new Promise((res, rej) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return rej(new Error('Location isn’t available in this browser.'));
    navigator.geolocation.getCurrentPosition(res, (e) => rej(new Error(e.code === 1 ? 'Location permission was denied. Allow it in Settings › Safari › Location.' : 'Couldn’t get a location fix. Try again outside or near a window.')), {
      enableHighAccuracy: false,
      timeout,
      maximumAge: 10 * 60e3,
    });
  });
}
