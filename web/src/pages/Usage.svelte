<!--
  AI Usage: how much the assistant costs you, and the controls that change it.
  Quota left in each agy pool with a run-out forecast ("At today's pace…"), Codex windows, persisted
  history (24 h per hour / 7 days per day, stacked by feature, scrubbable), what uses the quota per
  day as a share of the daily pool (with the background switches on those rows), reply speed (latency
  strip + recent requests with a detail sheet), per-model usage, Instant replies (warm sessions),
  a low-quota alert (a real automation) and Reset statistics.
  Data: topic `usage.ai` (GET /usage/ai, POST /usage/ai/refresh), GET /ai/status (polled 15 s),
  GET/PUT /ai/settings, GET /ai/usage/history?days=14 and ?hours=48 (backend gap, falls back to the
  recent calls), POST /ai/usage/reset (backend gap), topic `automations` + actions `automations.create`
  / `automation.set_enabled`, POST /ai/warm.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { topic, hub } from '$lib/core/live.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { runAction } from '$lib/core/actions';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { ago, duration } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { AgyPool, Automation, AutomationsTopic, UsageAiTopic } from '$lib/types/extras';
  import type { AiModel, AiRecentCall, AiSettings, AiStatus } from '$lib/types/ai';
  import { loadModels, shortName, effortLabel, tok, secs } from './assistant/models';
  import {
    POOLS,
    SERIES,
    SERIES_COLOR,
    approx,
    feature,
    featurePerDay,
    fmtPoolPct,
    forecast,
    hoursFromCalls,
    isBackground,
    leftTint,
    leftTone,
    poolLabel,
    poolOfModel,
    poolPct,
    resetAt,
    resetText,
    seriesLabel,
    seriesOfBucket,
    sumTally,
    until,
    usedTone,
    type Forecast,
    type HistBucket,
    type PoolKey,
    type Series,
  } from './assistant/usage';
  import HistoryChart, { describe, type Bar } from './assistant/usage/HistoryChart.svelte';
  import CallSheet from './assistant/usage/CallSheet.svelte';

  let { params }: PageProps = $props();

  // fields the agent may not send yet (backend gaps; see the mock)
  type Settings = AiSettings & { pause_background_below_pct?: number };
  type Call = AiRecentCall & { summary?: string };
  type Pool = AgyPool & { reset_ms?: number | null };

  const has = (c: string) => !caps.known || caps.has(c);
  const allowed = $derived(has('usage') || has('ai'));
  const hasAi = $derived(has('ai'));
  const hasAutomations = $derived(has('automations'));

  // ------------------------------------------------------------------ data
  const usageT = topic<UsageAiTopic>('usage.ai');
  let fetched = $state<UsageAiTopic | null>(null);
  const usage = $derived<UsageAiTopic | null>(usageT.value ?? fetched);
  let usageErr = $state<string | null>(null);

  let st = $state<AiStatus | null>(null);
  let stErr = $state<string | null>(null);
  let cfg = $state<Settings | null>(null);
  let models = $state<AiModel[]>([]);
  let now = $state(Date.now());

  let days = $state<HistBucket[] | null>(null);
  let daysErr = $state<string | null>(null);
  /** per-hour history (backend gap); null = not loaded, false = the agent doesn't have it */
  let hours = $state<HistBucket[] | null | false>(null);

  const autoT = topic<AutomationsTopic>('automations');
  let autoFetched = $state<Automation[] | null>(null);
  const automations = $derived<Automation[] | null>(autoT.value?.automations ?? autoFetched);

  async function loadUsage() {
    try {
      fetched = await api.get<UsageAiTopic>('/usage/ai');
      usageErr = null;
    } catch (e) {
      if (!usageT.value) usageErr = (e as Error).message || 'Couldn’t load usage';
    }
  }
  async function loadStatus(quota = false) {
    if (!hasAi) return;
    try {
      st = await api.get<AiStatus>('/ai/status', { query: { warm: 0, ...(quota ? { quota: 1 } : {}) } });
      stErr = null;
    } catch (e) {
      if (!st) stErr = (e as Error).message || 'Couldn’t reach the assistant';
    }
  }
  async function loadSettings() {
    if (!hasAi) return;
    try {
      cfg = await api.get<Settings>('/ai/settings');
    } catch {
      /* the controls just stay hidden */
    }
  }
  async function loadHistory() {
    if (!hasAi) return;
    const [d, h] = await Promise.allSettled([api.get<{ days: HistBucket[] }>('/ai/usage/history', { query: { days: 14 } }), api.get<{ hours?: HistBucket[] }>('/ai/usage/history', { query: { hours: 48 } })]);
    if (d.status === 'fulfilled' && Array.isArray(d.value?.days)) {
      days = d.value.days;
      daysErr = null;
    } else if (!days) daysErr = d.status === 'rejected' ? (d.reason as Error).message || 'Couldn’t load history' : 'No history from the agent';
    // older agents ignore ?hours and answer with days (or 404): fall back to the recent calls
    hours = h.status === 'fulfilled' && Array.isArray(h.value?.hours) ? h.value.hours : false;
  }
  async function loadAutomations() {
    if (!hasAutomations) return;
    try {
      autoFetched = (await api.get<AutomationsTopic>('/automations')).automations;
    } catch {
      /* the alert row stays hidden */
    }
  }

  onMount(() => {
    if (!usageT.value) loadUsage();
    loadStatus();
    loadSettings();
    loadHistory();
    if (!autoT.value) loadAutomations();
    loadModels()
      .then((r) => (models = r.models))
      .catch(() => {});
    const poll = setInterval(() => {
      now = Date.now();
      if (document.visibilityState === 'visible') loadStatus();
    }, 15000);
    const hist = setInterval(() => document.visibilityState === 'visible' && loadHistory(), 5 * 60e3);
    return () => {
      clearInterval(poll);
      clearInterval(hist);
    };
  });

  async function refresh() {
    const [u] = await Promise.allSettled([api.post<UsageAiTopic>('/usage/ai/refresh'), loadStatus(true), loadSettings(), loadHistory()]);
    now = Date.now();
    if (u.status === 'fulfilled' && u.value && 'codex' in u.value) {
      fetched = u.value;
      usageErr = null;
    } else if (u.status === 'rejected') toast.error(u.reason);
  }
  const retry = () => {
    usageErr = stErr = daysErr = null;
    loadUsage();
    loadStatus();
    loadHistory();
  };

  const modelOf = (id: string) => models.find((m) => m.id === id);
  const nameOf = (id: string) => shortName(modelOf(id), id);
  /** "Gemini 3.8 Flash (Medium)": tells apart variants of one model */
  const fullName = (id: string) => {
    const e = modelOf(id)?.effort ?? id.match(/-(low|medium|high|xhigh|max)$/)?.[1];
    return e ? `${nameOf(id)} (${effortLabel(e)})` : nameOf(id);
  };

  // ------------------------------------------------------------------ recent calls
  const recent = $derived<Call[]>(st ? [...(st.runner.recent as Call[])].sort((a, b) => a.ts - b.ts) : []);
  /** hourly rows: the agent's (backend gap) or bucketed from the recent calls */
  const hourRows = $derived<HistBucket[]>(hours ? hours : hoursFromCalls(recent, 48, now));
  const hoursFallback = $derived(hours === false);

  // ------------------------------------------------------------------ quota + forecast
  const agy = $derived(usage?.antigravity);
  const pools = $derived(POOLS.map((p) => ({ ...p, pool: (agy?.pools?.[p.key] ?? null) as Pool | null })).filter((p) => p.pool));
  const forecasts = $derived<Record<string, Forecast>>(
    Object.fromEntries(pools.map((p) => [p.key, forecast(p.key, p.pool!.remaining_pct, resetAt(p.pool, now), hours ? hours : [], recent, now)])),
  );
  const tightest = $derived(pools.length ? pools.reduce((a, b) => (b.pool!.remaining_pct < a.pool!.remaining_pct ? b : a)) : null);
  const runout = $derived(
    Object.values(forecasts)
      .filter((f) => f.runsOut && Number.isFinite(f.hoursLeft))
      .sort((a, b) => a.hoursLeft - b.hoursLeft)[0] ?? null,
  );
  const busiest = $derived(
    Object.values(forecasts)
      .filter((f) => f.recent > 0)
      .sort((a, b) => b.recent - a.recent)[0] ?? null,
  );
  const resetIn = (f: Forecast) => (f.resetMs ? until(f.resetMs, now) : '');
  const headline = $derived.by(() => {
    if (!pools.length) return { title: '', sub: '' };
    if (runout) {
      const gap = runout.resetMs ? (runout.resetMs - now) / 3600e3 - runout.hoursLeft : null;
      const others = pools.length > 1 && Object.values(forecasts).filter((f) => f.runsOut).length === 1 ? ' The others last until they reset.' : '';
      return {
        title: `At today’s pace, ${runout.label} runs out in ${approx(runout.hoursLeft)}`,
        sub: gap != null && gap > 0.05 ? `That’s about ${approx(gap).slice(1)} before it resets ${resetIn(runout)}.${others}` : `It resets ${resetIn(runout)}.${others}`,
      };
    }
    const f = busiest ?? (tightest ? forecasts[tightest.key] : null);
    if (!f) return { title: '', sub: '' };
    if (!busiest) return { title: 'Plenty of quota left', sub: `Nothing has used quota in the last 3 hours. ${tightest!.label} is lowest at ${Math.round(tightest!.pool!.remaining_pct)}%.` };
    return {
      title: `At today’s pace, ${f.label} lasts until it resets${f.resetMs ? ` ${resetIn(f)}` : ''}`,
      sub: `${busiest.recent} ${busiest.recent === 1 ? 'request' : 'requests'} in the last 3 hours.${pools.length > 1 ? ' The other pools are fine too.' : ''}`,
    };
  });

  let poolOpen = $state(false);
  let poolSel = $state<(typeof POOLS)[number] | null>(null);
  const poolGroup = $derived(poolSel ? agy?.groups?.find((g) => g.name.toLowerCase() === poolSel!.group.toLowerCase()) : undefined);
  function openPool(p: (typeof POOLS)[number]) {
    poolSel = p;
    poolOpen = true;
  }

  // ------------------------------------------------------------------ codex
  const codex = $derived(usage?.codex);
  const codexWindows = $derived(
    codex?.available
      ? [
          { key: 'hourly', label: '5-hour window', w: codex.hourly },
          { key: 'weekly', label: 'Weekly', w: codex.weekly },
        ].filter((x) => x.w && x.w.used_percent != null)
      : [],
  );

  // ------------------------------------------------------------------ history chart
  let range = $state<'24h' | '7d'>('24h');
  let chartSel = $state<number | null>(null);
  $effect(() => {
    void range;
    chartSel = null;
  });
  const rangeRows = $derived<HistBucket[]>(range === '24h' ? hourRows.slice(-24) : (days ?? []).slice(-7));
  const prevRows = $derived<HistBucket[] | null>(range === '24h' ? (hours && hourRows.length >= 48 ? hourRows.slice(-48, -24) : null) : days && days.length >= 14 ? days.slice(-14, -7) : null);
  const bars = $derived<Bar[]>(rangeRows.map((b) => ({ start_ms: b.start_ms, series: seriesOfBucket(b), calls: b.calls, errors: b.errors })));
  const rangeTot = $derived(sumTally(rangeRows));
  const prevTot = $derived(prevRows ? sumTally(prevRows) : null);
  const delta = $derived(prevTot && prevTot.calls > 0 ? (rangeTot.calls - prevTot.calls) / prevTot.calls : null);
  const chartLoading = $derived(range === '7d' ? days == null && !daysErr : hours == null && !st);
  const legend = $derived.by(() => {
    const src = chartSel != null && bars[chartSel] ? bars[chartSel].series : bars.reduce((acc, b) => (SERIES.forEach((s) => (acc[s] += b.series[s])), acc), { chat: 0, briefing: 0, anomalies: 0, command: 0, ask: 0, other: 0 } as Record<Series, number>);
    return SERIES.map((s) => ({ s, n: src[s] })).filter((x) => x.n > 0);
  });
  const selBar = $derived(chartSel != null ? (bars[chartSel] ?? null) : null);

  // ------------------------------------------------------------------ what uses it (per day, % of daily pool)
  const perDayMap = $derived.by<Record<string, number>>(() => {
    if (days?.some((d) => d.calls)) return featurePerDay(days, now);
    // fallback: the recent calls, scaled to a day
    if (recent.length < 2) return {};
    const span = Math.max(1, (now - recent[0].ts) / 3600e3);
    const out: Record<string, number> = {};
    for (const c of recent) out[c.feature] = (out[c.feature] ?? 0) + 24 / span;
    return out;
  });
  const modelForFeature = (f: string) => st?.defaults.features[f] ?? (f === 'briefing' || f === 'anomalies' || f === 'command' ? (st?.defaults.fast ?? cfg?.fast_model) : (st?.defaults.chat ?? cfg?.chat_model)) ?? '';
  const capacityOf = (model: string) => (model ? (forecasts[poolOfModel(model)]?.dailyCapacity ?? null) : null);
  const featRows = $derived(
    Object.entries(perDayMap)
      .map(([id, perDay]) => {
        const model = modelForFeature(id);
        const pool = model ? poolOfModel(model) : null;
        return { id, perDay, model, pool, pct: poolPct(perDay, capacityOf(model)) };
      })
      .filter((f) => f.perDay >= 0.05)
      .sort((a, b) => b.perDay - a.perDay),
  );
  // the background features always get a row so their switch is reachable, even when off
  const featList = $derived.by(() => {
    const rows = [...featRows];
    for (const id of ['briefing', 'anomalies']) {
      if (!rows.some((r) => r.id === id) && cfg) {
        const model = modelForFeature(id);
        rows.push({ id, perDay: 0, model, pool: model ? poolOfModel(model) : null, pct: 0 });
      }
    }
    return rows;
  });
  const maxPerDay = $derived(Math.max(1, ...featList.map((f) => f.perDay)));
  const perDayText = (n: number) => (n >= 10 ? `${Math.round(n)}` : n >= 1 ? n.toFixed(n < 3 ? 1 : 0).replace(/\.0$/, '') : n > 0 ? '<1' : '0');

  // ------------------------------------------------------------------ background AI settings
  const INTERVALS = [15, 30, 60, 120];
  const label = (m: number) => (m >= 60 ? `${m / 60} h` : `${m} min`);
  let lastInterval = $state(30);
  let interval = $state('30');
  let anomalyMax = $state(4);
  let pauseBelow = $state(20);
  let savingCfg = $state(false);
  $effect(() => {
    if (!cfg || savingCfg) return;
    if (cfg.briefing_interval_min > 0) {
      lastInterval = cfg.briefing_interval_min;
      interval = String(cfg.briefing_interval_min);
    }
    anomalyMax = cfg.anomaly_max_per_hour;
    if (cfg.pause_background_below_pct) pauseBelow = cfg.pause_background_below_pct;
  });
  const intervalOpts = $derived.by(() => {
    const vals = [...INTERVALS];
    if (cfg && cfg.briefing_interval_min > 0 && !vals.includes(cfg.briefing_interval_min)) vals.push(cfg.briefing_interval_min);
    return vals.sort((a, b) => a - b).map((v) => ({ value: String(v), label: label(v) }));
  });
  const briefingOn = $derived(!!cfg && cfg.briefing_interval_min > 0);
  const briefModel = $derived(modelForFeature('briefing'));
  const briefCap = $derived(capacityOf(briefModel));
  const briefPerDay = $derived(Math.round(1440 / Math.max(5, Number(interval))));
  const hourlySaves = $derived(Number(interval) < 60 ? briefPerDay - 24 : 0);
  const anomModel = $derived(modelForFeature('anomalies'));
  const anomCap = $derived(capacityOf(anomModel));
  const anomTypical = $derived(perDayMap.anomalies ?? 0);
  const pauseSupported = $derived(!!cfg && 'pause_background_below_pct' in cfg);
  const pauseOn = $derived(!!cfg?.pause_background_below_pct);

  async function saveCfg(patch: Partial<Settings>, msg: string) {
    if (!cfg) return;
    const prev = cfg;
    savingCfg = true;
    cfg = { ...cfg, ...patch };
    haptic('medium');
    try {
      cfg = await api.put<Settings>('/ai/settings', patch);
      toast.show(msg, { icon: 'check' });
    } catch (e) {
      cfg = prev;
      interval = String(prev.briefing_interval_min || lastInterval);
      anomalyMax = prev.anomaly_max_per_hour;
      haptic('error');
      toast.error(e);
    } finally {
      savingCfg = false;
    }
  }
  const toggleBriefing = (on: boolean) => saveCfg({ briefing_interval_min: on ? lastInterval || 30 : 0 }, on ? `Home briefing every ${label(lastInterval || 30)}` : 'Home briefing paused');
  const toggleAnomalies = (on: boolean) => saveCfg({ anomalies_enabled: on }, on ? 'Anomaly watch on' : 'Anomaly watch off');

  // ------------------------------------------------------------------ reply speed (latency strip)
  const latMax = $derived.by(() => {
    const ok = recent.filter((c) => c.ok).map((c) => c.latency_ms);
    return Math.max(1000, ...(ok.length ? ok : [1000])) * 1.08;
  });
  let sel = $state<number | null>(null);
  const selCall = $derived(recent.length ? recent[sel == null ? recent.length - 1 : Math.min(sel, recent.length - 1)] : null);
  let strip = $state<HTMLDivElement>();
  function scrub(e: PointerEvent) {
    if (!strip || !recent.length) return;
    if (e.type === 'pointermove' && e.pointerType === 'mouse' && e.buttons === 0) return;
    const r = strip.getBoundingClientRect();
    const i = Math.max(0, Math.min(recent.length - 1, Math.floor(((e.clientX - r.left) / r.width) * recent.length)));
    if (i !== sel) {
      sel = i;
      haptic('select', true);
    }
  }
  function stripKey(e: KeyboardEvent) {
    if (!recent.length) return;
    const cur = sel ?? recent.length - 1;
    if (e.key === 'ArrowLeft') sel = Math.max(0, cur - 1);
    else if (e.key === 'ArrowRight') sel = Math.min(recent.length - 1, cur + 1);
    else if (e.key === 'Enter' && selCall) openCall(selCall);
    else return;
    e.preventDefault();
  }
  const speed = $derived.by(() => {
    const ok = recent.filter((c) => c.ok);
    const firsts = ok.filter((c) => c.first_delta_ms != null);
    return {
      avg: ok.length ? ok.reduce((a, c) => a + c.latency_ms, 0) / ok.length : null,
      first: firsts.length ? firsts.reduce((a, c) => a + (c.first_delta_ms ?? 0), 0) / firsts.length : null,
      cold: recent.length ? recent.filter((c) => !c.warm).length / recent.length : null,
    };
  });

  // ------------------------------------------------------------------ recent list + call sheet
  let showAll = $state(false);
  const recentList = $derived([...recent].reverse().slice(0, showAll ? 40 : 6));
  let callOpen = $state(false);
  let callSel = $state<Call | null>(null);
  function openCall(c: Call) {
    callSel = c;
    callOpen = true;
  }
  function askWhy(c: Call) {
    callOpen = false;
    nav.push('assistant', { ask: `Why did my ${feature(c.feature).label.toLowerCase()} request on ${fullName(c.model)} fail with “${c.error ?? 'an error'}”, and how do I avoid it?` });
  }

  // ------------------------------------------------------------------ per model (last 7 days)
  const perModel = $derived.by(() => {
    const m = new Map<string, { id: string; calls: number; errors: number; tokens: number; input: number; output: number }>();
    const src = days?.slice(-7) ?? [];
    for (const d of src)
      for (const [id, t] of Object.entries(d.models ?? {})) {
        const e = m.get(id) ?? { id, calls: 0, errors: 0, tokens: 0, input: 0, output: 0 };
        e.calls += t.calls;
        e.errors += t.errors;
        e.input += t.input_tokens;
        e.output += t.output_tokens;
        e.tokens += t.input_tokens + t.output_tokens;
        m.set(id, e);
      }
    if (!m.size && st)
      for (const [id, s] of Object.entries(st.runner.stats)) m.set(id, { id, calls: s.calls, errors: s.errors, input: s.input_tokens, output: s.output_tokens, tokens: s.input_tokens + s.output_tokens });
    return [...m.values()].sort((a, b) => b.calls - a.calls || b.tokens - a.tokens);
  });
  const perModelRange = $derived(days?.some((d) => d.models && Object.keys(d.models).length) ? 'Last 7 days' : 'Since the agent started');
  const maxModelCalls = $derived(Math.max(1, ...perModel.map((m) => m.calls)));
  let modelOpen = $state(false);
  let modelSel = $state<string | null>(null);
  const modelStats = $derived(modelSel ? perModel.find((m) => m.id === modelSel) : undefined);
  const modelRunner = $derived(modelSel ? st?.runner.stats[modelSel] : undefined);
  const modelWarm = $derived(!!(modelSel && st?.runner.warm_keys.some((k) => k === modelSel || k.startsWith(modelSel + ':'))));
  const modelRoles = $derived.by(() => {
    if (!modelSel || !st) return [] as string[];
    return Object.entries(st.defaults.features)
      .filter(([, m]) => m === modelSel)
      .map(([f]) => feature(f).label);
  });
  let warming = $state(false);
  async function warmUp(id: string) {
    warming = true;
    haptic('medium');
    try {
      await api.post('/ai/warm', { model: id });
      toast.show(`Warming up ${nameOf(id)}`, { icon: 'bolt' });
      setTimeout(() => loadStatus(), 3000);
    } catch (e) {
      toast.error(e);
    } finally {
      warming = false;
    }
  }

  // ------------------------------------------------------------------ instant replies (warm sessions)
  const instantOn = $derived(!!cfg && cfg.warm_per_model > 0);
  let advanced = $state(false);

  // ------------------------------------------------------------------ low quota alert (automation)
  const ALERT_PCT = 15;
  const ALERT_PREFIX = 'usage.ai.antigravity.pools.';
  const isQuotaAlert = (a: Automation) => a.trigger.type === 'metric' && a.trigger.path.startsWith(ALERT_PREFIX) && a.trigger.path.endsWith('.remaining_pct') && (a.trigger.op === '<' || a.trigger.op === '<=');
  const quotaAlerts = $derived((automations ?? []).filter(isQuotaAlert));
  const alertOn = $derived(quotaAlerts.some((a) => a.enabled));
  const alertPct = $derived.by(() => {
    const a = quotaAlerts.find((x) => x.enabled) ?? quotaAlerts[0];
    return a && a.trigger.type === 'metric' ? Number(a.trigger.value) : ALERT_PCT;
  });
  let alertBusy = $state(false);
  async function setAlert(on: boolean) {
    if (alertBusy || !pools.length) return;
    alertBusy = true;
    haptic('medium');
    try {
      if (on) {
        for (const p of pools) {
          const path = `${ALERT_PREFIX}${p.key}.remaining_pct`;
          const existing = quotaAlerts.find((a) => a.trigger.type === 'metric' && a.trigger.path === path);
          let id = existing?.id;
          if (!id) {
            const r = await runAction<{ automation?: Automation }>(
              'automations.create',
              {
                name: `Low AI quota: ${p.label}`,
                description: 'Created from AI Usage',
                trigger: { type: 'metric', path, op: '<', value: ALERT_PCT, for_s: 0 },
                actions: [{ action: 'alert.send', args: { title: `${p.label} quota is low`, body: `Under ${ALERT_PCT}% left. Background AI may pause until it resets.`, level: 'warning' } }],
                cooldown_s: 3600,
              },
              { silent: true },
            );
            id = r?.automation?.id;
          }
          // automations.create saves new automations switched off; this one was asked for, so turn it on
          if (id && !existing?.enabled) await runAction('automation.set_enabled', { id, enabled: true }, { silent: true });
        }
        haptic('success');
        toast.show(`We’ll alert you under ${ALERT_PCT}%`, { icon: 'bell' });
      } else {
        for (const a of quotaAlerts.filter((x) => x.enabled)) await runAction('automation.set_enabled', { id: a.id, enabled: false }, { silent: true });
        toast.show('Low quota alerts off', { icon: 'bell-off' });
      }
      await loadAutomations();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      alertBusy = false;
    }
  }

  // ------------------------------------------------------------------ reset statistics
  let resetOpen = $state(false);
  let resetting = $state(false);
  async function resetStats() {
    resetting = true;
    try {
      await api.post('/ai/usage/reset');
      haptic('success');
      toast.show('Statistics reset', { icon: 'check' });
      resetOpen = false;
      sel = null;
      chartSel = null;
      await Promise.allSettled([loadStatus(), loadHistory()]);
    } catch (e) {
      haptic('error');
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) toast.error('Update AlwaysOn on the PC to reset statistics');
      else toast.error(e);
    } finally {
      resetting = false;
    }
  }

  // ------------------------------------------------------------------ deep links (?sheet=call|fail|reset|pool|model)
  let linked = false;
  $effect(() => {
    if (linked || !params?.sheet) return;
    const s = params.sheet;
    if (s === 'reset') {
      linked = true;
      resetOpen = true;
    } else if ((s === 'call' || s === 'fail') && recent.length) {
      linked = true;
      const list = [...recent].reverse();
      openCall((s === 'fail' ? list.find((c) => !c.ok) : list.find((c) => !c.warm && c.ok)) ?? list[0]);
    } else if (s === 'pool' && pools.length) {
      linked = true;
      openPool(POOLS.find((p) => p.key === (params.pool ?? 'gemini_flash')) ?? POOLS[1]);
    } else if (s === 'model' && perModel.length) {
      linked = true;
      modelSel = perModel[0].id;
      modelOpen = true;
    }
  });

  // ------------------------------------------------------------------ misc
  const updatedMs = $derived(usage?.updated_ms ?? null);
  const offline = $derived(hub.status === 'offline' || hub.status === 'reconnecting');
  const subtitle = $derived(updatedMs ? `${offline ? 'Offline · ' : ''}Quota checked ${ago(updatedMs, now)}` : offline ? 'Offline' : undefined);
  const loading = $derived(!usage && !st && !usageErr && !stErr);
  const failed = $derived(!usage && !st && (!!usageErr || !!stErr) && !loading);

  const aiData = $derived({
    pools: Object.fromEntries(
      pools.map((p) => {
        const f = forecasts[p.key];
        return [p.label, { left_pct: Math.round(p.pool!.remaining_pct), resets: resetText(p.pool!.reset, now) || 'unknown', forecast: f ? (f.runsOut ? `runs out in ${approx(f.hoursLeft)} at the current pace` : 'lasts until reset') : null, daily_capacity_requests: f?.dailyCapacity ? Math.round(f.dailyCapacity) : null }];
      }),
    ),
    per_day_by_feature: featRows.slice(0, 8).map((f) => ({ feature: feature(f.id).label, requests_per_day: Math.round(f.perDay * 10) / 10, pool: f.pool ? poolLabel(f.pool) : null, pct_of_daily_pool: f.pct == null ? null : Math.round(f.pct) })),
    last_7_days: (days ?? []).slice(-7).map((d) => ({ date: d.date, requests: d.calls, failed: d.errors })),
    briefing_interval_min: cfg?.briefing_interval_min,
    briefing_hourly_would_save_per_day: hourlySaves,
    anomalies_enabled: cfg?.anomalies_enabled,
    anomaly_max_per_hour: cfg?.anomaly_max_per_hour,
    pause_background_below_pct: cfg?.pause_background_below_pct ?? null,
    instant_replies: instantOn,
    codex: codex?.available ? { plan: codex.plan, five_hour_used: codex.hourly?.used_percent, weekly_used: codex.weekly?.used_percent } : 'not available',
  });

  const fmtInt = (n: number) => Math.round(n).toLocaleString();
  const fmtSecs = (n: number) => (n < 1000 ? `${Math.round(n)}ms` : `${(n / 1000).toFixed(1)}s`);
  const fmtPct = (n: number) => `${Math.round(n)}%`;
  const poolOfPct = (pct: number | null, pool: PoolKey | null) => (pct == null || !pool ? '' : `${fmtPoolPct(pct)} of daily ${poolLabel(pool).replace(/^Gemini /, '')} quota`);
</script>

<Page title="AI Usage" {subtitle} class="usage-page" onrefresh={allowed ? refresh : undefined}>
  {#if !allowed}
    <div class="empty">
      <EmptyState icon="chart" title="Not available" body="This PC’s agent doesn’t report AI usage. Update AlwaysOn on the PC to see quota and requests here." />
    </div>
  {:else if failed}
    <div class="empty">
      <EmptyState icon="warning" tone="bad" title="Couldn’t load usage" body={usageErr ?? stErr ?? undefined}>
        {#snippet action()}<Button variant="tinted" onclick={retry}>Try Again</Button>{/snippet}
      </EmptyState>
    </div>
  {:else}
    <div class="stack">
      {#if offline}
        <div class="banner" role="status"><Icon name="cloud" size={16} />Offline. Showing the last numbers we saw.</div>
      {/if}
      {#if st && !st.enabled}
        <Pressable class="banner warn" onclick={() => nav.push('settings/agent')} label="Assistant is off. Open agent settings">
          <Icon name="info" size={16} /><span>The assistant is turned off on this PC, so nothing new is being used.</span><Icon name="chevron-right" size={14} />
        </Pressable>
      {/if}

      <!-- quota + forecast -->
      <Card
        title="Quota"
        icon="gauge"
        tint={tightest ? leftTint(tightest.pool!.remaining_pct) : 'accent'}
        stale={usageT.value ? usageT.stale : false}
        meta={agy?.available ? 'Antigravity' : undefined}
        ai={{ topic: 'usage', title: 'AI usage', data: aiData }}
      >
        {#if !usage}
          <Skeleton w="80%" h="20px" />
          <div class="rings">
            {#each [0, 1, 2] as i (i)}
              <div class="ringcell"><Skeleton w="84px" h="84px" r="50%" delay={i * 80} /><Skeleton w="64px" h="12px" /></div>
            {/each}
          </div>
        {:else if !agy?.available || !pools.length}
          <EmptyState compact icon="gauge" title="Quota unavailable" body={agy?.error ?? 'The agent couldn’t read quota from agy. Sign in to Antigravity on the PC, then pull to refresh.'} />
        {:else}
          <div class="forecast" class:warn={!!runout}>
            <p class="headline t-headline">{headline.title}</p>
            {#if headline.sub}<p class="hsub">{headline.sub}</p>{/if}
          </div>
          <div class="rings">
            {#each pools as p, i (p.key)}
              {@const left = p.pool!.remaining_pct}
              {@const f = forecasts[p.key]}
              <Pressable class="ringcell" onclick={() => openPool(p)} label="{p.label}: {Math.round(left)}% left. {f?.runsOut ? `Runs out in ${approx(f.hoursLeft)}` : 'Lasts until it resets'}. Show models">
                <Ring value={left / 100} size={84} stroke={9} color={leftTone(left)} label="{p.label} {Math.round(left)}% left">
                  <span class="ringval metric" style="--d:{i * 60}ms"><NumberRoll value={Math.round(left)} /><small>%</small></span>
                </Ring>
                <span class="ringlbl">{p.label}</span>
                {#if f?.runsOut && Number.isFinite(f.hoursLeft)}
                  <span class="ringfc num" style="color:{leftTone(Math.min(left, 34))}">Out in {approx(f.hoursLeft)}</span>
                {:else}
                  <span class="ringfc">Lasts to reset</span>
                {/if}
                <span class="ringsub num">{resetText(p.pool!.reset_ms ?? p.pool!.reset, now) || 'Reset unknown'}</span>
              </Pressable>
            {/each}
          </div>
          {#if hasAutomations && automations && !alertOn}
            <div class="alertcta">
              <Button variant="gray" size="sm" icon="bell" loading={alertBusy} onclick={() => setAlert(true)}>Notify me under {ALERT_PCT}%</Button>
            </div>
          {/if}
        {/if}
      </Card>

      <!-- codex -->
      {#if codexWindows.length}
        <Card title="Codex" icon="terminal" tint="neutral" stale={usageT.value ? usageT.stale : false} meta={codex?.as_of ? `Checked ${ago(Date.parse(codex.as_of), now)}` : undefined}>
          {#snippet accessory()}
            {#if codex?.plan}<Badge tone="accent">{codex.plan.toUpperCase()}</Badge>{/if}
          {/snippet}
          <div class="windows">
            {#each codexWindows as x (x.key)}
              {@const used = x.w!.used_percent ?? 0}
              <div class="win">
                <div class="winhead">
                  <span class="winlbl">{x.label}</span>
                  <span class="winval num"><b style="color:{usedTone(used)}">{Math.round(used)}%</b> used</span>
                </div>
                <div class="bar" role="meter" aria-label="{x.label} used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used)}>
                  <span class="fill" style="transform:scaleX({Math.min(1, used / 100)});background:{usedTone(used)}"></span>
                </div>
                {#if x.w!.resets_at_ms}<span class="winsub num">Resets {until(x.w!.resets_at_ms, now)}</span>{/if}
              </div>
            {/each}
          </div>
          {#if codex?.limit_reached}
            <p class="note bad"><Icon name="warning" size={14} /> Limit reached: {codex.limit_reached}</p>
          {/if}
          {#if codex?.credits && !codex.credits.unlimited}
            <p class="note">Credits: {codex.credits.has_credits ? codex.credits.balance : 'none'}</p>
          {/if}
        </Card>
      {/if}

      {#if hasAi}
        <!-- history -->
        <Card title="History" icon="chart" tint="accent" meta={range === '24h' ? 'Requests per hour' : 'Requests per day'}>
          <Segmented
            options={[
              { value: '24h', label: '24 Hours' },
              { value: '7d', label: '7 Days' },
            ]}
            bind:value={range}
            onchange={() => haptic('select')}
            label="History range"
            size="sm"
          />
          {#if chartLoading}
            <div class="tots"><Skeleton w="72px" h="30px" /><Skeleton w="64px" h="30px" delay={60} /><Skeleton w="48px" h="30px" delay={120} /></div>
            <Skeleton h="170px" r="12px" />
          {:else if range === '7d' && daysErr}
            <EmptyState compact icon="chart" title="No history yet" body="Update AlwaysOn on the PC to keep daily usage history." />
          {:else if !rangeTot.calls}
            <EmptyState compact icon="sparkle" title="No requests {range === '24h' ? 'today' : 'this week'}" body="Ask the assistant something and it shows up here." />
          {:else}
            <div class="tots">
              <div class="tot">
                <span class="tv metric"><NumberRoll value={selBar ? selBar.calls : rangeTot.calls} format={fmtInt} /></span>
                <span class="tl">{selBar ? describe(selBar, range === '24h' ? 'hour' : 'day') : 'Requests'}</span>
              </div>
              <div class="tot">
                <span class="tv metric"><NumberRoll value={selBar ? (rangeRows[chartSel!]?.input_tokens ?? 0) + (rangeRows[chartSel!]?.output_tokens ?? 0) : rangeTot.input_tokens + rangeTot.output_tokens} format={tok} /></span>
                <span class="tl">Tokens</span>
              </div>
              <div class="tot">
                <span class="tv metric" class:bad={(selBar ? selBar.errors : rangeTot.errors) > 0}><NumberRoll value={selBar ? selBar.errors : rangeTot.errors} format={fmtInt} /></span>
                <span class="tl">Failed</span>
              </div>
              {#if delta != null && !selBar}
                <span class="delta num" class:up={delta > 0.05} class:down={delta < -0.05}>
                  <Icon name={delta > 0.05 ? 'trending-up' : delta < -0.05 ? 'trending-down' : 'minus'} size={13} />
                  {Math.abs(Math.round(delta * 100))}% vs {range === '24h' ? 'previous 24 h' : 'previous week'}
                </span>
              {/if}
            </div>
            <HistoryChart {bars} mode={range === '24h' ? 'hour' : 'day'} bind:selected={chartSel} />
            <div class="slegend">
              {#each legend as l (l.s)}
                <span><i style="background:{SERIES_COLOR[l.s]}"></i>{seriesLabel(l.s)} <b class="num">{l.n}</b></span>
              {/each}
            </div>
            {#if range === '24h' && hoursFallback}
              <p class="note"><Icon name="info" size={14} /> Based on the last {recent.length} requests. Update AlwaysOn on the PC for a full 24-hour history.</p>
            {/if}
          {/if}
        </Card>

        <!-- what uses it -->
        {#if featList.length}
          <ListGroup header="What uses it" footer={featRows.some((f) => f.pct != null) ? 'Average per day over the last week, as a share of what each quota allows in a day at your current cost per request.' : 'Average requests per day over the last week.'}>
            {#each featList as f (f.id)}
              {@const fm = feature(f.id)}
              {@const bg = isBackground(f.id)}
              {@const on = f.id === 'briefing' ? briefingOn : f.id === 'anomalies' ? !!cfg?.anomalies_enabled : true}
              <div class="frow" class:off={bg && !on}>
                <span class="fi tint-{fm.tint}"><Icon name={fm.icon} size={16} /></span>
                <div class="fmain">
                  <div class="ftop">
                    <span class="fl">{fm.label}</span>
                    {#if bg}<Badge tone="neutral">Auto</Badge>{/if}
                  </div>
                  <span class="fsub num">
                    {#if bg && !on}
                      Off{f.perDay > 0 ? ` · was ${perDayText(f.perDay)}/day` : ''}
                    {:else}
                      {perDayText(f.perDay)}/day{f.pct != null ? ` · ${poolOfPct(f.pct, f.pool)}` : ''}
                    {/if}
                  </span>
                  <span class="fbar" aria-hidden="true"><span class="fill" style="transform:scaleX({Math.max(0.01, f.perDay / maxPerDay)});background:{SERIES_COLOR[(SERIES as readonly string[]).includes(f.id) ? (f.id as Series) : 'other']}"></span></span>
                </div>
                {#if bg && cfg}
                  <Switch checked={on} disabled={savingCfg} label={fm.label} onchange={(v) => (f.id === 'briefing' ? toggleBriefing(v) : toggleAnomalies(v))} />
                {:else}
                  <span class="fv num">{f.pct != null ? fmtPoolPct(f.pct) : perDayText(f.perDay)}</span>
                {/if}
              </div>
            {/each}
          </ListGroup>
        {:else if !st && !days}
          <div class="skgroup"><Skeleton lines={4} /></div>
        {/if}

        <!-- background AI -->
        {#if cfg}
          <Card title="Background AI" icon="sparkle" tint="accent">
            <div class="setrow">
              <div class="setlbl">
                <span>Home briefing</span>
                {#if briefingOn}
                  <span class="setsub num">≈{briefPerDay} requests/day{briefCap ? ` · ${fmtPoolPct(poolPct(briefPerDay, briefCap))} of daily ${poolLabel(poolOfModel(briefModel))} quota` : ''}</span>
                {:else}
                  <span class="setsub">Paused. The Home summary only updates when you open it.</span>
                {/if}
              </div>
              <Switch checked={briefingOn} disabled={savingCfg} label="Home briefing" onchange={toggleBriefing} />
            </div>
            {#if briefingOn}
              <Segmented options={intervalOpts} bind:value={interval} onchange={(v) => saveCfg({ briefing_interval_min: Number(v) }, `Home briefing every ${label(Number(v))}`)} label="Briefing frequency" size="sm" />
              {#if hourlySaves > 0}
                <p class="hint num"><Icon name="leaf" size={13} />Hourly would save ~{hourlySaves} requests/day{briefCap ? ` (${fmtPoolPct(poolPct(hourlySaves, briefCap))})` : ''}.</p>
              {/if}
            {/if}
            <div class="sep"></div>
            <div class="setrow">
              <div class="setlbl">
                <span>Anomaly watch</span>
                <span class="setsub num">
                  {#if cfg.anomalies_enabled}
                    Typically ~{perDayText(anomTypical)}/day{anomCap ? ` (${fmtPoolPct(poolPct(anomTypical, anomCap))})` : ''} · at most {anomalyMax * 24}/day{anomCap ? ` (${fmtPoolPct(poolPct(anomalyMax * 24, anomCap))})` : ''}
                  {:else}
                    Off. Unusual temps, fans and processes aren’t checked.
                  {/if}
                </span>
              </div>
              <Switch checked={cfg.anomalies_enabled} disabled={savingCfg} label="Anomaly watch" onchange={toggleAnomalies} />
            </div>
            {#if cfg.anomalies_enabled}
              <div class="setrow">
                <div class="setlbl"><span class="minor">Checks per hour, at most</span></div>
                <Stepper bind:value={anomalyMax} min={1} max={12} label="checks per hour" disabled={savingCfg} onchange={(v) => saveCfg({ anomaly_max_per_hour: v }, `Up to ${v} anomaly checks an hour`)} />
              </div>
            {/if}
            <div class="sep"></div>
            <div class="setrow">
              <div class="setlbl">
                <span>Pause when quota is low</span>
                <span class="setsub">
                  {#if !pauseSupported}
                    Update AlwaysOn on the PC to use this.
                  {:else if pauseOn}
                    Briefings and anomaly checks stop below {cfg.pause_background_below_pct}% so chat keeps working.
                  {:else}
                    Stops briefings and anomaly checks before chat runs out.
                  {/if}
                </span>
              </div>
              <Switch checked={pauseOn} disabled={savingCfg || !pauseSupported} label="Pause background AI when quota is low" onchange={(v) => saveCfg({ pause_background_below_pct: v ? pauseBelow : 0 }, v ? `Background AI pauses under ${pauseBelow}%` : 'Background AI never pauses')} />
            </div>
            {#if pauseOn}
              <div class="setrow">
                <div class="setlbl"><span class="minor">When quota is under</span></div>
                <Stepper bind:value={pauseBelow} min={5} max={50} step={5} label="pause threshold" format={(v) => `${v}%`} disabled={savingCfg} onchange={(v) => saveCfg({ pause_background_below_pct: v }, `Background AI pauses under ${v}%`)} />
              </div>
            {/if}
          </Card>
        {/if}

        <!-- reply speed -->
        <Card title="Reply speed" icon="clock" tint="cool" meta={recent.length ? `Last ${recent.length} requests` : undefined}>
          {#if !st}
            <div class="tots"><Skeleton w="56px" h="30px" /><Skeleton w="56px" h="30px" delay={60} /><Skeleton w="56px" h="30px" delay={120} /></div>
            <Skeleton h="124px" r="12px" />
          {:else if !recent.length}
            <EmptyState compact icon="clock" title="Nothing recent" body="Reply times for the last 40 requests appear here." />
          {:else}
            <div class="tots">
              <div class="tot"><span class="tv metric"><NumberRoll value={speed.avg} format={fmtSecs} /></span><span class="tl">Avg reply</span></div>
              <div class="tot"><span class="tv metric"><NumberRoll value={speed.first} format={fmtSecs} /></span><span class="tl">First word</span></div>
              <div class="tot"><span class="tv metric" class:warnc={(speed.cold ?? 0) > 0.3}><NumberRoll value={speed.cold == null ? null : speed.cold * 100} format={fmtPct} /></span><span class="tl">Cold starts</span></div>
            </div>
            <div
              class="strip"
              bind:this={strip}
              role="slider"
              tabindex="0"
              aria-label="Reply time of recent requests. Enter opens details."
              aria-valuemin={1}
              aria-valuemax={recent.length}
              aria-valuenow={(sel ?? recent.length - 1) + 1}
              aria-valuetext={selCall ? `${feature(selCall.feature).label}, ${selCall.ok ? secs(selCall.latency_ms) : 'failed'}` : undefined}
              onpointerdown={scrub}
              onpointermove={scrub}
              onkeydown={stripKey}
            >
              <div class="grid" aria-hidden="true">
                <span style="bottom:{(5000 / latMax) * 100}%" class:hide={5000 > latMax}>5s</span>
                <span style="bottom:{(10000 / latMax) * 100}%" class:hide={10000 > latMax}>10s</span>
              </div>
              {#each recent as c, i (c.ts + ':' + i)}
                <span class="col" class:on={i === (sel ?? recent.length - 1)}>
                  <span class="b" class:cold={!c.warm} class:err={!c.ok} style="--s:{c.ok ? Math.max(0.04, Math.min(1, c.latency_ms / latMax)) : 1}; --i:{i}"></span>
                </span>
              {/each}
            </div>
            <div class="legend">
              <span><i class="k warm"></i>Warm</span>
              <span><i class="k cold"></i>Cold start</span>
              <span><i class="k err"></i>Failed</span>
            </div>
            {#if selCall}
              {@const f = feature(selCall.feature)}
              <Pressable class="callinfo" feedback="highlight" onclick={() => openCall(selCall)} label="{f.label}: open details">
                <span class="ci-icon tint-{selCall.ok ? f.tint : 'bad'}"><Icon name={selCall.ok ? f.icon : 'warning'} size={16} /></span>
                <span class="ci-text">
                  <span class="ci-title">{selCall.summary ?? f.label}</span>
                  <span class="ci-sub num">
                    {#if selCall.ok}
                      {secs(selCall.latency_ms)}{selCall.first_delta_ms != null ? ` · first word ${secs(selCall.first_delta_ms)}` : ''} · {ago(selCall.ts, now)}
                    {:else}
                      <span class="bad">{selCall.error ?? 'Failed'}</span>
                    {/if}
                  </span>
                </span>
                {#if !selCall.warm}<Badge tone="warn">Cold</Badge>{/if}
                <Icon name="chevron-right" size={14} />
              </Pressable>
            {/if}
          {/if}
        </Card>

        <!-- recent list -->
        {#if recentList.length}
          <ListGroup header="Recent requests">
            {#snippet action()}
              {#if recent.length > 6}
                <Button variant="plain" size="sm" onclick={() => (showAll = !showAll)}>{showAll ? 'Show Less' : 'Show All'}</Button>
              {/if}
            {/snippet}
            {#each recentList as c, i (c.ts + ':' + i)}
              {@const f = feature(c.feature)}
              <Pressable class="rrow" feedback="highlight" onclick={() => openCall(c)} label="{f.label}{c.summary ? `: ${c.summary}` : ''}, {c.ok ? secs(c.latency_ms) : 'failed'}{c.warm ? '' : ', cold start'}. Open details">
                <span class="ri tint-{c.ok ? f.tint : 'bad'}"><Icon name={c.ok ? f.icon : 'warning'} size={16} /></span>
                <span class="rmain">
                  <span class="rtop">
                    <span class="rt">{f.label}</span>
                    {#if !c.warm}<Badge tone="warn">Cold</Badge>{/if}
                  </span>
                  {#if c.summary}<span class="rsum">{c.summary}</span>{/if}
                  <span class="rsub num">{nameOf(c.model)} · {ago(c.ts, now)}</span>
                </span>
                <span class="rv num" class:bad={!c.ok}>{c.ok ? secs(c.latency_ms) : 'Failed'}</span>
                <Icon name="chevron-right" size={14} />
              </Pressable>
            {/each}
          </ListGroup>
        {/if}

        <!-- per model -->
        {#if perModel.length}
          <ListGroup header="By model" footer="{perModelRange}. Tap a model for reply times and quota.">
            {#each perModel as m (m.id)}
              {@const mm = modelOf(m.id)}
              <Pressable
                class="mrow"
                feedback="highlight"
                onclick={() => {
                  modelSel = m.id;
                  modelOpen = true;
                }}
                label="{nameOf(m.id)}: {m.calls} requests, {tok(m.tokens)} tokens"
              >
                <div class="mtop">
                  <span class="mname">{nameOf(m.id)}{#if mm?.effort}<span class="meff">{effortLabel(mm.effort)}</span>{/if}</span>
                  <span class="mval num">{fmtInt(m.calls)} <span class="t-tertiary">req</span></span>
                  <Icon name="chevron-right" size={14} />
                </div>
                <div class="mbar"><span class="fill" style="transform:scaleX({m.calls / maxModelCalls})"></span></div>
                <span class="msub num">{tok(m.tokens)} tokens · {poolLabel(poolOfModel(m.id))}{m.errors ? ` · ${m.errors} failed` : ''}</span>
              </Pressable>
            {/each}
          </ListGroup>
        {/if}

        <!-- instant replies -->
        {#if st && cfg}
          <ListGroup footer="Keeps {instantOn ? 'a session' : 'one session per model'} loaded on the PC. Uses a little memory, no quota.">
            <div class="irow">
              <span class="ri tint-warn"><Icon name="bolt" size={16} /></span>
              <span class="rmain">
                <span class="rt">Instant replies</span>
                <span class="rsub">Replies start in about a second instead of eight.</span>
              </span>
              <Switch checked={instantOn} disabled={savingCfg} label="Instant replies" onchange={(v) => saveCfg({ warm_per_model: v ? 1 : 0 }, v ? 'Instant replies on' : 'Instant replies off')} />
            </div>
            <Pressable class="disclose" feedback="highlight" onclick={() => (advanced = !advanced)} label="Advanced" pressed={advanced}>
              <span class="dl">Advanced</span>
              <span class="dv num">{st.runner.sessions.length} of {st.runner.max_processes} sessions</span>
              <span class="chev" class:open={advanced}><Icon name="chevron-right" size={14} /></span>
            </Pressable>
            {#if advanced}
              <ListRow title="Status" value={st.ready ? 'Ready' : st.enabled ? 'Starting' : 'Off'} icon="power" iconTint={st.ready ? 'good' : 'neutral'} haptic={false} />
              {#if st.runner.busy || st.runner.queued || st.runner.spawning}
                <ListRow title="Working now" value="{st.runner.busy} busy{st.runner.queued ? `, ${st.runner.queued} waiting` : ''}{st.runner.spawning ? `, ${st.runner.spawning} starting` : ''}" icon="activity" iconTint="accent" haptic={false} />
              {/if}
              {#each st.runner.sessions as s (s.id)}
                <ListRow title={fullName(s.model)} subtitle="{s.turns} {s.turns === 1 ? 'turn' : 'turns'} · up {duration(s.age_s, 1)} · idle {duration(s.idle_s, 1)}" icon="sparkle" iconTint="none" haptic={false}>
                  {#snippet accessory()}
                    <Badge tone={s.state === 'busy' ? 'accent' : 'good'} dot live={s.state === 'busy'} />
                    <span class="state">{s.state === 'busy' ? 'Busy' : 'Idle'}</span>
                  {/snippet}
                </ListRow>
              {:else}
                <ListRow title="No sessions loaded" subtitle="The next request starts one." icon="sparkle" iconTint="none" haptic={false} />
              {/each}
            {/if}
          </ListGroup>
        {/if}

        <!-- alerts & data -->
        <ListGroup header="Alerts & data" footer={alertOn ? `Sends an alert to your devices when Gemini Pro, Gemini Flash or Claude & GPT drops under ${alertPct}%. It’s an automation you can edit.` : 'Reset clears request counts, reply times and history. Your quota isn’t affected.'}>
          {#if hasAutomations && automations && pools.length}
            <div class="irow">
              <span class="ri tint-{alertOn ? 'good' : 'neutral'}"><Icon name={alertOn ? 'bell-ring' : 'bell'} size={16} /></span>
              <span class="rmain">
                <span class="rt">Notify me when quota is under {alertPct}%</span>
                <span class="rsub">{alertOn ? `On for ${quotaAlerts.filter((a) => a.enabled).length} quota pools` : 'Off'}</span>
              </span>
              <Switch checked={alertOn} disabled={alertBusy} label="Notify me when quota is under {alertPct}%" onchange={setAlert} />
            </div>
            {#if alertOn}
              <ListRow title="Edit in Automations" icon="automation" iconTint="accent" chevron onclick={() => nav.push('automations')} />
            {/if}
          {/if}
          <ListRow title="Reset Statistics" icon="trash" iconTint="bad" destructive onclick={() => (resetOpen = true)} />
        </ListGroup>
      {/if}
    </div>
  {/if}
</Page>

<!-- pool detail -->
<Sheet bind:open={poolOpen} title={poolSel?.label ?? 'Quota'} subtitle={poolSel ? resetText(agy?.pools?.[poolSel.key]?.reset, now) || undefined : undefined}>
  {#if poolSel}
    {@const p = agy?.pools?.[poolSel.key]}
    {@const f = forecasts[poolSel.key]}
    <div class="sheetbody">
      {#if p}
        <div class="poolhero">
          <Ring value={p.remaining_pct / 100} size={112} stroke={11} color={leftTone(p.remaining_pct)} label="{Math.round(p.remaining_pct)}% left">
            <span class="ringval big metric">{Math.round(p.remaining_pct)}<small>%</small></span>
          </Ring>
          <div>
            <p class="t-headline">{f?.runsOut && Number.isFinite(f.hoursLeft) ? `Runs out in ${approx(f.hoursLeft)}` : 'Lasts until it resets'}</p>
            <p class="t-subhead t-secondary">
              {Math.round(p.remaining_pct)}% left{f?.recent ? `, ${f.recent} requests in the last 3 hours` : ''}. {p.models}
              {p.models === 1 ? 'model shares' : 'models share'} this quota.
            </p>
            {#if f?.dailyCapacity}<p class="t-footnote t-tertiary num">About {fmtInt(f.dailyCapacity)} requests a day at your current cost per request.</p>{/if}
          </div>
        </div>
      {/if}
      {#if poolGroup?.buckets.length}
        <ListGroup header="Models">
          {#each poolGroup.buckets as b (b.id)}
            <div class="bucket">
              <div class="winhead">
                <span class="winlbl">{b.name}</span>
                <span class="winval num"><b style="color:{leftTone(b.remaining_pct)}">{Math.round(b.remaining_pct)}%</b> left</span>
              </div>
              <div class="bar"><span class="fill" style="transform:scaleX({Math.min(1, b.remaining_pct / 100)});background:{leftTone(b.remaining_pct)}"></span></div>
            </div>
          {/each}
        </ListGroup>
      {/if}
    </div>
  {/if}
</Sheet>

<!-- model detail -->
<Sheet bind:open={modelOpen} title={modelSel ? nameOf(modelSel) : 'Model'} subtitle={modelSel ? [effortLabel(modelOf(modelSel)?.effort), modelSel].filter(Boolean).join(' · ') : undefined}>
  {#if modelSel && modelStats}
    {@const q = modelOf(modelSel)?.quota_remaining}
    <div class="sheetbody">
      <div class="stats sheet-tiles">
        <div class="stat"><span class="tv metric">{fmtInt(modelStats.calls)}</span><span class="tl">Requests</span></div>
        <div class="stat"><span class="tv metric">{tok(modelStats.input)}</span><span class="tl">Tokens in</span></div>
        <div class="stat"><span class="tv metric">{tok(modelStats.output)}</span><span class="tl">Tokens out</span></div>
        <div class="stat"><span class="tv metric">{secs(modelRunner?.avg_latency_ms)}</span><span class="tl">Avg reply</span></div>
        <div class="stat"><span class="tv metric">{secs(modelRunner?.avg_first_delta_ms)}</span><span class="tl">First word</span></div>
        <div class="stat"><span class="tv metric" class:bad={modelStats.errors > 0}>{modelStats.errors}</span><span class="tl">Failed</span></div>
      </div>
      <ListGroup footer="{perModelRange}. Reply times are from requests since the agent started.">
        {#if modelRunner}<ListRow title="Cold starts" value="{modelRunner.cold_starts} of {modelRunner.calls}" icon="clock" iconTint="warn" haptic={false} />{/if}
        {#if q != null}<ListRow title="Quota left" value="{Math.round(q * 100)}%" icon="gauge" iconTint={leftTint(q * 100) === 'neutral' ? 'neutral' : leftTint(q * 100)} haptic={false} />{/if}
        <ListRow title="Used for" value={modelRoles.length ? modelRoles.join(', ') : 'Picked in chat'} icon="sparkle" iconTint="accent" haptic={false} />
        <ListRow title="Session" value={modelWarm ? 'Ready' : 'Not loaded'} icon="bolt" iconTint={modelWarm ? 'good' : 'neutral'} haptic={false} />
      </ListGroup>
      {#if !modelWarm}
        <Button variant="tinted" icon="bolt" loading={warming} onclick={() => warmUp(modelSel!)}>Load Now for Instant Replies</Button>
      {/if}
    </div>
  {/if}
</Sheet>

<CallSheet bind:open={callOpen} call={callSel} modelName={fullName} {now} onask={askWhy} />

<!-- reset confirm -->
<Sheet bind:open={resetOpen} title="Reset statistics?">
  <div class="sheetbody">
    <p class="confirm">This clears request counts, reply times and the usage history on the PC. Your quota and settings aren’t affected.</p>
    <HoldButton label="Hold to Reset" holdingLabel="Keep holding…" icon="trash" tone="bad" busy={resetting} onconfirm={resetStats} />
    <Button variant="plain" full onclick={() => (resetOpen = false)}>Cancel</Button>
  </div>
</Sheet>

<style>
  /* The shared nav material is see-through enough that scrolled cards read through "AI Usage";
     on this page make it nearly opaque (shared issue reported). */
  :global(.usage-page .nav.solid .nav-bg) {
    background: color-mix(in oklab, var(--bg-grouped, var(--bg)) 94%, transparent);
  }

  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
    padding-bottom: var(--sp-6);
  }
  .stack > :global(.group) {
    margin-bottom: 0;
    margin-top: var(--sp-3);
  }
  .empty {
    padding-top: 15vh;
  }

  .stack :global(.banner) {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 44px;
    padding: var(--sp-2) var(--sp-4);
    border-radius: var(--r-control);
    background: var(--fill-2);
    color: var(--label-2);
    font-size: var(--fs-footnote);
    text-align: left;
  }
  .stack :global(.banner.warn) {
    background: var(--warn-bg);
    color: var(--label);
  }
  .stack :global(.banner.warn > span) {
    flex: 1;
  }

  /* quota */
  .forecast {
    margin-bottom: var(--sp-3);
  }
  .headline {
    margin: 0;
    text-wrap: balance;
  }
  .hsub {
    margin: 4px 0 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.4;
    text-wrap: pretty;
  }
  .rings {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }
  .rings :global(.ringcell) {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: var(--sp-2) 0;
    border-radius: var(--r-inner);
    min-height: 44px;
    text-align: center;
  }
  .ringval {
    display: inline-flex;
    align-items: baseline;
    font-size: 1.45rem;
    line-height: 1;
  }
  .ringval small {
    font-size: 0.62em;
    color: var(--label-2);
    margin-left: 1px;
  }
  .ringval.big {
    font-size: 2rem;
  }
  .ringlbl {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
    margin-top: 2px;
  }
  .ringfc {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    margin-top: -4px;
  }
  .ringsub {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    margin-top: -5px;
  }
  .alertcta {
    display: flex;
    justify-content: center;
    margin-top: var(--sp-3);
  }

  .note {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.45;
  }
  .note :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .note.bad,
  .bad {
    color: var(--bad);
  }
  .warnc {
    color: var(--warn);
  }

  /* codex + buckets */
  .windows {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .win,
  .bucket {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .bucket {
    padding: var(--sp-3) var(--sp-4);
  }
  .bucket + .bucket {
    border-top: 0.5px solid var(--separator);
  }
  .winhead {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: var(--sp-2);
  }
  .winlbl {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .winval {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .winval b {
    font-weight: var(--w-semibold);
  }
  .winsub {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .bar,
  .mbar,
  .fbar {
    position: relative;
    display: block;
    height: 8px;
    border-radius: var(--r-pill);
    background: var(--fill);
    overflow: hidden;
  }
  .fill {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--accent);
    transform-origin: left center;
    transition: transform var(--dur-ui) var(--ease-out, ease);
  }

  /* totals (history + speed) */
  .tots {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-2) var(--sp-5);
    margin: var(--sp-4) 0 var(--sp-3);
  }
  .tot {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .tv {
    font-size: var(--fs-title2);
    line-height: 1.1;
    white-space: nowrap;
  }
  .tl {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .delta {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
    padding-bottom: 2px;
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .slegend {
    display: flex;
    flex-wrap: wrap;
    gap: 6px var(--sp-3);
    margin-top: var(--sp-3);
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .slegend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .slegend i {
    width: 8px;
    height: 8px;
    border-radius: 2px;
  }
  .slegend b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }

  /* what uses it */
  .frow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 60px;
    padding: var(--sp-3) var(--sp-4);
  }
  .frow + .frow {
    border-top: 0.5px solid var(--separator);
  }
  .fmain {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .ftop {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .fl {
    font-size: var(--fs-body);
  }
  .fsub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .fbar {
    height: 4px;
    margin-top: 3px;
  }
  .frow.off .fbar,
  .frow.off .fi {
    opacity: 0.45;
  }
  .fv {
    min-width: 2.6rem;
    text-align: right;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }

  /* chips */
  .ci-icon,
  .fi,
  .ri {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    flex: none;
    border-radius: var(--r-sm);
    background: var(--fill);
    color: var(--label-2);
  }
  .tint-accent {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tint-cool {
    background: color-mix(in srgb, var(--cool) 16%, transparent);
    color: var(--cool);
  }
  .tint-warn {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .tint-good {
    background: var(--good-bg);
    color: var(--good);
  }
  .tint-bad {
    background: var(--bad-bg, color-mix(in srgb, var(--bad) 16%, transparent));
    color: var(--bad);
  }

  /* settings */
  .setrow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 44px;
    margin-bottom: var(--sp-2);
  }
  .setlbl {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-body);
  }
  .setlbl .minor {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .setsub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.35;
  }
  .hint {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--good);
  }
  .sep {
    height: 0.5px;
    background: var(--separator);
    margin: var(--sp-4) 0 var(--sp-2);
  }
  .state {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    margin-left: 6px;
  }

  /* latency strip */
  .strip {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 124px;
    padding-top: 6px;
    touch-action: pan-y;
    cursor: crosshair;
    outline: none;
    border-radius: var(--r-xs);
  }
  .strip:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .grid {
    position: absolute;
    inset: 6px 0 0;
    pointer-events: none;
  }
  .grid span {
    position: absolute;
    left: 0;
    right: 0;
    border-top: 0.5px dashed var(--separator);
    font-size: 10px;
    color: var(--label-3);
    line-height: 1;
    padding-top: 2px;
    text-align: right;
  }
  .grid span.hide {
    display: none;
  }
  .col {
    position: relative;
    flex: 1;
    height: 100%;
    display: flex;
    align-items: flex-end;
  }
  .b {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 3px 3px 1px 1px;
    background: var(--accent);
    opacity: 0.55;
    transform: scaleY(var(--s));
    transform-origin: bottom;
    transition:
      transform 480ms var(--ease-spring, cubic-bezier(0.34, 1.3, 0.64, 1)),
      opacity var(--dur-fast, 160ms) ease;
    animation: rise 520ms var(--ease-spring, cubic-bezier(0.34, 1.3, 0.64, 1)) both;
    animation-delay: calc(var(--i) * 10ms);
  }
  .b.cold {
    background: var(--warn);
  }
  /* failed: full-strength red with a hatch so it reads as "no reply", not a long reply */
  .b.err {
    opacity: 0.9;
    background: repeating-linear-gradient(-45deg, var(--bad) 0 3px, color-mix(in oklab, var(--bad) 45%, var(--surface)) 3px 6px);
    box-shadow: inset 0 0 0 1px var(--bad);
  }
  .col.on .b {
    opacity: 1;
  }
  .col.on::after {
    content: '';
    position: absolute;
    left: 50%;
    bottom: -6px;
    width: 4px;
    height: 4px;
    margin-left: -2px;
    border-radius: 50%;
    background: var(--label);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: scaleY(calc(var(--s) * 0.6));
    }
  }
  :global([data-motion='reduce']) .b {
    animation: none;
    transition: opacity var(--dur-fast, 160ms) ease;
  }
  .legend {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .k {
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: var(--accent);
  }
  .k.cold {
    background: var(--warn);
  }
  .k.err {
    background: repeating-linear-gradient(-45deg, var(--bad) 0 2px, color-mix(in oklab, var(--bad) 45%, var(--surface)) 2px 4px);
    box-shadow: inset 0 0 0 1px var(--bad);
  }
  .stack :global(.callinfo) {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: calc(100% + 2 * var(--sp-2));
    margin: var(--sp-3) calc(-1 * var(--sp-2)) calc(-1 * var(--sp-2));
    padding: var(--sp-2);
    border-top: 0.5px solid var(--separator);
    border-radius: 0 0 var(--r-inner) var(--r-inner);
    min-height: 52px;
    text-align: left;
    color: var(--label-3);
  }
  .ci-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .ci-title {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ci-sub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }

  /* recent rows */
  .stack :global(.rrow),
  .irow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 56px;
    padding: var(--sp-3) var(--sp-4);
    text-align: left;
    color: var(--label-3);
  }
  .stack :global(.rrow + .rrow),
  .irow + :global(*),
  .stack :global(.disclose) {
    border-top: 0.5px solid var(--separator);
  }
  .rmain {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .rtop {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .rt {
    font-size: var(--fs-body);
    color: var(--label);
  }
  .rsum {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .rsub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .rv {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    white-space: nowrap;
  }
  .rv.bad {
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .stack :global(.disclose) {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
    min-height: 44px;
    padding: var(--sp-2) var(--sp-4);
    text-align: left;
  }
  .dl {
    flex: 1;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .dv {
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .chev {
    display: inline-grid;
    color: var(--label-3);
    transition: transform var(--dur-ui, 240ms) var(--ease-out, ease);
  }
  .chev.open {
    transform: rotate(90deg);
  }

  /* per model */
  .stack :global(.mrow) {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 100%;
    padding: var(--sp-3) var(--sp-4);
    text-align: left;
    min-height: 44px;
  }
  .stack :global(.mrow + .mrow) {
    border-top: 0.5px solid var(--separator);
  }
  .mtop {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--label-3);
  }
  .mname {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-body);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .meff {
    margin-left: 6px;
    padding: 1px 6px;
    border-radius: var(--r-pill);
    background: var(--fill);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    vertical-align: 2px;
  }
  .mval {
    font-size: var(--fs-subhead);
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .mval .t-tertiary {
    font-weight: var(--w-regular);
  }
  .mbar {
    height: 6px;
  }
  .msub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .skgroup {
    padding: var(--sp-4);
  }

  /* sheets */
  .sheetbody {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .sheetbody > :global(.group) {
    margin: 0;
  }
  .poolhero {
    display: flex;
    align-items: center;
    gap: var(--sp-5);
  }
  .poolhero p {
    margin: 0 0 4px;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    row-gap: var(--sp-4);
  }
  .stat {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 0 var(--sp-2);
    min-width: 0;
  }
  .stat:not(:nth-child(3n + 1)) {
    border-left: 0.5px solid var(--separator);
    padding-left: var(--sp-3);
  }
  .stat:nth-child(3n + 1) {
    padding-left: 0;
  }
  .sheet-tiles {
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .confirm {
    margin: 0;
    font-size: var(--fs-body);
    color: var(--label-2);
    line-height: 1.45;
  }
</style>
