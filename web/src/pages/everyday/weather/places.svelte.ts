// Which forecast the Weather page shows (the PC's, this phone's, or a saved place) + the saved places.
// Persisted on the phone; the PC's own location still comes from the agent (config or IP lookup).
import type { Place } from '../wx';
import { transport } from '$lib/core/transport';

export type Source = 'pc' | 'phone' | string; // string = saved place id

interface WeatherPrefs {
  source: Source;
  saved: Place[];
  /** last fix from navigator.geolocation */
  phone: (Omit<Place, 'id'> & { at_ms: number }) | null;
}

const KEY = 'ao.everyday.weather';
const DEFAULTS: WeatherPrefs = { source: 'pc', saved: [], phone: null };
/** The simulated agent (screenshots / demo) starts with a few saved places so the picker isn't empty. */
const DEMO: Place[] = [
  { id: 'demo-mel', name: 'Melbourne', admin: 'Victoria', country: 'Australia', latitude: -37.81, longitude: 144.96 },
  { id: 'demo-tyo', name: 'Tokyo', admin: 'Tokyo', country: 'Japan', latitude: 35.68, longitude: 139.69 },
  { id: 'demo-lon', name: 'London', admin: 'England', country: 'United Kingdom', latitude: 51.51, longitude: -0.13 },
];

function load(): WeatherPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw == null && transport().kind === 'mock') return { ...DEFAULTS, saved: DEMO.map((p) => ({ ...p })) };
    return { ...DEFAULTS, ...JSON.parse(raw ?? '{}') };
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

/** Put a removed place back where it was (Undo), re-selecting it if it was on screen. */
export function restorePlace(p: Place, index: number, wasSource: boolean) {
  if (wxPrefs.saved.some((x) => x.id === p.id)) return;
  const next = [...wxPrefs.saved];
  next.splice(Math.min(index, next.length), 0, p);
  wxPrefs.saved = next;
  if (wasSource) wxPrefs.source = p.id;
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
