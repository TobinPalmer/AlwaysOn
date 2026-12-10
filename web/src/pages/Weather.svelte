<script lang="ts">
  import type { PageProps } from '$lib/router/routes';
  import type { WeatherDay, WeatherTopic } from '$lib/types/extras';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { ago, clamp, timeOfDay } from '$lib/core/format';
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
  import { aqiTone, compass, hourLabel, localMs, uvLabel } from './everyday/wx';

  let { params: _params }: PageProps = $props();

  const w = topic<WeatherTopic>('weather');
  const d = $derived(w.value);
  const enabled = $derived(!caps.known || caps.has('weather'));
  const imperial = $derived(d?.units.system !== 'metric');
  const t = (v: number | null | undefined) => (v == null ? '–' : `${Math.round(v)}°`);

  // ---------------------------------------------------------------- derived forecast pieces
  const sunTimes = $derived((d?.daily ?? []).map((x) => ({ date: x.date, rise: localMs(x.sunrise), set: localMs(x.sunset) })));
  function isDayAt(ms: number): boolean {
    const key = new Date(ms - new Date(ms).getTimezoneOffset() * 60e3).toISOString().slice(0, 10);
    const s = sunTimes.find((x) => x.date === key);
    if (!s?.rise || !s.set) {
      const h = new Date(ms).getHours();
      return h >= 7 && h < 17;
    }
    return ms >= s.rise && ms < s.set;
  }

  type HourItem = { kind: 'hour'; ms: number; temp: number; code: number; pop: number; day: boolean; now: boolean } | { kind: 'sun'; ms: number; rise: boolean };
  const hours: HourItem[] = $derived.by(() => {
    if (!d) return [];
    const hs = d.hourly.slice(0, 24);
    const items: HourItem[] = hs.map((h, i) => {
      const ms = localMs(h.time) ?? Date.now() + i * 3600e3;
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
    return i > 0 ? localMs(d.hourly[i].time) : null;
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
  const dayName = (x: WeatherDay, i: number) => (i === 0 ? 'Today' : new Date(localMs(x.date)!).toLocaleDateString([], { weekday: 'short' }));
  const longDay = (x: WeatherDay, i: number) => (i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Date(localMs(x.date)!).toLocaleDateString([], { weekday: 'long' }));

  // ---------------------------------------------------------------- details
  const uvNow = $derived(d?.current.uv ?? 0);
  const uvRest = $derived(d ? Math.max(0, ...d.hourly.slice(0, 12).map((h) => h.uv)) : 0);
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
  const precip24 = $derived(d ? d.hourly.slice(0, 24).reduce((n, h) => n + (h.precip || 0), 0) : 0);
  const nextWetDay = $derived(d ? d.daily.findIndex((x, i) => i > 0 && x.precip_prob >= 50) : -1);
  const today = $derived(d?.today ?? d?.daily[0] ?? null);
  const sun = $derived.by(() => {
    const now = Date.now();
    const s0 = sunTimes[0];
    const s1 = sunTimes[1];
    if (!s0?.rise || !s0.set) return null;
    const frac = clamp((now - s0.rise) / (s0.set - s0.rise), 0, 1);
    const up = now >= s0.rise && now < s0.set;
    const next = now < s0.rise ? { rise: true, ms: s0.rise } : now < s0.set ? { rise: false, ms: s0.set } : { rise: true, ms: s1?.rise ?? s0.rise + 86400e3 };
    const other = next.rise ? s0.set : (s1?.rise ?? s0.rise);
    return { frac, up, next, other };
  });
  const feelsNote = $derived.by(() => {
    if (!d) return '';
    const diff = d.current.feels_like - d.current.temp;
    if (diff <= -2) return 'Wind is making it feel cooler.';
    if (diff >= 2) return 'Humidity is making it feel warmer.';
    return 'Similar to the actual temperature.';
  });

  // ---------------------------------------------------------------- AI
  const PROMPTS = [
    { label: 'What should I wear?', question: 'What should I wear today, given the forecast? Be specific about layers and timing.' },
    { label: 'Plan my day', question: 'Plan my day around the weather: best time to be outside, when it rains, and anything to watch this week.' },
    { label: 'Rain this week?', question: 'Will it rain this week? Which days and how much?' },
  ];
  let aiQ = $state<{ label: string; question: string } | null>(null);
  let aiNonce = $state(0);
  const aiContext = $derived({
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
        }
      : null,
  });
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

  async function refresh() {
    try {
      await api.post('/weather/refresh');
      haptic('success');
    } catch (e) {
      toast.error(e);
    }
  }
</script>

<Page title="Weather" subtitle={d ? (w.stale ? `Offline · updated ${ago(d.updated_ms)}` : `Updated ${ago(d.updated_ms)}`) : undefined} onrefresh={enabled ? refresh : undefined}>
  {#if !enabled}
    <EmptyState icon="cloud-sun" title="Weather is off" body="Turn on the weather module in your PC’s AlwaysOn settings to see the forecast here." />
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
    <section class="hero on-sky" class:stale={w.stale} aria-label="Current conditions">
      <WeatherScene code={d.current.code} day={d.current.is_day} />
      <div class="hc">
        <p class="loc"><Glyph name="location" size={12} />{d.location.name || 'Current location'}</p>
        <p class="big num" aria-label="{Math.round(d.current.temp)} degrees">{Math.round(d.current.temp)}<span class="deg">°</span></p>
        <p class="cond">{d.current.condition}</p>
        {#if today}<p class="hl num">H:{t(today.max)}&ensp;L:{t(today.min)}</p>{/if}
      </div>
      <div class="hfoot">
        <span><Icon name="thermometer" size={14} stroke={2} />Feels like {t(d.current.feels_like)}</span>
        <span class="dot" aria-hidden="true"></span>
        <span><Glyph name="wind" size={14} stroke={2} />{Math.round(d.current.wind)} {d.units.wind} {compass(d.current.wind_dir)}</span>
      </div>
    </section>

    <AiChips prompts={PROMPTS} active={aiQ?.label} onpick={pick} />
    {#if aiQ}
      <div class="ai"><AiAnswer context={aiContext} question={aiQ.question} title={aiQ.label} nonce={aiNonce} onclose={() => (aiQ = null)} /></div>
    {/if}

    <!-- hourly -->
    <div class="cards">
    <Card padding="none" stale={w.stale} label="Hourly forecast">
      <p class="sum">{summary}</p>
      <div class="hours" role="list">
        {#each hours as h (h.kind + h.ms)}
          {#if h.kind === 'hour'}
            <div class="hr" role="listitem" aria-label="{h.now ? 'Now' : hourLabel(h.ms)}, {Math.round(h.temp)} degrees{h.pop >= 20 ? `, ${h.pop}% chance of rain` : ''}">
              <span class="hl-t" class:now={h.now}>{h.now ? 'Now' : hourLabel(h.ms)}</span>
              <span class="hg"><WeatherGlyph code={h.code} day={h.day} size={28} /></span>
              <span class="pop num">{h.pop >= 20 ? `${Math.round(h.pop / 10) * 10}%` : ''}</span>
              <span class="ht num">{t(h.temp)}</span>
            </div>
          {:else}
            <div class="hr sunev" role="listitem" aria-label="{h.rise ? 'Sunrise' : 'Sunset'} {timeOfDay(h.ms)}">
              <span class="hl-t">{timeOfDay(h.ms).replace(/\s?([AP]M)/i, '$1')}</span>
              <span class="hg sunglyph"><Glyph name={h.rise ? 'sunrise' : 'sunset'} size={26} stroke={1.9} /></span>
              <span class="pop"></span>
              <span class="ht sm">{h.rise ? 'Sunrise' : 'Sunset'}</span>
            </div>
          {/if}
        {/each}
      </div>
    </Card>

    <!-- N-day -->
    <Card title="{d.daily.length}-day forecast" icon="calendar" tint="neutral" padding="none" stale={w.stale}>
      <div class="days">
        {#each d.daily as x, i (x.date)}
          <Pressable class="day" feedback="highlight" onclick={() => openDay(x, i)} label="{longDay(x, i)}: {x.condition}, high {Math.round(x.max)}, low {Math.round(x.min)}">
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
      <Card padding="normal" stale={w.stale} class="wxt">
        <p class="th"><Icon name="sun" size={14} stroke={2.1} />UV index</p>
        <p class="tv num">{Math.round(uvNow)}</p>
        <p class="tl">{uvLabel(uvNow)}</p>
        <span class="uvbar" aria-hidden="true"><span class="uvdot" style="left:{clamp(uvNow / 11, 0, 1) * 100}%"></span></span>
        <p class="tf">{uvRest < 3 ? 'Low for the rest of the day.' : `Peaks at ${Math.round(uvRest)} — use sun protection.`}</p>
      </Card>

      <Card padding="normal" stale={w.stale} class="wxt">
        <p class="th"><Glyph name="wind" size={14} stroke={2.1} />Wind</p>
        <div class="wind">
          <svg viewBox="0 0 100 100" class="dial" aria-hidden="true">
            {#each Array(60) as _, k (k)}
              <line x1="50" y1="4" x2="50" y2={k % 15 === 0 ? 11 : 8} class:major={k % 15 === 0} transform="rotate({k * 6} 50 50)" />
            {/each}
            {#each [['N', 50, 21], ['E', 82, 53], ['S', 50, 85], ['W', 18, 53]] as const as [l, x, y] (l)}
              <text {x} {y} text-anchor="middle">{l}</text>
            {/each}
            <g transform="rotate({d.current.wind_dir + 180} 50 50)">
              <line x1="50" y1="16" x2="50" y2="27" class="needle" />
              <line x1="50" y1="73" x2="50" y2="85" class="needle" />
              <path d="M50 8 44.5 19h11z" class="tip" />
              <circle cx="50" cy="88" r="3.2" class="tail" />
            </g>
          </svg>
          <div class="wc"><span class="num">{Math.round(d.current.wind)}</span><small>{d.units.wind}</small></div>
        </div>
        <p class="tf">Gusts {Math.round(d.current.gust)} {d.units.wind} · from {compass(d.current.wind_dir)}</p>
      </Card>

      {#if sun}
        <Card padding="normal" stale={w.stale} class="wxt">
          <p class="th"><Glyph name={sun.next.rise ? 'sunrise' : 'sunset'} size={14} stroke={2.1} />{sun.next.rise ? 'Sunrise' : 'Sunset'}</p>
          <p class="tv sm num">{timeOfDay(sun.next.ms)}</p>
          <svg viewBox="0 0 120 50" class="arc" aria-hidden="true">
            <path d="M6 44 Q60 -14 114 44" class="arc-bg" />
            <line x1="0" y1="44" x2="120" y2="44" class="horizon" />
            {#if sun.up}
              <circle cx={6 + sun.frac * 108} cy={44 - 4 * 29 * sun.frac * (1 - sun.frac)} r="5" class="sunpt" />
            {/if}
          </svg>
          <p class="tf">{sun.next.rise ? 'Sunset' : 'Sunrise'}: {timeOfDay(sun.other)}</p>
        </Card>
      {/if}

      <Card padding="normal" stale={w.stale} class="wxt">
        <p class="th"><Icon name="thermometer" size={14} stroke={2.1} />Feels like</p>
        <p class="tv num">{t(d.current.feels_like)}</p>
        <p class="tf">{feelsNote}</p>
      </Card>

      <Card padding="normal" stale={w.stale} class="wxt">
        <p class="th"><Glyph name="droplet" size={14} stroke={2.1} />Precipitation</p>
        <p class="tv sm num">{precip24 < 0.005 ? '0' : precip24.toFixed(imperial ? 2 : 1)}<small>{d.units.precip === 'in' ? '″' : ' mm'}</small></p>
        <p class="tl sub">in the next 24 h</p>
        <p class="tf">{rainAt ? `Rain likely from ${hourLabel(rainAt)}.` : nextWetDay > 0 ? `Next rain expected ${longDay(d.daily[nextWetDay], nextWetDay).toLowerCase()}.` : 'No rain expected.'}</p>
      </Card>

      <Card padding="normal" stale={w.stale} class="wxt">
        <p class="th"><Glyph name="droplet" size={14} stroke={2.1} />Humidity</p>
        <p class="tv num">{Math.round(d.current.humidity)}%</p>
        <span class="hbar" aria-hidden="true"><span style="transform:scaleX({d.current.humidity / 100})"></span></span>
        <p class="tf">The air feels {d.current.humidity >= 75 ? 'damp' : d.current.humidity <= 35 ? 'dry' : 'comfortable'} right now.</p>
      </Card>

      <Card padding="normal" stale={w.stale} class="wxt">
        <p class="th"><Icon name="eye" size={14} stroke={2.1} />Visibility</p>
        <p class="tv sm num">{visDist.v}<small> {visDist.u}</small></p>
        <p class="tf">{d.current.visibility >= 10000 ? 'Perfectly clear view.' : d.current.visibility >= 4000 ? 'Light haze is reducing visibility.' : 'Fog is limiting visibility — drive carefully.'}</p>
      </Card>

      <Card padding="normal" stale={w.stale} class="wxt">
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
      </Card>

      {#if d.aqi?.us_aqi != null}
        <Card padding="normal" stale={w.stale} class="wxt wide">
          <p class="th"><Icon name="activity" size={14} stroke={2.1} />Air quality</p>
          <div class="aq">
            <p class="tv num" data-tone={aqiTone(d.aqi.us_aqi)}>{d.aqi.us_aqi}</p>
            <div>
              <p class="tl">{d.aqi.category}</p>
              <p class="tf">US AQI{d.aqi.pm2_5 != null ? ` · PM2.5 ${d.aqi.pm2_5.toFixed(1)} µg/m³` : ''}{d.aqi.ozone != null ? ` · Ozone ${Math.round(d.aqi.ozone)}` : ''}</p>
            </div>
          </div>
          <span class="aqbar" aria-hidden="true"><span class="uvdot" style="left:{clamp(d.aqi.us_aqi / 300, 0, 1) * 100}%"></span></span>
        </Card>
      {/if}
    </div>

    <p class="src t-footnote">
      {d.location.source === 'config' ? 'Location from settings' : 'Approximate location from your PC’s IP'} · Open-Meteo
    </p>
  {/if}
</Page>

<Sheet bind:open={sheetOpen} title={sheetDay ? longDay(sheetDay, sheetIdx) : ''} subtitle={sheetDay ? new Date(localMs(sheetDay.date)!).toLocaleDateString([], { month: 'long', day: 'numeric' }) : ''}>
  {#if sheetDay}
    <div class="sd">
      <WeatherGlyph code={sheetDay.code} size={56} />
      <div>
        <p class="sd-c">{sheetDay.condition}</p>
        <p class="sd-hl num">H:{t(sheetDay.max)}&ensp;L:{t(sheetDay.min)}</p>
      </div>
    </div>
    <ListGroup>
      <ListRow title="Chance of rain" icon="umbrella" iconTint="cool" value="{sheetDay.precip_prob}%" />
      <ListRow title="Rain" icon="cloud-rain" iconTint="cool" value={sheetDay.precip_sum > 0 ? `${sheetDay.precip_sum.toFixed(imperial ? 2 : 1)} ${d?.units.precip ?? ''}` : 'None'} />
      <ListRow title="Max wind" icon="fan" iconTint="neutral" value="{Math.round(sheetDay.wind_max)} {d?.units.wind ?? ''}" />
      <ListRow title="UV index" icon="sun" iconTint="warn" value="{Math.round(sheetDay.uv_max)} · {uvLabel(sheetDay.uv_max)}" />
      <ListRow title="Sunrise" icon="sun" iconTint="warn" value={localMs(sheetDay.sunrise) ? timeOfDay(localMs(sheetDay.sunrise)!) : '–'} />
      <ListRow title="Sunset" icon="moon" iconTint="accent" value={localMs(sheetDay.sunset) ? timeOfDay(localMs(sheetDay.sunset)!) : '–'} />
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
  .loc {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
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
  }
  .hours::-webkit-scrollbar {
    display: none;
  }
  .hr {
    flex: 0 0 58px;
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
  .hbar span {
    display: block;
    height: 100%;
    background: var(--cool);
    transform-origin: left;
  }

  .wind {
    position: relative;
    width: 112px;
    height: 112px;
    margin: 0 auto;
  }
  .dial {
    width: 100%;
    height: 100%;
  }
  .dial line {
    stroke: var(--label-4);
    stroke-width: 0.8;
  }
  .dial line.major {
    stroke: var(--label-2);
    stroke-width: 1.4;
  }
  .dial text {
    font-size: 8.5px;
    font-weight: 700;
    fill: var(--label-2);
  }
  .dial .needle {
    stroke: var(--label);
    stroke-width: 2.2;
    stroke-linecap: round;
  }
  .dial .tip {
    fill: var(--label);
  }
  .dial .tail {
    fill: var(--surface);
    stroke: var(--label);
    stroke-width: 1.6;
  }
  .wc {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    line-height: 1;
  }
  .wc .num {
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
  }
  .wc small {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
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
  .aq .tf {
    padding-top: 2px;
  }
  .src {
    margin: var(--sp-6) 0 var(--sp-4);
    text-align: center;
    color: var(--label-3);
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
