<!--
  Miner tab: the state machine (orb + one primary control + ••• menu), live/historical hashrate with
  tappable drops, shares/pool/power/session, earnings (incl. all-time), thermal guard with draggable
  limits, coins (swipe + long-press), rules summary, AI and a live log tail.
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
  import AIButton from '$lib/ui/AIButton.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { topic, on } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import type { ProposedAction } from '$lib/core/ai';
  import { duration, money, num, timeOfDay } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { MinerConfig, MinerConfigSaved, MinerHistory, MinerHistoryPoint, MinerHistoryRange, MinerLogLine, MinerStatus } from '$lib/types/miner';
  import StateOrb from './miner/StateOrb.svelte';
  import Stepper from './miner/Stepper.svelte';
  import HashChart from './miner/HashChart.svelte';
  import ThermalBar from './miner/ThermalBar.svelte';
  import CoinSheet from './miner/CoinSheet.svelte';
  import CoinRow from './miner/CoinRow.svelte';
  import ChooseCoins from './miner/ChooseCoins.svelte';
  import DropSheet, { dropFromInfo } from './miner/DropSheet.svelte';
  import ExplainMiner from './miner/ExplainMiner.svelte';
  import { runLogDoctor, doctorHeadline } from './miner/doctor';
  import { prefs, type ChartRange } from './miner/prefs.svelte';
  import { classify, KIND_COLOR } from './miner/log';
  import {
    STATE_LABEL,
    stateTone,
    unitScale,
    primaryCoin,
    startStep,
    totalHash,
    detectAnomalies,
    ANOMALY_LABEL,
    ANOMALY_TONE,
    coinColor,
    coinAmt,
    digest,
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
  const unit = $derived(coin?.display_unit ?? 'MH/s');
  const total = $derived(m ? m.coins.filter((c) => c.device === coin?.device).reduce((s, c) => s + (c.hashrate ?? 0), 0) : 0);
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

  // ----- config (limits, rules, auto-start)
  let cfg = $state<MinerConfig | null>(null);
  async function loadCfg() {
    try {
      cfg = await api.get<MinerConfig>('/miner/config');
    } catch {
      /* optional; rows fall back to status */
    }
  }
  async function saveCfg(mut: (c: MinerConfig) => void) {
    if (!cfg) return;
    const prev = $state.snapshot(cfg) as MinerConfig;
    const next = structuredClone(prev);
    mut(next);
    cfg = next;
    try {
      const r = await api.put<MinerConfigSaved>('/miner/config', next);
      cfg = r.config;
      if (r.restarted?.length) toast.show(`Restarted ${r.restarted.map((id) => id.toUpperCase()).join(', ')} with new settings`, { icon: 'restart' });
    } catch (e) {
      cfg = prev;
      haptic('error');
      toast.error(e);
    }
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

  // ----- controls
  let busy = $state<string | null>(null);

  function apply(r: MinerStatus | null | undefined) {
    if (r?.coins) t.patch(() => r);
  }
  async function control(verb: 'start' | 'stop' | 'pause' | 'resume', body: Record<string, unknown> = {}) {
    if (busy) return;
    busy = verb;
    const optimisticState = ({ start: 'starting', stop: 'stopping', pause: 'paused', resume: 'starting' } as const)[verb];
    t.patch((v) => ({ ...v, state: optimisticState }));
    try {
      apply(await api.post<MinerStatus>(`/miner/${verb}`, body));
      haptic(verb === 'start' || verb === 'resume' ? 'success' : 'medium');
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
          .post<MinerStatus>('/miner/start', prev.length ? { coins: prev } : {})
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
      apply(await api.post<MinerStatus>(id ? `/miner/coin/${id}/restart` : '/miner/restart', {}));
      toast.show('Restarting BzMiner', { icon: 'restart' });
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
      apply(await api.post<MinerStatus>(`/miner/coin/${id}/${verb}`, {}));
      if (verb === 'stop') toast.undo(`${name} stopped`, () => coinVerb(id, 'start'), { icon: 'stop' });
      else {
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
  /** `rules.override_until_ms` (mock; backend gap `POST /miner/override`) */
  const overrideUntil = $derived((m?.rules as { override_until_ms?: number | null } | undefined)?.override_until_ms ?? null);
  async function mineAnyway(minutes: number) {
    if (busy) return;
    busy = 'override';
    try {
      apply(await api.post<MinerStatus>('/miner/override', { minutes }));
      haptic(minutes ? 'success' : 'light');
      toast.show(minutes ? `Mining anyway until ${timeOfDay(Date.now() + minutes * 60e3)}` : 'Following your rules again', { icon: minutes ? 'play' : 'shield' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }

  // ----- sheets
  let coinOpen = $state(false);
  let coinId = $state<string | undefined>(undefined);
  let chooseOpen = $state(false);
  let explainOpen = $state(false);
  // deep links: #/miner?sheet=coin&coin=prl, #/miner?sheet=coins
  // (the router drops params on tab roots, so fall back to the initial URL query once)
  const initialQuery = new URLSearchParams(location.hash.split('?')[1] ?? '');
  $effect(() => {
    const sheet = params.sheet ?? initialQuery.get('sheet');
    if (sheet === 'coin') {
      coinId = params.coin ?? initialQuery.get('coin') ?? undefined;
      coinOpen = true;
    } else if (sheet === 'coins') chooseOpen = true;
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
    if (held && !overrideUntil) {
      items.push({ label: 'Mine Anyway for 30 Minutes', icon: 'clock', run: () => mineAnyway(30) });
      items.push({ label: 'Mine Anyway for 3 Hours', icon: 'clock', run: () => mineAnyway(180) });
    }
    if (overrideUntil) items.push({ label: 'Follow Rules Again', icon: 'shield', run: () => mineAnyway(0) });
    if ((s === 'mining' || s === 'paused' || s === 'retrying' || s === 'failed') && !coin.external && !held) items.push({ label: 'Restart', icon: 'restart', run: () => restart() });
    items.push({ label: 'Switch Coin…', icon: 'coin', run: () => (chooseOpen = true) });
    if (coin.pool_url) items.push({ label: 'Copy Pool URL', icon: 'copy', run: () => copy(coin!.pool_url, 'Pool URL') });
    items.push({ label: 'Open Log', icon: 'terminal', run: () => nav.push('miner/log') });
    if (held) items.push({ label: 'Edit Rules', icon: 'shield', run: () => nav.push('miner/config', { section: 'rules' }) });
    if (s !== 'stopped' && s !== 'stopping' && s !== 'failed') items.push({ label: 'Stop Mining', icon: 'stop', destructive: true, run: stopMining });
    return items;
  });

  // ----- live log tail: miner.log topic stream (initial lines fetched once)
  type TailLine = MinerLogLine & { k: number };
  let tail = $state<TailLine[]>([]);
  let tailKey = 0;
  $effect(() => {
    let got = false;
    api
      .get<{ lines: MinerLogLine[] }>('/miner/log', { query: { lines: 4 } })
      .then((r) => {
        if (!got) tail = r.lines.map((l) => ({ ...l, k: ++tailKey }));
      })
      .catch(() => {});
    return on<MinerLogLine>('miner.log', (l) => {
      got = true;
      tail = [...tail, { ...l, k: ++tailKey }].slice(-4);
    });
  });

  // ----- starting: elapsed seconds under the stepper
  let now = $state(Date.now());
  let startAt: number | null = null;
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

  // ----- failed: Log Doctor runs automatically and its diagnosis lands in the hero
  const failKey = $derived(m?.state === 'failed' ? (coin?.error ?? 'failed') : null);
  let doc = $state<{ key: string; text: string; actions: ProposedAction[]; busy: boolean; err: string | null } | null>(null);
  let docStatus = $state({});
  let showRaw = $state(false);
  $effect(() => {
    const key = failKey;
    if (!key || !aiOn) return;
    if (untrack(() => doc?.key) === key) return;
    const ac = new AbortController();
    const d = { key, text: '', actions: [] as ProposedAction[], busy: true, err: null as string | null };
    doc = d;
    docStatus = {};
    const cur = () => (doc?.key === key ? doc : null);
    runLogDoctor(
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
      { coin: untrack(() => coin?.id), tail: 150 },
    )
      .then(() => {
        const x = cur();
        if (x) x.busy = false;
      })
      .catch((e: Error) => {
        const x = cur();
        if (x) {
          x.busy = false;
          x.err = e.message;
        }
      });
    return () => ac.abort();
  });
  const docHead = $derived(doc ? doctorHeadline(doc.text) : '');

  // ----- derived display bits
  const step = $derived(startStep(coin));
  const countdown = $derived(
    m?.state === 'cooling' ? (m.thermal.until_ms ?? m.thermal_gpu.until_ms) : m?.state === 'retrying' ? (coin?.next_retry_ms ?? null) : null,
  );
  const countTotal = $derived(m?.state === 'cooling' ? (cfg?.thermal.cooldown_seconds ?? 60) * 1000 : (cfg?.restart.base_seconds ?? 10) * 4000);
  const fail = $derived(m?.state === 'failed' && coin ? failSummary(coin.error, coin.restarts) : null);
  const subline = $derived.by(() => {
    if (!m || !coin) return '';
    if (m.state === 'mining') return [coin.pool, coin.latency_ms != null ? `${coin.latency_ms} ms` : null, m.uptime_s != null ? `up ${duration(m.uptime_s)}` : null].filter(Boolean).join(' · ');
    if (held && (m.state === 'stopped' || m.state === 'paused')) return holdText(m.rules.hold_reason);
    if (m.state === 'stopped') return coin.wallet_configured ? `Ready to mine ${coin.name} on ${coin.device === 'gpu' ? (m.gpu.name ?? 'the GPU') : 'the CPU'}` : `Add a wallet to start mining`;
    if (m.state === 'paused') return 'Process kept alive — resumes instantly';
    if (m.state === 'starting' || m.state === 'failed') return '';
    return m.message ?? STATE_LABEL[m.state];
  });
  const notMining = $derived(!!m && m.state !== 'mining');
  const nowText = $derived(!m ? '' : held ? 'On hold' : STATE_LABEL[m.state]);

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
    return { f, unpaid: d.unpaid, min: d.min_payout, usd: d.unpaid_usd, days, symbol: coin.symbol };
  });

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

  const RANGES: { value: ChartRange; label: string }[] = [
    { value: 'live', label: 'Live' },
    { value: '1h', label: '1H' },
    { value: '24h', label: '24H' },
    { value: '7d', label: '7D' },
    { value: '30d', label: '30D' },
  ];
  const histRange = $derived<MinerHistoryRange>(prefs.range === 'live' ? '1h' : prefs.range);

  const rulesValue = $derived(!m ? '–' : !m.rules.enabled ? 'Off' : overrideUntil ? 'Overridden' : m.rules.allowed ? 'Allow mining now' : 'On hold');
  const rulesSub = $derived.by(() => {
    if (!m?.rules.enabled) return 'The miner runs whenever you start it';
    if (held) return holdText(m.rules.hold_reason);
    const r = cfg?.rules;
    if (!r) return 'Schedule, idle, power and apps';
    const parts = [
      r.windows.length === 1 ? `${hmText(r.windows[0].start)}–${hmText(r.windows[0].end)}` : r.windows.length ? `${r.windows.length} windows` : null,
      r.require_idle ? `idle ${r.idle_minutes} min` : null,
      r.require_ac_power ? 'plugged in' : null,
      r.pause_processes.length ? `${r.pause_processes.length} app${r.pause_processes.length > 1 ? 's' : ''}` : null,
    ].filter(Boolean);
    return parts.length ? parts.join(' · ') : 'Any time';
  });
</script>

<Page title="Miner" large onrefresh={refresh}>
  {#snippet actions()}
    {#if m}<AIButton context={{ topic: 'miner', title: 'Miner', data: digest(m) }} question="Explain my miner right now" />{/if}
    <Button variant="plain" round icon="settings" label="Miner Settings" to="miner/config" />
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="Miner not available" body="This PC doesn't report the miner module. Install BzMiner and enable [miner] in AlwaysOn's config." />
  {:else}
    <div class="stack">
      <!-- ===================================================== hero -->
      <Card stale={t.stale} class="hero-card" label="Miner status" onlongpress={() => heroMenu?.show()}>
        {#if m && coin}
          <div class="hero-top">
            <Badge tone={held ? 'warn' : stateTone(m.state)} live={m.state === 'mining'}>{held && m.state !== 'mining' ? 'On Hold' : STATE_LABEL[m.state]}</Badge>
            <Pressable class="coin-pill" label="{coin.name} details" onclick={() => openCoin(coin.id)}>
              <span class="cdot" style="background:{coinColor(coin.id)}"></span>{coin.name}<span class="sym">{coin.symbol}</span><Icon name="chevron-right" size={14} />
            </Pressable>
          </div>
          <div class="orb-wrap">
            <StateOrb state={m.state} value={m.state === 'mining' ? total / scale : null} {unit} {step} until={countdown} total={countTotal} {held} holdIcon={holdIcon(m.rules.hold_reason)} />
          </div>

          {#if fail}
            <div class="fail" role="alert">
              <b>{fail.title}</b>
              <span>{fail.hint}</span>
              {#if coin.error}
                <button class="disc" aria-expanded={showRaw} onclick={() => (showRaw = !showRaw)}>
                  Details<Icon name="chevron-down" size={13} class={showRaw ? 'up' : ''} />
                </button>
                {#if showRaw}<pre class="raw mono">{coin.error}</pre>{/if}
              {/if}
            </div>
          {:else if subline}
            <p class="subline" class:held-line={held}>{subline}</p>
          {/if}
          {#if m.state === 'starting'}
            <div class="stepper-wrap"><Stepper {step} pool={coin.pool} {elapsed} /></div>
          {/if}

          <div class="controls">
            {#if m.state === 'mining'}
              <Button variant="tinted" size="lg" icon="pause" full loading={busy === 'pause'} onclick={() => control('pause').catch(() => {})}>Pause</Button>
            {:else if m.state === 'starting'}
              <Button variant="gray" size="lg" icon="close" full loading={busy === 'stop'} onclick={() => control('stop').catch(() => {})}>Cancel</Button>
            {:else if m.state === 'stopping'}
              <Button variant="gray" size="lg" full loading disabled>Stopping…</Button>
            {:else if held && !overrideUntil && (m.state === 'paused' || m.state === 'stopped')}
              <Button size="lg" icon="play" full loading={busy === 'override'} onclick={() => mineAnyway(60)}>Mine Anyway · 1 h</Button>
            {:else if m.state === 'paused'}
              <Button size="lg" icon="play" full loading={busy === 'resume'} onclick={() => control('resume').catch(() => {})}>Resume</Button>
            {:else if m.state === 'cooling' || m.state === 'retrying'}
              <Button variant="gray" size="lg" icon="stop" full loading={busy === 'stop'} onclick={stopMining}>Stop Mining</Button>
            {:else if m.state === 'failed'}
              <Button size="lg" icon="restart" full loading={busy === 'start'} onclick={() => control('start').catch(() => {})}>Try Again</Button>
              {#if aiOn}<Button variant="tinted" size="lg" icon="sparkle" full onclick={() => nav.push('miner/log', { doctor: '1' })}>Diagnose with AI</Button>{/if}
            {:else if m.can_start}
              <Button size="lg" icon="play" full loading={busy === 'start'} onclick={() => control('start').catch(() => {})}>Start Mining</Button>
            {:else if m.state === 'stopped'}
              <Button variant="tinted" size="lg" icon="settings" full to="miner/config">Set Up a Coin</Button>
            {/if}
            {#if m.state !== 'failed'}
              <ContextMenu bind:this={heroMenu} items={heroItems} title="{coin.name} · {STATE_LABEL[m.state]}">
                <Button variant="gray" size="lg" round icon="ellipsis" label="More miner actions" onclick={() => heroMenu?.show()} />
              </ContextMenu>
            {/if}
          </div>

          {#if fail && aiOn && doc}
            <div class="doc" aria-live="polite">
              <span class="doc-k"><Icon name="sparkle" size={13} />Log Doctor</span>
              {#if doc.err}
                <p class="doc-t muted">Couldn't diagnose: {doc.err}</p>
              {:else if docHead}
                <p class="doc-t">{docHead}</p>
              {:else}
                <div class="doc-skel"><Skeleton w="92%" h="12px" /><Skeleton w="64%" h="12px" /></div>
              {/if}
              {#if doc.actions.length}
                <ProposalChips actions={doc.actions} bind:status={docStatus} onran={() => haptic('success')} />
              {/if}
            </div>
          {/if}

          {#if overrideUntil}
            <p class="hint">
              Mining anyway until {timeOfDay(overrideUntil)} ·
              <button class="link" onclick={() => mineAnyway(0)}>Follow Rules</button>
            </p>
          {:else if held && m.state !== 'mining'}
            <p class="hint">
              Resumes on its own once your rules allow it ·
              <button class="link" onclick={() => nav.push('miner/config', { section: 'rules' })}>Rules</button>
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
            <Icon name="error" size={20} />
            <div class="bt"><b>BzMiner not found</b><span>Check the BzMiner path in Miner Settings.</span></div>
            <button class="bbtn" onclick={() => nav.push('miner/config')}>Fix</button>
          </div>
        {/if}
        {#if coin?.external}
          <div class="banner cool">
            <Icon name="link" size={20} />
            <div class="bt"><b>Adopted external session</b><span>A BzMiner AlwaysOn didn't launch (like the old pearl script). It's controlled through its API — logs and restarts aren't available.</span></div>
          </div>
        {/if}
        {#if recentDrop || coin?.hashrate_drop}
          {@const info = coin?.hashrate_drop_info}
          <div class="banner warn">
            <Icon name="trending-down" size={20} />
            <div class="bt">
              {#if recentDrop}
                <b>Hashrate dipped {Math.round(recentDrop.depth * 100)}% at {timeOfDay(recentDrop.start)}</b>
                <span>{recentDrop.minutes} min · {recentDrop.kind === 'thermal' ? `GPU reached ${Math.round(recentDrop.gpuPeak ?? 0)}°` : 'temperatures normal'}</span>
              {:else}
                <b>Hashrate is {info ? `${Math.round(info.pct)}% below normal` : 'dropping'}</b>
                <span>{info ? `Since ${timeOfDay(info.since_ms)} · baseline ${fmtH(info.baseline)} ${unit}` : 'Well below its recent average.'}</span>
              {/if}
            </div>
            {#if recentDrop}<button class="bbtn" onclick={() => openDayDrop(recentDrop!)}>Why?</button>
            {:else if info && day}<button class="bbtn" onclick={() => day && openDrop(dropFromInfo(info, day.points, day.step_s, reduceC, coin?.id), day.points, day.step_s, true)}>Why?</button>{/if}
          </div>
        {/if}
      {/if}

      <!-- ===================================================== hashrate chart -->
      <Card title="Hashrate" icon="chart" tint="good" to="miner/history" params={{ range: histRange }} stale={t.stale} meta={dropMeta}>
        <div class="seg"><Segmented options={RANGES} value={prefs.range} onchange={(v) => (prefs.range = v)} size="sm" label="Chart range" /></div>
        {#if notMining && m}
          <p class="nowline num"><span class="nd" style="--c:var(--{held ? 'warn' : stateTone(m.state)})"></span>Now: {nowText} · 0 {unit}</p>
        {/if}
        {#if stats}
          <div class="hstats num" class:dim={notMining}>
            <div><span class="k">Average</span><span class="v">{fmtH(stats.avg)}</span></div>
            <div><span class="k">Peak</span><span class="v">{fmtH(stats.peak)}</span></div>
            <div><span class="k">Low</span><span class="v">{fmtH(stats.low)}</span></div>
            <div><span class="k">Mining</span><span class="v">{Math.round(stats.up * 100)}%</span></div>
          </div>
        {/if}
        {#if chart && chart.values.length > 2}
          <div class="chart" class:loading={histLoading} class:dim={notMining && prefs.range === 'live'}>
            <HashChart values={chart.values} times={chart.times} {unit} {bands} height={172} onband={(_, i) => openDrop(chart!.anomalies[i], chart!.points, chart!.stepS)} />
          </div>
          {#if chart.anomalies.length}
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
          <div class="collect"><Skeleton h="150px" r="12px" /><span>Collecting live samples…</span></div>
        {:else}
          <Skeleton h="172px" r="12px" />
        {/if}
      </Card>

      <!-- ===================================================== tiles -->
      {#if m && coin}
        <div class="stats">
          <Card padding="tight" label="Shares" onclick={() => nav.push('miner/log')} stale={t.stale}>
            <div class="stat">
              <div class="tile-h"><span class="tk">Shares</span><Icon name="check" size={16} /></div>
              <span class="tv metric">{num(coin.accepted)}</span>
              <span class="ts">{coin.rejected ?? 0} rejected{#if rejPct != null} · <b class="rej {rejTone}">{rejPct < 1 ? rejPct.toFixed(2) : rejPct.toFixed(1)}%</b>{/if}</span>
            </div>
          </Card>
          <Card padding="tight" label="Pool" onclick={() => openCoin(coin.id)} stale={t.stale}>
            <div class="stat">
              <div class="tile-h"><span class="tk">Pool</span><Badge tone={coin.connected ? 'good' : coin.connected === false ? 'bad' : 'neutral'} dot>{coin.connected ? 'Online' : coin.connected === false ? 'Offline' : 'Idle'}</Badge></div>
              <span class="tv metric">{coin.latency_ms != null ? coin.latency_ms : '–'}<small>ms</small></span>
              <span class="ts ell">{coin.pool}</span>
            </div>
          </Card>
          <Card padding="tight" label="Power" onclick={() => document.getElementById('thermal')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} stale={t.stale}>
            <div class="stat">
              <div class="tile-h"><span class="tk">Power</span><Icon name="bolt" size={16} /></div>
              <span class="tv metric">{m.power_w != null ? Math.round(m.power_w) : '–'}<small>W</small></span>
              <span class="ts">{coin.efficiency_text ?? 'Not mining'}</span>
            </div>
          </Card>
          <Card padding="tight" label="Session" to="miner/history" stale={t.stale}>
            <div class="stat">
              <div class="tile-h"><span class="tk">Session</span><Icon name="clock" size={16} /></div>
              <span class="tv metric">{m.uptime_s != null ? duration(m.uptime_s) : '–'}</span>
              <span class="ts">{coin.restarts ? `${coin.restarts} restart${coin.restarts > 1 ? 's' : ''}` : 'No restarts'}</span>
            </div>
          </Card>
        </div>
      {/if}

      <!-- ===================================================== earnings (incl. all time) -->
      {#if m && E}
        <Card title="Earnings" icon="dollar" tint="good" to="miner/earnings" stale={t.stale} meta={E.price_updated_ms ? `Prices ${new Date(E.price_updated_ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : undefined}>
          <div class="earn3">
            <div>
              <span class="k">Today</span>
              <span class="usd metric">{money(E.today_usd)}</span>
              <span class="cn">{todayCoins || '–'}</span>
            </div>
            <div>
              <span class="k">Per Day</span>
              <span class="usd metric">{money(E.daily_usd_estimate)}</span>
              <span class="cn">{coin ? coinAmt(coinsPer(coin.est_daily_usd, coin.id), coin.symbol) : '–'}</span>
            </div>
            <div>
              <span class="k">Per Month</span>
              <span class="usd metric">{money(E.daily_usd_estimate * 30)}</span>
              <span class="cn">{coin ? coinAmt(coinsPer((coin.est_daily_usd ?? 0) * 30, coin.id), coin.symbol) : '–'}</span>
            </div>
          </div>
          <div class="netline num">
            <span>Electricity <b class="neg">−{money(E.electricity_daily_usd)}</b>/day</span>
            <span class="sp"></span>
            <span>Net <b class:pos={E.net_daily_usd > 0} class:neg={E.net_daily_usd < 0}>{money(E.net_daily_usd)}</b>/day · {money(E.net_daily_usd * 30)}/mo</span>
          </div>
          {#if payout}
            <div class="payout">
              <div class="pl num">
                <span>Unpaid <b>{coinAmt(payout.unpaid, payout.symbol)}</b> · {money(payout.usd)}</span>
                <span class="pr">{Math.round(payout.f * 100)}% of {coinAmt(payout.min, payout.symbol)}</span>
              </div>
              <div class="pbar"><span style="transform:scaleX({payout.f})"></span></div>
              {#if payout.days != null}<span class="peta">{payout.f >= 1 ? 'Payout pending' : `Next payout in about ${payout.days < 1 ? `${Math.max(1, Math.round(payout.days * 24))} h` : `${payout.days.toFixed(1)} days`}`}</span>{/if}
            </div>
          {/if}
          <div class="alltime num">
            <div class="at-row">
              <span class="k">All Time</span>
              <span class="at-v"><b>{money(E.lifetime_usd)}</b>{#if coin?.earnings?.lifetime != null} · {coinAmt(coin.earnings.lifetime, coin.symbol)}{/if} · {duration(m.total_mining_seconds, 2)} mining</span>
            </div>
            {#if m.legacy?.imported && m.legacy.mining_seconds}
              <span class="peta">Includes {duration(m.legacy.mining_seconds)} imported from the old pearl setup</span>
            {/if}
          </div>
          {#if E.error}<p class="err-line"><Icon name="warning" size={14} />{E.error}</p>{/if}
        </Card>
      {/if}

      <!-- ===================================================== thermal guard -->
      {#if m}
        <div id="thermal">
          <Card title="Thermal Guard" icon="thermometer" tint="cool" stale={t.stale} ai={{ topic: 'miner.thermal', title: 'Thermal Guard', data: { gpu: m.gpu, thermal_gpu: m.thermal_gpu, thermal_cpu: m.thermal_cpu, config: cfg?.thermal, eased_today: thermalToday.length } }}>
            {#snippet accessory()}
              <Badge tone={TH_TONE[m!.thermal.state]} live={m!.thermal.state !== 'normal'}>{TH_LABEL[m!.thermal.state]}{m!.thermal.state === 'reducing' ? ` · L${m!.thermal.level}` : ''}</Badge>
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
                onlimits={cfg
                  ? (w, b) =>
                      saveCfg((c) => {
                        c.thermal.cpu_reduce_c = w;
                        c.thermal.cpu_stop_c = b;
                      })
                  : undefined}
              />
              {#if m.gpu.power_limit_w}
                <ThermalBar label="GPU Power" icon="bolt" value={m.gpu.power_w} warnAt={m.gpu.power_limit_w * 0.85} badAt={m.gpu.power_limit_w} min={0} max={m.gpu.power_limit_w * 1.08} format={(v) => `${Math.round(v)} W`} warnWord="high" badWord="limit" />
              {/if}
            </div>
            <div class="gpu-facts num">
              <span><Icon name="fan" size={14} />{m.gpu.fan_pct != null ? `${m.gpu.fan_pct}%` : '–'}</span>
              <span>{m.gpu.core_mhz ?? '–'} MHz</span>
              <span>VRAM {m.gpu.vram_used_mib != null && m.gpu.vram_total_mib ? `${(m.gpu.vram_used_mib / 1024).toFixed(1)}/${(m.gpu.vram_total_mib / 1024).toFixed(0)} GB` : '–'}</span>
            </div>
            <p class="foot">
              {#if day}
                {thermalToday.length ? `Eased off ${thermalToday.length}× today, last at ${timeOfDay(thermalToday[thermalToday.length - 1].start)}.` : 'No thermal interventions today.'}
              {/if}
              {cfg ? `Acts after ${cfg.thermal.sustain_seconds} s, resumes ${cfg.thermal.resume_margin_c}° lower.` : ''}
              {#if cfg}Drag the marks to change limits.{/if}
              <button class="link" onclick={() => nav.push('miner/config', { section: 'thermal' })}>More</button>
            </p>
          </Card>
        </div>
      {/if}

      <!-- ===================================================== coins -->
      {#if m}
        <ListGroup header="Coins" footer="Swipe a coin for quick actions, or touch and hold for more.">
          {#snippet action()}
            <Button size="sm" variant="plain" onclick={() => (chooseOpen = true)}>Choose</Button>
          {/snippet}
          {#each m.coins as c (c.id)}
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
          <ListRow title="Rules" subtitle={rulesSub} value={rulesValue} icon="shield" iconTint={held ? 'warn' : 'accent'} to="miner/config" params={{ section: 'rules' }} />
          <ListRow title="Start Automatically" subtitle="Resume mining when AlwaysOn starts" icon="power" iconTint="good">
            {#snippet accessory()}<Switch checked={cfg?.auto_start ?? false} disabled={!cfg} label="Start Automatically" onchange={(v) => saveCfg((c) => (c.auto_start = v))} />{/snippet}
          </ListRow>
        </ListGroup>
      {/if}

      <!-- ===================================================== intelligence -->
      {#if m && aiOn}
        <ListGroup header="Intelligence">
          <ListRow title="Explain My Miner" subtitle="Findings with one-tap fixes" icon="sparkle" iconTint="accent" onclick={() => (explainOpen = true)} chevron />
          <ListRow title="Optimize" subtitle="Profit vs heat and noise" icon="wand" iconTint="accent" to="miner/optimize" />
          <ListRow title="Hashrate Drops" subtitle="In the last 24 hours" value={day ? String(dayDrops.length) : '–'} icon="trending-down" iconTint={dayDrops.length ? 'warn' : 'good'} to="miner/history" params={{ range: '24h' }} />
          <ListRow title="Log Doctor" subtitle="Read the miner log and spot problems" icon="terminal" iconTint="neutral" to="miner/log" params={{ doctor: '1' }} />
        </ListGroup>
      {/if}

      <!-- ===================================================== log preview -->
      {#if m}
        <Card title="Live Log" icon="terminal" tint="neutral" to="miner/log" padding="tight">
          {#if tail.length}
            <div class="tail mono" aria-live="off">
              {#each tail as l (l.k)}
                <div class="tl" style="--k:{KIND_COLOR[classify(l)]}"><span class="tc">{l.coin}</span><span class="tx">{l.line}</span></div>
              {/each}
            </div>
          {:else}
            <p class="empty-log">{coin?.external ? 'Logs aren’t available for external sessions.' : 'No output yet — start the miner to see BzMiner’s log.'}</p>
          {/if}
        </Card>
        <ListGroup>
          <ListRow title="Miner Settings" icon="settings" iconTint="neutral" to="miner/config" />
          <ListRow title="History" icon="timeline" iconTint="neutral" to="miner/history" />
        </ListGroup>
      {/if}
    </div>
  {/if}
</Page>

<CoinSheet bind:open={coinOpen} coin={sheetCoin} onstatus={(r) => t.patch(() => r)} />
{#if m}<ChooseCoins bind:open={chooseOpen} {m} />{/if}
{#if m}<ExplainMiner bind:open={explainOpen} {m} {cfg} drops={dayDrops} onDrop={openDayDrop} />{/if}
<DropSheet bind:open={dropOpen} drop={dropSel?.drop ?? null} points={dropSel?.points ?? []} stepS={dropSel?.stepS ?? 30} {unit} coin={coin?.id} {reduceC} live={dropSel?.live} hotspotC={dropSel?.live ? (m?.gpu?.hotspot_c ?? null) : null} />

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
  }
  /* ----- hero */
  .hero-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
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
    margin: -6px 0 -10px;
    padding: 0 10px;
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
    animation: ao-fade-in 200ms var(--ease-out);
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
  .doc-t.muted {
    color: var(--label-3);
  }
  .doc-skel {
    display: flex;
    flex-direction: column;
    gap: 6px;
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
    padding: 12px 14px;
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
  .banner > :global(svg) {
    flex: none;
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
  }
  .bt span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }
  /* pill in the banner's own tint (not the neutral grey fill) */
  .bbtn {
    all: unset;
    flex: none;
    cursor: pointer;
    position: relative;
    padding: 6px 14px;
    border-radius: 999px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--b);
    background: color-mix(in oklch, var(--b) 18%, transparent);
    transition: transform 150ms var(--ease-out);
  }
  .bbtn::before {
    content: '';
    position: absolute;
    inset: -8px -4px;
  }
  .bbtn:active {
    transform: scale(0.95);
  }
  .bbtn:focus-visible {
    outline: 2px solid var(--b);
    outline-offset: 2px;
  }
  :global([data-theme='light']) .banner.warn {
    --b: color-mix(in oklch, var(--warn) 80%, black);
  }
  /* ----- chart */
  .seg {
    margin-bottom: var(--sp-3);
  }
  .nowline {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 0 0 var(--sp-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .nd {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--c);
  }
  .hstats {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
    transition: opacity 250ms;
  }
  .hstats.dim,
  .chart.dim {
    opacity: 0.45;
  }
  .hstats div {
    display: flex;
    flex-direction: column;
    gap: 1px;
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
  .chart {
    margin-right: calc(-1 * var(--card-pad) + 6px);
    transition: opacity 200ms;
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
  .earn3 {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .earn3 > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .usd {
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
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
  .netline .pos {
    color: var(--good);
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
    gap: 8px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .pl b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .pr {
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
  .alltime {
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .at-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }
  .at-v {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-align: right;
  }
  .at-v b {
    color: var(--label);
    font-weight: var(--w-semibold);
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
  .gpu-facts {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    margin-top: var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .gpu-facts span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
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
  /* ----- log preview */
  .tail {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 11.5px;
    line-height: 1.45;
  }
  .tl {
    display: flex;
    gap: 8px;
    min-width: 0;
    animation: tl-in 380ms var(--ease-out);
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
  .tc {
    flex: none;
    color: var(--label-3);
    text-transform: uppercase;
  }
  .tx {
    color: var(--k);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .empty-log {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
