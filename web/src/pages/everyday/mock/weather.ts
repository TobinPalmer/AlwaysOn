// Mock data for the Weather page (merged by lib/mock/ext/everyday.ts).
//
// The PC sits in Sydney in December: a hot, humid afternoon with a thunderstorm cell arriving
// ~4 PM, then a two-day heatwave (39°/41°) before a cool change. Besides the real `GET /weather`
// payload it also serves the fields/endpoints the page wants from the agent (backend gaps):
//   WeatherTopic.alerts[] + .minutely[] + .past_hourly[]  ·  GET /weather?lat=&lon=&name=&source=  ·  GET /weather/geocode?q=
//   GET /weather/history?hours=  ·  GET|PUT /weather/notify  ·  POST /apps/save-all  ·  POST /downloads/pause|resume
// Every place reports wall-clock times in its own IANA zone (`timezone`), like Open-Meteo with `timezone=auto`.
// Debug: add `at=HH[:MM]` to the hash (e.g. `#/weather?at=22`) to simulate another time of day (in the place's zone).
import { publish, sleep, fail, type MockRoute, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, DAY, hash } from './util';
import type { WeatherDay, WeatherHour } from '$lib/types/extras';
import { fromWall, toWall, type GeoResult, type WeatherAlert, type WeatherMinute, type WeatherPastHour, type WeatherX } from '../wx';

/** wall ms → Open-Meteo style wall ISO ("2026-12-09T15:00") */
const iso = (wall: number) => new Date(wall).toISOString().slice(0, 16);

// WMO code → [condition, icon base]
const W: Record<number, [string, string]> = {
  0: ['Clear', 'clear'], 1: ['Mostly clear', 'mostly-clear'], 2: ['Partly cloudy', 'partly-cloudy'], 3: ['Overcast', 'overcast'], 45: ['Fog', 'fog'],
  51: ['Drizzle', 'drizzle'], 61: ['Light rain', 'rain'], 63: ['Rain', 'rain'], 65: ['Heavy rain', 'heavy-rain'], 71: ['Light snow', 'snow'], 73: ['Snow', 'snow'],
  80: ['Showers', 'showers'], 81: ['Rain showers', 'showers'], 95: ['Thunderstorm', 'thunderstorm'],
};
const wet = (c: number) => c >= 51;

type DayRow = [code: number, max: number, min: number, pop: number, sum: number, uv: number, wind: number];
interface Climate {
  days: DayRow[];
  /** afternoon thunderstorm cell on day 0 (Sydney) */
  storm?: boolean;
  /** hourly code on dry hours of day 0 (else the day's code) */
  morning?: (hh: number) => number;
  sunrise: number;
  sunset: number;
  humidity: number;
  wind: number;
  windDir: number;
  gust: number;
  pressure: number;
  aqi: number;
  offset?: number;
}

const SYDNEY: Climate = {
  days: [
    [95, 34, 22, 60, 6.2, 11, 38], [0, 39, 26, 5, 0, 12, 26], [1, 41, 27, 10, 0, 12, 33], [95, 30, 21, 70, 8.4, 9, 44], [80, 25, 19, 80, 12.1, 6, 31],
    [2, 25, 18, 20, 0.2, 10, 22], [0, 27, 19, 0, 0, 12, 17], [1, 29, 20, 5, 0, 12, 19], [2, 30, 21, 15, 0, 11, 20], [80, 28, 20, 60, 4.0, 8, 24],
  ],
  storm: true,
  morning: (hh) => (hh < 11 ? 0 : hh < 13 ? 1 : hh < 20 ? 2 : 1),
  sunrise: 5.68, sunset: 20.05, humidity: 58, wind: 22, windDir: 45, gust: 38, pressure: 1008, aqi: 41,
};
const C = (days: DayRow[], o: Partial<Climate> = {}): Climate => ({ days, sunrise: 6.5, sunset: 18.5, humidity: 64, wind: 14, windDir: 250, gust: 24, pressure: 1014, aqi: 30, ...o });
const r10 = (rows: DayRow[]) => Array.from({ length: 10 }, (_, i) => rows[i % rows.length]);

const PLACES: (GeoResult & { climate: Climate })[] = [
  { name: 'Melbourne', admin: 'Victoria', country: 'Australia', latitude: -37.81, longitude: 144.96, climate: C(r10([[2, 27, 15, 10, 0, 10, 24], [80, 22, 14, 70, 5.2, 7, 30], [3, 21, 13, 30, 0.4, 6, 22], [0, 31, 16, 0, 0, 11, 18]]), { sunrise: 5.9, sunset: 20.6, windDir: 200 }) },
  { name: 'Brisbane', admin: 'Queensland', country: 'Australia', latitude: -27.47, longitude: 153.03, climate: C(r10([[95, 31, 22, 70, 9.1, 12, 26], [2, 32, 22, 20, 0.3, 12, 18], [80, 30, 21, 60, 4.2, 11, 20]]), { sunrise: 4.8, sunset: 18.7, humidity: 72, aqi: 28 }) },
  { name: 'Perth', admin: 'Western Australia', country: 'Australia', latitude: -31.95, longitude: 115.86, climate: C(r10([[0, 31, 17, 0, 0, 12, 28], [0, 33, 18, 0, 0, 12, 30], [1, 29, 16, 0, 0, 12, 26]]), { sunrise: 5.1, sunset: 19.3, humidity: 38, windDir: 230 }) },
  { name: 'Auckland', admin: 'Auckland', country: 'New Zealand', latitude: -36.85, longitude: 174.76, climate: C(r10([[2, 22, 15, 20, 0.2, 9, 22], [80, 21, 15, 60, 3.1, 7, 28], [1, 23, 14, 10, 0, 10, 18]]), { sunrise: 5.9, sunset: 20.6, humidity: 70 }) },
  { name: 'Singapore', admin: 'Singapore', country: 'Singapore', latitude: 1.35, longitude: 103.82, climate: C(r10([[95, 31, 25, 70, 12, 9, 14], [80, 30, 25, 60, 7.4, 8, 12], [2, 31, 25, 40, 1.2, 10, 12]]), { sunrise: 7.0, sunset: 19.0, humidity: 82, aqi: 52 }) },
  { name: 'Tokyo', admin: 'Tokyo', country: 'Japan', latitude: 35.68, longitude: 139.69, climate: C(r10([[0, 12, 4, 0, 0, 3, 14], [1, 13, 5, 5, 0, 3, 12], [2, 11, 4, 10, 0, 2, 16], [61, 9, 5, 70, 6.2, 1, 18]]), { sunrise: 6.7, sunset: 16.5, humidity: 45, windDir: 320, aqi: 38 }) },
  { name: 'San Francisco', admin: 'California', country: 'United States', latitude: 37.77, longitude: -122.42, climate: C(r10([[2, 15, 9, 20, 0, 3, 18], [61, 14, 10, 80, 11, 2, 26], [3, 14, 9, 30, 0.6, 2, 20], [1, 16, 8, 5, 0, 3, 14]]), { sunrise: 7.3, sunset: 16.9, windDir: 285 }) },
  { name: 'London', admin: 'England', country: 'United Kingdom', latitude: 51.51, longitude: -0.13, climate: C(r10([[3, 9, 5, 40, 0.8, 1, 22], [61, 10, 6, 80, 4.6, 0, 30], [3, 8, 4, 30, 0.2, 1, 18]]), { sunrise: 8.0, sunset: 15.85, humidity: 84, windDir: 230, aqi: 33 }) },
  { name: 'New York', admin: 'New York', country: 'United States', latitude: 40.71, longitude: -74.01, climate: C(r10([[2, 6, -1, 10, 0, 2, 20], [73, 2, -3, 80, 4.1, 1, 26], [0, 3, -4, 0, 0, 2, 16]]), { sunrise: 7.2, sunset: 16.5, humidity: 56, windDir: 300, aqi: 44 }) },
  { name: 'Bondi Beach', admin: 'New South Wales', country: 'Australia', latitude: -33.89, longitude: 151.27, climate: { ...SYDNEY, offset: -2 } },
  { name: 'Parramatta', admin: 'New South Wales', country: 'Australia', latitude: -33.82, longitude: 151.0, climate: { ...SYDNEY, offset: 2 } },
];

const TZ: Record<string, string> = {
  Sydney: 'Australia/Sydney', 'Bondi Beach': 'Australia/Sydney', Parramatta: 'Australia/Sydney', Melbourne: 'Australia/Melbourne', Brisbane: 'Australia/Brisbane',
  Perth: 'Australia/Perth', Adelaide: 'Australia/Adelaide', Hobart: 'Australia/Hobart', Darwin: 'Australia/Darwin', Auckland: 'Pacific/Auckland', Singapore: 'Asia/Singapore',
  Tokyo: 'Asia/Tokyo', 'San Francisco': 'America/Los_Angeles', London: 'Europe/London', 'New York': 'America/New_York',
};
/** Rough zone for anywhere else (POSIX Etc/GMT signs are inverted). */
const etc = (lon: number) => {
  const h = Math.round(lon / 15);
  return h === 0 ? 'Etc/GMT' : `Etc/GMT${h > 0 ? '-' : '+'}${Math.abs(h)}`;
};

/** Simulated "now" as wall ms in `tz`: real clock, or `at=HH[:MM]` from the hash (debug screenshots of day/night). */
function clock(tz: string): number {
  const wall = toWall(now(), tz);
  const m = typeof location !== 'undefined' ? location.hash.match(/[?&]at=(\d{1,2})(?:[:.](\d{2}))?/) : null;
  if (!m) return wall;
  return Math.floor(wall / DAY) * DAY + (Number(m[1]) % 24) * HOUR + Number(m[2] ?? 0) * MIN;
}

let refreshes = 0;

function build(cl: Climate, loc: { name: string; latitude: number; longitude: number; source: string }, tz: string): WeatherX {
  const T = clock(tz);
  const d0 = Math.floor(T / DAY) * DAY;
  const off = cl.offset ?? 0;
  const D = (k: number) => cl.days[Math.max(0, Math.min(cl.days.length - 1, k))];
  const hNow = (T - d0) / HOUR;
  const smooth = (x: number) => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, x)))) / 2;

  // rain intensity (mm/h) at `h` hours after local midnight of day 0
  const stormRate = (h: number) => {
    if (h < 15.667 || h > 19.75) return 0;
    if (h < 16) return 0.4 + ((h - 15.667) / 0.333) * 3.6;
    if (h < 17.4) return 4 + 3 * Math.sin(((h - 16) / 1.4) * Math.PI) + 0.7 * Math.sin(h * 41);
    if (h < 18.5) return 4 - ((h - 17.4) / 1.1) * 3;
    return 0.8 - ((h - 18.5) / 1.25) * 0.6;
  };
  const baseCode = (h: number) => {
    const k = Math.floor(h / 24);
    const hh = h - k * 24;
    const [code] = D(k);
    if (k === 0 && cl.morning) return cl.morning(hh);
    if (wet(code)) return hh >= 12 && hh < 19 ? code : 3;
    return code;
  };
  const rateAt = (h: number) => {
    if (cl.storm) return Math.max(0, stormRate(h));
    const c = baseCode(h);
    if (c >= 71 && c <= 77) return 0.8;
    if (c === 51) return 0.3;
    return wet(c) ? 1.4 + Math.sin(h * 23) * 0.8 : 0;
  };
  const tempAt = (h: number) => {
    const k = Math.floor(h / 24);
    const hh = h - k * 24;
    let t: number;
    if (hh >= 5.5 && hh < 15) t = D(k)[2] + (D(k)[1] - D(k)[2]) * smooth((hh - 5.5) / 9.5);
    else {
      const prevMax = hh >= 15 ? D(k)[1] : D(k - 1)[1];
      const nextMin = hh >= 15 ? D(k + 1)[2] : D(k)[2];
      t = prevMax + (nextMin - prevMax) * smooth(((hh - 15 + 24) % 24) / 14.5);
    }
    if (cl.storm && h > 15.4 && h < 22) t -= 5 * smooth((h - 15.4) / 1.2) * (1 - smooth((h - 19) / 3));
    return t + off;
  };
  const isDay = (h: number) => {
    const hh = ((h % 24) + 24) % 24;
    return hh >= cl.sunrise && hh < cl.sunset;
  };
  const codeFor = (h: number, span: number) => {
    let peak = 0;
    for (let i = 0; i < 4; i++) peak = Math.max(peak, rateAt(h + (span * i) / 4));
    if (peak <= 0) return { code: baseCode(h + span / 2), peak };
    if (cl.storm && h >= 15 && h < 18.5) return { code: 95, peak };
    const b = baseCode(h + span / 2);
    return { code: b >= 71 && b <= 77 ? b : peak > 2.5 ? 63 : 61, peak };
  };
  const icon = (base: string, day: boolean) => (['clear', 'mostly-clear', 'partly-cloudy'].includes(base) ? `${base}-${day ? 'day' : 'night'}` : base);

  const h0 = Math.floor(hNow);
  const hourly48: WeatherHour[] = Array.from({ length: 48 }, (_, i) => {
    const h = h0 + i;
    const { code, peak } = codeFor(h, 1);
    const [cond, base] = W[code] ?? W[3];
    const k = Math.floor(h / 24);
    const hh = h - k * 24;
    const dayPop = D(k)[3];
    const pop = peak > 0 ? Math.min(90, Math.round(60 + peak * 4)) : wet(D(k)[0]) && hh >= 9 ? Math.round(dayPop * 0.4) : Math.min(15, Math.round(dayPop / 3));
    const temp = Math.round(tempAt(h + 0.5));
    return {
      time: iso(d0 + h * HOUR), temp, feels_like: temp + (temp >= 28 ? 3 : temp <= 8 ? -3 : 0), precip_prob: pop,
      precip: Math.round(peak * 0.8 * 10) / 10, code, condition: cond, icon: icon(base, isDay(h + 0.5)),
      wind: Math.round(cl.wind + (cl.storm && hh >= 16 && hh < 19 && k === 0 ? 16 : 0) + Math.sin(h) * 3), humidity: Math.round(cl.humidity + (peak > 0 ? 24 : 0) + (isDay(h) ? 0 : 12)),
      uv: isDay(h + 0.5) ? Math.max(0, Math.round(D(k)[5] * Math.sin(Math.PI * ((hh + 0.5 - cl.sunrise) / (cl.sunset - cl.sunrise))))) : 0,
    };
  });
  const hourly = hourly48.slice(0, 24);
  const later_hourly = hourly48.slice(24);

  // surface pressure (hPa): Sydney's falls ahead of the storm cell, dips under it and recovers behind the change
  const pSeed = (hash(loc.name) % 10) / 10;
  const pressureAt = (h: number) => {
    if (!cl.storm) return cl.pressure + 1.4 * Math.sin(h / 7 + pSeed * 6);
    const under = smooth((h - 15.5) / 0.8) * (1 - smooth((h - 18.5) / 1.5));
    return cl.pressure + 3 - 4 * smooth((h - 6) / 9) - 2 * under + 5 * smooth((h - 18.5) / 8);
  };

  const daily: WeatherDay[] = Array.from({ length: 10 }, (_, k) => {
    const [code, max, min, pop, sum, uv, wind] = D(k);
    const [cond, base] = W[code] ?? W[3];
    const day = d0 + k * DAY;
    return {
      date: iso(day + 12 * HOUR).slice(0, 10), code, condition: cond, icon: icon(base, true), max: max + off, min: min + off,
      sunrise: iso(day + cl.sunrise * HOUR + k * 20e3), sunset: iso(day + cl.sunset * HOUR + k * 30e3), precip_prob: pop, precip_sum: sum, uv_max: uv, wind_max: wind,
    };
  });

  const rNow = rateAt(hNow);
  const curCode = rNow > 0 ? (cl.storm && hNow >= 15 && hNow < 18.5 ? 95 : rNow > 2.5 ? 63 : 61) : baseCode(hNow);
  const [curCond, curBase] = W[curCode] ?? W[3];
  const jig = [0, 1, 0, -1][refreshes % 4];
  const curTemp = Math.round(tempAt(hNow)) + jig;
  const stormy = cl.storm && hNow > 15.6 && hNow < 19;
  const minutely: WeatherMinute[] = Array.from({ length: 60 }, (_, m) => ({ time: iso(T + m * MIN), precip_rate: Math.round(rateAt(hNow + m / 60) * 100) / 100 }));

  const alerts: WeatherAlert[] = [];
  if (cl.storm && cl.offset == null) {
    const wd = (k: number) => new Date(d0 + k * DAY + 12 * HOUR).toLocaleDateString([], { weekday: 'long', timeZone: 'UTC' });
    if (hNow >= 13 && hNow < 19.5)
      alerts.push({
        id: 'bom-nsw-ts-0412', event: 'Severe Thunderstorm Warning', severity: 'severe', headline: 'Damaging winds and heavy rain for Sydney this afternoon',
        description: 'Severe thunderstorms are likely to produce damaging winds and heavy rainfall that may lead to flash flooding over the next several hours. Locations which may be affected include Parramatta, Penrith, Liverpool and the Sydney CBD.',
        instruction: 'Unplug computers and appliances. Stay indoors and away from windows, and don’t walk or drive through flood water.',
        onset_ms: fromWall(d0 + 14.5 * HOUR, tz), ends_ms: fromWall(d0 + 19.5 * HOUR, tz), sender: 'Bureau of Meteorology', url: 'https://www.bom.gov.au/nsw/warnings/',
      });
    alerts.push({
      id: 'bom-nsw-hw-0091', event: 'Severe Heatwave Warning', severity: 'severe', headline: `Severe heatwave ${wd(1)} to ${wd(3)} morning`,
      description: `Severe heatwave conditions are forecast for Sydney Metropolitan from ${wd(1)} into ${wd(3)} morning, with maximums of 39–41° and very warm nights around 26–27°. A gusty southerly change is expected ${wd(3)} afternoon.`,
      instruction: 'Keep cool and hydrated, avoid strenuous activity in the heat of the day, and check on people who may be vulnerable.',
      onset_ms: fromWall(d0 + DAY, tz), ends_ms: fromWall(d0 + 3 * DAY + 9 * HOUR, tz), sender: 'Bureau of Meteorology', url: 'https://www.bom.gov.au/nsw/warnings/',
    });
  }

  const past_hourly: WeatherPastHour[] = Array.from({ length: 24 }, (_, i) => {
    const h = h0 - 24 + i;
    return { time: iso(d0 + h * HOUR), temp: Math.round(tempAt(h + 0.5)), pressure: Math.round(pressureAt(h) * 10) / 10 };
  });

  const aqi = cl.aqi + (hash(loc.name) % 7);
  return {
    location: { latitude: loc.latitude, longitude: loc.longitude, name: loc.name, source: loc.source, fetched_ms: now() - HOUR },
    units: { temp: '°C', wind: 'km/h', precip: 'mm', system: 'metric' },
    timezone: tz,
    current: {
      time: iso(T), temp: curTemp, feels_like: curTemp + (curTemp >= 28 ? 3 : curTemp <= 8 ? -3 : -1), humidity: Math.round(cl.humidity + (rNow > 0 ? 26 : 0) + (isDay(hNow) ? 0 : 12)), precip: Math.round(rNow * 10) / 10,
      code: curCode, condition: curCond, icon: icon(curBase, isDay(hNow)), cloud_cover: curCode <= 1 ? 12 : curCode === 2 ? 46 : 92,
      wind: Math.round(cl.wind + (stormy ? 18 : 0) + jig), wind_dir: stormy ? 205 : cl.windDir, gust: Math.round(cl.gust + (stormy ? 34 : 0)), pressure: Math.round(pressureAt(hNow) * 10) / 10,
      visibility: rNow > 2 ? 4200 : 18000, uv: hourly[0].uv, is_day: isDay(hNow),
    },
    today: daily[0],
    hourly,
    daily,
    aqi: { us_aqi: aqi, category: aqi <= 50 ? 'Good' : 'Moderate', pm2_5: Math.round(aqi * 0.21 * 10) / 10, pm10: Math.round(aqi * 0.42), ozone: 38 + (hash(loc.name) % 20), no2: 11 },
    alerts,
    minutely,
    past_hourly,
    later_hourly,
    updated_ms: now() - (refreshes ? 0 : 6 * MIN),
  };
}

const pcTopic = () => build(SYDNEY, { name: 'Sydney', latitude: -33.87, longitude: 151.21, source: 'ipwho.is' }, TZ.Sydney);

const near = (a: { latitude: number; longitude: number }, lat: number, lon: number) => Math.hypot(a.latitude - lat, a.longitude - lon);
function placeTopic(q: URLSearchParams): WeatherX {
  const lat = Number(q.get('lat'));
  const lon = Number(q.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) fail(400, 'lat/lon out of range');
  const name = q.get('name') ?? '';
  const source = q.get('source') ?? 'query';
  const best = [...PLACES].sort((a, b) => near(a, lat, lon) - near(b, lat, lon))[0];
  if (best && near(best, lat, lon) < 0.6) return build(best.climate, { name: source === 'device' ? best.name : name || best.name, latitude: lat, longitude: lon, source }, TZ[best.name] ?? etc(lon));
  if (near({ latitude: -33.87, longitude: 151.21 }, lat, lon) < 1) return build({ ...SYDNEY, offset: -1 }, { name: name || 'Sydney', latitude: lat, longitude: lon, source }, TZ.Sydney);
  // somewhere else: a plausible temperate/tropical climate seeded by the coordinates
  const tropic = Math.abs(lat) < 23;
  const south = lat < 0;
  const base = tropic ? 30 : south ? 26 : 9;
  const s = hash(`${lat.toFixed(1)},${lon.toFixed(1)}`);
  const rows: DayRow[] = Array.from({ length: 10 }, (_, i) => {
    const code = [0, 1, 2, 3, 61, 2, 1, 80, 0, 2][(s + i) % 10];
    const max = base + ((s >> (i % 8)) % 5) - 2;
    return [code, max, max - (tropic ? 6 : 8), wet(code) ? 70 : 10, wet(code) ? 3.2 : 0, tropic ? 10 : south ? 9 : 2, 12 + ((s >> i) % 10)];
  });
  return build(C(rows, { sunrise: south || tropic ? 5.9 : 7.3, sunset: south || tropic ? 19.6 : 16.6 }), { name: name || 'Current location', latitude: lat, longitude: lon, source }, TZ[name] ?? etc(lon));
}

const weatherRoutes: MockRoute[] = [
  ['POST', /^\/weather\/refresh$/, async () => (await sleep(900), refreshes++, publish('weather', pcTopic()), pcTopic())],
  ['GET', /^\/weather\/geocode$/, async (_b, _m, q) => {
    const s = (q.get('q') ?? '').trim().toLowerCase();
    await sleep(220);
    if (s.length < 2) return { results: [] };
    return { results: PLACES.filter((p) => p.name.toLowerCase().startsWith(s) || p.name.toLowerCase().includes(` ${s}`) || p.country?.toLowerCase().startsWith(s)).slice(0, 6).map(({ climate: _c, ...g }) => g) };
  }],
  ['GET', /^\/weather$/, async (_b, _m, q) => {
    if (!q.has('lat')) return pcTopic();
    await sleep(500);
    return placeTopic(q);
  }],
];

// ---------------------------------------------------------------------------------------- mock AI
// Every answer is composed from the `data` the page sends with the question (the same numbers it shows),
// never from hard-coded weekdays, so the rationale always names the days on screen.
type Num = number | null | undefined;
interface DayCtx { date: string; day?: string; cond?: string; min: number; max: number; pop?: number; rain?: number }
interface HourCtx { t: string; temp: number; pop: number; cond: string }
const dayName = (date: string, long = true) => new Date(`${date}T12:00Z`).toLocaleDateString('en-US', { weekday: long ? 'long' : 'short', timeZone: 'UTC' });
const deg = (u: unknown) => (String(u ?? '°').startsWith('°') ? '°' : String(u));
const and = (a: string[]) => (a.length <= 1 ? (a[0] ?? '') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
const span = (a: number, b: number, u: string) => (Math.round(a) === Math.round(b) ? `${Math.round(a)}${u}` : `${Math.round(Math.min(a, b))}–${Math.round(Math.max(a, b))}${u}`);
/** "15:00" → "3 PM" */
const hm = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
};

function heatwaveAnswer(f: Record<string, unknown>): string {
  const u = deg(f.units);
  const days = (f.days ?? []) as DayCtx[];
  if (!days.length) return 'Mining only in the cool small hours keeps the GPU well below its limit through the heat.';
  const names = days.map((x) => x.day ?? dayName(x.date));
  const e = (f.expected ?? {}) as Record<string, Num>;
  const after = f.after as { day: string; max: number; cond: string } | null;
  const lows = days.map((x) => x.min);
  const highs = and(days.map((x, i) => `${names[i]} ${Math.round(x.max)}${u}`));
  const out: string[] = [];
  out.push(
    `**${days.length === 1 ? `${names[0]} reaches ${Math.round(days[0].max)}${u}` : highs.replace(/^(\w+) /, '$1 reaches ')}**, and the night${days.length > 1 ? 's' : ''} only drop${days.length > 1 ? '' : 's'} to ${span(Math.min(...lows), Math.max(...lows), u)}.` +
      (e.gpu_afternoon_c != null ? ` Mining through ${days.length > 1 ? 'those afternoons' : 'that afternoon'} would push the GPU to about **${e.gpu_afternoon_c} °C**, with the fans near full speed to hold it there.` : ''),
  );
  const bullets: string[] = [];
  bullets.push(`**1–7 AM** is the coolest stretch (around ${Math.round(Math.min(...lows))}${u})${e.gpu_night_c != null && e.gpu_afternoon_c != null ? `, so the GPU runs at about **${e.gpu_night_c} °C** — ${Math.round(e.gpu_afternoon_c - e.gpu_night_c)}° cooler at the same hashrate` : ', so the GPU runs much cooler at the same hashrate'}.`);
  const before = Number(f.mining_hours_before ?? 24);
  const afterH = Number(f.mining_hours_after ?? 6);
  if (before > afterH)
    bullets.push(`You give up ${before - afterH} of ${before} mining hours on ${and(names)}${e.usd_lost_per_day != null ? ` — about **$${e.usd_lost_per_day.toFixed(2)} a day**` : ''} — for a quiet, cool laptop through the hottest afternoons.`);
  bullets.push(`On the other days it keeps mining ${String(f.current_window ?? 'any time')}${after ? `, and ${after.day}’s ${after.cond.toLowerCase()} (${Math.round(after.max)}${u}) brings normal mining back` : ''}.`);
  return `${out.join(' ')}\n\n${bullets.map((b) => `- ${b}`).join('\n')}`;
}

function afternoonAnswer(f: Record<string, unknown>): string {
  const e = (f.expected ?? {}) as Record<string, Num>;
  const steps = (f.steps ?? []) as string[];
  const gpuNow = f.gpu_now_c as Num;
  const lines: string[] = [];
  lines.push(`Outside it peaks at **${String(f.outside_peak ?? '')}** (${String(f.outside_now ?? '')} now), and your laptop breathes that air straight through its heatsinks.${gpuNow != null ? ` The GPU is at ${gpuNow} °C while mining${e.gpu_peak_c != null ? ` and would climb to about **${e.gpu_peak_c} °C** at the peak` : ''}.` : ''}`);
  const b: string[] = [];
  if (steps.includes('perf')) b.push(`**Silent profile** keeps fan noise down through the afternoon — desktop work won’t notice the lower boost clocks.`);
  if (steps.includes('thermal'))
    b.push(`**Throttling the miner at ${String(f.throttle_to_c ?? 70)} °C** (instead of ${String(f.gpu_reduce_c ?? 85)} °C) makes it duty-cycle rather than cook${e.gpu_after_c != null && e.gpu_peak_c != null ? `: the GPU stays near ${e.gpu_after_c} °C, ${Math.round(e.gpu_peak_c - e.gpu_after_c)}° cooler` : ''}${e.usd_lost_today != null ? `, for about **$${e.usd_lost_today.toFixed(2)}** of today’s mining` : ''}.`);
  return `${lines.join(' ')}\n\n${b.map((x) => `- ${x}`).join('\n')}\n\nOnce the heat passes this evening, switching back is one tap (or Undo).`;
}

function rainAnswer(f: Record<string, unknown>): string {
  const days = (f.days ?? []) as DayCtx[];
  const hours = (f.next_hours ?? []) as HourCtx[];
  const label = (i: number) => (i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : dayName(days[i].date));
  const wetHours = hours.filter((h) => h.pop >= 50);
  const wet = days.map((x, i) => ({ x, i })).filter(({ x, i }) => (x.pop ?? 0) >= 50 && (i > 0 || wetHours.length));
  if (!wet.length) return `No — the next ${days.length} days look dry${days.some((x) => (x.pop ?? 0) >= 30) ? ', with only a slight chance of a shower' : ''}.`;
  const items = wet.slice(0, 4).map(({ x, i }) => {
    if (i === 0 && wetHours.length) return `**Today:** ${wetHours[0].cond.toLowerCase()} from about **${hm(wetHours[0].t)}**${wetHours.length > 1 ? ` until around ${hm(wetHours[wetHours.length - 1].t)}` : ''} (≈${(x.rain ?? 0).toFixed(0)} mm).`;
    return `**${label(i)}:** ${(x.cond ?? 'rain').toLowerCase()}, ${x.pop}% chance — about ${(x.rain ?? 0).toFixed(0)} mm.`;
  });
  const dry = days.map((x, i) => ({ x, i })).filter(({ x, i }) => i > 0 && i < 4 && (x.pop ?? 0) < 30).map(({ i }) => label(i));
  return `Yes — ${wet.length === 1 ? 'one wet spell' : `${wet.length} wet days`}:\n\n${items.map((t, k) => `${k + 1}. ${t}`).join('\n')}${dry.length ? `\n\n${and(dry)} ${dry.length > 1 ? 'look' : 'looks'} dry.` : ''}`;
}

function dayPlanAnswer(f: Record<string, unknown>, date: string): string {
  const u = deg((f.units as { temp?: string } | undefined)?.temp);
  const days = (f.days ?? []) as DayCtx[];
  const x = days.find((d) => d.date === date);
  if (!x) return 'I don’t have a forecast for that day yet.';
  const name = dayName(date);
  const hot = x.max >= 35;
  const wet = (x.pop ?? 0) >= 50;
  const parts = [`**${name}:** ${(x.cond ?? '').toLowerCase()}, ${Math.round(x.min)}–${Math.round(x.max)}${u}${wet ? `, ${x.pop}% chance of rain` : ''}.`];
  if (hot) parts.push(`Do anything outdoors **before 10 AM** while it’s still under 30${u}, keep the afternoon indoors and drink plenty of water. It’s a good night to let the PC mine in the cool small hours.`);
  else if (wet) parts.push(`Plan indoor time for the afternoon, when showers are most likely, and keep an umbrella handy${(x.rain ?? 0) >= 8 ? ` — around ${Math.round(x.rain ?? 0)} mm could fall` : ''}.`);
  else parts.push(`A good day to be outside — the late afternoon is the most comfortable stretch.`);
  return parts.join('\n\n');
}

function todayPlanAnswer(f: Record<string, unknown>): string {
  const u = deg((f.units as { temp?: string } | undefined)?.temp);
  const hours = (f.next_hours ?? []) as HourCtx[];
  const days = (f.days ?? []) as DayCtx[];
  const now = f.now as { temp: number } | undefined;
  const rain = hours.find((h) => h.pop >= 50);
  const warm = hours.find((h) => h.temp >= 30);
  const out: string[] = [];
  if (warm && hours.indexOf(warm) > 0) out.push(`Get outside **before ${hm(warm.t)}** while it’s still under 30${u}.`);
  else if (now) out.push(`It’s ${Math.round(now.temp)}${u} now${now.temp >= 30 ? ' — keep outdoor time short and in the shade' : ''}.`);
  if (rain) out.push(`Head in by **${hm(rain.t)}** — ${rain.cond.toLowerCase()} arrives then${(f.warnings as unknown[] | undefined)?.length ? ' with warnings out, so it’s a good moment to save your work in case the power flickers' : ''}.`);
  const hotDays = days.slice(1).filter((x) => x.max >= 35).map((x) => dayName(x.date));
  if (hotDays.length) out.push(`\n\n${and(hotDays)} ${hotDays.length > 1 ? 'are' : 'is'} very hot (up to ${Math.round(Math.max(...days.slice(1).filter((x) => x.max >= 35).map((x) => x.max)))}${u}); plan indoor afternoons and let the PC mine overnight instead.`);
  return out.join(' ').replace(/ \n\n/, '\n\n');
}

function wearAnswer(f: Record<string, unknown>): string {
  const u = deg((f.units as { temp?: string } | undefined)?.temp);
  const now = f.now as { temp: number; feels: number; uv: number } | undefined;
  const hours = (f.next_hours ?? []) as HourCtx[];
  if (!now) return 'Dress for the conditions on the forecast.';
  const hi = Math.max(now.temp, ...hours.slice(0, 8).map((h) => h.temp));
  const rain = hours.find((h) => h.pop >= 50);
  const base = now.feels >= 28 ? 'Light, breathable clothes — linen or cotton, shorts are fine' : now.feels >= 18 ? 'A T-shirt with a light layer you can take off' : now.feels >= 10 ? 'A sweater or light jacket' : 'A warm coat, with a hat and gloves';
  return `**${base}.** It feels like ${Math.round(now.feels)}${u} now, up to ${Math.round(hi)}${u} later.${rain ? `\n\n- Pack an **umbrella** or rain jacket: ${rain.cond.toLowerCase()} from about ${hm(rain.t)}.` : ''}${now.uv >= 6 ? `\n- UV is ${now.uv >= 8 ? 'very high' : 'high'} — sunscreen, sunglasses and a hat.` : ''}`;
}

function generalAnswer(f: Record<string, unknown>): string {
  const u = deg((f.units as { temp?: string } | undefined)?.temp);
  const now = f.now as { temp: number; condition: string } | undefined;
  const days = (f.days ?? []) as DayCtx[];
  const hot = days.slice(1).filter((x) => x.max >= 35);
  return `${now ? `${now.condition} and ${Math.round(now.temp)}${u} now.` : ''}${hot.length ? ` A heatwave ${and(hot.map((x) => dayName(x.date)))} (up to ${Math.round(Math.max(...hot.map((x) => x.max)))}${u}).` : ''}`.trim() || 'Here’s the forecast.';
}

interface PcCtx { miner?: boolean; miner_state?: string | null; gpu_c?: number | null; gpu_throttle_c?: number | null; mining_window?: string; perf_mode?: string | null }
/** The GPU tracks the air it breathes roughly 1:1 at a fixed load (same model as pcplan.ts). */
const gpuAt = (pc: PcCtx, nowOut: number, out: number) => (pc.gpu_c != null ? Math.round(pc.gpu_c + (out - nowOut)) : null);

function mineAnswer(f: Record<string, unknown>): string {
  const u = deg((f.units as { temp?: string } | undefined)?.temp);
  const days = ((f.days ?? []) as DayCtx[]).slice(0, 7);
  const pc = (f.pc ?? {}) as PcCtx;
  const nowOut = (f.now as { temp: number } | undefined)?.temp ?? 25;
  const work = pc.miner ? 'mining' : 'heavy work';
  if (!days.length) return `Overnight, 1–7 AM, is the coolest stretch — the best time for ${work} on the PC.`;
  const label = (x: DayCtx, i: number) => (i === 0 ? 'today' : i === 1 ? 'tomorrow' : dayName(x.date, false));
  const lows = days.map((x) => x.min);
  const all = days.map((x, i) => ({ x, i }));
  const hot = all.filter(({ x }) => x.max >= 35);
  const warm = all.filter(({ x }) => x.max >= 30 && x.max < 35);
  const cool = all.filter(({ x }) => x.max < 30);
  const highs = (g: typeof all) => span(Math.min(...g.map(({ x }) => x.max)), Math.max(...g.map(({ x }) => x.max)), u);
  const names = (g: typeof all) => and(g.map(({ x, i }) => label(x, i)));
  const gNight = gpuAt(pc, nowOut, Math.min(...lows));
  const gHot = hot.length ? gpuAt(pc, nowOut, Math.max(...hot.map(({ x }) => x.max))) : null;
  const head = `**1–7 AM is the best window every night this week** — it’s ${span(Math.min(...lows), Math.max(...lows), u)} outside then${gNight != null ? `, so the GPU settles around **${gNight} °C** at full ${pc.miner ? 'hashrate' : 'load'}` : ''}.`;
  const b: string[] = [];
  if (cool.length) b.push(`**Any time** ${names(cool)} — highs of ${highs(cool)} keep it comfortably cool.`);
  if (warm.length) b.push(`**Evenings and nights** ${names(warm)} (${highs(warm)}): skip roughly noon–6 PM, when the fans work hardest.`);
  if (hot.length)
    b.push(`**Nights only** ${names(hot)} (${highs(hot)})${gHot != null ? ` — afternoon ${work} would push the GPU to about ${gHot} °C${pc.gpu_throttle_c != null && gHot >= pc.gpu_throttle_c ? `, past its ${pc.gpu_throttle_c} °C throttle limit` : ''}` : ''}.`);
  const tail = hot.length && pc.miner ? `\n\nThe heat-wave plan above sets up nights-only mining for ${names(hot)} in one tap.` : '';
  return `${head}\n\n${b.map((x) => `- ${x}`).join('\n')}${tail}`;
}

function runHotAnswer(f: Record<string, unknown>, date: string): string {
  const u = deg((f.units as { temp?: string } | undefined)?.temp);
  const days = (f.days ?? []) as DayCtx[];
  const x = days.find((d) => d.date === date) ?? [...days].sort((a, b) => b.max - a.max)[0];
  if (!x) return 'I don’t have a forecast for that day yet.';
  const pc = (f.pc ?? {}) as PcCtx;
  const nowOut = (f.now as { temp: number } | undefined)?.temp ?? 25;
  const name = dayName(x.date);
  const g = gpuAt(pc, nowOut, x.max);
  const limit = pc.gpu_throttle_c ?? 85;
  const load = pc.miner_state === 'mining' ? 'while mining' : 'under load';
  if (x.max < 30)
    return `**No — ${name} tops out at ${Math.round(x.max)}${u}.**${g != null ? ` Even at the warmest hour the GPU should stay around ${g} °C ${load}, well under its ${limit} °C limit.` : ' The PC will run at its usual temperatures.'}`;
  const first = `**${x.max >= 35 ? 'Yes' : 'A little'} — ${name} peaks at ${Math.round(x.max)}${u}** around 2–4 PM${g != null ? `, which would take the GPU to about **${Math.min(g, limit)} °C** ${load}${g >= limit ? ` — right at its ${limit} °C throttle limit, with the fans near full speed` : ''}` : ''}.`;
  const b: string[] = [];
  if (pc.miner) b.push(`**Mine 1–7 AM only** that day (around ${Math.round(x.min)}${u} outside)${g != null ? ` — the GPU stays near ${Math.round(g - (x.max - x.min))} °C` : ''}.`);
  b.push(`**Silent mode above ${x.max >= 35 ? 35 : 30}${u}** keeps the fans quiet through the afternoon.`);
  b.push('Keep the laptop on a hard surface with its vents clear and out of direct sun.');
  return `${first}\n\n${b.map((t) => `- ${t}`).join('\n')}`;
}

export const ext: MockExt = {
  routes: weatherRoutes,
  topics: { weather: pcTopic },
  cadence: { weather: 0 },
  ask: {
    weather: (b) => {
      const q = String(b.question ?? '');
      const f = (b.data ?? {}) as Record<string, unknown>;
      if (f.kind === 'heatwave') return heatwaveAnswer(f);
      if (f.kind === 'afternoon') return afternoonAnswer(f);
      const day = q.match(/Plan my \w+ \((\d{4}-\d{2}-\d{2})\)/);
      if (day) return dayPlanAnswer(f, day[1]);
      if (/wear/i.test(q)) return wearAnswer(f);
      const hot = q.match(/run hot[^(]*\((\d{4}-\d{2}-\d{2})\)/i);
      if (hot) return runHotAnswer(f, hot[1]);
      if (/best hours|coolest hours/i.test(q)) return mineAnswer(f);
      if (/rain|week/i.test(q)) return rainAnswer(f);
      if (/plan|day/i.test(q)) return todayPlanAnswer(f);
      return generalAnswer(f);
    },
  },
};
