<!--
  AI Usage: how much quota is left, what's using it, and the one control that changes it.
  Top level: Quota (rings with a one-line run-out/reset caption, the "at today's pace" forecast and its
  actions: switch background AI to another pool until reset, notify before it runs out, low-quota alert),
  Codex windows (% left), History (24 h / 7 d stacked by feature, trend + estimated $), What uses it
  (read-only rows that open the Background AI budget sheet or the feature's settings), a cold-start
  nudge (keep the model warm) and a push to Advanced (reply speed, requests, models, sessions, reset).
  Data: topic `usage.ai` (GET /usage/ai, POST /usage/ai/refresh), the shared usage store
  (GET /ai/status, /ai/settings, /ai/usage/history), topic `automations` + `automations.create`.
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
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { topic, hub } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import type { AgyPool, Automation, AutomationsTopic, UsageAiTopic } from '$lib/types/extras';
  import { coldSecs, coldStartOf, tok } from './assistant/models';
  import {
    BUDGETS,
    POOLS,
    agoShort,
    SERIES,
    SERIES_COLOR,
    THIN,
    approx,
    budgetOf,
    durUntil,
    estCostOf,
    feature,
    featurePerDay,
    fmtPerDay,
    fmtPoolPct,
    fmtUsd,
    forecast,
    hoursText,
    isBackground,
    leadText,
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
    type Forecast,
    type HistBucket,
    type PoolKey,
    type Series,
  } from './assistant/usage';
  import { usageData as U } from './assistant/usage/data.svelte.js';
  import HistoryChart, { describe, type Bar } from './assistant/usage/HistoryChart.svelte';
  import CodexAccounts from './assistant/usage/CodexAccounts.svelte';
  import BudgetSheet from './assistant/usage/BudgetSheet.svelte';
  import AlertSheet, { isLowAlert, isRunoutAlert, poolKeyOf } from './assistant/usage/AlertSheet.svelte';

  let { params }: PageProps = $props();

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
  async function loadAutomations() {
    if (!hasAutomations) return;
    try {
      autoFetched = (await api.get<AutomationsTopic>('/automations')).automations;
    } catch {
      /* the alert rows stay hidden */
    }
  }

  onMount(() => {
    const stop = U.start();
    if (!usageT.value) loadUsage();
    if (!autoT.value) loadAutomations();
    return stop;
  });

  let proxyAccounts = $state<CodexAccounts>();

  async function refresh() {
    const [u] = await Promise.allSettled([api.post<UsageAiTopic>('/usage/ai/refresh'), U.refreshAll(true), loadAutomations(), proxyAccounts?.refresh()]);
    if (u.status === 'fulfilled' && u.value && 'codex' in u.value) {
      fetched = u.value;
      usageErr = null;
    } else if (u.status === 'rejected') toast.error(u.reason);
  }
  const retry = () => {
    usageErr = U.stErr = U.daysErr = null;
    loadUsage();
    U.refreshAll();
  };

  const now = $derived(U.now);
  const st = $derived(U.st);
  const cfg = $derived(U.cfg);
  const recent = $derived(U.recent);

  // ------------------------------------------------------------------ quota + forecast
  const agy = $derived(usage?.antigravity);
  const pools = $derived(POOLS.map((p) => ({ ...p, pool: (agy?.pools?.[p.key] ?? null) as Pool | null })).filter((p) => p.pool));
  const forecasts = $derived<Record<string, Forecast>>(
    Object.fromEntries(pools.map((p) => [p.key, forecast(p.key, p.pool!.remaining_pct, resetAt(p.pool, now), U.hours ? U.hours : [], recent, now)])),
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
      const others = pools.length > 1 && Object.values(forecasts).filter((f) => f.runsOut).length === 1 ? ' The others last until they reset.' : '';
      return {
        title: `At today’s pace, ${runout.label} runs out in ${approx(runout.hoursLeft)}`,
        // the run-out time is said once (here); the subline gives the reset, the ring the shortfall
        sub: `It resets ${resetIn(runout)}.${others}`,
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
  /** One caption per ring: "3h 11m to reset" (calm) or "25m short of reset" (amber/red, run-out pools;
   *  the headline already says when it runs out, so the ring adds how far short of the reset that is). */
  function ringCaption(p: (typeof pools)[number]) {
    const f = forecasts[p.key];
    const left = p.pool!.remaining_pct;
    const ms = resetAt(p.pool, now);
    const d = durUntil(ms, now);
    if (f?.runsOut && Number.isFinite(f.hoursLeft)) {
      const gap = f.resetMs ? (f.resetMs - now) / 3600e3 - f.hoursLeft : null;
      const text = gap != null && gap > 0.05 ? `${hoursText(gap)} short of reset` : d ? `Resets in ${d}` : `Runs out in ${hoursText(f.hoursLeft)}`;
      return { text, color: leftTone(Math.min(left, 34)), warn: true };
    }
    // calm states stay quiet (secondary label); only a run-out warning gets colour, like Battery
    return { text: d ? `${d} to reset` : ms ? resetText(ms, now) : 'Lasts to reset', color: 'var(--label-2)', warn: false };
  }

  let poolOpen = $state(false);
  let poolSel = $state<(typeof POOLS)[number] | null>(null);
  const poolGroup = $derived(poolSel ? agy?.groups?.find((g) => g.name.toLowerCase() === poolSel!.group.toLowerCase()) : undefined);
  function openPool(p: (typeof POOLS)[number]) {
    poolSel = p;
    poolOpen = true;
  }

  // ------------------------------------------------------------------ forecast action: switch background AI
  const EFFORT_RANK: Record<string, number> = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 };
  const bgModel = $derived(U.modelForFeature('briefing'));
  const bgPool = $derived<PoolKey | null>(bgModel ? poolOfModel(bgModel) : null);
  const overrideSupported = $derived(!!cfg && 'background_model' in cfg);
  /** the pool + cheapest model to move background AI to while its own pool runs dry */
  const switchTo = $derived.by(() => {
    if (!runout || !overrideSupported || U.bgOverride || runout.key !== bgPool) return null;
    const alt = pools
      .filter((p) => p.key !== runout.key && !forecasts[p.key]?.runsOut && p.pool!.remaining_pct >= 35)
      .sort((a, b) => (a.key === 'claude_gpt' ? 1 : 0) - (b.key === 'claude_gpt' ? 1 : 0) || b.pool!.remaining_pct - a.pool!.remaining_pct)[0];
    if (!alt) return null;
    const model = U.models.filter((m) => poolOfModel(m.id) === alt.key).sort((a, b) => (EFFORT_RANK[a.effort ?? 'medium'] ?? 1) - (EFFORT_RANK[b.effort ?? 'medium'] ?? 1))[0];
    return model ? { pool: alt, model: model.id } : null;
  });
  let switching = $state(false);
  /** set right after a switch made here: the row turns into an inline confirmation with Undo */
  let justSwitched = $state<{ prev: { background_model: string | null; background_model_until_ms: number | null } } | null>(null);
  async function switchBackground() {
    const s = switchTo;
    if (!s || !runout || !cfg) return;
    switching = true;
    haptic('medium');
    const prev = { background_model: cfg.background_model ?? null, background_model_until_ms: cfg.background_model_until_ms ?? null };
    const ok = await U.saveCfg({ background_model: s.model, background_model_until_ms: runout.resetMs ?? null });
    switching = false;
    if (!ok) return;
    haptic('success');
    justSwitched = { prev };
  }
  async function undoSwitch() {
    const j = justSwitched;
    if (!j) return;
    haptic('light');
    if (await U.saveCfg(j.prev)) justSwitched = null;
  }
  async function switchBack() {
    haptic('medium');
    if (await U.saveCfg({ background_model: null, background_model_until_ms: null }, 'Background AI is back on its usual model')) haptic('success');
  }
  // the confirmation only belongs to the override it confirms
  $effect(() => {
    if (justSwitched && !U.bgOverride) justSwitched = null;
  });
  const clock = (ms: number) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(ms);
  const shortPool = (k: PoolKey) => poolLabel(k).replace(/^Gemini /, '');

  // ------------------------------------------------------------------ forecast action: notify before it runs out
  // One row. Its subtitle is the configured alert, else the smart default the sheet preselects: the pool
  // that runs out first, at the % that is left ~30 min before it does (or the lowest pool under 15%).
  const usageAlerts = $derived((automations ?? []).filter((a) => isLowAlert(a) || isRunoutAlert(a)));
  const alertsOn = $derived(usageAlerts.filter((a) => a.enabled));
  const alertOn = $derived(alertsOn.length > 0);
  /** quota % per hour at the current pace (only for pools that run out before they reset) */
  const pace = $derived<Record<string, number>>(
    Object.fromEntries(Object.values(forecasts).filter((f) => f.runsOut && Number.isFinite(f.hoursLeft) && f.hoursLeft > 0).map((f) => [f.key, f.remaining / f.hoursLeft])),
  );
  /** quota % that is left ~30 min before it runs out at the current pace */
  const runoutPct = $derived(runout && runout.hoursLeft > 0.6 ? Math.max(1, Math.ceil((runout.remaining / runout.hoursLeft) * 0.5)) : null);
  const suggest = $derived.by(() => {
    if (runout && runoutPct != null) return { pool: runout.key as string, pct: runoutPct };
    return tightest ? { pool: tightest.key as string, pct: 15 } : null;
  });
  const notifySub = $derived.by(() => {
    const ofPool = (k: string) => poolLabel(k as PoolKey);
    const at = (k: string, pct: number) => (pace[k] ? `${leadText(pct / pace[k])} before` : `under ${pct}%`);
    if (alertsOn.length) {
      const keys = [...new Set(alertsOn.map(poolKeyOf))];
      const a = alertsOn[0];
      const pct = a.trigger.type === 'metric' ? Number(a.trigger.value) : 15;
      const who = keys.length >= pools.length && pools.length > 1 ? 'All pools' : keys.map(ofPool).join(', ');
      return `${who} · ${keys.length === 1 ? at(keys[0], pct) : `under ${pct}%`}`;
    }
    return suggest ? `${ofPool(suggest.pool)} · ${at(suggest.pool, suggest.pct)}` : 'Pick a pool and a threshold';
  });
  let alertOpen = $state(false);

  // ------------------------------------------------------------------ codex (shown as % left, like the rings)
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
  const hourRows = $derived(U.hourRows);
  const days = $derived(U.days);
  const rangeRows = $derived<HistBucket[]>(range === '24h' ? hourRows.slice(-24) : (days ?? []).slice(-7));
  const prevRows = $derived<HistBucket[] | null>(range === '24h' ? (U.hours && hourRows.length >= 48 ? hourRows.slice(-48, -24) : null) : days && days.length >= 14 ? days.slice(-14, -7) : null);
  const bars = $derived<Bar[]>(rangeRows.map((b) => ({ start_ms: b.start_ms, series: seriesOfBucket(b), calls: b.calls, errors: b.errors })));
  const rangeTot = $derived(sumTally(rangeRows));
  const prevTot = $derived(prevRows ? sumTally(prevRows) : null);
  const delta = $derived(prevTot && prevTot.calls > 0 ? (rangeTot.calls - prevTot.calls) / prevTot.calls : null);
  const trend = $derived.by(() => {
    if (delta == null) return null;
    const pct = Math.abs(Math.round(delta * 100));
    const than = range === '24h' ? 'yesterday' : 'last week';
    if (pct < 5) return { text: `About the same as ${than}`, tone: 'flat' as const };
    return delta < 0 ? { text: `Using ${pct}% less than ${than}`, tone: 'less' as const } : { text: `Using ${pct}% more than ${than}`, tone: 'more' as const };
  });
  const startOfToday = $derived.by(() => {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  });
  const cost = $derived.by(() => {
    if (chartSel != null && rangeRows[chartSel]) {
      const c = estCostOf([rangeRows[chartSel]]);
      return c == null ? null : `Est. ${fmtUsd(c)}`;
    }
    const c = range === '24h' ? estCostOf(hourRows.filter((b) => b.start_ms >= startOfToday)) : estCostOf(rangeRows);
    return c == null ? null : `Est. ${fmtUsd(c)} ${range === '24h' ? 'today' : 'this week'}`;
  });
  const chartLoading = $derived(range === '7d' ? days == null && !U.daysErr : U.hours == null && !st);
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
  const capacityOf = (model: string) => (model ? (forecasts[poolOfModel(model)]?.dailyCapacity ?? null) : null);
  const featRows = $derived(
    Object.entries(perDayMap)
      .map(([id, perDay]) => {
        const model = U.modelForFeature(id);
        const pool = model ? poolOfModel(model) : null;
        return { id, perDay, model, pool, pct: poolPct(perDay, capacityOf(model)) };
      })
      .filter((f) => f.perDay >= 0.05)
      .sort((a, b) => b.perDay - a.perDay),
  );
  // the background features always get a row, so their state is visible even when off
  const featList = $derived.by(() => {
    const rows = [...featRows];
    for (const id of ['briefing', 'anomalies']) {
      if (!rows.some((r) => r.id === id) && cfg) {
        const model = U.modelForFeature(id);
        rows.push({ id, perDay: 0, model, pool: model ? poolOfModel(model) : null, pct: 0 });
      }
    }
    return rows;
  });
  // bars show absolute share (0–100%), matching the labelled number: % of the daily quota when known,
  // otherwise the share of all requests, never scaled to the busiest row
  const totalPerDay = $derived(Math.max(1, featList.reduce((a, f) => a + f.perDay, 0)));
  const barShare = (f: { pct: number | null; perDay: number }) => (f.pct != null ? f.pct / 100 : f.perDay / totalPerDay);
  // the top five (and the background rows, which own the budget) stay visible; the long tail folds
  let featAll = $state(false);
  const featTop = $derived(featList.filter((f, i) => i < 5 || isBackground(f.id)));
  const featShown = $derived(featAll ? featList : featTop);
  const featMore = $derived(featList.length - featTop.length);
  const featMoreText = $derived.by(() => {
    const rest = featList.filter((f) => !featTop.includes(f));
    return rest.length && rest.every((f) => f.pct != null && f.pct < 1) ? '<1% each' : rest.length ? `${fmtPerDay(rest.reduce((a, f) => a + f.perDay, 0))} a day combined` : '';
  });
  const briefingOn = $derived(!!cfg && cfg.briefing_interval_min > 0);
  const isOn = (id: string) => (id === 'briefing' ? briefingOn : id === 'anomalies' ? !!cfg?.anomalies_enabled : true);
  const budget = $derived(budgetOf(cfg));
  const bgAllOff = $derived(!!cfg && !briefingOn && !cfg.anomalies_enabled);
  let budgetOpen = $state(false);
  /** the Background AI sheet row to scroll to and highlight (briefing | anomalies) */
  let budgetFocus = $state<string | null>(null);
  function openBudget(focus: string | null = null) {
    budgetFocus = focus;
    budgetOpen = true;
  }
  /** where each feature is set: its own section of Assistant & Privacy, or the Background AI sheet */
  const FEATURE_SECTION: Record<string, string> = { chat: 'chat-model', command: 'commands', ask: 'explain' };
  function openFeature(id: string) {
    if (isBackground(id) && cfg) return openBudget(id);
    const section = FEATURE_SECTION[id];
    nav.push('settings/ai', section ? { section } : {});
  }

  // ------------------------------------------------------------------ cold-start nudge (keep the model warm)
  const keepWarm = $derived(!!cfg && cfg.warm_per_model > 0 && cfg.warm_keepalive_min >= 120);
  // measured first-words time of the last cold starts: the same value (models.ts coldStartOf) the model
  // sheet quotes, so the two can never disagree; only nudge when it's clearly slower than a warm reply
  const cold = $derived.by(() => {
    const cs = coldStartOf(recent);
    if (!cs || cs.warmMs == null || cs.coldMs - cs.warmMs < 1500) return null;
    const pk = poolOfModel(cs.model);
    return { ...cs, short: pk === 'claude_gpt' ? U.nameOf(cs.model) : poolLabel(pk).replace(/^Gemini /, '') };
  });
  let nudgeLatched = $state(false);
  $effect(() => {
    if (cold && cfg && !keepWarm) nudgeLatched = true;
  });
  const showNudge = $derived(nudgeLatched && !!cold && !!cfg && hasAi);
  async function setKeepWarm(on: boolean) {
    if (!cfg || !cold) return;
    const model = cold.model;
    const ok = await U.saveCfg(on ? { warm_per_model: Math.max(1, cfg.warm_per_model), warm_keepalive_min: 120 } : { warm_keepalive_min: 20 }, on ? `${cold.short} stays warm for 2 hours after each use` : 'Sessions close 20 min after use');
    if (ok && on) {
      haptic('success');
      api.post('/ai/warm', { model }).catch(() => {});
      setTimeout(() => U.loadStatus(), 3000);
    }
  }

  // ------------------------------------------------------------------ deep links (?sheet=pool|budget|alert)
  let linked = false;
  $effect(() => {
    if (linked || !params?.sheet) return;
    const s = params.sheet;
    if (s === 'pool' && pools.length) {
      linked = true;
      openPool(POOLS.find((p) => p.key === (params.pool ?? 'gemini_flash')) ?? POOLS[1]);
    } else if (s === 'budget' && cfg) {
      linked = true;
      openBudget(params.focus === 'briefing' || params.focus === 'anomalies' ? params.focus : null);
    } else if (s === 'alert' && automations && pools.length) {
      linked = true;
      alertOpen = true;
    }
  });

  // ------------------------------------------------------------------ misc
  const updatedMs = $derived(usage?.updated_ms ?? null);
  const offline = $derived(hub.status === 'offline' || hub.status === 'reconnecting');
  const subtitle = $derived(updatedMs ? `${offline ? 'Offline · ' : ''}Quota checked ${agoShort(updatedMs, now)}` : offline ? 'Offline' : undefined);
  const loading = $derived(!usage && !st && !usageErr && !U.stErr);
  const failed = $derived(!usage && !st && (!!usageErr || !!U.stErr) && !loading);

  const aiData = $derived({
    pools: Object.fromEntries(
      pools.map((p) => {
        const f = forecasts[p.key];
        return [p.label, { left_pct: Math.round(p.pool!.remaining_pct), resets: resetText(p.pool!.reset, now) || 'unknown', forecast: f ? (f.runsOut ? `runs out in ${approx(f.hoursLeft)} at the current pace` : 'lasts until reset') : null, daily_capacity_requests: f?.dailyCapacity ? Math.round(f.dailyCapacity) : null }];
      }),
    ),
    per_day_by_feature: featRows.slice(0, 8).map((f) => ({ feature: feature(f.id).label, requests_per_day: Math.round(f.perDay * 10) / 10, pool: f.pool ? poolLabel(f.pool) : null, pct_of_daily_pool: f.pct == null ? null : Math.round(f.pct) })),
    last_7_days: (days ?? []).slice(-7).map((d) => ({ date: d.date, requests: d.calls, failed: d.errors })),
    background_budget: BUDGETS[budget].label,
    briefing_interval_min: cfg?.briefing_interval_min,
    anomalies_enabled: cfg?.anomalies_enabled,
    anomaly_max_per_hour: cfg?.anomaly_max_per_hour,
    auto_throttle_below_pct: cfg?.pause_background_below_pct ?? null,
    codex: codex?.available ? { plan: codex.plan, five_hour_left: 100 - (codex.hourly?.used_percent ?? 0), weekly_left: 100 - (codex.weekly?.used_percent ?? 0) } : 'not available',
  });

  const fmtInt = (n: number) => Math.round(n).toLocaleString();
  const seriesColor = (id: string) => SERIES_COLOR[(SERIES as readonly string[]).includes(id) ? (id as Series) : 'other'];
</script>

<Page title="AI Usage" {subtitle} class="usage-page" onrefresh={allowed ? refresh : undefined}>
  {#if allowed && has('usage')}
    <div class="proxy"><CodexAccounts bind:this={proxyAccounts} /></div>
  {/if}
  {#if !allowed}
    <div class="empty">
      <EmptyState icon="chart" title="Not available" body="This PC’s agent doesn’t report AI usage. Update AlwaysOn on the PC to see quota and requests here." />
    </div>
  {:else if failed}
    <div class="empty">
      <EmptyState icon="warning" tone="bad" title="Couldn’t load usage" body={usageErr ?? U.stErr ?? undefined}>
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
          <div class="forecast">
            <p class="headline t-headline">{headline.title}</p>
            {#if headline.sub}<p class="hsub">{headline.sub}</p>{/if}
          </div>
          <div class="rings">
            {#each pools as p, i (p.key)}
              {@const left = p.pool!.remaining_pct}
              {@const cap = ringCaption(p)}
              <Pressable class="ringcell" onclick={() => openPool(p)} label="{p.label}: {Math.round(left)}% left. {cap.text}. Show models">
                <Ring value={left / 100} size={84} stroke={9} color={leftTone(left)} label="{p.label} {Math.round(left)}% left">
                  <span class="ringin">
                    <span class="ringval metric" style="--d:{i * 60}ms"><NumberRoll value={Math.round(left)} /><small>%</small></span>
                    <span class="ringleft" aria-hidden="true">left</span>
                  </span>
                </Ring>
                <span class="ringlbl">{p.label}</span>
                <span class="ringcap num" class:warn={cap.warn} style="color:{cap.color}">{cap.text}</span>
              </Pressable>
            {/each}
          </div>

          <!-- forecast actions -->
          {#if U.bgOverride || switchTo || (hasAutomations && automations)}
            <div class="actions">
              {#if U.bgOverride && justSwitched}
                {@const until_ = cfg?.background_model_until_ms}
                <div class="act confirm" role="status">
                  <span class="ai tint-good"><Icon name="check" size={15} /></span>
                  <span class="at">
                    <span class="att">Background AI on {poolLabel(poolOfModel(U.bgOverride))}{until_ ? ` until ${clock(until_)}` : ''}</span>
                    <span class="ats">Chat unchanged · {U.nameOf(U.bgOverride)}</span>
                  </span>
                  <Button variant="gray" size="sm" haptic={false} disabled={U.savingCfg} onclick={undoSwitch}>Undo</Button>
                </div>
              {:else if U.bgOverride}
                {@const until_ = cfg?.background_model_until_ms}
                <div class="act">
                  <span class="ai tint-good"><Icon name="check" size={15} /></span>
                  <span class="at">
                    <span class="att">Background AI is on {poolLabel(poolOfModel(U.bgOverride))}</span>
                    <span class="ats num">{until_ ? `Until ${durUntil(until_, now) ? `reset in ${durUntil(until_, now)}` : 'reset'}` : 'Until you switch back'} · {U.nameOf(U.bgOverride)}</span>
                  </span>
                  <Button variant="gray" size="sm" disabled={U.savingCfg} onclick={switchBack}>Switch Back</Button>
                </div>
              {:else if switchTo}
                <Pressable class="act" feedback="highlight" onclick={switchBackground} disabled={switching} label="Switch background AI to {switchTo.pool.label} until {runout?.label} resets">
                  <span class="ai tint-accent"><Icon name="refresh" size={15} /></span>
                  <span class="at">
                    <span class="att">Switch background AI to {switchTo.pool.label}</span>
                    <span class="ats">Until {runout ? shortPool(runout.key) : 'it'} resets · chat unchanged</span>
                  </span>
                  {#if switching}<Spinner size={16} />{:else}<Icon name="chevron-right" size={14} />{/if}
                </Pressable>
              {/if}
              {#if hasAutomations && automations}
                <Pressable class="act" feedback="highlight" onclick={() => (alertOpen = true)} label="Notify me before quota runs out: {notifySub}. {alertOn ? 'On. Edit' : 'Set up'}">
                  <span class="ai tint-{alertOn ? 'good' : 'warn'}"><Icon name={alertOn ? 'bell-ring' : 'bell'} size={15} /></span>
                  <span class="at">
                    <span class="att">Notify me before quota runs out</span>
                    <span class="ats num">{notifySub}</span>
                  </span>
                  {#if alertOn}<span class="aton">On</span>{/if}
                  <Icon name="chevron-right" size={14} />
                </Pressable>
              {/if}
            </div>
          {/if}
        {/if}
      </Card>

      <!-- codex -->
      {#if codexWindows.length}
        <Card title="Codex" icon="terminal" tint="neutral" stale={usageT.value ? usageT.stale : false} meta={codex?.as_of ? `Checked ${agoShort(Date.parse(codex.as_of), now)}` : undefined}>
          {#snippet accessory()}
            {#if codex?.plan}<Badge tone="accent">{codex.plan.toUpperCase()}</Badge>{/if}
          {/snippet}
          <div class="windows">
            {#each codexWindows as x (x.key)}
              {@const left = Math.max(0, 100 - (x.w!.used_percent ?? 0))}
              <div class="win">
                <div class="winhead">
                  <span class="winlbl">{x.label}</span>
                  <span class="winval num"><b style="color:{leftTone(left)}">{Math.round(left)}%</b> left</span>
                </div>
                <div class="bar" role="meter" aria-label="{x.label} left" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(left)}>
                  <span class="fill" style="transform:scaleX({Math.min(1, left / 100)});background:{leftTone(left)}"></span>
                </div>
                {#if x.w!.resets_at_ms}<span class="winsub num">{durUntil(x.w!.resets_at_ms, now) ? `${durUntil(x.w!.resets_at_ms, now)} to reset` : resetText(x.w!.resets_at_ms, now)}</span>{/if}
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
            label="History range"
            size="sm"
          />
          {#if chartLoading}
            <div class="tots"><Skeleton w="72px" h="30px" /><Skeleton w="64px" h="30px" delay={60} /><Skeleton w="48px" h="30px" delay={120} /></div>
            <Skeleton h="170px" r="12px" />
          {:else if range === '7d' && U.daysErr}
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
            </div>
            {#if (trend && !selBar) || cost}
              <div class="subline num">
                {#if trend && !selBar}
                  <span class="trend {trend.tone}"><Icon name={trend.tone === 'less' ? 'trending-down' : trend.tone === 'more' ? 'trending-up' : 'minus'} size={13} />{trend.text}</span>
                {/if}
                {#if cost}<span class="cost">{cost}</span>{/if}
              </div>
            {/if}
            <HistoryChart {bars} mode={range === '24h' ? 'hour' : 'day'} bind:selected={chartSel} />
            <div class="slegend">
              {#each legend as l (l.s)}
                <span><i style="background:{SERIES_COLOR[l.s]}"></i>{seriesLabel(l.s)} <b class="num">{l.n}</b></span>
              {/each}
            </div>
            {#if range === '24h' && U.hours === false}
              <p class="note"><Icon name="info" size={14} /> Based on the last {recent.length} requests. Update AlwaysOn on the PC for a full 24-hour history.</p>
            {/if}
          {/if}
        </Card>

        <!-- what uses it (read-only; background rows open the one budget control) -->
        {#if featList.length}
          <ListGroup header="What uses it" footer={featRows.some((f) => f.pct != null) ? 'Average per day over the last week. Percent is the share of what that model’s quota allows in a day.' : 'Average requests per day over the last week.'}>
            {#each featShown as f (f.id)}
              {@const fm = feature(f.id)}
              {@const bg = isBackground(f.id)}
              {@const on = isOn(f.id)}
              <Pressable class="frow {bg && !on ? 'off' : ''}" feedback="highlight" onclick={() => openFeature(f.id)} label="{fm.label}: {bg && !on ? 'off' : `${fmtPerDay(f.perDay)} requests a day${f.pct != null ? `, ${fmtPoolPct(f.pct)} of the daily ${f.pool ? poolLabel(f.pool) : ''} quota` : ''}`}. {bg ? 'Background AI budget' : 'Settings'}">
                <span class="fi tint-{fm.tint}"><Icon name={fm.icon} size={16} /></span>
                <span class="fmain">
                  <span class="ftop">
                    <span class="fl">{fm.label}</span>
                    {#if bg}<Badge tone="neutral">Auto</Badge>{/if}
                  </span>
                  <span class="fsub num">
                    {#if bg && !on}
                      Off{f.perDay > 0 ? ` · was ${fmtPerDay(f.perDay)} a day` : ''}
                    {:else}
                      {fmtPerDay(f.perDay)} a day{f.model ? ` · ${U.nameOf(f.model)}` : ''}
                    {/if}
                  </span>
                  <span class="fbar" aria-hidden="true"><span class="fill" style="transform:scaleX({Math.max(0.01, Math.min(1, barShare(f)))});background:{seriesColor(f.id)}"></span></span>
                </span>
                {#if !(bg && !on)}
                  <span class="fv num">{f.pct != null ? fmtPoolPct(f.pct) : `${fmtPerDay(f.perDay)}/day`}</span>
                {/if}
                <Icon name="chevron-right" size={14} />
              </Pressable>
            {/each}
            {#if featMore > 0}
              <Pressable class="frow more" feedback="highlight" haptic="select" onclick={() => (featAll = !featAll)} label={featAll ? 'Show less' : `Show ${featMore} more features, ${featMoreText}`}>
                <span class="fmore">{featAll ? 'Show Less' : `Show ${featMore} More`}</span>
                {#if !featAll && featMoreText}<span class="fv num">{featMoreText}</span>{/if}
              </Pressable>
            {/if}
            {#if cfg}
              <Pressable class="frow budget" feedback="highlight" onclick={() => openBudget()} label="Background AI budget: {bgAllOff ? 'Off' : BUDGETS[budget].label}">
                <span class="fi tint-cool"><Icon name="sliders" size={16} /></span>
                <span class="fmain"><span class="fl">Background AI budget</span></span>
                <span class="fv num">{bgAllOff ? 'Off' : BUDGETS[budget].label}</span>
                <Icon name="chevron-right" size={14} />
              </Pressable>
            {/if}
          </ListGroup>
        {:else if !st && !days}
          <div class="skgroup"><Skeleton lines={4} /></div>
        {/if}

        <!-- reply speed: only the actionable outcome; the diagnostics live in Advanced -->
        {#if showNudge && cold && cfg}
          <ListGroup footer={keepWarm ? 'Replies start in about a second. Uses a little memory on the PC, no quota.' : 'Keeps a session loaded for 2 hours after each use. Uses a little memory on the PC, no quota.'}>
            <div class="nudge">
              <span class="fi tint-warn"><Icon name="bolt" size={16} /></span>
              <span class="fmain">
                <span class="fl">{keepWarm ? `${cold.short} stays warm` : `Cold starts take ~${coldSecs(cold.coldMs)}`}</span>
                <span class="fsub">{keepWarm ? 'Instant replies are on.' : `Your last ${cold.n} cold starts averaged ${coldSecs(cold.coldMs)} to first words. Keep ${cold.short} warm?`}</span>
              </span>
              <Switch checked={keepWarm} disabled={U.savingCfg} label="Keep {cold.short} warm" onchange={setKeepWarm} />
            </div>
          </ListGroup>
        {/if}

        <ListGroup>
          <ListRow title="Advanced" subtitle="Reply speed, requests, models and sessions" icon="gauge" iconTint="neutral" chevron to="usage/advanced" />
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
            <span class="ringin">
              <span class="ringval big metric"><NumberRoll value={Math.round(p.remaining_pct)} /><small>%</small></span>
              <span class="ringleft" aria-hidden="true">left</span>
            </span>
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

<BudgetSheet bind:open={budgetOpen} focus={budgetFocus} anomTypical={perDayMap.anomalies ?? 0} capacity={capacityOf(bgModel)} poolName={bgPool ? poolLabel(bgPool) : null} />
<AlertSheet bind:open={alertOpen} pools={pools.map((p) => ({ key: p.key, label: p.label, left: p.pool!.remaining_pct }))} alerts={usageAlerts} {suggest} {pace} onchanged={loadAutomations} />

<style>
  .proxy:not(:empty) { margin-bottom:var(--sp-4); }
  /* The shared nav material is see-through enough that scrolled cards read through "AI Usage";
     on this page make it nearly opaque (shared issue reported). */
  /* Until the shared nav material is thick enough (shared issue), make the collapsed bar opaque here:
     at 94% rows still ghosted through behind the title. Remove once Page's .nav-bg is fixed. */
  :global(.usage-page .nav.solid .nav-bg) {
    background: var(--bg-grouped, var(--bg));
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
    gap: var(--sp-1, 4px);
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
    min-width: 0;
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
  /* "left" under the number, so the rings read the same way as the Codex bars ("77% left") */
  .ringin {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
  }
  .ringleft {
    font-size: var(--fs-caption2);
    font-weight: var(--w-medium, 500);
    color: var(--label-2);
    line-height: 1;
  }
  .ringlbl {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
    margin-top: 2px;
  }
  .ringcap {
    font-size: var(--fs-caption1);
    font-weight: var(--w-medium, 500);
    margin-top: -3px;
    white-space: nowrap;
    letter-spacing: -0.01em;
  }
  .ringcap.warn {
    font-weight: var(--w-semibold);
  }

  /* forecast actions: a short inset list under the rings */
  .actions {
    display: flex;
    flex-direction: column;
    margin: var(--sp-3) calc(-1 * var(--sp-2)) calc(-1 * var(--sp-2));
    border-top: 0.5px solid var(--separator);
  }
  .actions :global(.act) {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 52px;
    padding: var(--sp-2);
    border-radius: var(--r-inner);
    text-align: left;
    color: var(--label-3);
  }
  .actions :global(.act + .act) {
    border-top: 0.5px solid var(--separator);
    border-radius: 0 0 var(--r-inner) var(--r-inner);
  }
  .at {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .att {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ats {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }
  .aton {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  /* inline confirmation after switching background AI: settles in place of the call to action */
  .actions :global(.act.confirm) {
    animation: settle var(--dur-ui, 280ms) var(--ease-out, ease) both;
  }
  .actions :global(.act.confirm .ai) {
    animation: pop 420ms cubic-bezier(0.34, 1.56, 0.64, 1) both;
  }
  @keyframes settle {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }
  @keyframes pop {
    from {
      transform: scale(0.4);
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .actions :global(.act.confirm),
  :global([data-motion='reduce']) .actions :global(.act.confirm .ai) {
    animation: none;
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

  /* history totals */
  .tots {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-2) var(--sp-5);
    margin: var(--sp-4) 0 var(--sp-2);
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
  .subline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 4px var(--sp-3);
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .trend {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .trend.less {
    color: var(--good);
  }
  .trend.more {
    color: var(--warn);
  }
  .cost {
    color: var(--label-3);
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
  .stack :global(.frow),
  .nudge {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 60px;
    padding: var(--sp-3) var(--sp-4);
    text-align: left;
    color: var(--label-3);
  }
  .stack :global(.frow + .frow),
  .stack :global(.frow + .row),
  .stack :global(.frow + *) {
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
    color: var(--label);
  }
  .fsub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .fbar {
    height: 4px;
    margin-top: 3px;
  }
  .stack :global(.frow.off .fbar),
  .stack :global(.frow.off .fi) {
    opacity: 0.45;
  }
  /* text-only accent row (like "Show More" in iOS Settings): no tile, aligned to the row text */
  .stack :global(.frow.more) {
    min-height: 44px;
    padding-left: calc(var(--sp-4) + 30px + var(--sp-3));
  }
  .fmore {
    flex: 1;
    font-size: var(--fs-body);
    color: var(--accent);
  }
  .stack :global(.frow.budget) {
    min-height: 52px;
  }
  .fv {
    min-width: 2.4rem;
    text-align: right;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    white-space: nowrap;
  }

  /* chips */
  .fi,
  .ai {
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
</style>
