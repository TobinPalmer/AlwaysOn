// Mock data for the Weather page (merged by lib/mock/ext/everyday.ts).
import { publish, sleep, fail, type Body, type MockRoute, type MockRaw, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, DAY, hash, rnd, fmtTime, iso } from './util';
import type { WeatherDay, WeatherHour, WeatherTopic } from '$lib/types/extras';

// ========================================================================================= weather

// WMO code → [condition, icon base]
const W: Record<number, [string, string]> = {
  0: ['Clear', 'clear'], 1: ['Mostly clear', 'mostly-clear'], 2: ['Partly cloudy', 'partly-cloudy'], 3: ['Overcast', 'overcast'], 45: ['Fog', 'fog'],
  51: ['Drizzle', 'drizzle'], 61: ['Light rain', 'rain'], 63: ['Rain', 'rain'], 65: ['Heavy rain', 'heavy-rain'], 71: ['Light snow', 'snow'], 80: ['Showers', 'showers'], 95: ['Thunderstorm', 'thunderstorm'],
};
const DAILY: [code: number, max: number, min: number, pop: number, sum: number, uv: number, wind: number][] = [
  [2, 61, 49, 20, 0, 3, 13], [61, 57, 50, 80, 0.42, 2, 18], [95, 55, 47, 90, 0.88, 1, 24], [80, 56, 46, 60, 0.21, 2, 15], [3, 58, 47, 15, 0, 3, 10],
  [1, 62, 48, 5, 0, 4, 8], [0, 65, 49, 0, 0, 4, 7], [0, 67, 51, 0, 0, 4, 6], [45, 59, 50, 10, 0, 2, 5], [2, 60, 49, 20, 0, 3, 11],
];
function weatherTopic(): WeatherTopic {
  const h0 = new Date();
  h0.setMinutes(0, 0, 0);
  const hour = h0.getHours();
  const sunrise = 7.25;
  const sunset = 16.9;
  const isDayAt = (h: number) => h >= sunrise && h < sunset;
  const tempAt = (absH: number) => {
    const h = absH % 24;
    const d = Math.floor(absH / 24);
    const [, max, min] = DAILY[Math.min(d, DAILY.length - 1)];
    return Math.round(min + (max - min) * (0.5 + 0.5 * Math.sin(((h - 9) / 24) * 2 * Math.PI)));
  };
  const codeAt = (i: number) => (i < 5 ? 2 : i < 9 ? 3 : i < 14 ? 61 : i < 17 ? 63 : 61);
  const hourly: WeatherHour[] = Array.from({ length: 25 }, (_, i) => {
    const abs = hour + i;
    const hh = abs % 24;
    const code = codeAt(i);
    const [cond, base] = W[code];
    const pop = code >= 61 ? 55 + ((i * 7) % 35) : code === 3 ? 15 + i : 5 + i;
    const night = !isDayAt(hh);
    const icon = ['clear', 'mostly-clear', 'partly-cloudy'].includes(base) ? `${base}-${night ? 'night' : 'day'}` : base;
    return { time: iso(h0.getTime() + i * HOUR), temp: tempAt(abs), feels_like: tempAt(abs) - 2, precip_prob: Math.min(95, pop), precip: code >= 61 ? 0.03 + (i % 3) * 0.02 : 0, code, condition: cond, icon, wind: 9 + (i % 5), humidity: 60 + (code >= 61 ? 25 : 4), uv: night ? 0 : Math.max(0, Math.round(3 - Math.abs(hh - 12.5) / 2)) };
  });
  const daily: WeatherDay[] = DAILY.map(([code, max, min, pop, sum, uv, wind], i) => {
    const d = new Date(now() + i * DAY);
    const [cond, base] = W[code];
    return { date: iso(d.getTime()).slice(0, 10), code, condition: cond, icon: ['clear', 'mostly-clear', 'partly-cloudy'].includes(base) ? `${base}-day` : base, max, min, sunrise: `${iso(d.setHours(7, 14 + Math.floor(i / 3), 0, 0))}`, sunset: `${iso(d.setHours(16, 52 + Math.floor(i / 4), 0, 0))}`, precip_prob: pop, precip_sum: sum, uv_max: uv, wind_max: wind };
  });
  const isDay = isDayAt(new Date().getHours() + new Date().getMinutes() / 60);
  const cur = hourly[0];
  return {
    location: { latitude: 37.77, longitude: -122.42, name: 'San Francisco', source: 'ipwho.is', fetched_ms: now() - HOUR },
    units: { temp: '°F', wind: 'mph', precip: 'in', system: 'imperial' },
    timezone: 'America/Los_Angeles',
    current: { time: iso(now()), temp: cur.temp, feels_like: cur.temp - 3, humidity: 68, precip: 0, code: 2, condition: 'Partly cloudy', icon: isDay ? 'partly-cloudy-day' : 'partly-cloudy-night', cloud_cover: 46, wind: 11, wind_dir: 285, gust: 19, pressure: 1016, visibility: 14500, uv: isDay ? 3 : 0, is_day: isDay },
    today: daily[0],
    hourly: hourly.slice(0, 24),
    daily,
    aqi: { us_aqi: 34, category: 'Good', pm2_5: 7.8, pm10: 13, ozone: 38, no2: 11 },
    updated_ms: now() - 6 * MIN,
  };
}


const weatherRoutes: MockRoute[] = [
  ['POST', /^\/weather\/refresh$/, async () => (await sleep(900), publish('weather', weatherTopic()), weatherTopic())],
  ['GET', /^\/weather$/, () => weatherTopic()],
];

export const ext: MockExt = {
  routes: weatherRoutes,
  topics: { weather: weatherTopic },
  cadence: { weather: 0 },
  ask: {
  weather: (b) => {
    const q = String(b.question ?? '').toLowerCase();
    if (/wear/.test(q))
      return 'It’s **61° and partly cloudy** now, but rain arrives around **5 PM** and the wind picks up to 18 mph.\n\n- **Daytime:** a light knit or long-sleeve tee is plenty.\n- **After 4 PM:** bring a **waterproof shell** — it’s 52° with steady rain by the time you’d head home.\n- **Shoes:** skip the canvas sneakers; something that handles puddles.\n\nTomorrow is wetter and colder, so plan on the rain jacket all day.';
    if (/plan|day/.test(q))
      return 'Best window to be outside is **now until about 3 PM** — dry, 58–61°, light wind.\n\n1. Do errands or a walk **before lunch**.\n2. Rain starts **around 5 PM** and lasts into tomorrow, so move evening plans indoors — climbing at Mission Cliffs is a good call.\n3. **Thursday’s thunderstorm** is the roughest day this week; Saturday and Sunday clear up nicely and hit the mid-60s.';
    return 'Partly cloudy and mild through the afternoon, then a band of rain moves in this evening. A thunderstorm is likely on Thursday before a clear, sunny weekend in the mid-60s.';
  },
  },
};
