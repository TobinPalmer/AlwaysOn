<!-- Weather: the PC's forecast (or this phone's / a saved place's), official warnings, next-hour rain,
     "Your PC & the weather" suggestions (confirmable plans + weather automations), hourly / 10-day / details.
     Deep links (screenshots): ?sheet=locations|alerts|plan|heatwave|automation · ?day=<0-9> · mock: ?at=HH -->
<script lang="ts">
  import type { PageProps } from '$lib/router/routes';
  import type { WeatherDay } from '$lib/types/extras';
  import type { PerfState } from '$lib/types/system';
  import type { MinerConfig, MinerScheduleWindow, MinerStatus } from '$lib/types/miner';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago, clamp } from '$lib/core/format';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import WeatherScene from './everyday/WeatherScene.svelte';
  import WeatherGlyph from './everyday/WeatherGlyph.svelte';
  import Glyph from './everyday/Glyph.svelte';
  import AiChips from './everyday/AiChips.svelte';
  import AiAnswer from './everyday/AiAnswer.svelte';
  import AlertCard from './everyday/weather/AlertCard.svelte';
  import RainMinutes from './everyday/weather/RainMinutes.svelte';
  import PlanSheet from './everyday/weather/PlanSheet.svelte';
  import LocationSheet from './everyday/weather/LocationSheet.svelte';
  import AutomationSheet from './everyday/weather/AutomationSheet.svelte';
  import DayGraph, { type DayPoint } from './everyday/weather/DayGraph.svelte';
  import { afternoonPlan, heatwavePlan, type PcState, type Plan } from './everyday/weather/pcplan';
  import { saveWxPrefs, wxPrefs } from './everyday/weather/places.svelte.js';
  import { aqiTone, compass, dayKey, deviceName, fromWall, hourLabel, monthDay, shortTime, toWall, tzDiffers, uvLabel, wallHour, wallMs, weekday, type WeatherX } from './everyday/wx';

  let { params }: PageProps = $props();

  const w = topic<WeatherX>('weather');
  const pcD = $derived(w.value);
  const enabled = $derived(!caps.known || caps.has('weather'));
  const has = (c: string) => !caps.known || caps.has(c);

  // ---------------------------------------------------------------- which forecast (PC / phone / saved place)
  const place = $derived.by(() => {
    const s = wxPrefs.source;
    if (s === 'pc') return null;
    if (s === 'phone') return wxPrefs.phone ? { ...wxPrefs.phone, kind: 'device' as const } : null;
    const p = wxPrefs.saved.find((x) => x.id === s);
    return p ? { ...p, kind: 'place' as const } : null;
  });
  const placeKey = $derived(place ? `${place.kind}:${place.latitude.toFixed(3)},${place.longitude.toFixed(3)}` : '');
  let alt = $state<{ key: string; data: WeatherX } | null>(null);
  let altErr = $state<string | null>(null);
  async function loadPlace(signal?: AbortSignal) {
    const p = place;
    const key = placeKey;
    if (!p) return;
    altErr = null;
    try {
      const q = new URLSearchParams({ lat: String(p.latitude), lon: String(p.longitude), name: p.name, source: p.kind });
      const r = await api.get<WeatherX>(`/weather?${q}`);
      if (signal?.aborted || key !== placeKey) return;
      alt = { key, data: r };
      // the phone's fix has no name until the agent reverse-geocodes it
      if (p.kind === 'device' && wxPrefs.phone && !wxPrefs.phone.name && r.location.name) {
        wxPrefs.phone.name = r.location.name;
        saveWxPrefs();
      }
    } catch (e) {
      if (signal?.aborted) return;
      altErr = e instanceof Error ? e.message : String(e);
    }
  }
  $effect(() => {
    if (!placeKey) return;
    const ac = new AbortController();
    void loadPlace(ac.signal);
    return () => ac.abort();
  });
  const viewingPc = $derived(!place);
  const d: WeatherX | null | undefined = $derived(place ? (alt?.key === placeKey ? alt.data : null) : pcD);
  const stale = $derived(viewingPc && w.stale);
  const imperial = $derived(d?.units.system !== 'metric');
  /** "now" of the forecast in wall ms (the place's own clock, see wx.ts), so every derived piece agrees with the data */
  const nowMs = $derived(wallMs(d?.current.time) ?? toWall(Date.now(), d?.timezone));
  /** the same instant as a real epoch (alerts carry real epochs) */
  const nowReal = $derived(d ? fromWall(nowMs, d.timezone) : Date.now());
  /** the place keeps a different clock than this phone: say whose time the page shows */
  const otherZone = $derived(!!d && !viewingPc && tzDiffers(d.timezone));
  const placeName = $derived(d?.location.name || (place?.kind === 'device' ? 'Current location' : place?.name) || 'Current location');
  let locOpen = $state(false);
  const t = (v: number | null | undefined) => (v == null ? '–' : `${Math.round(v)}°`);

  // ---------------------------------------------------------------- derived forecast pieces
  const sunTimes = $derived((d?.daily ?? []).map((x) => ({ date: x.date, rise: wallMs(x.sunrise), set: wallMs(x.sunset) })));
  function isDayAt(ms: number): boolean {
    const key = dayKey(ms);
    const s = sunTimes.find((x) => x.date === key);
    if (!s?.rise || !s.set) {
      const h = wallHour(ms);
      return h >= 7 && h < 17;
    }
    return ms >= s.rise && ms < s.set;
  }

  type HourItem = { kind: 'hour'; ms: number; temp: number; code: number; pop: number; day: boolean; now: boolean } | { kind: 'sun'; ms: number; rise: boolean };
  const hours: HourItem[] = $derived.by(() => {
    if (!d) return [];
    const hs = d.hourly.slice(0, 24);
    const items: HourItem[] = hs.map((h, i) => {
      const ms = wallMs(h.time) ?? nowMs + i * 3600e3;
      return { kind: 'hour', ms, temp: i === 0 ? d.current.temp : h.temp, code: i === 0 ? d.current.code : h.code, pop: h.precip_prob, day: i === 0 ? d.current.is_day : isDayAt(ms + 1800e3), now: i === 0 };
    });
    if (!items.length) return items;
    const first = items[0].ms;
    const last = items[items.length - 1].ms + 3600e3;
    for (const s of sunTimes)
      for (const [ms, rise] of [
        [s.rise, true],
        [s.set, false],
      ] as const)
        if (ms && ms > first + 60e3 && ms < last) items.push({ kind: 'sun', ms, rise });
    return items.sort((a, b) => a.ms - b.ms);
  });

  const rainAt = $derived.by(() => {
    if (!d) return null;
    const i = d.hourly.findIndex((h, k) => k > 0 && h.precip_prob >= 50);
    return i > 0 ? wallMs(d.hourly[i].time) : null;
  });
  const summary = $derived.by(() => {
    if (!d) return '';
    const c = d.current;
    const wet = c.code >= 51 && c.code < 100;
    const gust = Math.round(c.gust);
    if (wet) return `${c.condition} now. Wind gusts up to ${gust} ${d.units.wind}.`;
    if (rainAt) return `${c.condition} now. Rain expected around ${hourLabel(rainAt)}${gust >= 15 ? `, with gusts up to ${gust} ${d.units.wind}` : ''}.`;
    const next = d.daily[1];
    return `${c.condition} for the rest of the day.${next ? ` Tomorrow: ${next.condition.toLowerCase()}, high ${t(next.max)}.` : ''}`;
  });

  // N-day range bars
  const lo = $derived(d ? Math.min(...d.daily.map((x) => x.min)) : 0);
  const hi = $derived(d ? Math.max(...d.daily.map((x) => x.max)) : 1);
  const pos = (v: number) => clamp((v - lo) / Math.max(1, hi - lo), 0, 1);
  /** temperature → token colour (thresholds in °F) */
  function tone(v: number): string {
    const f = imperial ? v : v * 1.8 + 32;
    if (f < 40) return 'var(--cool)';
    if (f < 52) return 'color-mix(in oklch, var(--cool) 55%, var(--good))';
    if (f < 62) return 'var(--good)';
    if (f < 72) return 'color-mix(in oklch, var(--good) 35%, var(--warn))';
    if (f < 84) return 'var(--warn)';
    return 'var(--bad)';
  }
  const dayName = (x: WeatherDay, i: number) => (i === 0 ? 'Today' : weekday(wallMs(x.date)!));
  const longDay = (x: WeatherDay, i: number) => (i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : weekday(wallMs(x.date)!, 'long'));

  // ---------------------------------------------------------------- details
  const uvNow = $derived(d?.current.uv ?? 0);
  /** "1 PM" for a sentence (the strip's "1PM" is too tight in prose) */
  const spokenHour = (ms: number) => hourLabel(ms).replace(/([AP]M)$/, '\u00a0$1');
  /** UV peak of the daylight we're in (or the next one after dark) + when it drops back under 3 */
  const uvPeak = $derived.by(() => {
    if (!d) return null;
    const hs = d.hourly.slice(0, 24).flatMap((h) => {
      const ms = wallMs(h.time);
      return ms == null ? [] : [{ ms, uv: h.uv ?? 0 }];
    });
    const todayKey = dayKey(nowMs);
    const key = d.current.is_day ? todayKey : (hs.find((h) => h.uv > 0) ? dayKey(hs.find((h) => h.uv > 0)!.ms) : null);
    if (!key) return null;
    const span = hs.filter((h) => dayKey(h.ms) === key);
    if (!span.length) return null;
    const pk = span.reduce((a, b) => (b.uv > a.uv ? b : a));
    const peakNow = d.current.is_day && pk.ms <= hs[0].ms;
    const safeAt = span.find((h) => h.ms > nowMs && h.uv < 3)?.ms ?? null;
    return { uv: Math.round(Math.max(pk.uv, d.current.is_day ? uvNow : 0)), ms: pk.ms, day: key === todayKey ? 'today' : 'tomorrow', ahead: !peakNow, safeAt };
  });
  const uvNote = $derived.by(() => {
    const p = uvPeak;
    if (!p || p.uv < 1) return 'Low for the rest of the day.';
    if (!d?.current.is_day) return `Peaks at ${p.uv} ${p.day} around ${spokenHour(p.ms)}.`;
    if (p.ahead) return `Peaks at ${p.uv} around ${spokenHour(p.ms)}${p.uv >= 3 ? ' — use sun protection' : ''}.`;
    if (uvNow >= 3) return p.safeAt ? `Use sun protection until about ${spokenHour(p.safeAt)}.` : 'Use sun protection until sunset.';
    return 'Low for the rest of the day.';
  });
  const visNote = $derived.by(() => {
    if (!d) return '';
    const m = d.current.visibility;
    const clear = imperial ? '6 mi' : '10 km';
    if (m >= 10000 && rainAt && rainAt - nowMs < 12 * 3600e3) return `Clear now — expect it to drop in the ${spokenHour(rainAt)} rain.`;
    if (m >= 15000) return `Perfectly clear — beyond the ${clear} of a typical clear day.`;
    if (m >= 10000) return 'Clear — about what a typical clear day offers.';
    if (m >= 4000) return `Light haze — below the ${clear} of a clear day.`;
    return 'Fog or heavy rain is limiting visibility — drive carefully.';
  });
  const visCat = $derived(!d ? '' : d.current.visibility >= 10000 ? 'Clear' : d.current.visibility >= 4000 ? 'Hazy' : d.current.visibility >= 1000 ? 'Misty' : 'Foggy');
  const visDist = $derived.by(() => {
    if (!d) return { v: '–', u: '' };
    const m = d.current.visibility;
    if (imperial) {
      const mi = m / 1609.34;
      return { v: mi >= 10 ? String(Math.round(mi)) : mi.toFixed(1), u: 'mi' };
    }
    const km = m / 1000;
    return { v: km >= 10 ? String(Math.round(km)) : km.toFixed(1), u: 'km' };
  });
  const pressure = $derived.by(() => {
    if (!d) return { v: '–', u: '', f: 0.5 };
    const hpa = d.current.pressure;
    const f = clamp((hpa - 980) / 60, 0, 1);
    return imperial ? { v: (hpa * 0.02953).toFixed(2), u: 'inHg', f } : { v: String(Math.round(hpa)), u: 'hPa', f };
  });
  /** change over the last 3 h from past_hourly pressure (agent gap: `pressure` on past_hourly) */
  const pTrend = $derived.by(() => {
    if (!d?.past_hourly?.length) return null;
    const target = nowMs - 3 * 3600e3;
    let best: { ms: number; p: number } | null = null;
    for (const x of d.past_hourly) {
      const ms = wallMs(x.time);
      if (ms == null || x.pressure == null) continue;
      if (!best || Math.abs(ms - target) < Math.abs(best.ms - target)) best = { ms, p: x.pressure };
    }
    if (!best || Math.abs(best.ms - target) > 1.5 * 3600e3 || nowMs - best.ms < 3600e3) return null;
    const dh = ((d.current.pressure - best.p) * 3 * 3600e3) / (nowMs - best.ms);
    const dir: 'rising' | 'falling' | 'steady' = Math.abs(dh) < 0.7 ? 'steady' : dh > 0 ? 'rising' : 'falling';
    const mag = imperial ? `${Math.abs(dh * 0.02953).toFixed(2)} inHg` : `${Math.abs(dh).toFixed(1)} hPa`;
    return { dir, dh, delta: `${dh >= 0 ? '+' : '−'}${mag}` };
  });
  const precip24 = $derived(d ? d.hourly.slice(0, 24).reduce((n, h) => n + (h.precip || 0), 0) : 0);
  const nextWetDay = $derived(d ? d.daily.findIndex((x, i) => i > 0 && x.precip_prob >= 50) : -1);
  const today = $derived(d?.today ?? d?.daily[0] ?? null);
  const sun = $derived.by(() => {
    const now = nowMs;
    const s0 = sunTimes[0];
    const s1 = sunTimes[1];
    if (!s0?.rise || !s0.set) return null;
    const frac = clamp((now - s0.rise) / (s0.set - s0.rise), 0, 1);
    const up = now >= s0.rise && now < s0.set;
    const next = now < s0.rise ? { rise: true, ms: s0.rise } : now < s0.set ? { rise: false, ms: s0.set } : { rise: true, ms: s1?.rise ?? s0.rise + 86400e3 };
    const other = next.rise ? s0.set : (s1?.rise ?? s0.rise);
    return { frac, up, next, other };
  });
  /** daylight today + whether days are lengthening (sunrise/sunset tile insight) */
  const daylight = $derived.by(() => {
    const [a, b] = sunTimes;
    if (!a?.rise || !a.set) return null;
    const len = a.set - a.rise;
    const h = Math.floor(len / 3600e3);
    const m = Math.round((len % 3600e3) / 60e3);
    const trend = b?.rise && b.set ? Math.sign(b.set - b.rise - len) : 0;
    return `${h} h ${m} min of daylight${trend > 0 ? ' — days are getting longer' : trend < 0 ? ' — days are getting shorter' : ''}.`;
  });
  /** how the air feels, from the dew point (°C) — shared by the Humidity and Dew point tiles so they agree */
  type Comfort = 'sticky' | 'humid' | 'comfortable' | 'dry';
  const comfortOf = (dc: number): Comfort => (dc >= 21 ? 'sticky' : dc >= 18 ? 'humid' : dc <= 10 ? 'dry' : 'comfortable');
  /** dew point (Magnus formula) in the topic's units + a comfort insight (thresholds in °C) */
  const dew = $derived.by(() => {
    if (!d) return null;
    const tc = imperial ? (d.current.temp - 32) / 1.8 : d.current.temp;
    const rh = clamp(d.current.humidity, 1, 100);
    const g = Math.log(rh / 100) + (17.62 * tc) / (243.12 + tc);
    const dc = (243.12 * g) / (17.62 - g);
    const v = imperial ? dc * 1.8 + 32 : dc;
    const comfort = comfortOf(dc);
    const note =
      comfort === 'sticky' ? 'Oppressive — sweat won’t evaporate, so it feels sticky.' : comfort === 'humid' ? 'Muggy — most people will notice the humidity.' : comfort === 'comfortable' ? (dc >= 16 ? 'Comfortable, with a touch of humidity.' : 'Comfortable.') : dc >= 0 ? 'Dry and crisp.' : 'Very dry — skin and lips may feel parched.';
    return { v, comfort, note };
  });
  const pressureNote = $derived.by(() => {
    const hpa = d?.current.pressure ?? 1013;
    if (pTrend?.dir === 'falling') return hpa < 1010 ? 'Low and falling — showers or storms are likely.' : 'Falling — the weather may turn unsettled.';
    if (pTrend?.dir === 'rising') return hpa < 1010 ? 'Rising — the unsettled weather should start to clear.' : 'Rising — settled, clearer weather is on the way.';
    if (hpa < 1000) return 'Low pressure — unsettled, stormy weather is likely.';
    if (hpa < 1010) return 'Below average — clouds and showers are possible.';
    if (hpa <= 1022) return 'Near average — no big change on the way.';
    return 'High pressure — settled, mostly clear weather.';
  });
  const aqiNote = (aqi: number) =>
    aqi <= 50 ? 'Ideal for being outside — open the windows.' : aqi <= 100 ? 'Acceptable; very sensitive people may want to limit long exertion.' : aqi <= 150 ? 'Unhealthy for sensitive groups — keep outdoor exercise short.' : 'Unhealthy — stay indoors and keep windows closed.';
  /** moon phase from a known new moon (2000-01-06 18:14 UTC) and the synodic month; drawn for the right hemisphere */
  const moon = $derived.by(() => {
    const SYN = 29.530588853;
    const age = ((((nowReal - Date.UTC(2000, 0, 6, 18, 14)) / 86400e3) % SYN) + SYN) % SYN;
    const p = age / SYN;
    const lit = (1 - Math.cos(2 * Math.PI * p)) / 2;
    const names = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];
    const name = names[Math.floor(((p * 8 + 0.5) % 8))];
    const toFull = (SYN / 2 - age + SYN) % SYN;
    const toNew = SYN - age;
    const days = (x: number) => (x < 1 ? 'tonight' : `in ${Math.round(x)} ${Math.round(x) === 1 ? 'day' : 'days'}`);
    const note = toFull <= toNew ? `Next full moon ${days(toFull)}.` : `Next new moon ${days(toNew)} — darkest skies for stargazing.`;
    // lit limb: right when waxing in the northern hemisphere, mirrored south of the equator
    const right = p < 0.5 !== (d?.location.latitude ?? 0) < 0;
    const r = 26;
    const rx = Math.abs(Math.cos(2 * Math.PI * p)) * r;
    const gib = lit > 0.5;
    const path = right ? `M30 ${30 - r}A${r} ${r} 0 0 1 30 ${30 + r}A${rx.toFixed(2)} ${r} 0 0 ${gib ? 1 : 0} 30 ${30 - r}Z` : `M30 ${30 - r}A${r} ${r} 0 0 0 30 ${30 + r}A${rx.toFixed(2)} ${r} 0 0 ${gib ? 0 : 1} 30 ${30 - r}Z`;
    return { name, lit, note, path, r };
  });

  // ---------------------------------------------------------------- AI
  // PC-aware questions only this app can answer, plus one personal one (Apple Weather covers the rest)
  const hottest = $derived.by(() => {
    if (!d) return null;
    let bi = -1;
    d.daily.slice(0, 7).forEach((x, i) => {
      if (bi < 0 || x.max > d.daily[bi].max) bi = i;
    });
    return bi < 0 ? null : { x: d.daily[bi], i: bi, name: bi === 0 ? 'today' : bi === 1 ? 'tomorrow' : weekday(wallMs(d.daily[bi].date)!, 'long') };
  });
  const PROMPTS = $derived.by(() => {
    const out: { label: string; question: string }[] = [];
    if (has('miner')) out.push({ label: 'Best hours to mine this week', question: 'What are the best hours this week to mine on my PC, given the outside temperature? Name the days and hours, and how hot the GPU would run.' });
    else out.push({ label: 'Coolest hours for heavy work', question: 'What are the coolest hours this week for heavy work on my PC (renders, games, updates)? Name the days and hours.' });
    const h = hottest;
    if (h && d) {
      const on = h.i <= 1 ? h.name : `on ${h.name}`;
      out.push({ label: `Will the PC run hot ${h.name}?`, question: `Will my PC run hot ${on} (${h.x.date})? It’s the hottest day this week at ${Math.round(h.x.max)}${d.units.temp}. Compare that with its GPU temperature and throttle limit, and say what I should change.` });
    }
    out.push({ label: 'What should I wear?', question: 'What should I wear today, given the forecast? Be specific about layers and timing.' });
    return out;
  });
  let aiQ = $state<{ label: string; question: string } | null>(null);
  let aiNonce = $state(0);
  const aiContext = $derived.by(() => ({
    topic: 'weather',
    title: 'Weather',
    data: d
      ? {
          location: d.location.name,
          units: d.units,
          now: { temp: d.current.temp, feels: d.current.feels_like, condition: d.current.condition, wind: d.current.wind, gust: d.current.gust, humidity: d.current.humidity, uv: d.current.uv, is_day: d.current.is_day },
          next_hours: d.hourly.slice(0, 14).map((h) => ({ t: h.time.slice(11, 16), temp: h.temp, pop: h.precip_prob, cond: h.condition })),
          days: d.daily.map((x) => ({ date: x.date, cond: x.condition, min: x.min, max: x.max, pop: x.precip_prob, rain: x.precip_sum })),
          aqi: d.aqi?.us_aqi,
          warnings: (d.alerts ?? []).map((a) => ({ event: a.event, severity: a.severity, headline: a.headline })),
          viewing: viewingPc ? 'the PC’s location' : 'a place the user picked on their phone',
          // the PC's own state, so answers about mining / heat use its real temperatures and limits
          pc: { miner: pc.miner, miner_state: miner.value?.state ?? null, gpu_c: miner.value?.gpu?.temp_c ?? null, gpu_throttle_c: pc.gpuReduceC, perf_mode: pc.perfMode },
        }
      : null,
  }));
  function pick(p: { label: string; question: string }) {
    aiQ = p;
    aiNonce = Date.now();
  }

  // ---------------------------------------------------------------- day sheet
  let sheetOpen = $state(false);
  let sheetDay = $state<WeatherDay | null>(null);
  let sheetIdx = $state(0);
  function openDay(x: WeatherDay, i: number) {
    sheetDay = x;
    sheetIdx = i;
    sheetOpen = true;
  }
  /** that day's hours: observed (past_hourly) + forecast (hourly + later_hourly), for the day graph */
  const sheetPoints: DayPoint[] = $derived.by(() => {
    if (!d || !sheetDay) return [];
    const key = sheetDay.date;
    const out = new Map<number, DayPoint>();
    for (const p of d.past_hourly ?? []) {
      const ms = wallMs(p.time);
      if (ms != null && dayKey(ms) === key) out.set(ms, { ms, temp: p.temp, pop: null, code: null, day: isDayAt(ms + 1800e3) });
    }
    for (const h of [...d.hourly, ...(d.later_hourly ?? [])]) {
      const ms = wallMs(h.time);
      if (ms != null && dayKey(ms) === key) out.set(ms, { ms, temp: h.temp, pop: h.precip_prob, code: h.code, day: isDayAt(ms + 1800e3) });
    }
    return [...out.values()].sort((a, b) => a.ms - b.ms);
  });

  // hourly strip: a selection tick each time a fling settles on a new hour
  let hoursEl = $state<HTMLDivElement>();
  $effect(() => {
    const el = hoursEl;
    if (!el) return;
    let last = el.scrollLeft;
    const native = 'onscrollsnapchange' in el;
    const fn = () => {
      if (native || Math.abs(el.scrollLeft - last) >= 20) haptic('select');
      last = el.scrollLeft;
    };
    const ev = native ? 'scrollsnapchange' : 'scrollend';
    el.addEventListener(ev, fn);
    return () => el.removeEventListener(ev, fn);
  });

  async function refresh() {
    if (place) {
      await loadPlace();
      if (altErr) toast.error(altErr);
      else haptic('success');
      return;
    }
    try {
      await api.post('/weather/refresh');
      haptic('success');
    } catch (e) {
      toast.error(e);
    }
  }

  // ---------------------------------------------------------------- warnings + next-hour rain
  const alerts = $derived((d?.alerts ?? []).filter((a) => a.ends_ms > nowReal));
  let alertsOpen = $state(false);
  const rainSoon = $derived(d?.minutely?.length ? d.minutely.some((m) => m.precip_rate > 0) : false);

  // ---------------------------------------------------------------- your PC & the weather
  const perf = topic<PerfState>('perf');
  const miner = topic<MinerStatus>('miner');
  let minerWindows = $state<MinerScheduleWindow[] | null>(null);
  let minerCfgLoaded = false;
  $effect(() => {
    if (minerCfgLoaded || !caps.known || !caps.has('miner')) return;
    minerCfgLoaded = true;
    api
      .get<MinerConfig>('/miner/config')
      .then((c) => (minerWindows = c.rules.enabled && c.rules.windows.length ? c.rules.windows : null))
      .catch(() => {});
  });
  const pc: PcState = $derived({
    perfMode: perf.value?.mode ?? null,
    perfModes: perf.value?.modes ?? [],
    miner: caps.has('miner') && !!miner.value && miner.value.state !== 'failed',
    gpuReduceC: miner.value?.thermal_gpu?.reduce_c ?? null,
    minerWindows,
    // the effect estimate projects the *mining* GPU temperature, so only while it's actually mining
    gpuC: miner.value?.state === 'mining' ? (miner.value.gpu?.temp_c ?? null) : null,
    netDailyUsd: miner.value?.earnings?.net_daily_usd ?? null,
  });
  const canSilent = $derived(pc.perfModes.includes('silent'));
  const canAutomate = $derived(has('automations'));
  // plans are about the PC, so they follow the PC's forecast whichever place is on screen
  const plans = $derived.by(() => {
    if (!pcD || !pcD.hourly.length) return [] as Plan[];
    const now = wallMs(pcD.current.time) ?? toWall(Date.now(), pcD.timezone);
    return [afternoonPlan(pcD, pc, now), heatwavePlan(pcD, pc)].filter((p): p is Plan => !!p);
  });
  const heatPlan = $derived(plans.find((p) => p.id === 'heatwave') ?? null);
  const showPcCard = $derived(viewingPc && !!pcD && (plans.length > 0 || (canAutomate && (canSilent || pc.miner))));
  // snapshot on open: applying a step changes the live PC state (and so the plan) under the open sheet
  let planOpen = $state(false);
  let planShown = $state<Plan | null>(null);
  let planPc = $state<PcState>({ perfMode: null, perfModes: [], miner: false, gpuReduceC: null, minerWindows: null });
  function openPlan(p: Plan) {
    haptic('light');
    planShown = p;
    planPc = $state.snapshot(pc);
    planOpen = true;
  }
  const planData = $derived(
    pcD
      ? {
          outside_now: `${Math.round(pcD.current.temp)}${pcD.units.temp}`,
          gpu_c: miner.value?.gpu?.temp_c ?? null,
          cpu_c: miner.value?.cpu?.temp_c ?? null,
          miner_state: miner.value?.state ?? null,
        }
      : {},
  );
  let autoOpen = $state(false);

  // ---------------------------------------------------------------- deep links
  let linkedSheet = false;
  $effect(() => {
    const s = params.sheet;
    if (linkedSheet || !s) return;
    if (s === 'locations' || s === 'location') locOpen = true;
    else if (s === 'automation') autoOpen = true;
    else if (s === 'alerts') {
      if (!d) return;
      alertsOpen = alerts.length > 0;
    } else if (s === 'plan' || s === 'heatwave') {
      if (!pcD || (has('perf') && !perf.value)) return;
      const p = s === 'heatwave' ? heatPlan : plans[0];
      if (p) openPlan(p);
    }
    linkedSheet = true;
  });
  let linkedDay = false;
  $effect(() => {
    if (linkedDay || params.day == null || !d) return;
    const i = Number(params.day);
    if (d.daily[i]) openDay(d.daily[i], i);
    linkedDay = true;
  });
</script>

<Page
  title="Weather"
  subtitle={d ? (stale ? `Offline · updated ${ago(d.updated_ms)}` : `${viewingPc ? 'Your PC' : place?.kind === 'device' ? deviceName() : 'Saved place'}${otherZone ? ` · ${shortTime(nowMs)} there` : ''} · updated ${ago(d.updated_ms)}`) : undefined}
  onrefresh={enabled ? refresh : undefined}
>
  {#snippet actions()}
    {#if enabled}<Button variant="plain" round icon="location" label="Choose location" onclick={() => (locOpen = true)} />{/if}
  {/snippet}

  {#if !enabled}
    <EmptyState icon="cloud-sun" title="Weather is off" body="Turn on the weather module in your PC’s AlwaysOn settings to see the forecast here." />
  {:else if place && altErr && !d}
    <EmptyState icon="cloud" title="Couldn’t load {place.name || 'this place'}" body={altErr} tone="warn">
      {#snippet action()}
        <div class="ea">
          <Button variant="tinted" icon="refresh" onclick={refresh}>Try again</Button>
          <Button
            variant="plain"
            onclick={() => {
              wxPrefs.source = 'pc';
              saveWxPrefs();
            }}>Show your PC’s weather</Button
          >
        </div>
      {/snippet}
    </EmptyState>
  {:else if !d}
    <div class="hero sk"><Skeleton w="100%" h={300} r="var(--r-card)" /></div>
    <div class="sk-row"><Skeleton w={150} h={36} r="18px" /><Skeleton w={110} h={36} r="18px" /></div>
    <Skeleton w="100%" h={170} r="var(--r-card)" />
    <div style="height:var(--gap)"></div>
    <Skeleton w="100%" h={420} r="var(--r-card)" />
  {:else if d.error && !d.hourly.length}
    <EmptyState icon="cloud" title="Forecast unavailable" body={d.error} tone="warn">
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={refresh}>Try again</Button>{/snippet}
    </EmptyState>
  {:else}
    <!-- hero -->
    <section class="hero on-sky" class:stale aria-label="Current conditions">
      <WeatherScene code={d.current.code} day={d.current.is_day} />
      <div class="hc">
        <Pressable class="loc" feedback="scale" onclick={() => (locOpen = true)} label="Location: {placeName}. Change location">
          <Glyph name="location" size={12} />{placeName}<span class="locchev"><Icon name="chevron-down" size={13} stroke={2.6} /></span>
        </Pressable>
        <p class="big num" aria-label="{Math.round(d.current.temp)} degrees">{Math.round(d.current.temp)}<span class="deg">°</span></p>
        <p class="cond">{d.current.condition}</p>
        {#if today}<p class="hl num">H:{t(today.max)}&ensp;L:{t(today.min)}</p>{/if}
      </div>
      <div class="hfoot">
        <span><Icon name="thermometer" size={14} stroke={2} />Feels like {t(d.current.feels_like)}</span>
        <span class="dot" aria-hidden="true"></span>
        <span><Glyph name="wind" size={14} stroke={2} />{Math.round(d.current.wind)} {d.units.wind} {compass(d.current.wind_dir)}{d.current.gust >= d.current.wind + 10 ? ` · gusts ${Math.round(d.current.gust)}` : ''}</span>
      </div>
    </section>

    <AiChips prompts={PROMPTS} active={aiQ?.label} onpick={pick} />
    {#if aiQ}
      <div class="ai"><AiAnswer context={aiContext} question={aiQ.question} title={aiQ.label} nonce={aiNonce} onclose={() => (aiQ = null)} /></div>
    {/if}

    <div class="cards">
    {#if alerts.length}
      <AlertCard {alerts} nowMs={nowReal} tz={d.timezone} {stale} bind:open={alertsOpen} onprepare={viewingPc && heatPlan ? () => openPlan(heatPlan) : undefined} />
    {/if}

    {#if rainSoon && d.minutely}
      <RainMinutes minutes={d.minutely} {imperial} {stale} />
    {/if}

    {#if showPcCard}
      <Card title="Your PC & the weather" icon="laptop" tint="accent" padding="none" {stale}>
        <div class="pcrows">
          {#each plans as p (p.id)}
            <Pressable class="pcrow" feedback="highlight" haptic={false} onclick={() => openPlan(p)} label="{p.title}. {p.question}">
              <span class="pci" data-tone={p.tone} aria-hidden="true"><Icon name={p.icon} size={18} stroke={2.1} /></span>
              <span class="pct">
                <span class="pcc" data-tone={p.tone}>{p.title}</span>
                <span class="pch">{p.question}</span>
              </span>
              <span class="pcgo">Review</span>
            </Pressable>
          {:else}
            <p class="pcok">Nothing to change — the forecast won’t push your PC’s temperatures today.</p>
          {/each}
          {#if canAutomate && (canSilent || pc.miner)}
            <Pressable class="pcrow auto" feedback="highlight" haptic="light" onclick={() => (autoOpen = true)} label="Create a weather automation">
              <span class="pci" data-tone="accent" aria-hidden="true"><Icon name="automation" size={18} stroke={2.1} /></span>
              <span class="pct">
                <span class="pch">Weather automation</span>
                <span class="pcq">Quiet the fans or pause mining when it’s hot or about to rain</span>
              </span>
              <span class="pcchev" aria-hidden="true"><Icon name="chevron-right" size={15} stroke={2.4} /></span>
            </Pressable>
          {/if}
        </div>
      </Card>
    {/if}

    <!-- hourly -->
    <Card padding="none" {stale} label="Hourly forecast">
      <p class="sum">{summary}</p>
      <div class="hours" role="list" bind:this={hoursEl}>
        {#each hours as h (h.kind + h.ms)}
          {#if h.kind === 'hour'}
            <div class="hr" role="listitem" aria-label="{h.now ? 'Now' : hourLabel(h.ms)}, {Math.round(h.temp)} degrees{h.pop >= 20 ? `, ${h.pop}% chance of rain` : ''}">
              <span class="hl-t" class:now={h.now}>{h.now ? 'Now' : hourLabel(h.ms)}</span>
              <span class="hg"><WeatherGlyph code={h.code} day={h.day} size={28} /></span>
              <span class="pop num">{h.pop >= 20 ? `${Math.round(h.pop / 10) * 10}%` : ''}</span>
              <span class="ht num">{t(h.temp)}</span>
            </div>
          {:else}
            <div class="hr sunev" role="listitem" aria-label="{h.rise ? 'Sunrise' : 'Sunset'} {shortTime(h.ms)}">
              <span class="hl-t">{shortTime(h.ms).replace(/\s?([AP]M)/i, '$1')}</span>
              <span class="hg sunglyph"><Glyph name={h.rise ? 'sunrise' : 'sunset'} size={26} stroke={1.9} /></span>
              <span class="pop"></span>
              <span class="ht sm">{h.rise ? 'Sunrise' : 'Sunset'}</span>
            </div>
          {/if}
        {/each}
      </div>
    </Card>

    <!-- N-day -->
    <Card title="{d.daily.length}-day forecast" icon="calendar" tint="neutral" padding="none" {stale}>
      <div class="days">
        {#each d.daily as x, i (x.date)}
          <Pressable class="day" feedback="highlight" haptic="select" onclick={() => openDay(x, i)} label="{longDay(x, i)}: {x.condition}, high {Math.round(x.max)}, low {Math.round(x.min)}">
            <span class="dn">{dayName(x, i)}</span>
            <span class="dg">
              <WeatherGlyph code={x.code} size={26} />
              {#if x.precip_prob >= 30}<span class="dpop num">{x.precip_prob}%</span>{/if}
            </span>
            <span class="dmin num">{t(x.min)}</span>
            <span class="bar" aria-hidden="true">
              <span class="fill" style="left:{pos(x.min) * 100}%;right:{(1 - pos(x.max)) * 100}%;background:linear-gradient(90deg, {tone(x.min)}, {tone(x.max)})"></span>
              {#if i === 0}<span class="nowdot" style="left:{pos(d.current.temp) * 100}%"></span>{/if}
            </span>
            <span class="dmax num">{t(x.max)}</span>
          </Pressable>
        {/each}
      </div>
    </Card>
    </div>

    <!-- details -->
    <div class="grid">
      <Card padding="normal" {stale} class="wxt">
        <p class="th"><Icon name="sun" size={14} stroke={2.1} />UV index</p>
        <p class="tv num">{Math.round(uvNow)}</p>
        <p class="tl">{uvLabel(uvNow)}</p>
        <div class="uvw">
          <span class="uvbar" aria-hidden="true">
            {#if uvPeak && uvPeak.ahead && uvPeak.uv > Math.round(uvNow)}<span class="uvpk" style="left:{clamp(uvPeak.uv / 11, 0, 1) * 100}%"></span>{/if}
            <span class="uvdot" style="left:{clamp(uvNow / 11, 0, 1) * 100}%"></span>
          </span>
          <p class="key" aria-hidden="true">
            <span><i class="kd"></i>Now</span>
            {#if uvPeak && uvPeak.ahead && uvPeak.uv > Math.round(uvNow)}<span><i class="kr"></i>Peak {uvPeak.uv} · {hourLabel(uvPeak.ms)}</span>{/if}
          </p>
        </div>
        <p class="tf">{uvNote}</p>
      </Card>

      {#if sun}
        <Card padding="normal" {stale} class="wxt">
          <p class="th"><Glyph name={sun.next.rise ? 'sunrise' : 'sunset'} size={14} stroke={2.1} />{sun.next.rise ? 'Sunrise' : 'Sunset'}</p>
          <p class="tv sm num">{shortTime(sun.next.ms)}</p>
          <p class="tl sub">{sun.next.rise ? 'Sunset' : 'Sunrise'}: {shortTime(sun.other)}</p>
          <svg viewBox="0 0 120 50" class="arc" aria-hidden="true">
            <path d="M6 44 Q60 -14 114 44" class="arc-bg" />
            <line x1="0" y1="44" x2="120" y2="44" class="horizon" />
            {#if sun.up}
              <circle cx={6 + sun.frac * 108} cy={44 - 4 * 29 * sun.frac * (1 - sun.frac)} r="5" class="sunpt" />
            {/if}
          </svg>
          {#if daylight}<p class="tf">{daylight}</p>{/if}
        </Card>
      {/if}

      <Card padding="normal" {stale} class="wxt">
        <p class="th"><Glyph name="droplet" size={14} stroke={2.1} />Precipitation</p>
        <p class="tv sm num">{precip24 < 0.005 ? '0' : precip24.toFixed(imperial ? 2 : 1)}<small>{d.units.precip === 'in' ? '″' : ' mm'}</small></p>
        <p class="tl sub">in the next 24 h</p>
        <p class="tf">{rainAt ? `Rain likely from ${hourLabel(rainAt)}.` : nextWetDay > 0 ? `Next rain expected ${nextWetDay === 1 ? 'tomorrow' : longDay(d.daily[nextWetDay], nextWetDay)}.` : 'No rain expected.'}</p>
      </Card>

      <Card padding="normal" {stale} class="wxt">
        <p class="th"><Glyph name="droplet" size={14} stroke={2.1} />Humidity</p>
        <p class="tv num">{Math.round(d.current.humidity)}%</p>
        <span class="hbar" aria-hidden="true"><span style="transform:scaleX({d.current.humidity / 100})"></span></span>
        <p class="tf">{dew ? `The air feels ${dew.comfort} right now.` : ''}</p>
      </Card>

      {#if dew}
        <Card padding="normal" {stale} class="wxt">
          <p class="th"><Icon name="thermometer" size={14} stroke={2.1} />Dew point</p>
          <p class="tv num">{t(dew.v)}</p>
          <p class="tf">{dew.note}</p>
        </Card>
      {/if}

      <Card padding="normal" {stale} class="wxt">
        <p class="th"><Icon name="eye" size={14} stroke={2.1} />Visibility</p>
        <p class="tv sm num">{visDist.v}<small> {visDist.u}</small></p>
        <p class="tl">{visCat}</p>
        <div class="uvw">
          <span class="visbar" aria-hidden="true"><span class="uvdot" style="left:{clamp(d.current.visibility / 20000, 0, 1) * 100}%"></span></span>
          <p class="key spread" aria-hidden="true"><span>Fog</span><span>Haze</span><span>Clear</span></p>
        </div>
        <p class="tf">{visNote}</p>
      </Card>

      <Card padding="normal" {stale} class="wxt">
        <p class="th"><Icon name="gauge" size={14} stroke={2.1} />Pressure</p>
        <div class="press">
          <svg viewBox="0 0 100 60" aria-hidden="true">
            <path d="M12 54 A40 40 0 0 1 88 54" class="pg-bg" />
            <path d="M12 54 A40 40 0 0 1 88 54" class="pg-fg" pathLength="100" stroke-dasharray="{pressure.f * 100} 100" />
            <line x1="50" y1="54" x2="50" y2="24" class="pg-n" transform="rotate({-90 + pressure.f * 180} 50 54)" />
            <circle cx="50" cy="54" r="3.5" class="pg-c" />
          </svg>
        </div>
        <p class="tv sm num center">{pressure.v}<small> {pressure.u}</small></p>
        {#if pTrend}
          <p class="ptr" data-dir={pTrend.dir} aria-label="{pTrend.dir}, {pTrend.delta} in the last 3 hours">
            <svg viewBox="0 0 16 16" aria-hidden="true" style="transform:rotate({pTrend.dir === 'rising' ? -45 : pTrend.dir === 'falling' ? 45 : 0}deg)"><path d="M2.5 8h10M8.5 3.5 13 8l-4.5 4.5" /></svg>
            {pTrend.dir === 'steady' ? 'Steady' : pTrend.dir === 'rising' ? 'Rising' : 'Falling'} · {pTrend.delta} in 3 h
          </p>
        {/if}
        <p class="tf">{pressureNote}</p>
      </Card>

      <Card padding="normal" {stale} class="wxt">
        <p class="th"><Icon name="moon" size={14} stroke={2.1} />Moon</p>
        <div class="moon">
          <svg viewBox="0 0 60 60" aria-hidden="true">
            <circle cx="30" cy="30" r={moon.r} class="m-dark" />
            <path d={moon.path} class="m-lit" />
          </svg>
          <div>
            <p class="tl">{moon.name}</p>
            <p class="tl sub num">{Math.round(moon.lit * 100)}% lit</p>
          </div>
        </div>
        <p class="tf">{moon.note}</p>
      </Card>

      {#if d.aqi?.us_aqi != null}
        <Card padding="normal" {stale} class="wxt wide">
          <p class="th"><Icon name="activity" size={14} stroke={2.1} />Air quality</p>
          <div class="aq">
            <p class="tv num" data-tone={aqiTone(d.aqi.us_aqi)}>{d.aqi.us_aqi}</p>
            <div>
              <p class="tl">{d.aqi.category}</p>
              <p class="tl sub">US AQI{d.aqi.pm2_5 != null ? ` · PM2.5 ${d.aqi.pm2_5.toFixed(1)} µg/m³` : ''}{d.aqi.ozone != null ? ` · Ozone ${Math.round(d.aqi.ozone)}` : ''}</p>
            </div>
          </div>
          <span class="aqbar" aria-hidden="true"><span class="uvdot" style="left:{clamp(d.aqi.us_aqi / 300, 0, 1) * 100}%"></span></span>
          <p class="tf">{aqiNote(d.aqi.us_aqi)}</p>
        </Card>
      {/if}
    </div>

    <p class="src t-footnote">
      {#if viewingPc}
        {d.location.source === 'config' ? 'Location from your PC’s settings' : 'Approximate location from your PC’s IP'} · Open-Meteo
      {:else}
        {place?.kind === 'device' ? `From ${deviceName().replace(/^This/, 'this')}’s location` : 'Saved place'} · Open-Meteo · <button class="srcbtn" onclick={() => { if (wxPrefs.source !== 'pc') haptic('tick'); wxPrefs.source = 'pc'; saveWxPrefs(); }}>Show your PC’s weather</button>
      {/if}
    </p>
  {/if}
</Page>

<LocationSheet bind:open={locOpen} pcName={pcD?.location.name ?? ''} pcFromConfig={pcD?.location.source === 'config'} />
<PlanSheet bind:open={planOpen} plan={planShown} pc={planPc} data={planData} />
{#if pcD}
  <AutomationSheet bind:open={autoOpen} imperial={pcD.units.system !== 'metric'} unit={pcD.units.temp} {canSilent} canMiner={pc.miner} />
{/if}

<Sheet bind:open={sheetOpen} title={sheetDay ? longDay(sheetDay, sheetIdx) : ''} subtitle={sheetDay ? monthDay(wallMs(sheetDay.date)!) : ''}>
  {#if sheetDay}
    <div class="sd">
      <WeatherGlyph code={sheetDay.code} size={56} />
      <div>
        <p class="sd-c">{sheetDay.condition}</p>
        <p class="sd-hl num">H:{t(sheetDay.max)}&ensp;L:{t(sheetDay.min)}</p>
      </div>
    </div>
    <DayGraph points={sheetPoints} start={wallMs(sheetDay.date)!} {nowMs} {tone} />
    <ListGroup>
      <ListRow title="Chance of rain" icon="umbrella" iconTint="cool" value="{sheetDay.precip_prob}%" />
      <ListRow title="Rain" icon="cloud-rain" iconTint="cool" value={sheetDay.precip_sum > 0 ? `${sheetDay.precip_sum.toFixed(imperial ? 2 : 1)} ${d?.units.precip ?? ''}` : 'None'} />
      <ListRow title="Max wind" value="{Math.round(sheetDay.wind_max)} {d?.units.wind ?? ''}">
        {#snippet leading()}<span class="gchip" data-tint="neutral"><Glyph name="wind" size={18} stroke={2} /></span>{/snippet}
      </ListRow>
      <ListRow title="UV index" icon="sun" iconTint="warn" value="{Math.round(sheetDay.uv_max)} · {uvLabel(sheetDay.uv_max)}" />
      <ListRow title="Sunrise" value={wallMs(sheetDay.sunrise) ? shortTime(wallMs(sheetDay.sunrise)!) : '–'}>
        {#snippet leading()}<span class="gchip" data-tint="warn"><Glyph name="sunrise" size={18} stroke={2} /></span>{/snippet}
      </ListRow>
      <ListRow title="Sunset" value={wallMs(sheetDay.sunset) ? shortTime(wallMs(sheetDay.sunset)!) : '–'}>
        {#snippet leading()}<span class="gchip" data-tint="sunset"><Glyph name="sunset" size={18} stroke={2} /></span>{/snippet}
      </ListRow>
    </ListGroup>
    {#if !caps.known || caps.has('ai')}
      <Button
        variant="tinted"
        icon="sparkle"
        full
        onclick={() => {
          const dd = sheetDay!;
          const name = longDay(dd, sheetIdx);
          sheetOpen = false;
          pick({ label: `Plan ${name}`, question: `Plan my ${name} (${dd.date}) around the weather: ${dd.condition}, ${dd.min}–${dd.max}${d?.units.temp}, ${dd.precip_prob}% chance of rain.` });
        }}>Plan {longDay(sheetDay, sheetIdx)} with AI</Button
      >
    {/if}
  {/if}
</Sheet>

<style>
  .hero {
    position: relative;
    height: 272px;
    margin-bottom: var(--sp-5);
    border-radius: var(--r-card);
    overflow: hidden;
    isolation: isolate;
    color: #fff;
    box-shadow: var(--shadow-card);
  }
  .hero.sk {
    box-shadow: none;
  }
  .hero.stale {
    filter: saturate(0.6);
  }
  .sk-row {
    display: flex;
    gap: 8px;
    margin-bottom: var(--sp-5);
  }
  .hc {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-top: 26px;
    text-shadow: 0 1px 12px rgba(0, 0, 0, 0.18);
  }
  .hc :global(.loc) {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 32px;
    padding: 0 10px;
    border-radius: 16px;
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    color: inherit;
  }
  .locchev {
    display: inline-grid;
    opacity: 0.75;
    margin-left: 1px;
  }
  .ea {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .big {
    margin: 2px 0 -4px 22px;
    font-size: 96px;
    line-height: 1;
    font-weight: 200;
    letter-spacing: -0.04em;
  }
  .deg {
    font-weight: 200;
  }
  .cond {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    opacity: 0.92;
  }
  .hl {
    margin-top: 2px;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .hfoot {
    position: absolute;
    z-index: 1;
    inset: auto 0 16px;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 10px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: rgba(255, 255, 255, 0.9);
  }
  .hfoot span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .hfoot .dot {
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.6;
  }

  .ai {
    margin-bottom: var(--gap);
  }

  .sum {
    padding: 14px var(--sp-5) 12px;
    font-size: var(--fs-subhead);
    color: var(--label);
    border-bottom: 0.5px solid var(--separator);
    text-wrap: pretty;
  }
  .hours {
    display: flex;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 12px 8px 14px;
    overscroll-behavior-x: contain;
    scroll-snap-type: x mandatory;
    scroll-padding-inline: 8px;
  }
  .hours::-webkit-scrollbar {
    display: none;
  }
  .hr {
    flex: 0 0 58px;
    scroll-snap-align: start;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .hl-t {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    white-space: nowrap;
  }
  .hl-t.now {
    color: var(--label);
  }
  .hg {
    height: 30px;
    display: grid;
    place-items: center;
  }
  .sunglyph {
    color: var(--warn);
  }
  .pop {
    height: 14px;
    margin-top: -4px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-bold);
    color: var(--cool);
  }
  .ht {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .ht.sm {
    font-size: var(--fs-caption1);
    color: var(--label-2);
    padding-top: 3px;
  }

  .days {
    padding: 0 0 4px;
  }
  .days :global(.day) {
    display: grid !important;
    grid-template-columns: 52px 40px 38px 1fr 38px;
    align-items: center;
    gap: 8px;
    min-height: 52px;
    padding: 0 var(--sp-5);
    position: relative;
  }
  .days :global(.day + .day)::before {
    content: '';
    position: absolute;
    top: 0;
    left: var(--sp-5);
    right: var(--sp-5);
    border-top: 0.5px solid var(--separator);
  }
  .dn {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
  }
  .dg {
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .dpop {
    font-size: var(--fs-caption2);
    font-weight: var(--w-bold);
    color: var(--cool);
    margin-top: -2px;
  }
  .dmin {
    text-align: right;
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .dmax {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
  }
  .bar {
    position: relative;
    height: 5px;
    border-radius: 3px;
    background: var(--fill);
  }
  .fill {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 3px;
  }
  .nowdot {
    position: absolute;
    top: 50%;
    width: 9px;
    height: 9px;
    margin: -4.5px 0 0 -4.5px;
    border-radius: 50%;
    background: var(--label);
    box-shadow: 0 0 0 2px var(--surface);
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: var(--gap);
    margin-top: var(--gap);
  }
  .grid :global(.wxt) {
    min-height: 168px;
    display: flex;
    flex-direction: column;
    margin: 0 !important;
  }
  .grid :global(.wxt.wide) {
    grid-column: 1 / -1;
    min-height: 0;
  }
  .th {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.02em;
    margin-bottom: 6px;
  }
  .tv {
    font-size: 34px;
    line-height: 1.1;
    font-weight: var(--w-semibold);
    letter-spacing: -0.02em;
  }
  .tv.sm {
    font-size: 26px;
  }
  .tv small {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .tv.center {
    text-align: center;
    margin-top: 6px;
  }
  .cards {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
  }
  .tv[data-tone='good'] {
    color: var(--good);
  }
  .tv[data-tone='warn'] {
    color: var(--warn);
  }
  .tv[data-tone='bad'] {
    color: var(--bad);
  }
  .tl {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .tl.sub {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    font-weight: var(--w-regular);
  }
  .tf {
    margin-top: auto;
    padding-top: 8px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .uvbar,
  .aqbar {
    position: relative;
    display: block;
    height: 5px;
    margin-top: 10px;
    border-radius: 3px;
    background: linear-gradient(90deg, var(--good), var(--warn) 45%, var(--bad) 80%, color-mix(in oklch, var(--bad) 60%, var(--cool)));
  }
  .uvdot {
    position: absolute;
    top: 50%;
    width: 9px;
    height: 9px;
    margin: -4.5px 0 0 -4.5px;
    border-radius: 50%;
    background: var(--label);
    box-shadow: 0 0 0 2px var(--surface);
  }
  .hbar {
    display: block;
    height: 5px;
    margin-top: 10px;
    border-radius: 3px;
    background: var(--fill);
    overflow: hidden;
  }
  .uvw {
    margin: auto 0;
    padding-top: 10px;
  }
  .uvw .uvbar,
  .visbar {
    margin-top: 0;
  }
  .visbar {
    position: relative;
    display: block;
    height: 5px;
    border-radius: 3px;
    background: linear-gradient(90deg, color-mix(in oklch, var(--label) 22%, transparent), color-mix(in oklch, var(--cool) 55%, transparent) 50%, var(--cool));
  }
  .uvpk {
    position: absolute;
    top: 50%;
    width: 9px;
    height: 9px;
    margin: -4.5px 0 0 -4.5px;
    border-radius: 50%;
    background: var(--surface);
    box-shadow: inset 0 0 0 2px var(--label-2);
  }
  .key {
    display: flex;
    gap: 10px;
    margin-top: 8px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    white-space: nowrap;
  }
  .key.spread {
    justify-content: space-between;
    color: var(--label-3);
  }
  .key span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .kd,
  .kr {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--label);
  }
  .kr {
    background: none;
    box-shadow: inset 0 0 0 1.5px var(--label-2);
  }
  .ptr {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 4px;
    margin-top: 2px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .ptr svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .ptr[data-dir='falling'] {
    color: var(--warn);
  }
  .ptr[data-dir='rising'] {
    color: var(--good);
  }
  .hbar span {
    display: block;
    height: 100%;
    background: var(--cool);
    transform-origin: left;
  }

  .moon {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 6px;
  }
  .moon svg {
    flex: none;
    width: 56px;
    height: 56px;
  }
  .m-dark {
    fill: color-mix(in oklch, var(--label) 9%, transparent);
    stroke: color-mix(in oklch, var(--label) 14%, transparent);
    stroke-width: 1;
  }
  .m-lit {
    fill: oklch(0.93 0.025 90);
  }
  :global([data-theme='light']) .m-lit {
    fill: oklch(0.86 0.06 85);
  }
  .gchip {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #fff;
    flex-shrink: 0;
  }
  .gchip[data-tint='neutral'] {
    background: oklch(0.56 0.012 var(--hue));
  }
  .gchip[data-tint='warn'] {
    background: oklch(0.74 0.15 70);
  }
  .gchip[data-tint='sunset'] {
    background: oklch(0.66 0.16 45);
  }
  .arc {
    width: 100%;
    margin-top: 8px;
    overflow: visible;
  }
  .arc-bg {
    fill: none;
    stroke: var(--label-4);
    stroke-width: 2;
    stroke-dasharray: 3 4;
  }
  .horizon {
    stroke: var(--separator);
    stroke-width: 1;
  }
  .sunpt {
    fill: var(--warn);
    stroke: var(--surface);
    stroke-width: 2;
  }
  .press svg {
    display: block;
    width: 104px;
    margin: 8px auto 0;
  }
  .pg-bg,
  .pg-fg {
    fill: none;
    stroke-width: 7;
    stroke-linecap: round;
  }
  .pg-bg {
    stroke: var(--fill);
  }
  .pg-fg {
    stroke: var(--accent);
  }
  .pg-n {
    stroke: var(--label);
    stroke-width: 2.4;
    stroke-linecap: round;
  }
  .pg-c {
    fill: var(--label);
  }
  .aq {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .src {
    margin: var(--sp-6) 0 var(--sp-4);
    text-align: center;
    color: var(--label-3);
  }
  .srcbtn {
    color: var(--accent);
    font: inherit;
    font-weight: var(--w-semibold);
    background: none;
    border: 0;
    padding: 6px 0;
    cursor: pointer;
  }

  .pcrows :global(.pcrow) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 64px;
    padding: 10px var(--sp-5);
    text-align: left;
    position: relative;
  }
  .pcrows :global(.pcrow + .pcrow)::before,
  .pcrows .pcok + :global(.pcrow)::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--sp-5) + 44px);
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  .pci {
    flex: none;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    display: grid;
    place-items: center;
    color: var(--tone);
    background: color-mix(in oklch, var(--tone) 15%, transparent);
  }
  .pci[data-tone='warn'] {
    --tone: var(--warn);
  }
  .pci[data-tone='bad'] {
    --tone: var(--bad);
  }
  .pci[data-tone='accent'] {
    --tone: var(--accent);
  }
  .pct {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .pch {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
    line-height: 1.3;
    text-wrap: pretty;
  }
  .pcc {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--warn);
  }
  .pcc[data-tone='bad'] {
    color: var(--bad);
  }
  .pcq {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .pcgo {
    flex: none;
    padding: 6px 12px;
    border-radius: 999px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--accent);
    background: color-mix(in oklch, var(--accent) 13%, transparent);
  }
  .pcchev {
    flex: none;
    display: grid;
    color: var(--label-3);
  }
  .pcok {
    padding: 12px var(--sp-5);
    font-size: var(--fs-subhead);
    color: var(--label-2);
    text-wrap: pretty;
  }

  .sd {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 4px 4px 18px;
  }
  .sd-c {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
  }
  .sd-hl {
    font-size: var(--fs-body);
    color: var(--label-2);
  }
</style>
