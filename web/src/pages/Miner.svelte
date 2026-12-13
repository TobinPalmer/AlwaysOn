<!--
  Miner tab: the state machine (orb + one primary control + ••• menu), live/historical hashrate with
  tappable drops (the chart card header is the one way into History), shares/pool + per-device
  (GPU/CPU) tiles, earnings (Today first), thermal guard with draggable limits, coins (swipe +
  long-press), rules summary and a live log tail (tap a line → that moment in the log).
  Every secondary stat follows the orb: nothing claims "mining" while starting/held/failed.
  AI: one header Ask button (ExplainMiner, pre-filled by state) + contextual cards — Log Doctor on
  failure (with its primary fix as the main button), the drop banner's likely cause + Why?, and an
  Optimize nudge when the GPU runs near its limit.
-->
<script module lang="ts">
  // Live samples survive navigation so the Live chart keeps its tail.
  const lv: number[] = [];
  const lt: number[] = [];
  let lastSample = 0;
  // 24 h history cache for the drop counter / banner
  let h24: { at: number; data: import('$lib/types/miner').MinerHistory } | null = null;
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { topic, on } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { runProposed, type ProposedAction } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { duration, money, num, timeOfDay } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import type { MinerHistory, MinerHistoryPoint, MinerLogLine, MinerStatus } from '$lib/types/miner';
  import StateOrb from './miner/StateOrb.svelte';
  import Stepper from './miner/Stepper.svelte';
  import HashChart from './miner/HashChart.svelte';
  import ThermalBar from './miner/ThermalBar.svelte';
  import CoinSheet from './miner/CoinSheet.svelte';
  import CoinRow from './miner/CoinRow.svelte';
  import DropSheet, { dropFromInfo, dropCause, type Cause } from './miner/DropSheet.svelte';
  import ExplainMiner from './miner/ExplainMiner.svelte';
  import { runLogDoctor, doctorHeadline, doctorLine, localDiagnosis } from './miner/doctor';
  import { prefs, CHART_RANGES, type ChartRange } from './miner/prefs.svelte.js';
  import { classify, KIND_COLOR, logTime, NEW_JOB } from './miner/log';
  import { loadInstalled, appName, appIcon } from './miner/apps.svelte.js';
  import { minerCfg, setPowerLimit, GPU_PL } from './miner/configStore.svelte.js';
  import {
    STATE_LABEL,
    unitScale,
    autoHashUnit,
    primaryCoin,
    startStep,
    totalHash,
    detectAnomalies,
    ANOMALY_LABEL,
    ANOMALY_TONE,
    coinColor,
    coinAmt,
    hashFmt,
    joinMeta,
    hmText,
    holdIcon,
    holdText,
    failSummary,
    type Anomaly,
    type Band,
  } from './miner/shared';

  let { params }: PageProps = $props();

  const t = topic<MinerStatus>('miner');
  const m = $derived(t.value);
  const coin = $derived(primaryCoin(m));
  const total = $derived(m ? m.coins.filter((c) => c.device === coin?.device).reduce((s, c) => s + (c.hashrate ?? 0), 0) : 0);
  const unit = $derived(autoHashUnit(total || coin?.hashrate, coin?.display_unit ?? 'TH/s'));
  const unsupported = $derived(caps.known && !caps.has('miner'));
  const aiOn = $derived(!caps.known || caps.has('ai'));

  // ----- live samples
  let liveV = $state<number[]>([...lv]);
  let liveT = $state<number[]>([...lt]);
  $effect(() => {
    if (!m || m.updated_ms === lastSample) return;
    lastSample = m.updated_ms;
    lv.push(m.state === 'mining' ? total : 0);
    lt.push(m.updated_ms);
    if (lv.length > 120) {
      lv.shift();
      lt.shift();
    }
    liveV = [...lv];
    liveT = [...lt];
  });

  // ----- notification haptic when the state changes while the page is open
  let prevState: string | null = null;
  $effect(() => {
    const s = m?.state;
    if (!s) return;
    if (prevState && prevState !== s) {
      if (s === 'mining') haptic('success');
      else if (s === 'failed' || s === 'cooling' || s === 'retrying' || (s === 'paused' && untrack(() => held))) haptic('warning');
    }
    prevState = s;
  });

  // ----- config (limits, rules, auto-start, GPU power cap): the shared store Miner Settings uses, so
  // a thermal-limit drag here can't overwrite a power-limit change made there with a stale copy
  const cfg = $derived(minerCfg.cfg);
  function loadCfg() {
    return minerCfg.load();
  }
  function saveCfg(mut: (c: NonNullable<typeof minerCfg.cfg>) => void) {
    minerCfg.save(mut);
  }

  // ----- history
  let hist = $state<MinerHistory | null>(null);
  let histErr = $state<string | null>(null);
  let histLoading = $state(false);
  let reqId = 0;
  async function loadHist(r: ChartRange) {
    if (r === 'live') return;
    const id = ++reqId;
    histLoading = true;
    histErr = null;
    try {
      const h = await api.get<MinerHistory>('/miner/history', { query: { range: r } });
      if (id !== reqId) return;
      hist = h;
      if (r === '24h') h24 = { at: Date.now(), data: h };
    } catch (e) {
      if (id === reqId) histErr = (e as Error).message;
    } finally {
      if (id === reqId) histLoading = false;
    }
  }
  let day = $state<MinerHistory | null>(h24?.data ?? null);
  async function loadDay(force = false) {
    if (!force && h24 && Date.now() - h24.at < 120e3) {
      day = h24.data;
      return;
    }
    try {
      const d = await api.get<MinerHistory>('/miner/history', { query: { range: '24h' } });
      h24 = { at: Date.now(), data: d };
      day = d;
    } catch {
      /* banner/counter just stay hidden */
    }
  }

  $effect(() => {
    const r = prefs.range;
    loadHist(r);
    if (r === 'live') return;
    // short ranges keep up with the live tail
    const every = r === '1h' ? 30e3 : r === '24h' ? 120e3 : 0;
    if (!every) return;
    const iv = setInterval(() => loadHist(r), every);
    return () => clearInterval(iv);
  });
  $effect(() => {
    loadCfg();
    loadDay();
  });

  const reduceC = $derived(m?.thermal_gpu.reduce_c ?? cfg?.thermal.gpu_reduce_c ?? 85);
  const chart = $derived.by(() => {
    if (prefs.range === 'live') return { values: liveV, times: liveT, anomalies: [] as Anomaly[], points: [] as MinerHistoryPoint[], stepS: 3 };
    if (!hist) return null;
    const pts = hist.points;
    return { values: pts.map((p) => totalHash(p)), times: pts.map((p) => p.ts), anomalies: detectAnomalies(pts, hist.step_s, reduceC), points: pts, stepS: hist.step_s };
  });
  const scale = $derived(unitScale(unit));
  const fmtH = (v: number) => {
    const x = v / scale;
    return x >= 100 ? x.toFixed(0) : x.toFixed(1);
  };
  const bandLabel = (a: Anomaly) => `${ANOMALY_LABEL[a.kind]}, ${timeOfDay(a.start)}, ${a.minutes} min, −${Math.round(a.depth * 100)}%`;
  const bands = $derived<Band[]>(
    chart && chart.values.length > 1
      ? chart.anomalies.map((a) => ({ f0: a.i0 / (chart.values.length - 1), f1: (a.i1 + 1) / (chart.values.length - 1), tone: ANOMALY_TONE[a.kind], label: bandLabel(a) }))
      : [],
  );
  const stats = $derived.by(() => {
    if (!chart || chart.values.length < 2) return null;
    const on = chart.values.filter((v) => v > 0);
    if (!on.length) return { avg: 0, peak: 0, low: 0, up: 0 };
    return { avg: on.reduce((a, b) => a + b, 0) / on.length, peak: Math.max(...on), low: Math.min(...on), up: on.length / chart.values.length };
  });
  // not mining: where the chart stops being "now". The agent has no state-since timestamp, so it's
  // the start of the trailing run of empty samples (or the last sample, if history hasn't caught up
  // yet); HashChart hatches from there to Now with the caption, e.g. "On hold since 2:14 PM".
  const stopTail = $derived.by<{ t: number; label: string; tone?: string } | null>(() => {
    if (!m || m.state === 'mining' || !chart || chart.values.length < 2) return null;
    const v = chart.values;
    let i = v.length;
    while (i > 0 && v[i - 1] <= 0) i--;
    const t = i < v.length ? chart.times[i] : chart.times[v.length - 1];
    const at = timeOfDay(t);
    const isHeld = held && (m.state === 'paused' || m.state === 'stopped');
    const label = isHeld
      ? `On hold since ${at}`
      : m.state === 'failed'
        ? `Crashing since ${at}`
        : m.state === 'starting'
          ? `Off since ${at} · starting now`
          : m.state === 'paused'
            ? `Paused ${at}`
            : m.state === 'cooling'
              ? `Cooling since ${at}`
              : `Stopped ${at}`;
    // amber like the drop bands for an app hold, red for the crash loop, grey otherwise
    return { t, label, tone: isHeld || m.state === 'cooling' ? 'var(--warn)' : m.state === 'failed' ? 'var(--bad)' : undefined };
  });
  const SCOPE: Record<ChartRange, string> = { live: 'this session', '1h': 'this hour', '24h': 'in 24 h', '7d': 'this week', '30d': 'in 30 days' };
  const dropMeta = $derived(chart && chart.anomalies.length ? `${chart.anomalies.length} drop${chart.anomalies.length > 1 ? 's' : ''} ${SCOPE[prefs.range]}` : undefined);

  const dayDrops = $derived(day ? detectAnomalies(day.points, day.step_s, reduceC) : []);
  const recentDrop = $derived.by(() => {
    // only relevant while hashing — in other states the hero already explains why it's down
    if (m?.state !== 'mining') return null;
    const last = dayDrops[dayDrops.length - 1];
    return last && Date.now() - last.end < 45 * 60e3 ? last : null;
  });
  const startOfToday = () => new Date().setHours(0, 0, 0, 0);
  const thermalToday = $derived(dayDrops.filter((a) => a.kind === 'thermal' && a.end >= startOfToday()));

  // ----- drop banner: the recent (or ongoing) drop + its likely cause, same rules as DropSheet
  const dropInfo = $derived(m?.state === 'mining' ? (coin?.hashrate_drop_info ?? null) : null);
  const bannerDrop = $derived.by<{ drop: Anomaly; live: boolean } | null>(() => {
    if (recentDrop) return { drop: recentDrop, live: false };
    if (dropInfo && day) return { drop: dropFromInfo(dropInfo, day.points, day.step_s, reduceC, coin?.id), live: true };
    return null;
  });
  const CAUSE_SHORT: Record<Cause['kind'], string> = {
    thermal: 'Thermal Guard eased off',
    driver: 'Likely a GPU driver reset',
    game: 'A game launched',
    rules: 'Your rules paused it',
    restart: 'The miner restarted',
    pool: 'Pool connection dropped',
    unknown: 'No clear cause in the log',
  };
  function causeText(c: Cause, d: Anomaly) {
    if (c.kind === 'thermal') return d.gpuPeak != null ? `GPU hit ${Math.round(d.gpuPeak)}°, Thermal Guard eased off` : CAUSE_SHORT.thermal;
    if (c.kind === 'restart' && /settings/i.test(c.title)) return 'Restarted for new settings';
    return CAUSE_SHORT[c.kind];
  }
  let dropWhy = $state<{ key: number; text: string; cause: Cause } | null>(null);
  const bannerKey = $derived(bannerDrop?.drop.start ?? null);
  $effect(() => {
    const key = bannerKey;
    if (key == null || untrack(() => dropWhy?.key) === key) return;
    const d = untrack(() => bannerDrop!.drop);
    const ac = new AbortController();
    dropCause(d, { coin: untrack(() => coin?.id), reduceC: untrack(() => reduceC), signal: ac.signal })
      .then((c) => {
        if (!ac.signal.aborted) dropWhy = { key, text: causeText(c, d), cause: c };
      })
      .catch(() => {});
    return () => ac.abort();
  });
  const dropSub = $derived.by(() => {
    const b = bannerDrop;
    if (!b) return '';
    const why = dropWhy?.key === b.drop.start ? dropWhy.text : b.drop.kind === 'thermal' && b.drop.gpuPeak != null ? `GPU hit ${Math.round(b.drop.gpuPeak)}°` : 'Checking the log…';
    return b.live ? joinMeta(`${b.drop.minutes} min so far`, why) : joinMeta(`${b.drop.minutes} min`, why);
  });
  // one-tap remedy for a known cause, right in the banner (real endpoints only)
  const dropCauseNow = $derived(bannerDrop && dropWhy?.key === bannerDrop.drop.start ? dropWhy.cause : null);
  const backupPool = $derived(coin ? (cfg?.coins[coin.id]?.backup_pool ?? null) : null);
  const causeExe = $derived(dropCauseNow?.kind === 'game' ? ([dropCauseNow.body, ...dropCauseNow.evidence.map((e) => e.text)].join(' ').match(/([\w.-]+\.exe)/i)?.[1] ?? null) : null);
  type Remedy = { label: string; run: () => void };
  const remedy = $derived.by<Remedy | null>(() => {
    const c = dropCauseNow;
    if (!c || !coin) return null;
    if (c.kind === 'pool') return backupPool ? { label: 'Switch Pool', run: switchPool } : { label: 'Pool Settings', run: () => coinSettings(coin!.id) };
    if (c.kind === 'thermal' && coin.device === 'gpu') return { label: 'Run Cooler', run: runCooler };
    if (c.kind === 'game' && causeExe && bannerDrop?.live) return { label: closeArm ? 'Tap to Confirm' : `Close ${appName(causeExe)}`, run: closeApp };
    if (c.kind === 'driver') return { label: 'Ask Doctor', run: () => (explainOpen = true) };
    return null;
  });
  /** pool drop: swap to the configured backup pool (the config PUT restarts the coin on it) */
  function switchPool() {
    const id = coin?.id;
    const bp = backupPool;
    if (!id || !bp || !cfg) return;
    const main = cfg.coins[id].pool;
    haptic('medium');
    saveCfg((c) => {
      c.coins[id].pool = bp;
      c.coins[id].backup_pool = main;
    });
    toast.undo(`Switched to ${bp.replace(/^[a-z+]+:\/\//i, '').replace(/:\d+$/, '')}`, () =>
      saveCfg((c) => {
        c.coins[id].pool = main;
        c.coins[id].backup_pool = bp;
      }),
      { icon: 'network' },
    );
  }
  /** thermal drop: step the GPU power cap down 15 W (live, no restart) */
  function runCooler() {
    const cur = cfg?.gpu_oc?.power_limit_w ?? m?.gpu.power_limit_w ?? GPU_PL.max;
    const prev = cfg?.gpu_oc?.power_limit_w ?? null;
    const next = Math.max(GPU_PL.min, Math.round((cur - 15) / GPU_PL.step) * GPU_PL.step);
    haptic('medium');
    setPowerLimit(next, 0);
    toast.undo(`GPU limited to ${next} W`, () => setPowerLimit(prev, 0), { icon: 'bolt' });
  }
  /** a game is still running while hashrate is down: end it (two taps — it isn't undoable) */
  let closeArm = $state(false);
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  async function closeApp() {
    const exe = causeExe;
    if (!exe) return;
    if (!closeArm) {
      closeArm = true;
      haptic('warning');
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => (closeArm = false), 3500);
      return;
    }
    closeArm = false;
    try {
      const r = await api.post<{ killed: number }>('/processes/kill-by-name', { name: exe });
      if (!r.killed) throw new Error(`Couldn't close ${appName(exe)}`);
      haptic('success');
      toast.show(`Closed ${appName(exe)}`, { icon: 'check-circle' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  function openBannerDrop() {
    const b = bannerDrop;
    if (!b) return;
    if (b.live) {
      if (day) openDrop(b.drop, day.points, day.step_s, true);
    } else openDayDrop(b.drop);
  }

  // ----- proactive Optimize nudge (one card at a time: only when no drop banner is showing)
  const optimizeNudge = $derived.by(() => {
    if (!m || m.state !== 'mining' || bannerDrop || !aiOn) return null;
    const gt = m.gpu.temp_c;
    const margin = gt != null ? reduceC - gt : null;
    if (m.earnings.net_daily_usd < 0) return { title: 'Mining costs more than it earns', body: joinMeta(`Net ${money(m.earnings.net_daily_usd)}/day`, 'Lower GPU load to use less power') };
    if (thermalToday.length >= 2) return { title: `Thermal Guard eased off ${thermalToday.length}× today`, body: 'Lower GPU load to run cooler' };
    if (margin != null && margin <= 3) return { title: `GPU ${Math.round(gt!)}°, ${Math.max(0, Math.round(margin))}° under the guard`, body: 'Lower GPU load to run cooler' };
    return null;
  });

  // ----- drop detail sheet
  let dropOpen = $state(false);
  let dropSel = $state<{ drop: Anomaly; points: MinerHistoryPoint[]; stepS: number; live?: boolean } | null>(null);
  function openDrop(drop: Anomaly, points: MinerHistoryPoint[], stepS: number, live = false) {
    dropSel = { drop, points, stepS, live };
    dropOpen = true;
    haptic('tick');
  }
  function openDayDrop(a: Anomaly) {
    if (day) openDrop(a, day.points, day.step_s);
  }

  // Locked In is deliberately separate from starting the miner and defaults off.
  type LockedInStatus = { active: boolean; pending?: boolean; can_enable?: boolean; affected: number; gpu_maximized: boolean; errors: string[] };
  let lockedIn = $state<LockedInStatus | null>(null);
  let lockedInBusy = $state(false);
  let lockedInRequest = 0;
  let lockedInMayCancel = $state(false);
  async function observeLockedInPreparation(request: number) {
    while (request === lockedInRequest && lockedInBusy && !lockedInMayCancel) {
      try {
        const status = await api.get<LockedInStatus>('/miner/locked-in', { timeoutMs: 5000 });
        if (request !== lockedInRequest) return;
        if (status.pending || status.active) { lockedIn = status; lockedInMayCancel = true; return; }
      } catch { /* The request may still be reaching the agent. */ }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  async function refreshLockedIn() {
    if (lockedInBusy) return;
    try { lockedIn = await api.get<LockedInStatus>('/miner/locked-in', { timeoutMs: 60000 }); }
    catch { lockedIn = null; }
  }
  async function setLockedIn(enabled: boolean) {
    if (enabled && lockedInBusy) return;
    const request = ++lockedInRequest;
    lockedInBusy = true;
    if (enabled && lockedIn) {
      lockedInMayCancel = false;
      lockedIn = { ...lockedIn, pending: true, errors: [] };
      void observeLockedInPreparation(request);
    }
    try {
      const result = await api.post<LockedInStatus>('/miner/locked-in', { enabled }, { timeoutMs: 120000 });
      if (request === lockedInRequest) lockedIn = result;
    } catch (e) {
      if (request === lockedInRequest) { toast.error(e); lockedInBusy = false; await refreshLockedIn(); }
    } finally { if (request === lockedInRequest) { lockedInBusy = false; lockedInMayCancel = false; } }
  }
  $effect(() => {
    void refreshLockedIn();
    const timer = setInterval(refreshLockedIn, 5000);
    return () => clearInterval(timer);
  });

  // ----- controls
  let busy = $state<string | null>(null);
  const MINER_REQUEST = { timeoutMs: 95000 };

  function apply(r: MinerStatus | null | undefined) {
    if (r?.coins) t.patch(() => r);
  }
  async function control(verb: 'start' | 'stop' | 'pause' | 'resume', body: Record<string, unknown> = {}) {
    if (busy && !(verb === 'stop' && busy === 'start' && cfg?.cyberghost_on_start)) return;
    busy = verb;
    const optimisticState = ({ start: 'starting', stop: 'stopping', pause: 'paused', resume: 'starting' } as const)[verb];
    // pause / resume: the medium tap lands with the orb's ring morph (both start on this frame)
    const morph = verb === 'pause' || verb === 'resume';
    if (morph) haptic('medium');
    t.patch((v) => ({ ...v, state: optimisticState }));
    try {
      const result = await api.post<MinerStatus>(`/miner/${verb}`, body, MINER_REQUEST);
      apply(result);
      if (!morph && !result.vpn_start_message) haptic(verb === 'start' ? 'success' : 'medium');
    } catch (e) {
      haptic('error');
      toast.error(e);
      throw e;
    } finally {
      if (busy === verb) busy = null;
    }
  }
  const wantedIds = () => (m?.coins ?? []).filter((c) => c.running || c.desired).map((c) => c.id);
  /** Stop is one tap — the undo toast is the safety net. */
  async function stopMining() {
    const prev = wantedIds();
    try {
      await control('stop');
    } catch {
      return;
    }
    toast.undo(
      'Mining stopped',
      () => {
        api
          .post<MinerStatus>('/miner/start', prev.length ? { coins: prev } : {}, MINER_REQUEST)
          .then((r) => {
            apply(r);
            haptic('success');
          })
          .catch((e) => toast.error(e));
      },
      { icon: 'stop' },
    );
  }
  async function restart(id?: string) {
    if (busy) return;
    busy = 'restart';
    haptic('medium');
    try {
      apply(await api.post<MinerStatus>(id ? `/miner/coin/${id}/restart` : '/miner/restart', {}, MINER_REQUEST));
      toast.show('Restarting BzMiner', { icon: 'restart' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  // An external BzMiner (started outside AlwaysOn) is only driven through its API — no log, no crash
  // recovery. Take Over stops it through that API and relaunches the coin under the supervisor.
  // Backend gap: POST /miner/coin/{id}/takeover would do this atomically (and keep the same flags).
  async function takeOver() {
    if (!coin || busy) return;
    const id = coin.id;
    busy = 'takeover';
    haptic('medium');
    try {
      await api.post<MinerStatus>(`/miner/coin/${id}/stop`, {});
      const result = await api.post<MinerStatus>(`/miner/coin/${id}/start`, {}, MINER_REQUEST);
      apply(result);
      if (!result.vpn_start_message) {
        haptic('success');
        toast.success(`AlwaysOn is starting ${coin?.name ?? id.toUpperCase()}`);
      }
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  async function coinVerb(id: string, verb: 'start' | 'stop') {
    const name = m?.coins.find((c) => c.id === id)?.name ?? id.toUpperCase();
    try {
      const result = await api.post<MinerStatus>(`/miner/coin/${id}/${verb}`, {}, MINER_REQUEST);
      apply(result);
      if (verb === 'stop') toast.undo(`${name} stopped`, () => coinVerb(id, 'start'), { icon: 'stop' });
      else if (!result.vpn_start_message) {
        haptic('success');
        toast.success(`Mining ${name}`);
      }
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  // ----- rules hold + "Mine Anyway" override
  const held = $derived(!!m && !m.rules.allowed && !!m.rules.hold_reason);
  /** `rules.override_until_ms` / `rules.override_until_app` (mock; backend gap `POST /miner/override`) */
  const ovr = $derived(m?.rules as { override_until_ms?: number | null; override_until_app?: string | null } | undefined);
  const overrideUntil = $derived(ovr?.override_until_ms ?? null);
  const overrideApp = $derived(ovr?.override_until_app ?? null);
  const overriding = $derived(!!overrideUntil || !!overrideApp);
  // the game holding the miner, by its friendly name + icon ("ELDEN RING", not eldenring.exe)
  const holdExe = $derived(m?.rules.hold_reason?.match(/([\w.-]+\.exe)/i)?.[1] ?? null);
  $effect(() => {
    if (holdExe || overrideApp) loadInstalled();
  });
  const holdApp = $derived(holdExe ? appName(holdExe) : null);
  const holdLine = $derived(holdApp ? `Paused while ${holdApp} runs` : holdText(m?.rules.hold_reason));
  async function mineAnyway(minutes: number | 'app') {
    if (busy) return;
    busy = 'override';
    try {
      apply(await api.post<MinerStatus>('/miner/override', minutes === 'app' ? { until: 'app_exit' } : { minutes }));
      haptic(minutes ? 'success' : 'light');
      toast.show(
        minutes === 'app' ? `Mining until ${holdApp ?? 'the game'} closes` : minutes ? `Mining anyway until ${timeOfDay(Date.now() + minutes * 60e3)}` : 'Following your rules again',
        { icon: minutes ? 'play' : 'shield' },
      );
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  const anywayItems = $derived.by<MenuItem[]>(() => {
    const d = new Date();
    const toMidnight = Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - d.getTime()) / 60e3);
    return [
      { label: 'For 15 Minutes', icon: 'clock', run: () => mineAnyway(15) },
      { label: 'For 1 Hour', icon: 'clock', run: () => mineAnyway(60) },
      ...(holdExe ? [{ label: `Until ${holdApp ?? 'the Game'} Closes`, icon: 'gamepad' as const, run: () => mineAnyway('app') }] : []),
      ...(toMidnight > 75 ? [{ label: 'For the Rest of the Day', icon: 'moon' as const, run: () => mineAnyway(toMidnight) }] : []),
    ];
  });
  let anywayMenu = $state<ReturnType<typeof ContextMenu>>();
  // live countdown while the override runs
  let clock = $state(Date.now());
  $effect(() => {
    if (!overrideUntil) return;
    clock = Date.now();
    const iv = setInterval(() => (clock = Date.now()), 15e3);
    return () => clearInterval(iv);
  });
  const overrideLeft = $derived.by(() => {
    if (!overrideUntil) return null;
    const min = Math.max(1, Math.ceil((overrideUntil - clock) / 60e3));
    return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
  });

  // ----- sheets
  let coinOpen = $state(false);
  let coinId = $state<string | undefined>(undefined);
  let explainOpen = $state(false);
  // deep link: #/miner?sheet=coin&coin=prl
  // (the router drops params on tab roots, so fall back to the initial URL query once)
  const initialQuery = new URLSearchParams(location.hash.split('?')[1] ?? '');
  $effect(() => {
    const sheet = params.sheet ?? initialQuery.get('sheet');
    if (sheet === 'coin') {
      coinId = params.coin ?? initialQuery.get('coin') ?? undefined;
      coinOpen = true;
    }
    else if (sheet === 'explain') explainOpen = true;
  });
  const sheetCoin = $derived(m?.coins.find((c) => c.id === (coinId ?? coin?.id)));
  function openCoin(id: string) {
    coinId = id;
    coinOpen = true;
  }
  const coinSettings = (id: string) => nav.push('miner/config', { section: 'coins', coin: id });

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      haptic('light');
      toast.show(`${what} copied`, { icon: 'copy' });
    } catch {
      toast.error(`Couldn't copy the ${what.toLowerCase()}`);
    }
  }

  // ----- swipeable coin rows (one open at a time)
  let openRow = $state<string | null>(null);
  function coinMenu(id: string): MenuItem[] {
    const c = m?.coins.find((x) => x.id === id);
    if (!c) return [];
    const ready = c.enabled && c.wallet_configured;
    const active = c.running || c.desired;
    const wallet = cfg?.coins[id]?.wallet;
    return [
      ...(ready && !active ? [{ label: `Mine ${c.name}`, icon: 'play' as const, run: () => coinVerb(id, 'start') }] : []),
      ...(active && !c.external ? [{ label: 'Restart', icon: 'restart' as const, run: () => restart(id) }] : []),
      ...(wallet ? [{ label: 'Copy Wallet Address', icon: 'copy' as const, run: () => copy(wallet, 'Wallet address') }] : [{ label: 'Add Wallet', icon: 'key' as const, run: () => coinSettings(id) }]),
      { label: 'Open in Config', icon: 'settings', run: () => coinSettings(id) },
      ...(active ? [{ label: `Stop ${c.name}`, icon: 'stop' as const, destructive: true, run: () => coinVerb(id, 'stop') }] : []),
    ];
  }

  // ----- hero ••• menu (also opened by long-pressing the hero)
  let heroMenu = $state<ReturnType<typeof ContextMenu>>();
  const heroItems = $derived.by<MenuItem[]>(() => {
    if (!m || !coin) return [];
    const s = m.state;
    const items: MenuItem[] = [];
    if (held && !overriding && s !== 'mining') items.push(...anywayItems);
    if (overriding) items.push({ label: 'Follow Rules Again', icon: 'shield', run: () => mineAnyway(0) });
    if ((s === 'mining' || s === 'paused' || s === 'retrying' || s === 'failed') && !coin.external && !(held && s !== 'mining')) items.push({ label: s === 'failed' ? 'Restart Without Changes' : 'Restart', icon: 'restart', run: () => (s === 'failed' ? control('start').catch(() => {}) : restart()) });
    if (s === 'mining' && aiOn) items.push({ label: 'Optimize…', icon: 'wand', run: () => nav.push('miner/optimize') });
    if (coin.pool_url) items.push({ label: 'Copy Pool URL', icon: 'copy', run: () => copy(coin!.pool_url, 'Pool URL') });
    items.push({ label: 'View Log', icon: 'terminal', run: () => nav.push('miner/log') });
    if (held) items.push({ label: 'Edit Rules', icon: 'shield', run: () => nav.push('miner/config', { section: 'rules' }) });
    else items.push({ label: 'Open Settings', icon: 'settings', run: () => nav.push('miner/config') });
    if (s !== 'stopped' && s !== 'stopping' && s !== 'failed') items.push({ label: 'Stop Mining', icon: 'stop', destructive: true, run: stopMining });
    return items;
  });

  // ----- live log tail: the last 4 lines — fetched once, then the miner.log topic stream.
  // (Fetched and streamed lines are merged: a streamed line arriving before the fetch resolves used
  // to drop the fetched history and leave a single line.)
  type TailLine = MinerLogLine & { k: number };
  let tail = $state<TailLine[]>([]);
  let tailKey = 0;
  const lineId = (l: MinerLogLine) => `${l.ts}|${l.coin}|${l.line}`;
  $effect(() => {
    api
      .get<{ lines: MinerLogLine[] }>('/miner/log', { query: { lines: 4 } })
      .then((r) => {
        const have = new Set(tail.map(lineId));
        const older = r.lines.filter((l) => !have.has(lineId(l))).map((l) => ({ ...l, k: ++tailKey }));
        tail = [...older, ...tail].sort((a, b) => a.ts - b.ts || a.k - b.k).slice(-4);
      })
      .catch(() => {});
    return on<MinerLogLine>('miner.log', (l) => {
      tail = [...tail, { ...l, k: ++tailKey }].slice(-4);
    });
  });
  const openLogAt = (l: MinerLogLine) => {
    haptic('tick');
    nav.push('miner/log', { ts: String(l.ts) });
  };

  // ----- starting: elapsed seconds under the stepper
  let now = $state(Date.now());
  let startAt = $state<number | null>(null);
  const starting = $derived(m?.state === 'starting');
  $effect(() => {
    if (!starting) {
      startAt = null;
      return;
    }
    startAt = Date.now() - Math.max(0, (untrack(() => coin?.uptime_s) ?? 0) * 1000);
    now = Date.now();
    const iv = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(iv);
  });
  const elapsed = $derived(starting && startAt != null ? Math.max(0, Math.round((now - startAt) / 1000)) : null);

  // ----- failed: a deterministic read of the log lands in the hero at once (works with AI off or
  // offline), then the AI Log Doctor refines it and proposes the fix
  const failKey = $derived(m?.state === 'failed' ? (coin?.error ?? 'failed') : null);
  let doc = $state<{ key: string; text: string; actions: ProposedAction[]; busy: boolean; err: string | null; local: string | null } | null>(null);
  let docStatus = $state({});
  // crash times from the same log read (supervisor "exited with code" lines) → red ticks on the chart
  let crashTs = $state<number[]>([]);
  $effect(() => {
    if (!failKey) crashTs = [];
  });
  let showRaw = $state(false);
  $effect(() => {
    const key = failKey;
    const ai = aiOn;
    if (!key) return;
    if (untrack(() => doc?.key) === key) return;
    const ac = new AbortController();
    const err0 = untrack(() => coin?.error);
    const cid = untrack(() => coin?.id);
    const restarts = untrack(() => coin?.restarts);
    const d = { key, text: '', actions: [] as ProposedAction[], busy: ai, err: null as string | null, local: localDiagnosis(err0) };
    doc = d;
    docStatus = {};
    tried = [];
    const cur = () => (doc?.key === key ? doc : null);
    (async () => {
      let lines: string[] | undefined;
      try {
        const r = await api.get<{ lines: MinerLogLine[] }>('/miner/log', { query: { lines: 150, ...(cid ? { coin: cid } : {}) }, signal: ac.signal });
        lines = r.lines.map(doctorLine);
        crashTs = r.lines.filter((l) => /exited with code/i.test(l.line)).map((l) => l.ts);
        const x = cur();
        if (x) x.local = localDiagnosis(err0, lines) ?? x.local;
      } catch {
        /* offline: keep the error-only read; the Doctor fetches the log itself */
      }
      if (!ai || ac.signal.aborted) return;
      try {
        await runLogDoctor(
          ac.signal,
          {
            onText: (c) => {
              const x = cur();
              if (x) x.text += c;
            },
            onActions: (a) => {
              const x = cur();
              if (x) x.actions = a;
            },
          },
          { coin: cid, tail: 150, restarts, lines },
        );
        const x = cur();
        if (x) x.busy = false;
      } catch (e) {
        const x = cur();
        if (x) {
          x.busy = false;
          x.err = (e as Error).message;
        }
      }
    })();
    return () => ac.abort();
  });
  // the AI headline replaces the local read only once it has a whole sentence (never a fragment)
  const docHead = $derived(doc ? doctorHeadline(doc.text, !doc.busy) : '');
  const docShown = $derived(docHead || doc?.local || '');
  const docFull = $derived(!!doc && !doc.busy && !!doc.text.trim());
  let docOpen = $state(false);
  // The Doctor's primary fix becomes the single main button: it applies the fix and restarts, then
  // watches the miner topic — "Fixed, first share accepted 12 s after restart" once the coin mines
  // with accepted > 0, or "Still crashing" + the next untried fix if it fails again.
  const isRestart = (a: ProposedAction) => /restart|start/i.test(a.action);
  let tried = $state<string[]>([]);
  const docFix = $derived(doc && !doc.busy ? (doc.actions.find((a) => !a.dangerous && !isRestart(a) && !tried.includes(a.title)) ?? null) : null);
  let fixBusy = $state(false);
  type FixWatch = { title: string; at: number; left: boolean; phase: 'watching' | 'ok' | 'failed'; secs: number };
  let watch = $state<FixWatch | null>(null);
  async function applyFix(a: ProposedAction) {
    if (fixBusy || busy) return;
    fixBusy = true;
    const prev = minerCfg.cfg ? $state.snapshot(minerCfg.cfg) : null;
    try {
      await runProposed(a);
    } catch (e) {
      fixBusy = false;
      haptic('error');
      toast.error(e);
      return;
    }
    tried = [...tried, a.title];
    await minerCfg.load();
    watch = { title: a.title, at: Date.now(), left: false, phase: 'watching', secs: 0 };
    toast.undo(
      `${a.title} applied`,
      () => {
        if (prev) minerCfg.save((c) => Object.assign(c, prev));
        tried = tried.filter((x) => x !== a.title);
        watch = null;
        haptic('light');
      },
      { icon: 'wand' },
    );
    fixBusy = false;
    await control('start').catch(() => {});
  }
  $effect(() => {
    const w = watch;
    if (!w || w.phase !== 'watching' || !m || !coin) return;
    const s = m.state;
    if (s !== 'failed' && !w.left) w.left = true;
    if (s === 'mining' && (coin.accepted ?? 0) > 0) {
      watch = { ...w, phase: 'ok', secs: Math.max(1, Math.round((Date.now() - w.at) / 1000)) };
      haptic('success');
    } else if (s === 'failed' && w.left) {
      watch = { ...w, phase: 'failed' };
      haptic('error');
    } else if (s === 'stopped' || s === 'stopping') watch = null;
  });
  // the confirmation stays a while, then the hero goes back to normal
  $effect(() => {
    if (watch?.phase !== 'ok') return;
    const id = setTimeout(() => (watch = null), 45e3);
    return () => clearTimeout(id);
  });

  // ----- derived display bits
  const step = $derived(startStep(coin));
  const countdown = $derived(
    m?.state === 'cooling' ? (m.thermal.until_ms ?? m.thermal_gpu.until_ms) : m?.state === 'retrying' ? (coin?.next_retry_ms ?? null) : null,
  );
  const countTotal = $derived(m?.state === 'cooling' ? (cfg?.thermal.cooldown_seconds ?? 60) * 1000 : (cfg?.restart.base_seconds ?? 10) * 4000);
  const fail = $derived(m?.state === 'failed' && coin ? failSummary(coin.error, coin.restarts) : null);
  // one latency for the hero subline and the Pool tile (they used to read separately and disagree)
  const latency = $derived(m?.state === 'mining' ? (coin?.latency_ms ?? null) : null);
  const subline = $derived.by(() => {
    if (!m || !coin) return '';
    if (m.vpn_start_message) return m.vpn_start_message;
    if (m.state === 'mining') return joinMeta(coin.pool, latency != null ? `${latency} ms` : null, m.uptime_s != null ? `up ${duration(m.uptime_s)}` : null);
    // held: the rule's end condition ("Resumes when ELDEN RING closes"); the orb already says On Hold
    if (held && (m.state === 'stopped' || m.state === 'paused')) return holdApp ? `Paused for ${holdApp}` : holdLine;
    if (m.state === 'stopped') return coin.wallet_configured ? `Ready to mine ${coin.name} on ${coin.device === 'gpu' ? (m.gpu.name ?? 'the GPU') : 'the CPU'}` : `Add a wallet to start mining`;
    if (m.state === 'paused') return 'Process kept alive — resumes instantly';
    if (m.state === 'starting' || m.state === 'failed') return '';
    return m.message ?? STATE_LABEL[m.state];
  });
  const notMining = $derived(!!m && m.state !== 'mining');
  const isStarting = $derived(m?.state === 'starting');

  // ----- per-device tiles (GPU / CPU): live sensors always, hashrate only while that device mines
  function deviceHash(dev: 'gpu' | 'cpu') {
    const cs = (m?.coins ?? []).filter((c) => c.device === dev && c.running && (c.hashrate ?? 0) > 0);
    if (!cs.length || m?.state !== 'mining') return null;
    const sum = cs.reduce((s, c) => s + (c.hashrate ?? 0), 0);
    const u = autoHashUnit(sum, cs[0].display_unit ?? (dev === 'gpu' ? 'TH/s' : 'kH/s'));
    return { v: sum / unitScale(u), unit: u, names: cs.map((c) => c.symbol).join(' + ') };
  }
  const gpuHash = $derived(deviceHash('gpu'));
  const cpuHash = $derived(deviceHash('cpu'));
  const gpuShort = $derived((m?.gpu.name ?? 'GPU').replace(/^(nvidia|amd|intel)\s+/i, '').replace(/^(geforce|radeon|arc)\s+/i, ''));
  const scrollThermal = () => document.getElementById('thermal')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  // ----- one-time "Drag the marks to adjust" hint on the GPU bar
  const HINT_KEY = 'ao.miner.dragHint';
  let dragHint = $state((() => {
    try {
      return !localStorage.getItem(HINT_KEY);
    } catch {
      return false;
    }
  })());
  function retireHint() {
    if (!dragHint) return;
    dragHint = false;
    try {
      localStorage.setItem(HINT_KEY, '1');
    } catch {
      /* private mode */
    }
  }

  const E = $derived(m?.earnings);
  const priceOf = (id: string) => m?.earnings.price_usd[id] ?? m?.coins.find((c) => c.id === id)?.price_usd ?? null;
  const coinsPer = (usd: number | null | undefined, id: string | undefined) => {
    const p = id ? priceOf(id) : null;
    return usd != null && p ? usd / p : null;
  };
  const todayCoins = $derived(
    m && E
      ? Object.entries(E.today)
          .filter(([, v]) => v != null && v > 0)
          .map(([id, v]) => coinAmt(v, m!.coins.find((c) => c.id === id)?.symbol ?? id.toUpperCase()))
          .join(' + ')
      : '',
  );
  const payout = $derived.by(() => {
    if (!m || !coin) return null;
    const d = m.earnings.by_coin[coin.id];
    if (!d || d.unpaid == null || !d.min_payout) return null;
    const perDay = coinsPer(d.est_daily_usd ?? coin.est_daily_usd, coin.id);
    const f = Math.min(1, d.unpaid / d.min_payout);
    const days = perDay ? Math.max(0, (d.min_payout - d.unpaid) / perDay) : null;
    return { f, unpaid: d.unpaid, min: d.min_payout, usd: d.unpaid_usd, days, symbol: coin.symbol, name: coin.name };
  });
  // Per Week / Per Month / All Time are all-coin USD: the coin line under them only shows an amount
  // when one coin earns (otherwise the symbols), so it never reads as the USD total's equivalent
  const earning = $derived(m ? m.coins.filter((c) => (c.est_daily_usd ?? 0) > 0) : []);
  function perCoins(days: number) {
    if (earning.length === 1) return coinAmt(coinsPer(earning[0].est_daily_usd! * days, earning[0].id), earning[0].symbol);
    return earning.map((c) => c.symbol).join(' + ') || 'Not mining';
  }
  const lifetimeCoins = $derived.by(() => {
    const cs = (m?.coins ?? []).filter((c) => (c.earnings?.lifetime ?? 0) > 0);
    if (cs.length === 1) return coinAmt(cs[0].earnings!.lifetime!, cs[0].symbol);
    return cs.length ? cs.map((c) => c.symbol).join(' + ') : null;
  });
  // the provenance of imported legacy time lives in Earnings › All Time; the card says one plain line
  const freshRun = $derived(m?.state === 'starting' || m?.state === 'failed');

  const TH_LABEL = { normal: 'Normal', reducing: 'Easing Off', cooling: 'Cooling', stopped: 'Stopped' } as const;
  const TH_TONE = { normal: 'good', reducing: 'warn', cooling: 'cool', stopped: 'bad' } as const;

  const rejPct = $derived(coin?.accepted ? ((coin.rejected ?? 0) / Math.max(1, coin.accepted + (coin.rejected ?? 0))) * 100 : null);
  const rejTone = $derived(rejPct == null ? '' : rejPct < 1 ? 'good' : rejPct < 3 ? 'warn' : 'bad');

  async function refresh() {
    await Promise.all([
      api
        .get<MinerStatus>('/miner')
        .then((r) => t.patch(() => r))
        .catch(() => {}),
      loadHist(prefs.range),
      loadCfg(),
      loadDay(true),
    ]);
  }


  const rulesValue = $derived(!m ? '–' : !m.rules.enabled ? 'Off' : overriding ? 'Overridden' : m.rules.allowed ? 'Allowed' : 'On Hold');
  const rulesTone = $derived(!m || !m.rules.enabled ? null : overriding || !m.rules.allowed ? 'warn' : 'good');
  const rulesSub = $derived.by(() => {
    if (!m?.rules.enabled) return 'The miner runs whenever you start it';
    if (held) return holdLine;
    const r = cfg?.rules;
    if (!r) return 'Schedule, idle, power and apps';
    const parts = [
      r.windows.length === 1 ? `${hmText(r.windows[0].start)}–${hmText(r.windows[0].end)}` : r.windows.length ? `${r.windows.length} windows` : null,
      r.require_idle ? `idle ${r.idle_minutes} min` : null,
      r.require_ac_power ? 'plugged in' : null,
      r.pause_processes.length ? `${r.pause_processes.length} app${r.pause_processes.length > 1 ? 's' : ''}` : null,
    ].filter(Boolean) as string[];
    // one line at 393pt next to "● Allowed": the first condition, then a count of the rest
    if (parts.length > 2 || (parts.length === 2 && parts[0].length + parts[1].length > 22)) return joinMeta(parts[0], `${parts.length - 1} more`);
    return parts.length ? joinMeta(...parts) : 'Any time';
  });
</script>

<Page title="Miner" large onrefresh={refresh}>
  {#snippet actions()}
    {#if m && aiOn}<Button variant="plain" round icon="sparkle" label="Ask About My Miner" onclick={() => (explainOpen = true)} />{/if}
    <Button variant="plain" round icon="settings" label="Miner Settings" to="miner/config" />
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="Miner not available" body="This PC doesn't report the miner module. Install BzMiner and enable [miner] in AlwaysOn's config." />
  {:else}
    <div class="stack">
      {#if lockedIn}
        <ListGroup>
          <ListRow title="Locked In" subtitle={lockedIn.pending ? (lockedInMayCancel ? 'Checking apps · tap to cancel' : 'Checking apps…') : lockedIn.active ? `${lockedIn.affected} app processes paused${lockedIn.gpu_maximized ? " · GPU maximum" : ""} · wallet protected` : 'Optional: pause eligible app processes while mining'} icon="power" iconTint="good">
            {#snippet accessory()}
              <Switch checked={Boolean(lockedIn?.active || lockedIn?.pending)} disabled={(lockedInBusy && !lockedInMayCancel) || (!lockedIn?.active && !lockedIn?.pending && (m?.state !== 'mining' || lockedIn?.can_enable === false))} label="Locked In" onchange={setLockedIn} />
            {/snippet}
          </ListRow>
          {#if lockedIn.errors?.length}<ListRow title="Locked In notice" subtitle={lockedIn.errors.join(' · ')} />{/if}
        </ListGroup>
      {/if}
      <!-- ===================================================== hero -->
      <Card stale={t.stale} class="hero-card" label="Miner status" onlongpress={() => heroMenu?.show()}>
        {#if m && coin}
          <div class="hero-top">
            <Pressable class="coin-pill" label="{coin.name} details" onclick={() => openCoin(coin.id)}>
              <span class="cdot" style="background:{coinColor(coin.id)}"></span>{coin.name}<span class="sym">{coin.symbol}</span><Icon name="chevron-right" size={14} />
            </Pressable>
          </div>
          <div class="orb-wrap">
            <StateOrb
              state={m.state}
              value={m.state === 'mining' ? total / scale : null}
              {unit}
              {step}
              until={countdown}
              total={countTotal}
              {held}
              holdIcon={holdIcon(m.rules.hold_reason)}
              holdImg={holdExe ? appIcon(holdExe) : null}
            />
          </div>

          {#if fail}
            <div class="fail" role="alert">
              <b>{fail.title}</b>
              {#if !docShown}<span>{fail.hint}</span>{/if}
              {#if coin.error}
                <button class="disc" aria-expanded={showRaw} aria-controls="fail-raw" onclick={() => (showRaw = !showRaw)}>
                  Details<Icon name="chevron-down" size={13} class={showRaw ? 'up' : ''} />
                </button>
                <!-- height animates via grid rows 0fr → 1fr (instant under reduce-motion) -->
                <div class="raw-wrap" class:open={showRaw} id="fail-raw" inert={!showRaw}>
                  <div class="raw-in"><pre class="raw mono">{coin.error}</pre></div>
                </div>
              {/if}
            </div>
          {:else if subline}
            <p class="subline" class:held-line={held && m.state !== 'mining'}>{subline}</p>
            {#if held && !overriding && m.state !== 'mining'}
              <!-- the rule's end condition as a footnote under the headline, so neither wraps mid-phrase -->
              <p class="held-foot">
                {holdApp ? 'Resumes when it closes' : /profit/i.test(m?.rules.hold_reason ?? '') ? 'Resumes when it pays again' : 'Resumes when your rules allow'}<span class="nw"
                  >{' · '}<button class="link" onclick={() => nav.push('miner/config', { section: 'rules' })}>Rules<Icon name="chevron-right" size={12} /></button></span
                >
              </p>
            {/if}
          {/if}
          {#if m.state === 'starting'}
            <div class="stepper-wrap"><Stepper {step} pool={coin.pool} {elapsed} onlog={() => nav.push('miner/log')} /></div>
            {#if watch?.phase === 'watching'}
              <p class="hint watch"><Icon name="sparkle" size={13} />Applied “{watch.title}” — watching for the first accepted share…</p>
            {/if}
          {/if}
          {#if m.state === 'mining' && watch?.phase === 'ok'}
            <div class="doc ok" role="status">
              <span class="doc-k"><Icon name="check-circle" size={13} />Log Doctor</span>
              <p class="doc-t">Fixed — first share accepted {watch.secs} s after restart</p>
            </div>
          {/if}

          <!-- failed: the diagnosis — the local read of the log first, the AI Doctor's headline once it has
               a whole sentence (tap it for the full write-up); its primary fix is the main button below -->
          {#if fail && doc}
            <div class="doc" aria-live="polite" aria-busy={doc.busy}>
              {#if docShown}
                {#if docFull}
                  <button class="doc-hit" onclick={() => (docOpen = true)} aria-label="Log Doctor: {docShown}. Read the full diagnosis">
                    <span class="doc-k"><Icon name="sparkle" size={13} />Log Doctor</span>
                    {#if watch?.phase === 'failed'}
                      <span class="doc-again">Still crashing after “{watch.title}”.{docFix ? ' Try the next fix:' : ''}</span>
                    {/if}
                    <span class="doc-t clamp">{docShown}</span>
                    <span class="doc-more">More<Icon name="chevron-right" size={12} /></span>
                  </button>
                {:else}
                  <div class="doc-hit static">
                    <span class="doc-k"><Icon name={docHead ? 'sparkle' : 'terminal'} size={13} />{docHead ? 'Log Doctor' : 'From the Log'}</span>
                    {#if watch?.phase === 'failed'}<span class="doc-again">Still crashing after “{watch.title}”.</span>{/if}
                    <span class="doc-t clamp">{docShown}</span>
                    {#if doc.busy}<span class="doc-t muted reading small">Asking the Log Doctor for a fix…</span>
                    {:else if doc.err}<span class="doc-t muted small">Couldn't reach the Log Doctor: {doc.err}</span>{/if}
                  </div>
                {/if}
              {:else if doc.err}
                <span class="doc-k"><Icon name="sparkle" size={13} />Log Doctor</span>
                <p class="doc-t muted">Couldn't diagnose: {doc.err}</p>
              {:else if doc.busy}
                <span class="doc-k"><Icon name="sparkle" size={13} />Log Doctor</span>
                <p class="doc-t muted reading">Reading the last 150 log lines…</p>
              {/if}
            </div>
          {/if}

          <div class="controls">
            {#if m.state === 'mining'}
              <Button variant="tinted" size="lg" icon="pause" full haptic={false} loading={busy === 'pause'} onclick={() => control('pause').catch(() => {})}>Pause</Button>
            {:else if m.state === 'starting'}
              <Button variant="gray" size="lg" icon="close" full loading={busy === 'stop'} onclick={() => control('stop').catch(() => {})}>Cancel</Button>
            {:else if m.state === 'stopping'}
              <Button variant="gray" size="lg" full loading disabled>Stopping…</Button>
            {:else if held && !overriding && (m.state === 'paused' || m.state === 'stopped')}
              <!-- split button: the common 1 h override + a chevron for the other durations -->
              <div class="anyway">
                <ContextMenu bind:this={anywayMenu} items={anywayItems} title="Mine Anyway">
                  <div class="split">
                    <Button size="lg" icon="play" loading={busy === 'override'} onclick={() => mineAnyway(60)}>Mine Anyway · 1 h</Button>
                    <Button size="lg" round icon="chevron-down" label="More durations" haptic="tick" disabled={busy === 'override'} class="split-chev" onclick={() => anywayMenu?.show()} />
                  </div>
                </ContextMenu>
              </div>
            {:else if m.state === 'paused'}
              <Button size="lg" icon="play" full haptic={false} loading={busy === 'resume'} onclick={() => control('resume').catch(() => {})}>Resume</Button>
            {:else if m.state === 'cooling' || m.state === 'retrying'}
              <Button variant="gray" size="lg" icon="stop" full loading={busy === 'stop'} onclick={stopMining}>Stop Mining</Button>
            {:else if m.state === 'failed'}
              <!-- the main button never changes identity under the thumb: "Diagnosing…" (disabled) until the
                   Doctor finishes, then its fix (or Restart). While it reads, "Restart Without Changes" lives in
               the ••• menu so the hero has one obvious action; it joins the hero once the fix lands. -->
              {#if docFix}
                <Button size="lg" icon="wand" full loading={fixBusy} onclick={() => applyFix(docFix!)}>{docFix.title}</Button>
              {:else if doc?.busy}
                <Button size="lg" icon="sparkle" full loading disabled>Diagnosing…</Button>
              {:else}
                <Button size="lg" icon="restart" full loading={busy === 'start'} onclick={() => control('start').catch(() => {})}>Restart Miner</Button>
              {/if}
            {:else if m.can_start}
              <Button size="lg" icon="play" full loading={busy === 'start'} onclick={() => control('start').catch(() => {})}>Start Mining</Button>
            {:else if m.state === 'stopped'}
              <Button variant="tinted" size="lg" icon="settings" full to="miner/config">Set Up Pearl</Button>
            {/if}
            <ContextMenu bind:this={heroMenu} items={heroItems} title={joinMeta(coin.name, held && m.state !== 'mining' ? 'On Hold' : STATE_LABEL[m.state])}>
              <Button variant="gray" size="lg" round icon="ellipsis" label="More miner actions" onclick={() => heroMenu?.show()} />
            </ContextMenu>
          </div>

          {#if m.state === 'failed' && docFix && !doc?.busy}
            <div class="secondary">
              <Button variant="plain" icon="restart" loading={busy === 'start'} onclick={() => control('start').catch(() => {})}>Restart Without Changes</Button>
            </div>
          {/if}

          {#if overriding}
            <p class="hint">
              <span class="ovr">{overrideApp ? `Mining anyway until ${appName(overrideApp)} closes` : `Mining anyway · ${overrideLeft} left`}</span><span class="nw"
                >{' · '}<button class="link" onclick={() => mineAnyway(0)}>Follow Rules</button></span
              >
            </p>
          {:else if m.state === 'cooling' || m.state === 'retrying'}
            <p class="hint">{m.state === 'cooling' ? 'Resumes automatically once the GPU cools down.' : `Restart ${coin.restarts} of ${cfg?.restart.limit ?? 5} — retries with backoff.`}</p>
          {/if}
        {:else}
          <div class="hero-skel">
            <Skeleton w="96px" h="24px" r="12px" />
            <Skeleton w="184px" h="184px" r="50%" />
            <Skeleton w="70%" h="14px" />
            <Skeleton w="100%" h="50px" r="14px" />
          </div>
        {/if}
      </Card>

      <!-- ===================================================== banners -->
      {#if m}
        {#if m.binary_ok === false}
          <div class="banner bad" role="alert">
            <span class="bi"><Icon name="error" size={17} /></span>
            <div class="bt"><b>BzMiner not found</b><span>Check the BzMiner path in Miner Settings.</span></div>
            <button class="bbtn" onclick={() => nav.push('miner/config')}>Fix</button>
          </div>
        {/if}
        {#if coin?.external}
          <div class="banner cool">
            <span class="bi"><Icon name="link" size={17} /></span>
            <div class="bt"><b>Using a miner started outside AlwaysOn</b></div>
            <button class="bbtn" disabled={busy != null} onclick={takeOver}>Take Over</button>
          </div>
        {/if}
        {#if bannerDrop}
          {@const b = bannerDrop}
          <div class="banner warn" class:stacked={!!remedy}>
            <span class="bi"><Icon name="trending-down" size={17} /></span>
            <div class="bt">
              <b>{b.live ? `${Math.round(b.drop.depth * 100)}% below normal · since ${timeOfDay(b.drop.start)}` : `Dipped ${Math.round(b.drop.depth * 100)}% · ${timeOfDay(b.drop.start)}`}</b>
              <span>{dropSub}</span>
            </div>
            <div class="bacts">
              <button class="bbtn" onclick={openBannerDrop}>Why?</button>
              {#if remedy}<button class="bbtn solid" class:armed={closeArm} onclick={remedy.run}>{remedy.label}</button>{/if}
            </div>
          </div>
        {:else if optimizeNudge}
          <div class="banner accent">
            <span class="bi"><Icon name="wand" size={17} /></span>
            <div class="bt"><b>{optimizeNudge.title}</b><span>{optimizeNudge.body}</span></div>
            <button class="bbtn" onclick={() => nav.push('miner/optimize')}>Optimize</button>
          </div>
        {/if}
      {/if}

      <!-- ===================================================== hashrate chart (the one way into History) -->
      <Card title="Hashrate" icon="chart" tint="good" to="miner/history" stale={t.stale} meta={freshRun ? undefined : dropMeta}>
        <div class="seg"><Segmented options={CHART_RANGES} value={prefs.range} onchange={(v) => (prefs.range = v)} size="sm" label="Chart range" /></div>
        {#if m?.state === 'starting'}
          <p class="wait-share"><span class="wdot" aria-hidden="true"></span>Waiting for first share…</p>
        {:else if stats}
          {@const live = prefs.range === 'live'}
          <div class="hstats num">
            <div class:dim={notMining}><span class="k">Average</span><span class="v">{live && notMining ? '—' : fmtH(stats.avg)}</span></div>
            <div class:dim={notMining}><span class="k">Peak</span><span class="v">{live && notMining ? '—' : fmtH(stats.peak)}</span></div>
            <div class:dim={notMining}><span class="k">Low</span><span class="v">{live && notMining ? '—' : fmtH(stats.low)}</span></div>
            {#if m && m.state === 'failed' && coin}
              <!-- the 4th stat tells the failure, not a stale "Mining 100%" next to "crashed 5 times" -->
              <div><span class="k">Crashed</span><span class="v bad">{coin.restarts}×</span></div>
            {:else if m && notMining}
              <div class="dim"><span class="k">Now</span><span class="v off" aria-label="No live hashrate">—</span></div>
            {:else}
              <div><span class="k">Mining</span><span class="v">{Math.round(stats.up * 100)}%</span></div>
            {/if}
          </div>
        {/if}
        {#if chart && chart.values.length > 2}
          <div class="chart" class:loading={histLoading} class:dim={notMining && prefs.range === 'live'} class:stale={notMining && prefs.range !== 'live'}>
            <HashChart
              values={chart.values}
              times={chart.times}
              {unit}
              bands={freshRun ? [] : bands}
              height={172}
              tail={prefs.range === 'live' ? null : stopTail}
              marks={m?.state === 'failed' ? crashTs : []}
              onband={(_, i) => openDrop(chart!.anomalies[i], chart!.points, chart!.stepS)}
            />
          </div>
          {#if chart.anomalies.length && !freshRun}
            <div class="legend">
              {#each [...new Set(chart.anomalies.map((a) => a.kind))] as k}
                <span><i style="background:var(--{ANOMALY_TONE[k]})"></i>{ANOMALY_LABEL[k]}</span>
              {/each}
              <span class="lg-hint">Tap a band for details</span>
            </div>
          {/if}
        {:else if histErr && prefs.range !== 'live'}
          <EmptyState compact icon="warning" title="Couldn't load history" body={histErr}>
            {#snippet action()}<Button size="sm" variant="tinted" onclick={() => loadHist(prefs.range)}>Retry</Button>{/snippet}
          </EmptyState>
        {:else if prefs.range === 'live'}
          <div class="collect"><Skeleton h="150px" r="12px" /><span>{notMining && m ? 'Not mining — no live samples' : 'Collecting live samples…'}</span></div>
        {:else}
          <Skeleton h="172px" r="12px" />
        {/if}
      </Card>

      <!-- ===================================================== tiles: shares, pool + per device -->
      {#if m && coin}
        {@const mining = m.state === 'mining'}
        <div class="stats">
          <Card padding="tight" label="Shares" onclick={() => nav.push('miner/log')} stale={t.stale}>
            <div class="stat">
              <div class="tile-h"><span class="tk">Shares</span><Icon name="check" size={16} /></div>
              {#if isStarting}
                <span class="tv metric off" aria-label="Not yet">—</span>
                <span class="ts">Waiting for a share</span>
              {:else if mining}
                <span class="tv metric">{num(coin.accepted)}</span>
                <span class="ts">{coin.rejected ?? 0} rejected{#if rejPct != null}{' · '}<b class="rej {rejTone}">{rejPct < 1 ? rejPct.toFixed(2) : rejPct.toFixed(1)}%</b>{/if}</span>
              {:else}
                <span class="tv metric off">—</span>
                <span class="ts">Not mining</span>
              {/if}
            </div>
          </Card>
          <Card padding="tight" label="Pool" onclick={() => openCoin(coin.id)} stale={t.stale}>
            <div class="stat">
              <div class="tile-h">
                <span class="tk">Pool</span>
                {#if isStarting}<Badge tone="neutral" dot>Connecting</Badge>
                {:else if mining}<Badge tone={coin.connected ? 'good' : coin.connected === false ? 'bad' : 'neutral'} dot>{coin.connected ? 'Online' : coin.connected === false ? 'Offline' : 'Idle'}</Badge>
                {:else}<Badge tone="neutral" dot>Idle</Badge>{/if}
              </div>
              {#if isStarting}
                <span class="tv metric off" aria-label="Not yet">—</span>
              {:else}
                <span class="tv metric" class:off={latency == null}>{latency ?? '—'}{#if latency != null}<small>ms</small>{/if}</span>
              {/if}
              <span class="ts ell">{coin.pool}</span>
            </div>
          </Card>
          <Card padding="tight" label="{gpuShort}: temperature, fan and power" onclick={scrollThermal} stale={t.stale}>
            <div class="stat">
              <div class="tile-h"><span class="tk ell">{gpuShort}</span><Icon name="gpu" size={16} /></div>
              {#if isStarting && coin.device === 'gpu'}
                <span class="tv metric off" aria-label="Not yet">—</span>
              {:else if gpuHash}
                <span class="tv metric"><NumberRoll value={gpuHash.v} format={hashFmt} label="GPU hashrate" /><small>{gpuHash.unit}</small></span>
              {:else}
                <span class="tv metric off">Idle</span>
              {/if}
              <span class="ts">{joinMeta(m.gpu.temp_c != null ? `${Math.round(m.gpu.temp_c)}°` : null, m.gpu.fan_pct != null ? `fan ${m.gpu.fan_pct}%` : null, m.gpu.power_w != null ? `${Math.round(m.gpu.power_w)} W` : null) || 'No sensor data'}</span>
            </div>
          </Card>
          <Card padding="tight" label="CPU: temperature and hashrate" onclick={scrollThermal} stale={t.stale}>
            <div class="stat">
              <div class="tile-h"><span class="tk">CPU</span><Icon name="cpu" size={16} /></div>
              {#if isStarting && coin.device === 'cpu'}
                <span class="tv metric off" aria-label="Not yet">—</span>
              {:else if cpuHash}
                <span class="tv metric"><NumberRoll value={cpuHash.v} format={hashFmt} label="CPU hashrate" /><small>{cpuHash.unit}</small></span>
              {:else}
                <span class="tv metric off">Idle</span>
              {/if}
              <span class="ts">{joinMeta(m.cpu.temp_c != null ? `${Math.round(m.cpu.temp_c)}°` : null, cpuHash ? cpuHash.names : 'not mining')}</span>
            </div>
          </Card>
        </div>
      {/if}

      <!-- ===================================================== earnings: Today is the hero -->
      {#if m && E}
        {@const est = E.daily_usd_estimate > 0}
        <Card title="Earnings" icon="dollar" tint="good" to="miner/earnings" stale={t.stale} meta={E.price_updated_ms ? `Prices ${timeOfDay(E.price_updated_ms)}` : undefined}>
          <div class="today">
            <span class="k">Today</span>
            <span class="today-v metric">{money(E.today_usd)}</span>
            <span class="cn">{todayCoins || 'Nothing mined yet today'}</span>
          </div>
          <div class="earn3">
            <div>
              <span class="k">Per Week</span>
              <span class="ev num" class:off={!est} class:neg={est && E.net_daily_usd < 0}>{est ? money(E.net_daily_usd * 7) : '—'}</span>
              <span class="cn">{est ? perCoins(7) : 'Not mining'}</span>
            </div>
            <div>
              <span class="k">Per Month</span>
              <span class="ev num" class:off={!est} class:neg={est && E.net_daily_usd < 0}>{est ? money(E.net_daily_usd * 30) : '—'}</span>
              <span class="cn">{est ? perCoins(30) : 'Not mining'}</span>
            </div>
            <div>
              <span class="k">All Time</span>
              <span class="ev num">{money(E.lifetime_usd)}</span>
              <span class="cn">{lifetimeCoins ?? duration(m.total_mining_seconds, 2)}</span>
            </div>
          </div>
          <!-- Per Week / Per Month are net, like the Earnings page's "Now"; the footnote shows the gross
               and the power cost it's net of, so there's only one monthly number on the card -->
          {#if est}<div class="netline num">
            <span>Net of electricity · gross <b>{money(E.daily_usd_estimate)}</b>/day − <b class="neg">{money(E.electricity_daily_usd)}</b> power</span>
          </div>{/if}
          {#if payout}
            <div class="payout">
              <div class="pl num">
                <span class="pk">{payout.name} Unpaid</span>
                <b class="pv">{coinAmt(payout.unpaid, payout.symbol)}</b>
              </div>
              <span class="ps num">{joinMeta(payout.usd != null ? money(payout.usd) : null, `${Math.round(payout.f * 100)}% of ${coinAmt(payout.min, payout.symbol)} payout`)}</span>
              <div class="pbar"><span style="transform:scaleX({payout.f})"></span></div>
              {#if payout.days != null}<span class="peta">{payout.f >= 1 ? 'Payout pending' : `Next payout in about ${payout.days < 1 ? `${Math.max(1, Math.round(payout.days * 24))} h` : `${payout.days.toFixed(1)} days`}`}</span>{/if}
            </div>
          {/if}
          <p class="peta at-foot">Mining {duration(m.total_mining_seconds, 2)} in total</p>
          {#if E.error}<p class="err-line"><Icon name="warning" size={14} />{E.error}</p>{/if}
        </Card>
      {/if}

      <!-- ===================================================== thermal guard -->
      {#if m}
        <div id="thermal">
          <Card title="Thermal Guard" icon="thermometer" tint="cool" stale={t.stale}>
            {#snippet accessory()}
              <span class="th-badge"><Badge tone={TH_TONE[m!.thermal.state]} live={m!.thermal.state !== 'normal'}>{TH_LABEL[m!.thermal.state]}{m!.thermal.state === 'reducing' ? ` · L${m!.thermal.level}` : ''}</Badge></span>
            {/snippet}
            {#if m.thermal.message}<p class="th-msg">{m.thermal.message}</p>{/if}
            <div class="bars">
              <ThermalBar
                label="GPU"
                icon="gpu"
                value={m.gpu.temp_c}
                warnAt={cfg?.thermal.gpu_reduce_c ?? m.thermal_gpu.reduce_c}
                badAt={cfg?.thermal.gpu_stop_c ?? m.thermal_gpu.stop_c}
                detail={m.gpu.name ?? undefined}
                hint={dragHint && !!cfg}
                ondragstart={retireHint}
                onlimits={cfg
                  ? (w, b) =>
                      saveCfg((c) => {
                        c.thermal.gpu_reduce_c = w;
                        c.thermal.gpu_stop_c = b;
                      })
                  : undefined}
              />
              <ThermalBar label="Hotspot" icon="thermometer" value={m.gpu.hotspot_c} max={(m.thermal_gpu.stop_c ?? 90) + 16} />
              {#if m.gpu.mem_temp_c != null}
                <ThermalBar label="Memory" icon="memory" value={m.gpu.mem_temp_c} max={110} />
              {/if}
              <ThermalBar
                label="CPU"
                icon="cpu"
                value={m.cpu.temp_c}
                warnAt={cfg?.thermal.cpu_reduce_c ?? m.thermal_cpu.reduce_c}
                badAt={cfg?.thermal.cpu_stop_c ?? m.thermal_cpu.stop_c}
                ondragstart={retireHint}
                onlimits={cfg
                  ? (w, b) =>
                      saveCfg((c) => {
                        c.thermal.cpu_reduce_c = w;
                        c.thermal.cpu_stop_c = b;
                      })
                  : undefined}
              />
              {#if m.gpu.power_w != null || m.gpu.power_limit_w}
                <!-- live draw is the fill, the configured cap is the draggable handle (live, no restart) -->
                <ThermalBar
                  label="GPU Power"
                  icon="bolt"
                  value={m.gpu.power_w}
                  min={0}
                  max={GPU_PL.max}
                  cap={cfg?.gpu_oc?.power_limit_w ?? null}
                  capMin={GPU_PL.min}
                  capMax={GPU_PL.max}
                  capStep={GPU_PL.step}
                  format={(v) => `${Math.round(v)} W`}
                  oncap={cfg ? (w) => setPowerLimit(w, 0) : undefined}
                />
              {/if}
            </div>
            <p class="foot">
              {#if day}
                {thermalToday.length ? `Eased off ${thermalToday.length}× today, last at ${timeOfDay(thermalToday[thermalToday.length - 1].start)}.` : 'No thermal interventions today.'}
              {/if}
              {cfg ? `Acts after ${cfg.thermal.sustain_seconds} s, resumes ${cfg.thermal.resume_margin_c}° lower.` : ''}
              <button class="link" onclick={() => nav.push('miner/config', { section: 'thermal' })}>More</button>
            </p>
          </Card>
        </div>
      {/if}

      <!-- ===================================================== coins -->
      {#if m}
        <ListGroup header="Pearl">
          {#each m.coins.filter((c) => c.id === 'prl') as c (c.id)}
            <div class="coin-item">
              <CoinRow
                {c}
                open={openRow === c.id}
                menu={coinMenu(c.id)}
                onopenchange={(o) => (openRow = o ? c.id : null)}
                onselect={() => openCoin(c.id)}
                ontoggle={(mine) => coinVerb(c.id, mine ? 'start' : 'stop')}
                onsettings={() => coinSettings(c.id)}
              />
            </div>
          {/each}
        </ListGroup>
      {/if}

      <!-- ===================================================== rules (summary; details live in Config) -->
      {#if m}
        <ListGroup header="Automation">
          <ListRow title="Rules" subtitle={rulesSub} icon="shield" iconTint={held ? 'warn' : 'accent'} to="miner/config" params={{ section: 'rules' }}>
            {#snippet accessory()}
              <span class="rv">{#if rulesTone}<i class="rdot" style="background:var(--{rulesTone})"></i>{/if}{rulesValue}</span>
            {/snippet}
          </ListRow>
          <ListRow title="Start Automatically" subtitle="Resume mining when AlwaysOn starts" icon="power" iconTint="good">
            {#snippet accessory()}<Switch checked={cfg?.auto_start ?? false} disabled={!cfg} label="Start Automatically" onchange={(v) => saveCfg((c) => (c.auto_start = v))} />{/snippet}
          </ListRow>
        </ListGroup>
      {/if}

      <!-- ===================================================== log preview (tap a line → that moment in the log) -->
      {#if m}
        <Card title="Live Log" icon="terminal" tint="neutral" to="miner/log">
          {#if tail.length}
            <div class="tail mono" aria-live="off">
              {#each tail as l (l.k)}
                {@const kind = classify(l)}
                <!-- "new job" chatter is greyed exactly like the full log, so noise never reads as signal -->
                <button class="tl" class:bad={kind === 'bad'} class:warn={kind === 'warn'} style="--k:{kind === 'job' && NEW_JOB.test(l.line) ? 'var(--label-3)' : KIND_COLOR[kind]}" onclick={() => openLogAt(l)} aria-label="Open the log at {timeOfDay(l.ts)}: {l.line}">
                  <span class="tt">{logTime(l.ts)}</span><span class="tc">{l.coin}</span><span class="tx">{l.line}</span>
                </button>
              {/each}
            </div>
          {:else}
            <p class="empty-log">{coin?.external ? 'Logs aren’t available for external sessions.' : 'No output yet — start the miner to see BzMiner’s log.'}</p>
          {/if}
        </Card>
      {/if}
    </div>
  {/if}
</Page>

<CoinSheet bind:open={coinOpen} coin={sheetCoin} onstatus={(r) => t.patch(() => r)} />
{#if m}<ExplainMiner bind:open={explainOpen} {m} {cfg} drops={dayDrops} onDrop={openDayDrop} />{/if}
<DropSheet bind:open={dropOpen} drop={dropSel?.drop ?? null} points={dropSel?.points ?? []} stepS={dropSel?.stepS ?? 30} {unit} coin={coin?.id} {reduceC} live={dropSel?.live} hotspotC={dropSel?.live ? (m?.gpu?.hotspot_c ?? null) : null} />
{#if doc}
  <Sheet bind:open={docOpen} title="Log Doctor" subtitle={fail?.title} detents={['auto', 'large']}>
    <div class="doc-sheet">
      <div class="doc-full surface">{@html md(doc.text)}</div>
      {#if doc.actions.length}
        <div class="doc-chips surface"><ProposalChips actions={doc.actions.filter((a) => !tried.includes(a.title))} bind:status={docStatus} onran={() => haptic('success')} /></div>
      {/if}
      <Button
        variant="tinted"
        icon="terminal"
        full
        onclick={() => {
          docOpen = false;
          nav.push('miner/log', { doctor: '1' });
        }}>Open the Full Log</Button
      >
    </div>
  </Sheet>
{/if}

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
  }
  /* every section uses the one stack gap (ListGroup brings its own bottom margin) */
  .stack > :global(.group) {
    margin-top: 0;
    margin-bottom: 0;
  }
  .wait-share {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .wdot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    animation: wdot 1.4s var(--ease-in-out) infinite;
  }
  @keyframes wdot {
    50% {
      opacity: 0.3;
      transform: scale(0.8);
    }
  }
  :global([data-motion='reduce']) .wdot {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .wdot {
      animation: none;
    }
  }
  /* ----- hero */
  .hero-top {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--sp-2);
  }
  :global(.coin-pill) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    margin: -8px -6px -8px 0;
    padding: 0 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .cdot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .sym {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  :global(.coin-pill) :global(svg) {
    color: var(--label-3);
  }
  .orb-wrap {
    display: grid;
    place-items: center;
    padding: var(--sp-4) 0 var(--sp-2);
  }
  .subline {
    margin: 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    min-height: 1.3em;
  }
  .subline.held-line {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    text-wrap: balance;
  }
  .held-foot {
    margin: -6px 0 0;
    text-align: center;
    text-wrap: balance;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .held-foot .nw {
    white-space: nowrap;
  }
  .held-foot .link {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    vertical-align: baseline;
  }
  .fail {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    text-align: center;
  }
  .fail b {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .fail > span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .disc {
    all: unset;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    min-height: 44px;
    margin: 0;
    padding: 0 8px;
    align-self: center;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .disc :global(svg) {
    transition: transform 200ms var(--ease-out);
  }
  .disc :global(.up) {
    transform: rotate(180deg);
  }
  .disc:focus-visible {
    outline: 2px solid var(--accent);
    border-radius: 8px;
  }
  .raw-wrap {
    display: grid;
    grid-template-rows: 0fr;
    width: 100%;
    opacity: 0;
    transition:
      grid-template-rows 280ms var(--ease-out),
      opacity 200ms var(--ease-out);
  }
  .raw-wrap.open {
    grid-template-rows: 1fr;
    opacity: 1;
  }
  .raw-in {
    min-height: 0;
    overflow: hidden;
  }
  :global([data-motion='reduce']) .raw-wrap {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .raw-wrap {
      transition: none;
    }
  }
  .raw {
    margin: 4px 0 0;
    width: 100%;
    box-sizing: border-box;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--fill-2);
    color: var(--label-2);
    font-size: 12px;
    line-height: 1.45;
    text-align: left;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .stepper-wrap {
    margin-top: var(--sp-2);
    animation: ao-fade-in 300ms var(--ease-out);
  }
  .controls {
    display: flex;
    gap: var(--sp-2);
    margin-top: var(--sp-4);
  }
  .controls > :global(*) {
    min-width: 0;
  }
  /* Button `full` only sets an inline width:100%, so size by role instead: direct buttons share the
     row, the round ••• (inside its ContextMenu wrapper) keeps its size */
  .controls > :global(.btn) {
    flex: 1 1 0;
  }
  .controls > :global(:not(.btn)) {
    flex: none;
  }
  .hint {
    margin: var(--sp-2) 0 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-wrap: balance;
  }
  .hint .nw,
  .hint .ovr {
    color: var(--label-2);
    font-weight: var(--w-semibold);
  }
  .hint .link {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    vertical-align: baseline;
  }
  .controls > .anyway {
    flex: 1 1 0;
    min-width: 0;
  }
  .anyway > :global(.cm-host) {
    display: block;
  }
  /* split button: the two halves read as one pill with a hairline gap */
  .split {
    display: flex;
    gap: 0;
  }
  .split > :global(.btn:first-child) {
    flex: 1 1 0;
    min-width: 0;
    border-start-end-radius: 0;
    border-end-end-radius: 0;
  }
  /* the menu segment: a hairline divider plus a slightly deeper tint so it reads as its own target */
  .split > :global(.split-chev) {
    flex: none;
    width: 52px;
    padding-inline: 0;
    border-start-start-radius: 0;
    border-end-start-radius: 0;
    box-shadow: inset 1px 0 0 color-mix(in srgb, var(--on-accent, #fff) 45%, transparent);
    filter: brightness(0.9);
  }
  .secondary {
    display: flex;
    justify-content: center;
    margin-top: var(--sp-1);
  }
  .hint.watch {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    color: var(--accent);
  }
  .doc {
    margin-top: var(--sp-3);
    padding: 12px 14px;
    border-radius: 14px;
    background: var(--fill-2);
    display: flex;
    flex-direction: column;
    gap: 8px;
    animation: ao-fade-in 300ms var(--ease-out);
  }
  .doc-k {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .doc-t {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label);
  }
  .doc-t.clamp {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }
  /* the whole diagnosis is one button into the sheet (well over 44 pt tall) */
  .doc-hit {
    all: unset;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-height: 44px;
    margin: -12px -14px;
    padding: 12px 14px;
    border-radius: 14px;
    -webkit-tap-highlight-color: transparent;
    transition: background-color 150ms;
  }
  .doc-hit:active {
    background: var(--fill-2);
  }
  .doc-hit.static {
    cursor: default;
  }
  .doc-hit.static:active {
    background: none;
  }
  .doc-t.small {
    font-size: var(--fs-footnote);
  }
  .doc-hit:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .doc-again {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--warn);
  }
  .doc-more {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-height: 22px;
    margin-top: -4px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .doc.ok {
    background: color-mix(in oklch, var(--good) 12%, var(--surface));
  }
  .doc.ok .doc-k {
    color: var(--good);
  }
  .doc-sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-6);
  }
  .doc-full {
    padding: var(--sp-4);
    border-radius: var(--r-card);
    font-size: var(--fs-subhead);
    line-height: 1.45;
  }
  .doc-full :global(p) {
    margin: 0;
  }
  .doc-full :global(p + p),
  .doc-full :global(ul),
  .doc-full :global(ol) {
    margin-top: 8px;
  }
  .doc-full :global(ul),
  .doc-full :global(ol) {
    padding-left: 1.2em;
    margin-bottom: 0;
  }
  .doc-full :global(code) {
    font-size: 0.9em;
  }
  .doc-chips {
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
  }
  .doc-t.muted {
    color: var(--label-3);
  }
  .doc-t.reading {
    animation: doc-breathe 1.6s var(--ease-in-out) infinite;
  }
  @keyframes doc-breathe {
    50% {
      opacity: 0.5;
    }
  }
  :global([data-motion='reduce']) .doc-t.reading {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .doc-t.reading {
      animation: none;
    }
  }
  .hero-skel {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-4);
  }
  /* ----- banners */
  .banner {
    --b: var(--accent);
    display: flex;
    align-items: center;
    gap: 12px;
    padding: var(--sp-3) var(--card-pad, var(--sp-4));
    border-radius: var(--r-card);
    background: color-mix(in srgb, var(--b) 12%, var(--surface));
    color: var(--b);
    animation: ao-fade-in 300ms var(--ease-out);
  }
  .banner.warn {
    --b: var(--warn);
  }
  .banner.bad {
    --b: var(--bad);
  }
  .banner.cool {
    --b: var(--cool);
  }
  .banner.accent {
    --b: var(--accent);
  }
  .bi {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--b);
    background: color-mix(in oklch, var(--b) 20%, transparent);
  }
  .bt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .bt b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    text-wrap: balance;
  }
  .bt span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }
  /* actions stack under the text when there's a one-tap remedy next to Why? */
  .bacts {
    flex: none;
    display: flex;
    gap: 8px;
  }
  .banner.stacked {
    flex-wrap: wrap;
  }
  .banner.stacked .bt {
    flex: 1 1 calc(100% - 42px);
  }
  .banner.stacked .bacts {
    flex: 1 1 100%;
    justify-content: flex-end;
    margin: -4px 0 -6px;
  }
  /* pill in the banner's own tint (not the neutral grey fill); the button itself is 44 pt tall and
     the pill is drawn inside it */
  .bbtn {
    all: unset;
    flex: none;
    cursor: pointer;
    position: relative;
    isolation: isolate;
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    margin: -6px 0;
    padding: 0 14px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--b);
    white-space: nowrap;
    -webkit-tap-highlight-color: transparent;
    transition: transform 150ms var(--ease-out);
  }
  .bbtn::before {
    content: '';
    position: absolute;
    inset: 7px 0;
    z-index: -1;
    border-radius: 999px;
    background: color-mix(in oklch, var(--b) 18%, transparent);
  }
  .bbtn.solid {
    color: var(--surface);
  }
  .bbtn.solid::before {
    background: var(--b);
  }
  .bbtn.solid.armed::before {
    background: var(--bad);
  }
  .bbtn:active {
    transform: scale(0.95);
  }
  .bbtn:focus-visible {
    outline: 2px solid var(--b);
    outline-offset: -4px;
    border-radius: 999px;
  }
  :global([data-theme='light']) .banner.warn {
    --b: color-mix(in oklch, var(--warn) 80%, black);
  }
  /* ----- chart */
  .seg {
    margin-bottom: var(--sp-3);
  }
  .hstats {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
  }
  .hstats div.dim,
  .chart.dim {
    opacity: 0.45;
  }
  .hstats div {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
    transition: opacity 250ms;
  }
  .k {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }
  .hstats .v {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .hstats .v.off {
    color: var(--label-3);
  }
  .hstats .v.bad {
    color: var(--bad);
  }
  .chart {
    transition: opacity 200ms;
  }
  /* not mining: the drawn hashrate is history, not the present — it recedes behind the
     hatched "On hold since …" / "Stopped …" region that runs up to Now */
  .chart.stale {
    opacity: 0.55;
  }
  .chart.loading {
    opacity: 0.6;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 4px var(--sp-3);
    margin-top: var(--sp-2);
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .legend i {
    width: 10px;
    height: 10px;
    border-radius: 3px;
    opacity: 0.6;
  }
  .legend .lg-hint {
    margin-left: auto;
    color: var(--label-3);
  }
  .collect {
    position: relative;
    display: grid;
  }
  .collect > span {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  /* ----- tiles */
  .stats {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--gap);
  }
  .stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    padding: 2px 2px 0;
  }
  .tile-h {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 30px;
    color: var(--label-3);
  }
  .tk {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .tv {
    font-size: var(--fs-title2);
    line-height: 1.1;
    font-weight: var(--w-bold);
  }
  .tv small {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    margin-left: 2px;
  }
  .tv.off {
    color: var(--label-3);
  }
  .ts {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .rej {
    font-weight: var(--w-semibold);
  }
  .rej.good {
    color: var(--good);
  }
  .rej.warn {
    color: var(--warn);
  }
  .rej.bad {
    color: var(--bad);
  }
  .ell {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* ----- earnings */
  .today {
    display: flex;
    flex-direction: column;
    gap: 1px;
    margin-bottom: var(--sp-3);
  }
  .today-v {
    font-size: var(--fs-title2);
    font-weight: var(--w-semibold);
    line-height: 1.15;
    letter-spacing: -0.01em;
  }
  .earn3 {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .earn3 > div {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .ev {
    font-size: var(--fs-body);
    font-weight: var(--w-regular);
    color: var(--label);
  }
  .ev.off {
    color: var(--label-3);
  }
  .ev.neg {
    color: var(--bad);
  }
  .cn {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .netline {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 8px;
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .netline b {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .netline .neg {
    color: var(--bad);
  }
  .sp {
    flex: 1;
  }
  .payout {
    margin-top: var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .pl {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 2px 8px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .pl b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .ps {
    margin-top: -4px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .pbar {
    height: 6px;
    border-radius: 3px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .pbar span {
    display: block;
    height: 100%;
    background: var(--good);
    border-radius: 3px;
    transform-origin: left;
    transition: transform 800ms var(--ease-out);
  }
  .peta {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .at-foot {
    margin: var(--sp-3) 0 0;
  }
  .err-line {
    display: flex;
    gap: 6px;
    align-items: center;
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--warn);
  }
  /* ----- thermal */
  #thermal {
    scroll-margin-top: 80px;
  }
  .th-msg {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .bars {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  /* Card accessories sit flush with the card edge; inset the badge like header value text */
  .th-badge {
    display: inline-flex;
    margin-right: 6px;
  }
  /* ----- rules row accessory */
  .rv {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-body);
    color: var(--label-2);
    white-space: nowrap;
  }
  .rdot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .foot {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
  .link {
    all: unset;
    cursor: pointer;
    color: var(--accent);
    font-weight: var(--w-semibold);
    padding: 12px 2px;
    margin: -12px 0;
  }
  .link:focus-visible {
    outline: 2px solid var(--accent);
    border-radius: 6px;
  }
  /* ----- log preview: sized to its lines (max 4) */
  /* rows keep the 28 px mono rhythm; each one's tap target (opens the log at that line) is grown to
     44 px by a transparent ::after hit-slop that reaches 8 px above and below — into the card
     padding for the first/last rows */
  .tail {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 12.5px;
    line-height: 1.45;
  }
  .tl {
    all: unset;
    box-sizing: border-box;
    position: relative;
    isolation: isolate;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    min-height: 28px;
    padding: 2px 6px;
    margin: 0 -6px;
    animation: tl-in 380ms var(--ease-out);
  }
  .tl::after {
    content: '';
    position: absolute;
    inset: -8px 0;
  }
  .tl::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: 6px;
    transition: background-color 150ms;
  }
  .tl.bad::before {
    background: color-mix(in oklch, var(--k) 10%, transparent);
  }
  .tl:active::before {
    background: var(--fill-2);
  }
  .tl:focus-visible {
    outline: none;
  }
  .tl:focus-visible::before {
    outline: 2px solid var(--accent);
  }
  @keyframes tl-in {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .tl {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .tl {
    animation: none;
  }
  .tc {
    flex: none;
    color: var(--label-3);
    text-transform: uppercase;
  }
  .tt {
    flex: none;
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  /* long lines fade out at the right edge instead of a hard cut */
  .tx {
    flex: 1;
    min-width: 0;
    color: var(--k);
    white-space: nowrap;
    overflow: hidden;
    mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  }
  .empty-log {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
