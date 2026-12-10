<!--
  Optimize: a measured auto-tune instead of guesses.
    1. Benchmark — the agent steps the GPU through ~7 configurations (power limit, core-clock lock, memory
       offset and BzMiner intensity; POST /miner/benchmark, polled, so the phone can lock), measuring
       hashrate, GPU °C, power and fans; older agents fall back to a sweep driven from this page via
       PUT /miner/config (tune.svelte.ts). Flags stale results (driver / perf mode changed, > 30 days)
       and can re-run automatically after a driver update.
    2. Results — the hashrate-vs-temperature curve with the three goals as points; pick a goal and
       the projection rolls to the measured numbers; changes are labelled in outcome terms.
    3. Apply — a plain tap through the shared config store (minerCfg) with an undo toast, then "Watching results…" compares the projection
       with what actually happens over 10 minutes and offers Revert.
    4. AI — checks the pick against the last 7 days of history (or plans from history alone).
  Demo states on the mock agent: ?demo=intro | bench | results | watch | driver
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { ask, type ProposedAction } from '$lib/core/ai';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { money } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import type { MinerHistory, MinerStatus } from '$lib/types/miner';
  import type { PerfState } from '$lib/types/system';
  import type { IconName } from '$lib/ui/icons';
  import type { PageProps } from '$lib/router/routes';
  import { prefs, type Goal } from './prefs.svelte.js';
  import { hashNum, joinMeta } from './shared';
  import FrontierChart from './FrontierChart.svelte';
  import { bench, watch, recommend, pointAt, loadPct, roundLoad, netOf, applyTune, digestHistory, isQuick, sweepFor, driverOf, tuneOfCfg, tuneShort, tuneWire, sameTune, autoBench, STOCK, type BenchPoint, type Econ, type HistoryDigest, type Reading, type Tune } from './tune.svelte.js';
  import { demoResult, demoWatch } from './optimizeDemo';
  import { GPU_PL, minerCfg } from './configStore.svelte.js';
  import { relDay, daysSince } from './when';

  let { params }: PageProps = $props();
  $effect(() => {
    const g = params.goal;
    if (g === 'profit' || g === 'balanced' || g === 'quiet') prefs.goal = g;
  });

  const st = topic<MinerStatus>('miner');
  const m = $derived(st.value);

  // the shared [miner] config (Miner Settings / Advanced see applied changes at once)
  const cfg = $derived(minerCfg.cfg);
  const err = $derived(minerCfg.err);
  const load = () => minerCfg.load();
  $effect(() => {
    untrack(load);
  });
  const perfT = topic<PerfState>('perf');
  const perfMode = $derived(perfT.value?.mode ?? null);

  // `label` is the segment title (short enough to sit inside the control); `name` is used in prose
  const GOALS: { value: Goal; label: string; name: string; short: string; icon: IconName }[] = [
    { value: 'profit', label: 'Max Profit', name: 'Max Profit', short: 'Profit', icon: 'dollar' },
    { value: 'balanced', label: 'Balanced', name: 'Balanced', short: 'Balanced', icon: 'sliders' },
    { value: 'quiet', label: 'Quiet', name: 'Cool & Quiet', short: 'Quiet', icon: 'fan' },
  ];
  const goalLabel = (g: Goal) => GOALS.find((x) => x.value === g)!.name;
  const BLURB: Record<Goal, string> = {
    profit: 'Most income after electricity, staying under the thermal guard.',
    balanced: 'The knee of the curve: nearly all the hashrate, much less heat.',
    quiet: 'The coolest setting that still keeps at least 70% of the hashrate.',
  };

  // the GPU coin we tune (intensity applies to GPU coins only)
  const coin = $derived(m?.coins.find((c) => c.device === 'gpu' && (c.running || c.desired)) ?? m?.coins.find((c) => c.device === 'gpu' && c.enabled));
  const unit = $derived(coin?.display_unit ?? 'MH/s');
  const mining = $derived(coin?.state === 'mining' && coin.hashrate != null);
  /** what the PC runs now: intensity + power limit / core lock / memory offset */
  const curTune = $derived<Tune>(cfg && coin ? tuneOfCfg(cfg, coin.id) : STOCK);
  const tuneOf = (p: BenchPoint): Tune => ({ intensity: p.intensity, pl: p.pl, core: p.core, mem: p.mem });

  // ----- demo states (mock agent only)
  let demoDone = false;
  $effect(() => {
    if (demoDone || !m || !cfg || !coin || !isQuick()) return;
    demoDone = true;
    const d = params.demo;
    if (d === 'intro') {
      bench.save(null);
      if (watch.s) watch.finish('kept');
      return;
    }
    const fresh = bench.result?.coin === coin.id && d !== 'results' && bench.result.points.some((p) => p.pl != null);
    const r = fresh && bench.result ? bench.result : demoResult(m, coin.id, unit, curTune, perfMode ?? 'balanced');
    if (r !== bench.result) bench.save(r);
    if (d === 'bench') {
      bench.save(null);
      bench.start(cfg, coin.id, unit, { perfMode, powerLimit: m.gpu.power_limit_w, seed: r.points.slice(0, 2), demoSkip: 2 });
    } else if (d === 'driver') {
      localStorage.removeItem(REBENCH_KEY);
      rebenchDismissed = null;
      bench.save({ ...r, driver: '576.88', at: Date.now() - 34 * 86400e3 });
    } else if (d === 'watch') {
      const e: Econ = { usdPerHash: null, rate: cfg.electricity_usd_per_kwh, reduceC: cfg.thermal.gpu_reduce_c };
      const to = recommend(r, prefs.goal === 'profit' ? 'balanced' : prefs.goal, e);
      const from = pointAt(r, curTune);
      if (to && from && !sameTune(to, from)) {
        watch.seed(demoWatch(r, coin.id, unit, prefs.goal === 'profit' ? 'balanced' : prefs.goal, from, to));
        applyTune(coin.id, tuneOf(to)).catch(() => {});
      }
    }
  });

  // ----- results
  const result = $derived(bench.result && coin && bench.result.coin === coin.id ? bench.result : null);

  // ----- stale results → suggest a re-run (MinerStatus.gpu.driver_version is a backend gap)
  const REBENCH_KEY = 'ao.miner.rebench.dismissed';
  let rebenchDismissed = $state(typeof localStorage !== 'undefined' ? localStorage.getItem(REBENCH_KEY) : null);
  const driverNow = $derived(driverOf(m));
  $effect(() => {
    // results from before we tracked drivers: assume they ran on today's driver
    const r = result;
    const d = driverNow;
    if (r && r.driver === undefined && d) untrack(() => bench.save({ ...r, driver: d }));
  });
  const driverChanged = $derived(!!result?.driver && !!driverNow && result.driver !== driverNow);
  const ageDays = $derived(result ? daysSince(result.at) : 0);
  const tooOld = $derived(ageDays > 30);
  const modeChanged = $derived(!!result?.perfMode && !!perfMode && result.perfMode !== perfMode);
  const modeName = (x: string | null | undefined) => (x ? `${x[0].toUpperCase()}${x.slice(1)} mode` : null);
  /** why the result may no longer hold (shown in the Benchmark card; the prompt card is dismissible) */
  const staleFlags = $derived.by(() => {
    if (!result) return [];
    const out: { key: string; title: string; sub: string }[] = [];
    if (driverChanged) out.push({ key: 'driver', title: 'Driver changed since benchmark', sub: `${result.driver} → ${driverNow}` });
    if (modeChanged) out.push({ key: 'mode', title: 'Performance mode changed', sub: `${modeName(result.perfMode)} → ${modeName(perfMode)}` });
    if (tooOld) out.push({ key: 'age', title: `Measured ${ageDays} days ago`, sub: 'Seasons and dust move the sweet spot' });
    return out;
  });
  const staleKey = $derived(staleFlags.length && result ? `${result.at}|${driverNow ?? ''}|${perfMode ?? ''}` : null);
  const showRebench = $derived(!!staleKey && rebenchDismissed !== staleKey);
  function dismissRebench() {
    haptic('light');
    rebenchDismissed = staleKey;
    if (staleKey) localStorage.setItem(REBENCH_KEY, staleKey);
  }
  function setAuto(v: boolean) {
    haptic('select');
    autoBench.on = v;
    // applies to the next driver update; "Re-run Now" covers the current one
    if (v && driverNow && !driverChanged) autoBench.markDone(driverNow);
  }
  // Auto re-benchmark: once per new driver version, when the miner is running and nothing else is going on
  $effect(() => {
    if (!autoBench.on || !driverChanged || !driverNow || !mining || bench.running || w || !cfg) return;
    if (autoBench.doneFor === driverNow) return;
    untrack(() => {
      autoBench.markDone(driverNow);
      toast.show(`GPU driver ${driverNow} detected — re-benchmarking`, { icon: 'gauge' });
      runBench();
    });
  });
  const econ = $derived<Econ>({
    usdPerHash: coin?.hashrate && coin.est_daily_usd != null ? coin.est_daily_usd / coin.hashrate : null,
    rate: cfg?.electricity_usd_per_kwh ?? m?.earnings.electricity_usd_per_kwh ?? 0.15,
    reduceC: cfg?.thermal.gpu_reduce_c ?? m?.thermal_gpu.reduce_c ?? 85,
  });
  const recs = $derived(
    result ? (Object.fromEntries(GOALS.map((g) => [g.value, recommend(result, g.value, econ)])) as Record<Goal, BenchPoint | null>) : null,
  );
  const nowPt = $derived(result ? pointAt(result, curTune) : null);
  const target = $derived(recs?.[prefs.goal] ?? null);
  const chartGoals = $derived(recs ? GOALS.filter((g) => recs[g.value]).map((g) => ({ goal: g.value, label: g.short, p: recs[g.value]! })) : []);
  const netNow = $derived(nowPt && econ.usdPerHash ? netOf(nowPt, econ) : null);
  const netNext = $derived(target && econ.usdPerHash ? netOf(target, econ) : null);

  // One colour rule: better = green; the cost the goal knowingly accepts = grey; any other cost = red.
  type Tone = 'good' | 'tradeoff' | 'cost' | 'flat';
  type Metric = 'hash' | 'temp' | 'power' | 'net';
  const higherIsBetter: Record<Metric, boolean> = { hash: true, temp: false, power: false, net: true };
  const accepted: Record<Goal, Metric[]> = { profit: ['temp', 'power'], balanced: ['hash', 'net'], quiet: ['hash', 'net'] };
  function tone(k: Metric, d: number | null, eps: number): Tone {
    if (d == null || Math.abs(d) < eps) return 'flat';
    const better = higherIsBetter[k] ? d > 0 : d < 0;
    if (better) return 'good';
    return accepted[prefs.goal].includes(k) ? 'tradeoff' : 'cost';
  }
  const sign = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '±');
  const deltas = $derived.by(() => {
    if (!nowPt || !target) return null;
    const dh = nowPt.hash ? (target.hash / nowPt.hash - 1) * 100 : 0;
    const dt = target.temp - nowPt.temp;
    const dp = target.power - nowPt.power;
    const dn = netNow != null && netNext != null ? netNext - netNow : null;
    return {
      hash: { t: tone('hash', dh, 0.5), s: `${sign(dh)}${Math.abs(dh).toFixed(0)}%` },
      temp: { t: tone('temp', dt, 0.5), s: `${sign(dt)}${Math.abs(dt).toFixed(0)}°` },
      power: { t: tone('power', dp, 1), s: `${sign(dp)}${Math.abs(dp).toFixed(0)} W` },
      net: { t: tone('net', dn, 0.005), s: dn == null ? '' : `${sign(dn)}${money(Math.abs(dn))}` },
    };
  });

  const unchangedTarget = $derived(!target || sameTune(target, curTune));
  type Change = { icon: IconName; label: string; from: string; to: string; changed: boolean; sub?: string };
  const changes = $derived.by(() => {
    if (!result || !nowPt || !target || unchangedTarget) return [];
    const a = curTune;
    const b = target;
    const pl = (t: Tune) => (t.pl ? `${t.pl} W` : `Default (${m?.gpu.power_limit_w ?? GPU_PL.max} W)`);
    const core = (t: Tune) => (t.core ? `${t.core} MHz` : 'Unlocked');
    const mem = (t: Tune) => (t.mem ? `${t.mem > 0 ? '+' : '−'}${Math.abs(t.mem)} MHz` : '+0 MHz');
    const int = (t: Tune) => (t.intensity ? String(t.intensity) : 'Default');
    const out: Change[] = [
      { icon: 'bolt', label: 'GPU Power Limit', from: pl(a), to: pl(b), changed: a.pl !== b.pl, sub: 'The big lever for hashrate per watt' },
      { icon: 'gauge', label: 'Core Clock Lock', from: core(a), to: core(b), changed: a.core !== b.core, sub: 'Stops boost spikes that only add heat' },
      { icon: 'memory', label: 'Memory Offset', from: mem(a), to: mem(b), changed: a.mem !== b.mem, sub: 'A little hashrate for a few watts' },
      { icon: 'sliders', label: 'BzMiner Intensity', from: int(a), to: int(b), changed: a.intensity !== b.intensity, sub: b.intensity !== a.intensity ? 'Restarts the miner' : undefined },
    ];
    if (nowPt.fan != null && target.fan != null && Math.abs(target.fan - nowPt.fan) >= 3) out.push({ icon: 'fan', label: 'Fans', from: `${nowPt.fan}%`, to: `~${target.fan}%`, changed: true, sub: 'Follows the GPU’s own fan curve' });
    return out;
  });
  const restarts = $derived(!!target && target.intensity !== curTune.intensity);

  // ----- apply / undo / revert
  let applying = $state(false);
  async function apply() {
    if (!coin || !target || !nowPt || !result) return;
    applying = true;
    const from = curTune;
    const to = tuneOf(target);
    const goal = prefs.goal;
    const projected = { hash: target.hash, temp: target.temp, power: target.power };
    const before = { hash: nowPt.hash, temp: nowPt.temp, power: nowPt.power };
    try {
      // c.coins[id].gpu_intensity + c.gpu_oc through the shared store (rolls back + toasts on error)
      if (!(await applyTune(coin.id, to))) return;
      haptic('success');
      watch.begin({ coin: coin.id, unit, goal, from, to, projected, before });
      toast.undo(joinMeta(`${goalLabel(goal)} applied`, tuneShort(to)), () => revert(true));
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      applying = false;
    }
  }
  let reverting = $state(false);
  async function revert(fromToast = false) {
    const s = watch.s;
    if (!s) return;
    reverting = true;
    try {
      if (!(await applyTune(s.coin, s.from))) return;
      watch.finish('reverted');
      haptic(fromToast ? 'success' : 'medium');
      toast.success('Back to your previous settings');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      reverting = false;
    }
  }
  function keep() {
    haptic('success');
    watch.finish('kept');
    toast.success('Keeping the new settings');
  }
  const w = $derived(watch.s && coin && watch.s.coin === coin.id ? watch.s : null);
  const wLeft = $derived(w ? Math.max(0, Math.ceil((w.until - watch.now) / 1000)) : 0);
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const settling = $derived(!!w && watch.now < w.settleUntil);
  const verdicts = $derived(w ? { hash: watch.verdict('hash'), temp: watch.verdict('temp'), power: watch.verdict('power') } : null);
  const worse = $derived(verdicts ? (Object.entries(verdicts).filter(([, v]) => v === 'worse').map(([k]) => k) as (keyof Reading)[]) : []);
  const summary = $derived.by(() => {
    const a = watch.actual;
    if (!w || !a) return null;
    if (!worse.length) return { tone: 'good' as const, text: watch.done ? 'Matches the projection. Worth keeping.' : 'On track with the projection so far.' };
    const k = worse[0];
    const d = a[k] - w.projected[k];
    const text =
      k === 'temp' ? `Running ${Math.abs(d).toFixed(0)}° warmer than projected` : k === 'hash' ? `Hashrate ${Math.abs((d / w.projected.hash) * 100).toFixed(0)}% below projection` : `Drawing ${Math.abs(d).toFixed(0)} W more than projected`;
    return { tone: 'warn' as const, text: `${text}${watch.done ? '. A warm room often explains it; revert if it bothers you.' : ' so far.'}` };
  });

  // ----- benchmark controls (the sweep runs on the agent; we just follow it)
  $effect(() => {
    untrack(() => bench.resume());
    return bench.onFinish((r, phase) => {
      if (phase === 'done') {
        haptic('success');
        toast.success('Benchmark finished', { detail: r ? `${r.points.length} configurations measured — your previous settings are back` : 'Your previous settings are back' });
      } else if (phase === 'error') haptic('error');
      load();
    });
  });
  async function runBench() {
    if (!cfg || !coin || !m) return;
    haptic('medium');
    await bench.start(cfg, coin.id, unit, { perfMode, powerLimit: m.gpu.power_limit_w, goal: prefs.goal });
  }
  function stopBench() {
    haptic('warning');
    bench.cancel();
  }
  const benchLive = $derived.by(() => {
    if (!bench.running || !bench.live || !coin) return null;
    const c = bench.live.coins.find((x) => x.id === coin.id);
    if (!c?.hashrate || bench.live.gpu.temp_c == null) return null;
    return { hash: c.hashrate, temp: bench.live.gpu.temp_c, power: bench.live.power_w ?? bench.live.gpu.power_w };
  });
  let clock = $state(Date.now());
  $effect(() => {
    if (!bench.running) return;
    const t = setInterval(() => (clock = Date.now()), 250);
    return () => clearInterval(t);
  });
  const stageFrac = $derived(bench.stageEnd > bench.stageStart ? Math.min(1, Math.max(0, (clock - bench.stageStart) / (bench.stageEnd - bench.stageStart))) : 0);
  const STAGE_TEXT = { applying: 'Applying the next configuration…', settling: 'Letting clocks and temperature settle…', measuring: 'Measuring', restoring: 'Restoring your settings…' } as const;
  const etaS = $derived.by(() => {
    if (!bench.running) return 0;
    const per = bench.estimate(1);
    const left = (bench.steps.length - bench.idx) * per - Math.min(per, clock - bench.stageStart);
    return Math.max(0, Math.round(left / 1000));
  });
  const sweepLen = $derived(sweepFor(curTune).length);
  const totalMin = $derived(Math.max(1, Math.round(bench.estimate(sweepLen) / 60000)));
  const totalLabel = $derived(isQuick() ? `≈ ${Math.round(bench.estimate(sweepLen) / 1000)} s (demo)` : `≈ ${totalMin} min`);

  // ----- AI: check against the last 7 days (or plan from history alone)
  let hist = $state<HistoryDigest | null>(null);
  $effect(() => {
    const c = coin?.id;
    const r = econ.reduceC;
    if (!c) return;
    api
      .get<MinerHistory>('/miner/history', { query: { range: '7d' } })
      .then((h) => (hist = digestHistory(h, c, r)))
      .catch(() => (hist = null));
  });
  const tw = new Typewriter();
  let aiErr = $state<string | null>(null);
  let aiBusy = $state(false);
  let aiActions = $state<ProposedAction[]>([]);
  let aiFor = $state<Goal | null>(null);
  let ctl: AbortController | null = null;
  const reading = (p: BenchPoint) => ({ settings: tuneShort(p), ...tuneWire(p), load_pct: result ? roundLoad(loadPct(result, p)) : null, hashrate: `${hashNum(p.hash, unit)} ${unit}`, gpu_temp_c: Math.round(p.temp), power_w: p.power, fan_pct: p.fan, net_daily_usd: econ.usdPerHash ? +netOf(p, econ).toFixed(2) : null });
  async function askAi() {
    if (!m || !coin) return;
    ctl?.abort();
    const c = (ctl = new AbortController());
    haptic('light');
    tw.reset();
    aiErr = null;
    aiActions = [];
    aiBusy = true;
    aiFor = prefs.goal;
    const g = goalLabel(prefs.goal);
    const q = result
      ? `I benchmarked my GPU. For “${g}” the measured pick is shown under "recommended". Check it against my last 7 days of history and tell me if anything there should change the pick.`
      : `I haven't benchmarked yet. From my last 7 days of mining history, what tuning would you suggest for “${g}”, and is a benchmark worth running?`;
    try {
      for await (const piece of ask(
        q,
        {
          topic: 'miner.optimize',
          title: 'Optimize',
          data: {
            goal: prefs.goal,
            coin: coin.id,
            gpu: m.gpu.name,
            thermal: { reduce_c: econ.reduceC, stop_c: cfg?.thermal.gpu_stop_c },
            electricity_usd_per_kwh: econ.rate,
            current: nowPt ? reading(nowPt) : tuneWire(curTune),
            recommended: target ? reading(target) : null,
            benchmark: result ? { measured: relDay(result.at), perf_mode: result.perfMode, driver: result.driver, stale: staleFlags.map((f) => f.title), points: result.points.map(reading) } : null,
            history: hist,
          },
        },
        c.signal,
        { onActions: (a) => (aiActions = a) },
      ))
        tw.push(piece);
      tw.end();
    } catch (e) {
      if (c.signal.aborted) return;
      tw.end();
      aiErr = (e as Error).message;
    } finally {
      if (ctl === c) aiBusy = false;
    }
  }
  $effect(() => () => ctl?.abort());
  const histLine = $derived.by(() => {
    if (!hist) return [];
    const out: { icon: IconName; text: string; tone?: 'warn' }[] = [];
    if (hist.peak_gpu_temp_c != null) out.push({ icon: 'thermometer', text: joinMeta(`Peak ${hist.peak_gpu_temp_c}°C`, hist.peak_at), tone: hist.peak_gpu_temp_c >= econ.reduceC - 2 ? 'warn' : undefined });
    if (hist.thermal_dips) out.push({ icon: 'trending-down', text: `${hist.thermal_dips} thermal dip${hist.thermal_dips > 1 ? 's' : ''}`, tone: 'warn' });
    if (hist.hottest_hours) out.push({ icon: 'clock', text: `Hottest ${hist.hottest_hours}` });
    if (hist.mining_hours) out.push({ icon: 'pickaxe', text: `${Math.round(hist.mining_hours)} h mined` });
    return out;
  });

  const unsupported = $derived(caps.known && !caps.has('miner'));
  const aiOk = $derived(caps.has('ai') || !caps.known);
  const ready = $derived(!!cfg && !!m);
</script>

<Page title="Optimize" subtitle="Measure your GPU, then pick a goal">
  {#snippet header()}
    <Segmented options={GOALS} value={prefs.goal} onchange={(v) => (prefs.goal = v)} label="Goal" />
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="No Miner on This PC" body="The agent on this PC doesn't include the miner module." />
  {:else if err && !cfg}
    <EmptyState icon="warning" tone="bad" title="Couldn't Load Settings" body={err}>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={load}>Try Again</Button>{/snippet}
    </EmptyState>
  {:else if !ready}
    <div class="stack">
      <Skeleton h="300px" r="var(--r-card)" />
      <Skeleton h="150px" r="var(--r-card)" />
    </div>
  {:else if !coin}
    <EmptyState icon="gpu" title="No GPU Coin" body="Optimize tunes GPU mining. Enable a GPU coin in Miner Settings first.">
      {#snippet action()}<Button variant="tinted" icon="settings" onclick={() => nav.push('miner/config')}>Miner Settings</Button>{/snippet}
    </EmptyState>
  {:else}
    <div class="stack">
      <!-- ============================================================ watching results -->
      {#if w}
        {@const a = watch.actual}
        <Card title={watch.done ? 'Results In' : 'Watching Results…'} icon={watch.done ? (worse.length ? 'warning' : 'check-circle') : 'eye'} tint={watch.done ? (worse.length ? 'warn' : 'good') : 'accent'} meta={watch.done ? goalLabel(w.goal) : `${mmss(wLeft)} left`}>
          <div class="wbar" aria-hidden="true"><span style="transform:scaleX({watch.progress})"></span></div>
          <div class="wgrid num" role="table" aria-label="Projected versus actual">
            <span class="wh" role="columnheader"></span>
            <span class="wh" role="columnheader">Projected</span>
            <span class="wh" role="columnheader">Actual</span>
            <span class="wh" role="columnheader"></span>
            {#each [{ k: 'hash', label: 'Hashrate', f: (n: number) => hashNum(n, w.unit), u: w.unit }, { k: 'temp', label: 'GPU temp', f: (n: number) => `${Math.round(n)}°`, u: '' }, { k: 'power', label: 'Power', f: (n: number) => String(Math.round(n)), u: 'W' }] as row (row.k)}
              {@const k = row.k as keyof Reading}
              {@const v = verdicts?.[k]}
              <span class="wl">{row.label}</span>
              <span class="wp">{row.f(w.projected[k])}<small>{row.u}</small></span>
              <span class="wa">
                {#if a}<NumberRoll value={a[k]} format={row.f} /><small>{row.u}</small>{:else}<span class="wait">{settling ? 'settling' : '–'}</span>{/if}
              </span>
              <span class="wv {v ?? ''}" aria-label={v ?? 'pending'}>
                {#if v === 'match' || v === 'better'}<Icon name="check" size={15} stroke={2.6} />{:else if v === 'worse'}<Icon name="warning" size={15} stroke={2.2} />{/if}
              </span>
            {/each}
          </div>
          {#if summary}
            <p class="wsum {summary.tone}"><Icon name={summary.tone === 'good' ? 'check-circle' : 'info'} size={16} /> {summary.text}</p>
          {:else}
            <p class="wsum">{settling ? 'Giving the GPU a minute to warm up before comparing.' : 'Collecting readings…'}</p>
          {/if}
          <div class="wbtns">
            <Button variant="gray" icon="restart" loading={reverting} onclick={() => revert()}>Revert</Button>
            <Button variant={watch.done ? 'filled' : 'tinted'} icon="check" onclick={keep}>Keep</Button>
          </div>
        </Card>
      {/if}

      <!-- ============================================================ benchmark running -->
      {#if bench.running}
        <Card title="Benchmarking" icon="gauge" tint="accent" meta={`${mmss(etaS)} left`}>
          <div class="steps" aria-label="Step {bench.idx + 1} of {bench.steps.length}">
            {#each bench.steps as s, i (i)}
              <span class="seg" class:done={i < bench.points.length}>
                <span style="transform:scaleX({i < bench.points.length ? 1 : i === bench.idx ? (bench.stage === 'measuring' ? stageFrac : bench.stage === 'settling' ? stageFrac * 0.3 : 0.04) : 0})"></span>
              </span>
            {/each}
          </div>
          <div class="stage">
            <b>Step {Math.min(bench.idx + 1, bench.steps.length)} of {bench.steps.length}</b>
            <span>{bench.stage === 'measuring' ? joinMeta(STAGE_TEXT.measuring, `${Math.max(0, Math.ceil((bench.stageEnd - clock) / 1000))} s`) : STAGE_TEXT[bench.stage]}</span>
            <small>{tuneShort(bench.steps[bench.idx] ?? STOCK)}</small>
          </div>
          <div class="live num">
            <div><span class="k">Hashrate</span><b><NumberRoll value={benchLive?.hash ?? null} format={(n) => hashNum(n, unit)} /><small>{unit}</small></b></div>
            <div><span class="k">GPU</span><b><NumberRoll value={benchLive?.temp ?? null} format={(n) => `${Math.round(n)}°`} /></b></div>
            <div><span class="k">Power</span><b><NumberRoll value={benchLive?.power ?? null} /><small>W</small></b></div>
          </div>
          <FrontierChart points={bench.points} {unit} live={benchLive} reduceC={econ.reduceC} height={150} />
          {#if bench.agent}
            <p class="fine agentnote"><Icon name="lock" size={13} stroke={2.2} /> Runs on your PC — lock your phone or leave this page; you'll be notified when it's done. Mining continues and your current settings come back at the end.</p>
          {:else}
            <p class="fine">This PC's agent can't run the benchmark on its own yet, so this page drives it — leaving pauses it. Mining continues and your current settings come back at the end.</p>
          {/if}
          <div class="apply"><Button variant="gray" icon="stop" full onclick={stopBench}>Stop Benchmark</Button></div>
        </Card>

        <!-- ============================================================ results -->
      {:else if result && target && nowPt && deltas}
        {#if showRebench}
          <Card title="Re-Benchmark Recommended" icon="refresh" tint="warn" meta={driverChanged ? (driverNow ?? undefined) : undefined}>
            <p class="lead">
              {#if driverChanged}Your GPU driver changed from {result.driver} to {driverNow} since this benchmark — new drivers can move the sweet spot.{:else if modeChanged}This benchmark ran in {modeName(result.perfMode)}; the laptop is in {modeName(perfMode)} now, which changes clocks and heat.{:else}This benchmark is {ageDays} days old. Room temperature and dust shift the curve over time.{/if}
              A fresh run keeps the picks accurate.
            </p>
            <div class="dbtns">
              <Button variant="gray" onclick={dismissRebench}>Not Now</Button>
              <Button variant="filled" icon="refresh" disabled={!mining || !!w} onclick={runBench}>Re-run Now</Button>
            </div>
          </Card>
        {/if}
        <Card title="Projected" icon="trending-up" tint={prefs.goal === 'profit' ? 'good' : prefs.goal === 'quiet' ? 'cool' : 'accent'} meta={coin.name}>
          <p class="blurb">{BLURB[prefs.goal]}</p>
          <FrontierChart points={result.points} {unit} goals={chartGoals} selected={prefs.goal} now={nowPt} reduceC={econ.reduceC} onpick={(g) => { haptic('select'); prefs.goal = g; }} />
          <div class="legend"><span class="lg now"></span>Now <span class="lg pt"></span>Measured <span class="lg sel"></span>{goalLabel(prefs.goal)}</div>
          <div class="proj num">
            <div class="pc">
              <span class="k">Hashrate</span>
              <b><NumberRoll value={target.hash} format={(n) => hashNum(n, unit)} /><small>{unit}</small></b>
              <span class="d {deltas.hash.t}">{deltas.hash.t === 'flat' ? 'no change' : deltas.hash.s}</span>
            </div>
            <div class="pc">
              <span class="k">GPU Temp</span>
              <b><NumberRoll value={target.temp} format={(n) => `${Math.round(n)}°`} /></b>
              <span class="d {deltas.temp.t}">{deltas.temp.t === 'flat' ? 'no change' : deltas.temp.s}</span>
            </div>
            <div class="pc">
              <span class="k">Power</span>
              <b><NumberRoll value={target.power} /><small>W</small></b>
              <span class="d {deltas.power.t}">{deltas.power.t === 'flat' ? 'no change' : deltas.power.s}</span>
            </div>
            <div class="pc">
              <span class="k">Net / Day</span>
              <b><NumberRoll value={netNext} format={(n) => money(n)} /></b>
              <span class="d {deltas.net.t}">{deltas.net.t === 'flat' || !deltas.net.s ? 'no change' : deltas.net.s}</span>
            </div>
          </div>
          <div class="keys">
            <span class="kk"><span class="key good"></span>better</span>
            <span class="kk"><span class="key tradeoff"></span>the trade-off you chose</span>
            <span class="kk"><span class="key cost"></span>a cost</span>
          </div>
        </Card>

        <Card title="What Changes" icon="sliders" tint="accent" meta={changes.length ? undefined : 'Nothing'}>
          {#if changes.length}
            <ul class="changes">
              {#each changes as c (c.label)}
                <li class:same={!c.changed}>
                  <span class="ci"><Icon name={c.icon} size={16} /></span>
                  <!-- label and value share a line when they fit; otherwise the value drops under the label -->
                  <span class="cb">
                    <span class="cl">{c.label}</span>
                    {#if c.changed}
                      <span class="cv num">{c.from}<Icon name="chevron-right" size={13} stroke={2.4} /><b>{c.to}</b></span>
                    {:else}
                      <span class="cv num" aria-label="{c.from}, unchanged">{c.from}</span>
                    {/if}
                    {#if c.sub && c.changed}<small class="cs">{c.sub}</small>{/if}
                  </span>
                </li>
              {/each}
            </ul>
            <div class="apply">
              <Button variant="filled" icon="check" full loading={applying} disabled={!!w} onclick={apply}>Apply {goalLabel(prefs.goal)}</Button>
            </div>
            <p class="fine center">{w ? 'Finish watching the last change first.' : restarts ? 'Takes a few seconds while the miner restarts. You can undo or revert.' : 'Applies live — no miner restart. You can undo or revert.'}</p>
          {:else}
            <div class="done"><Icon name="check-circle" size={18} /> You're already at the {goalLabel(prefs.goal)} point ({tuneShort(curTune)}).</div>
          {/if}
        </Card>
      {:else}
        <!-- ============================================================ intro -->
        <Card title="Find Your Sweet Spot" icon="gauge" tint="accent" meta={totalLabel}>
          <p class="lead">Every GPU has a point where extra hashrate stops being worth the heat. A short benchmark finds yours.</p>
          <ul class="how">
            <li><span class="ci"><Icon name="sliders" size={16} /></span><span>Steps through {sweepLen} configurations — power limit, clock lock, memory offset and intensity</span></li>
            <li><span class="ci"><Icon name="thermometer" size={16} /></span><span>Measures hashrate, temperature and power for about a minute each</span></li>
            <li><span class="ci"><Icon name="chart" size={16} /></span><span>Plots the curve and picks a point for each goal</span></li>
          </ul>
          {#if bench.phase === 'error' || bench.phase === 'cancelled'}
            <p class="berr" class:bad={bench.phase === 'error'}>
              <Icon name={bench.phase === 'error' ? 'error' : 'info'} size={15} />
              {bench.phase === 'error' ? bench.error : 'Benchmark stopped.'} Your previous settings are back.
            </p>
          {/if}
          <div class="apply">
            <Button variant="filled" icon="play" full disabled={!mining} onclick={runBench}>Run Benchmark</Button>
          </div>
          <p class="fine center">{mining ? 'Runs on your PC — mining continues and you can lock your phone.' : `Start mining ${coin.name} first; the benchmark measures the running miner.`}</p>
        </Card>
      {/if}

      <!-- ============================================================ AI -->
      {#if aiOk && !bench.running}
        <Card title={result ? 'Check Against Your Week' : 'Plan From Your History'} icon="sparkle" tint="accent" meta={hist ? `${hist.days} days` : undefined}>
          {#if histLine.length}
            <div class="facts">
              {#each histLine as f (f.text)}<span class="fact" class:warn={f.tone === 'warn'}><Icon name={f.icon} size={13} stroke={2.2} />{f.text}</span>{/each}
            </div>
          {/if}
          {#if aiErr}
            <div class="aierr"><span>{aiErr}</span><Button size="sm" variant="tinted" icon="refresh" onclick={askAi}>Retry</Button></div>
          {:else if aiBusy && !tw.shown}
            <div class="thinking"><Spinner size={16} /> Reading your last {hist?.days ?? 7} days…</div>
          {:else if tw.shown}
            <div class="md">
              <!-- eslint-disable-next-line svelte/no-at-html-tags -->
              {@html md(tw.shown)}{#if !tw.done}<span class="caret"></span>{/if}
            </div>
            {#if aiActions.length}<ProposalChips actions={aiActions} class="chips" onran={(x) => toast.success(x.title)} />{/if}
            {#if tw.done && aiFor !== prefs.goal}
              <div class="apply"><Button size="sm" variant="tinted" icon="sparkle" onclick={askAi}>Ask Again for {goalLabel(prefs.goal)}</Button></div>
            {/if}
          {:else}
            <p class="lead small">{result ? 'The benchmark ran in today’s conditions. AI looks at your week (hot afternoons, thermal dips) to see if the pick should change.' : 'No time for a benchmark? AI can suggest a starting point from how your GPU behaved this week.'}</p>
            <div class="apply"><Button variant="tinted" icon="sparkle" full onclick={askAi}>{result ? `Check ${goalLabel(prefs.goal)}` : `Suggest for ${goalLabel(prefs.goal)}`}</Button></div>
          {/if}
        </Card>
      {/if}

      <!-- ============================================================ benchmark (re-run) -->
      {#if result && !bench.running}
        <Card title="Benchmark" icon="gauge" tint="neutral" meta={`${result.points.length} configurations`}>
          {@const segs = [modeName(result.perfMode), result.driver && `Driver ${result.driver}`].filter(Boolean)}
          <div class="bmeta">
            <b>{relDay(result.at)}{result.quick ? ' (demo)' : ''}</b>
            <!-- each fragment stays whole; lines only break at the dots -->
            <span>
              {#each segs as s, i (i)}{#if i}{' · '}{/if}<span class="nw">{s}</span>{:else}Mode and driver not recorded{/each}
            </span>
          </div>
          {#if staleFlags.length}
            <ul class="flags">
              {#each staleFlags as f (f.key)}
                <li><Icon name="warning" size={15} stroke={2.2} /><span><b>{f.title}</b><small>{f.sub}</small></span></li>
              {/each}
            </ul>
          {/if}
          <div class="arow">
            <span class="al"><b>Auto Re-Benchmark</b><small>Runs once after each GPU driver update</small></span>
            <Switch checked={autoBench.on} label="Auto re-benchmark after driver updates" onchange={setAuto} />
          </div>
          {#if bench.phase === 'error' || bench.phase === 'cancelled'}
            <p class="berr" class:bad={bench.phase === 'error'}>
              <Icon name={bench.phase === 'error' ? 'error' : 'info'} size={15} />
              {bench.phase === 'error' ? bench.error : 'Benchmark stopped.'} Your previous settings are back.
            </p>
          {/if}
          <div class="apply">
            <Button variant="tinted" icon="refresh" full disabled={!mining || !!w} onclick={runBench}>Re-run Benchmark</Button>
          </div>
        </Card>
      {/if}
    </div>
  {/if}
</Page>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-bottom: var(--sp-6);
  }
  .blurb,
  .lead {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.4;
  }
  .lead.small {
    font-size: var(--fs-footnote);
  }
  .k {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
  }
  small {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    margin-left: 3px;
  }
  .fine {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    line-height: 1.45;
  }
  .fine.center {
    text-align: center;
  }
  .apply {
    margin-top: var(--sp-4);
  }

  /* legend */
  .legend {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: var(--sp-1) 0 var(--sp-4);
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .lg {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex: none;
    margin-left: 6px;
  }
  .lg:first-child {
    margin-left: 0;
  }
  .lg.now {
    border: 1.5px dashed var(--label-2);
  }
  .lg.pt {
    background: var(--label-3);
    width: 7px;
    height: 7px;
  }
  .lg.sel {
    background: var(--accent);
  }

  /* projection */
  .proj {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-4) var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .pc {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .pc b {
    display: flex;
    align-items: baseline;
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    color: var(--label);
    line-height: 1.15;
  }
  .d {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .d.good {
    color: var(--good);
  }
  .d.cost {
    color: var(--bad);
  }
  .d.tradeoff,
  .d.flat {
    color: var(--label-3);
  }
  .key {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    margin: 0 4px 1px 0;
    vertical-align: middle;
  }
  .key.good {
    background: var(--good);
  }
  .key.tradeoff {
    background: var(--label-3);
  }
  .key.cost {
    background: var(--bad);
  }

  /* changes */
  .changes,
  .how {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  .changes li {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 44px;
    padding: 11px 0;
    border-bottom: 0.5px solid var(--separator);
  }
  /* label + value on one line when both fit; the label never wraps, so a long value wraps under it
     (left-aligned), and the caption always takes its own full-width line */
  .cb {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: var(--sp-3);
    row-gap: 2px;
  }
  .changes li:last-child {
    border-bottom: 0;
  }
  .ci {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
    color: var(--accent);
    flex: none;
  }
  .cl {
    flex: 1 0 auto;
    color: var(--label);
    font-size: var(--fs-subhead);
    white-space: nowrap;
  }
  .cs {
    flex: 1 0 100%;
    margin: 0;
    font-size: var(--fs-caption1);
    font-weight: var(--w-regular);
    line-height: 1.35;
  }
  .cv {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-subhead);
    color: var(--label-3);
    white-space: nowrap;
  }
  .cv b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .changes li.same .ci {
    background: var(--fill-3);
    color: var(--label-3);
  }
  .changes li.same .cl {
    color: var(--label-2);
  }
  .flags {
    list-style: none;
    margin: var(--sp-3) 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .flags li {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    padding: 9px 12px;
    border-radius: 10px;
    background: var(--warn-bg);
    color: var(--warn);
  }
  .flags li :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .flags span {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .flags b {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .flags small {
    margin: 0;
    font-size: var(--fs-caption1);
    font-weight: var(--w-regular);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .arow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 44px;
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .al {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .al b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-regular);
    color: var(--label);
  }
  .al small {
    margin: 0;
    font-size: var(--fs-caption1);
    font-weight: var(--w-regular);
  }
  .done {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--good);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    padding: var(--sp-1) 0;
  }

  /* intro */
  .how {
    gap: var(--sp-3);
  }
  .how li {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label);
    line-height: 1.35;
  }
  .berr {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: var(--sp-4) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .berr.bad {
    color: var(--bad);
  }
  .keys {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    margin-top: var(--sp-3);
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .kk {
    white-space: nowrap;
  }
  .agentnote {
    display: flex;
    gap: 6px;
    align-items: flex-start;
  }
  .agentnote :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .dbtns {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-2);
    margin-top: var(--sp-1);
  }
  .bmeta {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .bmeta b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .bmeta span {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .bmeta .nw {
    white-space: nowrap;
  }

  /* running */
  .steps {
    display: flex;
    gap: 4px;
    margin-bottom: var(--sp-3);
  }
  .seg {
    flex: 1;
    height: 5px;
    border-radius: 3px;
    background: var(--track);
    overflow: hidden;
  }
  .seg span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 0.3s linear;
  }
  .stage {
    display: flex;
    flex-direction: column;
    gap: 1px;
    margin-bottom: var(--sp-3);
  }
  .stage b {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .stage span {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .stage small {
    margin: 0;
    font-weight: var(--w-regular);
    font-size: var(--fs-caption1);
  }
  .live {
    display: grid;
    grid-template-columns: 1.3fr 1fr 1fr;
    gap: var(--sp-3);
    padding: var(--sp-3) 0;
    border-top: 0.5px solid var(--separator);
    margin-bottom: var(--sp-2);
  }
  .live > div {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .live b {
    display: flex;
    align-items: baseline;
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    color: var(--label);
  }

  /* watching */
  .wbar {
    height: 4px;
    border-radius: 2px;
    background: var(--track);
    overflow: hidden;
    margin-bottom: var(--sp-3);
  }
  .wbar span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 1s linear;
  }
  .wgrid {
    display: grid;
    grid-template-columns: 1fr auto auto 22px;
    align-items: center;
    column-gap: var(--sp-4);
    row-gap: var(--sp-2);
  }
  .wh {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.03em;
    text-align: right;
  }
  .wl {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .wp,
  .wa {
    display: flex;
    align-items: baseline;
    justify-content: flex-end;
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
  }
  .wp {
    color: var(--label-3);
  }
  .wa {
    color: var(--label);
  }
  .wait {
    font-size: var(--fs-footnote);
    font-weight: var(--w-regular);
    color: var(--label-3);
  }
  .wv {
    display: grid;
    place-items: center;
    color: var(--label-3);
  }
  .wv.match,
  .wv.better {
    color: var(--good);
  }
  .wv.worse {
    color: var(--warn);
  }
  .wsum {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .wsum.good {
    color: var(--good);
  }
  .wsum.warn {
    color: var(--warn);
  }
  .wbtns {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-2);
    margin-top: var(--sp-4);
  }

  /* AI */
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: var(--sp-3);
  }
  .fact {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 9px;
    border-radius: 999px;
    background: var(--fill-3);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .fact.warn {
    color: var(--warn);
    background: var(--warn-bg);
  }
  .thinking {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
  .aierr {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    color: var(--bad);
    font-size: var(--fs-footnote);
  }
  .md {
    font-size: var(--fs-subhead);
    line-height: 1.45;
    color: var(--label);
  }
  .md :global(p) {
    margin: 0 0 0.65em;
  }
  .md :global(p:last-child) {
    margin-bottom: 0;
  }
  .md :global(ul) {
    margin: 0 0 0.65em;
    padding-left: 1.2em;
  }
  .md :global(strong) {
    font-weight: var(--w-semibold);
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1em;
    vertical-align: -2px;
    background: var(--accent);
    margin-left: 1px;
    animation: blink 1s steps(2) infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .caret {
    animation: none;
  }
  :global(.chips) {
    margin-top: var(--sp-3);
  }
</style>
