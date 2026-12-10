// Weather helpers: WMO code → visual kind, sky palettes, time parsing for Open-Meteo local ISO strings.

export type Sky = 'clear' | 'mostly-clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'storm' | 'snow';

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

/** Two-stop sky gradient for the hero (top, bottom). Scene art, so raw colours are intentional. */
export function skyGradient(sky: Sky, day: boolean): [string, string] {
  if (!day) {
    if (sky === 'clear' || sky === 'mostly-clear') return ['#0b1630', '#26375e'];
    if (sky === 'partly') return ['#111a2e', '#2f3b55'];
    if (sky === 'storm') return ['#0d0f17', '#262a38'];
    return ['#161b26', '#323a4a'];
  }
  switch (sky) {
    case 'clear':
      return ['#2f7fd8', '#7bb9ec'];
    case 'mostly-clear':
      return ['#3a86d6', '#8cc0ea'];
    case 'partly':
      return ['#4a83c4', '#9cbfe0'];
    case 'cloudy':
      return ['#5d7088', '#9aa8b8'];
    case 'fog':
      return ['#7b8794', '#b9c1c9'];
    case 'drizzle':
    case 'rain':
      return ['#435669', '#7d8d9e'];
    case 'storm':
      return ['#2b3340', '#5a6474'];
    case 'snow':
      return ['#7f93ad', '#c7d3e1'];
  }
}

/** Open-Meteo returns local wall-clock ISO without offset ("2026-12-09T07:14"); parse as local. */
export function localMs(s: string | null | undefined): number | null {
  if (!s) return null;
  if (/^\d{2}:\d{2}$/.test(s)) {
    const d = new Date();
    const [h, m] = s.split(':').map(Number);
    d.setHours(h, m, 0, 0);
    return d.getTime();
  }
  const t = new Date(s.length === 10 ? s + 'T00:00' : s).getTime();
  return Number.isFinite(t) ? t : null;
}

export const hourLabel = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric' }).replace(/\s?([AP])M/i, (_m, a: string) => a.toUpperCase() + 'M');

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
