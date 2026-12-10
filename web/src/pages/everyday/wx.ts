// Weather helpers: WMO code → visual kind, sky palettes, time handling for Open-Meteo local ISO strings,
// plus the extra (not-yet-in-lib/types) payload fields the Weather page understands.
//
// Time zones: Open-Meteo returns wall-clock strings in the *place's* zone ("2026-12-09T07:14", no offset).
// The page works in "wall ms" — those strings parsed as if they were UTC — and formats them with
// timeZone 'UTC', so a Sydney forecast reads in Sydney time on a phone in London. Real epochs (alert
// onset/ends, Date.now()) convert with toWall()/fromWall() using the topic's IANA `timezone`.
import type { WeatherTopic } from '$lib/types/extras';

export type Sky = 'clear' | 'mostly-clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'storm' | 'snow';

// ------------------------------------------------------------------ payload extensions (backend gap)
/** Official warning for the location (`WeatherTopic.alerts`, newest/most severe first). Times are epoch ms. */
export interface WeatherAlert {
  id: string;
  event: string; // "Severe Thunderstorm Warning"
  severity: 'minor' | 'moderate' | 'severe' | 'extreme';
  headline: string;
  description: string;
  instruction?: string;
  onset_ms: number;
  ends_ms: number;
  sender: string;
  url?: string;
}
/** One minute of the next hour (`WeatherTopic.minutely`, 60 entries). Rate is mm/h (metric) or in/h. */
export interface WeatherMinute {
  time: string;
  precip_rate: number;
}
/** Past hours of observed temperature (`WeatherTopic.past_hourly`, Open-Meteo `past_hours=24`). */
export interface WeatherPastHour {
  time: string;
  temp: number;
  /** surface pressure (hPa) at the hour — drives the Pressure tile's 3-hour trend (backend gap: add `surface_pressure` to hourly) */
  pressure?: number | null;
}
export type WeatherX = WeatherTopic & {
  alerts?: WeatherAlert[];
  minutely?: WeatherMinute[] | null;
  past_hourly?: WeatherPastHour[] | null;
  /** hours 24–47 of the forecast (same shape as `hourly`), so the day sheet can graph all of tomorrow (backend gap) */
  later_hourly?: WeatherTopic['hourly'] | null;
};

/** A place the user saved (or the phone's own fix). Lives on the phone (localStorage). */
export interface Place {
  id: string;
  name: string;
  admin?: string;
  country?: string;
  latitude: number;
  longitude: number;
}
/** `GET /weather/geocode?q=` result row. */
export type GeoResult = Omit<Place, 'id'>;

// ------------------------------------------------------------------ codes & palettes
export function skyOf(code: number | null | undefined): Sky {
  const c = code ?? 2;
  if (c === 0) return 'clear';
  if (c === 1) return 'mostly-clear';
  if (c === 2) return 'partly';
  if (c === 3) return 'cloudy';
  if (c === 45 || c === 48) return 'fog';
  if (c >= 51 && c <= 57) return 'drizzle';
  if ((c >= 61 && c <= 67) || (c >= 80 && c <= 82)) return 'rain';
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'snow';
  if (c >= 95) return 'storm';
  return 'cloudy';
}
export const isSnow = (code: number | null | undefined) => skyOf(code) === 'snow';

/**
 * Scene palette for the hero. This is scene art (the sky is the same in light and dark theme), so the raw
 * colours live here as data and reach the page as CSS variables (--sky-top/--sky-bot/--sky-ink/...).
 * Light daytime skies are tuned so white text clears 4.5:1 with the scene's scrim; the palest skies
 * (fog, snow) switch to dark ink instead.
 */
export interface SkyPalette {
  top: string;
  bot: string;
  /** hero text colour */
  ink: string;
  /** radial scrim behind the centred text */
  scrim: string;
  /** pill behind the footnote line (feels-like · wind), always ≥ 4.5:1 with `ink` */
  veil: string;
  /** bottom shade strength (0..1) */
  shade: number;
}
const WHITE = '#ffffff';
const INK_DARK = '#18212c';
const VEIL_DARK = 'rgba(6, 16, 32, 0.34)';
const VEIL_LIGHT = 'rgba(255, 255, 255, 0.5)';
const SCRIM_DARK = 'rgba(8, 18, 38, 0.24)';
const SCRIM_LIGHT = 'rgba(255, 255, 255, 0.3)';
export function skyPalette(sky: Sky, day: boolean): SkyPalette {
  const lightInk = (top: string, bot: string): SkyPalette => ({ top, bot, ink: INK_DARK, scrim: SCRIM_LIGHT, veil: VEIL_LIGHT, shade: 0 });
  const p = (top: string, bot: string, shade = 0.22): SkyPalette => ({ top, bot, ink: WHITE, scrim: SCRIM_DARK, veil: VEIL_DARK, shade });
  if (!day) {
    if (sky === 'clear' || sky === 'mostly-clear') return p('#0b1630', '#26375e', 0.12);
    if (sky === 'partly') return p('#111a2e', '#2f3b55', 0.12);
    if (sky === 'storm') return p('#0d0f17', '#262a38', 0.12);
    return p('#161b26', '#323a4a', 0.12);
  }
  switch (sky) {
    case 'clear':
      return p('#2464b8', '#4f8fd0', 0.3);
    case 'mostly-clear':
      return p('#2a69b8', '#5b93cc', 0.3);
    case 'partly':
      return p('#3a6fae', '#6f9bc8', 0.3);
    case 'cloudy':
      return p('#526479', '#7f8ea0', 0.26);
    case 'fog':
      return lightInk('#a4adb7', '#c9d0d7');
    case 'drizzle':
    case 'rain':
      return p('#3d4f62', '#6d7d8e', 0.26);
    case 'storm':
      return p('#2b3340', '#525c6c', 0.2);
    case 'snow':
      return lightInk('#a9b8cb', '#d3dde8');
  }
}
/** Two-stop sky gradient (top, bottom). */
export function skyGradient(sky: Sky, day: boolean): [string, string] {
  const p = skyPalette(sky, day);
  return [p.top, p.bot];
}

// ------------------------------------------------------------------ time & formatting
/** Open-Meteo wall-clock ISO ("2026-12-09T07:14" / "2026-12-09") → wall ms (parsed as UTC). */
export function wallMs(s: string | null | undefined): number | null {
  if (!s) return null;
  const t = Date.parse((s.length === 10 ? s + 'T00:00' : s.slice(0, 16)) + ':00Z');
  return Number.isFinite(t) ? t : null;
}

const dtf = new Map<string, Intl.DateTimeFormat>();
/** Offset of `tz` from UTC at `epoch` (ms). Falls back to the phone's own offset for unknown zones. */
export function tzOffsetMs(tz: string | null | undefined, epoch: number): number {
  if (!tz) return -new Date(epoch).getTimezoneOffset() * 60e3;
  try {
    let f = dtf.get(tz);
    if (!f) {
      f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
      dtf.set(tz, f);
    }
    const v: Record<string, number> = {};
    for (const x of f.formatToParts(epoch)) if (x.type !== 'literal') v[x.type] = Number(x.value);
    const asUtc = Date.UTC(v.year, v.month - 1, v.day, v.hour % 24, v.minute, v.second);
    return asUtc - Math.floor(epoch / 1000) * 1000;
  } catch {
    return -new Date(epoch).getTimezoneOffset() * 60e3;
  }
}
/** Real epoch → wall ms in `tz`. */
export const toWall = (epoch: number, tz: string | null | undefined) => epoch + tzOffsetMs(tz, epoch);
/** Wall ms in `tz` → real epoch. */
export function fromWall(wall: number, tz: string | null | undefined): number {
  const guess = wall - tzOffsetMs(tz, wall);
  return wall - tzOffsetMs(tz, guess);
}
/** True when `tz` currently differs from the phone's own zone. */
export function tzDiffers(tz: string | null | undefined): boolean {
  if (!tz) return false;
  const now = Date.now();
  return tzOffsetMs(tz, now) !== -new Date(now).getTimezoneOffset() * 60e3;
}

const ampm = (s: string, sep: string) => s.replace(/\s?([AP])\.?M\.?/i, (_m, a: string) => sep + a.toUpperCase() + 'M');
/** All formatters take wall ms (tz 'UTC', the default) or a real epoch plus the place's zone. */
export const hourLabel = (ms: number, tz = 'UTC') => ampm(new Date(ms).toLocaleTimeString([], { hour: 'numeric', timeZone: tz }), '');
export const shortTime = (ms: number, tz = 'UTC') => ampm(new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: tz }), '\u00a0');
export const weekday = (ms: number, style: 'short' | 'long' = 'short', tz = 'UTC') => new Date(ms).toLocaleDateString([], { weekday: style, timeZone: tz });
export const monthDay = (ms: number, tz = 'UTC') => new Date(ms).toLocaleDateString([], { month: 'long', day: 'numeric', timeZone: tz });
/** "YYYY-MM-DD" of a wall-ms instant. */
export const dayKey = (wall: number) => new Date(wall).toISOString().slice(0, 10);
/** "YYYY-MM-DD" of a real epoch in `tz`. */
export const dayKeyIn = (epoch: number, tz: string | null | undefined) => dayKey(toWall(epoch, tz));
/** Hour of day (0–23) of a wall-ms instant. */
export const wallHour = (wall: number) => new Date(wall).getUTCHours();
/** Weekday index (0 = Sunday) of a wall-ms instant. */
export const wallDay = (wall: number) => new Date(wall).getUTCDay();
/** "01:00" → "1 AM" (no zone: a clock time on the PC) */
export function clockLabel(hm: string): string {
  const [h, m] = hm.split(':').map(Number);
  return shortTime(Date.UTC(2000, 0, 1, h, m || 0)).replace(/:00(?=\u00a0)/, '');
}

export function compass(deg: number): string {
  return ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

export function uvLabel(uv: number): string {
  if (uv < 3) return 'Low';
  if (uv < 6) return 'Moderate';
  if (uv < 8) return 'High';
  if (uv < 11) return 'Very high';
  return 'Extreme';
}

export function aqiTone(aqi: number | null | undefined): 'good' | 'warn' | 'bad' {
  if (aqi == null || aqi <= 50) return 'good';
  if (aqi <= 100) return 'warn';
  return 'bad';
}

/** °C from a value in the topic's units. */
export const toC = (v: number, imperial: boolean) => (imperial ? (v - 32) / 1.8 : v);
/** A °C threshold expressed in the topic's units (rounded). */
export const fromC = (c: number, imperial: boolean) => Math.round(imperial ? c * 1.8 + 32 : c);

/** "This iPhone" / "This iPad" / "This phone" — how the device running the PWA calls itself. */
export function deviceName(): string {
  if (typeof navigator === 'undefined') return 'This phone';
  const ua = navigator.userAgent;
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'This iPad';
  if (/iPhone/.test(ua)) return 'This iPhone';
  if (/Android/.test(ua)) return 'This phone';
  return 'This device';
}
