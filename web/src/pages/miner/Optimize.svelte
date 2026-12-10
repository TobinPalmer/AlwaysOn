<!--
  Optimize: pick a goal (profit / balanced / cool & quiet), see a concrete proposal with projected
  hashrate, temperature, power and net income, read the AI's reasoning, then hold to apply
  (undoable). Nothing changes without confirmation.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte';
  import { sse } from '$lib/core/sse';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte';
  import { runAction } from '$lib/core/actions';
  import { runProposed, type ProposedAction } from '$lib/core/ai';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { money } from '$lib/core/format';
  import type { MinerConfig, MinerConfigSaved, MinerStatus } from '$lib/types/miner';
  import type { PerfState } from '$lib/types/system';
  import type { IconName } from '$lib/ui/icons';
  import { prefs, type Goal } from './prefs.svelte';
  import type { PageProps } from '$lib/router/routes';
  import { digest, hashNum, primaryCoin } from './shared';

  let { params }: PageProps = $props();
  $effect(() => {
    const g = params.goal;
    if (g === 'profit' || g === 'balanced' || g === 'quiet') prefs.goal = g;
  });

  type Mode = 'silent' | 'balanced' | 'turbo';

  const st = topic<MinerStatus>('miner');
  const perfT = topic<PerfState>('perf');
  const m = $derived(st.value);

  let cfg = $state<MinerConfig | null>(null);
  let err = $state<string | null>(null);
  async function load() {
    err = null;
    try {
      cfg = await api.get<MinerConfig>('/miner/config');
    } catch (e) {
      err = (e as Error).message;
    }
  }
  let perfFetched = $state<PerfState | null>(null);
  $effect(() => {
    load();
    if (caps.has('perf') && !perfT.value)
      api
        .get<PerfState>('/perf')
        .then((p) => (perfFetched = p))
        .catch(() => {});
  });
  const perf = $derived(perfT.value ?? perfFetched);
  const modes = $derived((perf?.modes ?? []) as Mode[]);
  const curMode = $derived((perf?.mode ?? null) as Mode | null);

  const GOALS: { value: Goal; label: string; icon: IconName }[] = [
    { value: 'profit', label: 'Max Profit', icon: 'dollar' },
    { value: 'balanced', label: 'Balanced', icon: 'sliders' },
    { value: 'quiet', label: 'Cool & Quiet', icon: 'fan' },
  ];
  const GOAL_BLURB: Record<Goal, string> = {
    profit: 'Most income after electricity. Runs warmer and louder, still inside the thermal guard.',
    balanced: 'Nearly all the income with the edge taken off heat and fan noise.',
    quiet: 'Noticeably cooler and quieter, at the cost of some hashrate.',
  };

  // The GPU coin we tune (intensity applies to GPU coins only).
  const coin = $derived(m?.coins.find((c) => c.device === 'gpu' && (c.running || c.desired)) ?? m?.coins.find((c) => c.device === 'gpu') ?? primaryCoin(m));
  const unit = $derived(coin?.display_unit ?? 'MH/s');

  // ----- simple, conservative response model (documented in the report; backend gap)
  const eff = (i: number) => (i <= 0 ? 25 : Math.min(30, i));
  const hashF = (i: number) => 0.55 + (Math.min(eff(i), 25) / 25) * 0.45;
  const powF = (i: number) => 0.45 + 0.55 * Math.pow(Math.min(eff(i), 25) / 25, 1.2);
  const MODE_H: Record<Mode, number> = { silent: 0.96, balanced: 1, turbo: 1.03 };
  const MODE_P: Record<Mode, number> = { silent: 0.88, balanced: 1, turbo: 1.12 };
  const MODE_T: Record<Mode, number> = { silent: -5, balanced: 0, turbo: 4 };

  interface Plan {
    intensity: number;
    mode: Mode | null;
    reduceC: number;
    stopC: number;
  }
  const current = $derived<Plan | null>(
    cfg && coin ? { intensity: cfg.coins[coin.id]?.gpu_intensity ?? 0, mode: curMode, reduceC: cfg.thermal.gpu_reduce_c, stopC: cfg.thermal.gpu_stop_c } : null,
  );

  function project(p: Plan) {
    if (!current || !m) return null;
    const mh = (x: Mode | null) => (x ? MODE_H[x] : 1);
    const mp = (x: Mode | null) => (x ? MODE_P[x] : 1);
    const mt = (x: Mode | null) => (x ? MODE_T[x] : 0);
    const hr = (hashF(p.intensity) / hashF(current.intensity)) * (mh(p.mode) / mh(current.mode));
    const pr = (powF(p.intensity) / powF(current.intensity)) * (mp(p.mode) / mp(current.mode));
    const h0 = coin?.hashrate ?? null;
    const t0 = m.gpu.temp_c;
    const p0 = m.power_w;
    const g0 = m.earnings.daily_usd_estimate;
    const rate = m.earnings.electricity_usd_per_kwh;
    const temp = t0 != null ? Math.round(45 + (t0 - 45) * pr + (mt(p.mode) - mt(current.mode))) : null;
    const power = p0 != null ? Math.round(p0 * pr) : null;
    const gross = g0 * hr;
    const elec = power != null ? (power * 24 * rate) / 1000 : m.earnings.electricity_daily_usd * pr;
    return { hash: h0 != null ? h0 * hr : null, hr, temp, power, gross, net: gross - elec };
  }

  const proposal = $derived.by<Plan | null>(() => {
    if (!current || !m) return null;
    const goal = prefs.goal;
    const has = (x: Mode) => modes.includes(x);
    const t0 = m.gpu.temp_c ?? 70;
    let p: Plan;
    if (goal === 'profit') p = { intensity: 0, mode: has('turbo') && t0 + 4 < current.reduceC - 3 ? 'turbo' : has('balanced') ? 'balanced' : current.mode, reduceC: current.reduceC, stopC: current.stopC };
    else if (goal === 'balanced') p = { intensity: 20, mode: has('balanced') ? 'balanced' : current.mode, reduceC: current.reduceC, stopC: current.stopC };
    else p = { intensity: 14, mode: has('silent') ? 'silent' : current.mode, reduceC: Math.min(current.reduceC, 82), stopC: Math.min(current.stopC, 87) };
    // never raise the thermal guard; stop must stay above reduce
    p.reduceC = Math.min(p.reduceC, current.reduceC);
    p.stopC = Math.max(p.reduceC + 1, Math.min(p.stopC, current.stopC));
    return p;
  });

  const intText = (i: number) => (i ? String(i) : 'Default');
  const modeText = (x: Mode | null) => (x ? x[0].toUpperCase() + x.slice(1) : '–');
  const changes = $derived.by(() => {
    if (!current || !proposal) return [];
    const out: { label: string; from: string; to: string; icon: IconName }[] = [];
    if (proposal.intensity !== current.intensity) out.push({ label: 'GPU intensity', from: intText(current.intensity), to: intText(proposal.intensity), icon: 'gpu' });
    if (proposal.mode && proposal.mode !== current.mode) out.push({ label: 'Performance mode', from: modeText(current.mode), to: modeText(proposal.mode), icon: 'gauge' });
    if (proposal.reduceC !== current.reduceC) out.push({ label: 'Guard eases off at', from: `${current.reduceC}°`, to: `${proposal.reduceC}°`, icon: 'thermometer' });
    if (proposal.stopC !== current.stopC) out.push({ label: 'Guard stops at', from: `${current.stopC}°`, to: `${proposal.stopC}°`, icon: 'shield' });
    return out;
  });
  const now = $derived(current ? project(current) : null);
  const next = $derived(proposal ? project(proposal) : null);
  const summaryLines = $derived(changes.map((c) => `${c.label}: ${c.from} → ${c.to}`));

  // ----- AI reasoning
  const tw = new Typewriter();
  let aiErr = $state<string | null>(null);
  let aiActions = $state<ProposedAction[]>([]);
  let ctl: AbortController | null = null;
  let lastKey = '';
  async function reason() {
    if (!m || !next || !now) return;
    ctl?.abort();
    const c = (ctl = new AbortController());
    tw.reset();
    aiErr = null;
    aiActions = [];
    const body = {
      topic: 'miner.optimize',
      question: `Optimize my miner for ${GOALS.find((g) => g.value === prefs.goal)?.label}. Explain the trade-offs of this proposal.`,
      data: {
        goal: prefs.goal,
        status: digest(m),
        current: { intensity: current?.intensity, perf_mode: current?.mode, reduce_c: current?.reduceC, stop_c: current?.stopC },
        proposal: { summary: summaryLines.length ? summaryLines : ['No changes — already tuned for this goal'] },
        projected: { hashrate_pct: Math.round((next.hr - 1) * 100), gpu_temp_c: next.temp, power_w: next.power, net_daily_usd: +next.net.toFixed(2) },
      },
    };
    try {
      for await (const ev of sse('/ai/ask', body, { signal: c.signal })) {
        if (ev.event === 'done') break;
        if (ev.event === 'meta') continue;
        if (ev.event === 'actions') {
          const j = ev.json as { actions?: { proposal_id: string; action: string; title: string; args?: Record<string, unknown>; dangerous?: boolean; reason?: string }[] } | undefined;
          aiActions = (j?.actions ?? []).map((p) => ({ id: p.proposal_id, action: p.action, title: p.title, args: p.args, dangerous: p.dangerous, reason: p.reason, proposal_id: p.proposal_id }));
          continue;
        }
        if (ev.event === 'error') {
          const j = ev.json as { error?: string } | undefined;
          throw new Error(j?.error ?? (ev.data || 'The assistant ran into a problem'));
        }
        const j = ev.json as { text?: string; delta?: string } | string | undefined;
        const piece = typeof j === 'string' ? j : j && typeof j === 'object' ? (j.text ?? j.delta) : ev.data;
        if (piece) tw.push(piece);
      }
      tw.end();
    } catch (e) {
      if (c.signal.aborted) return;
      tw.end();
      aiErr = (e as Error).message;
    }
  }
  // stream once per goal (after data is ready), debounced so flicking the control doesn't spam
  $effect(() => {
    const key = `${prefs.goal}|${summaryLines.join(';')}`;
    if (!next || !(caps.has('ai') || !caps.known) || key === lastKey) return;
    const t = setTimeout(() => {
      lastKey = key;
      reason();
    }, 450);
    return () => clearTimeout(t);
  });
  $effect(() => () => ctl?.abort());

  async function runAi(a: ProposedAction) {
    try {
      await runProposed(a);
      haptic('success');
      toast.success(a.title);
      aiActions = aiActions.filter((x) => x.id !== a.id);
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  // ----- apply
  let applying = $state(false);
  let applied = $state<Goal | null>(null);
  async function apply() {
    if (!cfg || !proposal || !current || !coin) return;
    applying = true;
    const prevCfg = $state.snapshot(cfg) as MinerConfig;
    const prevMode = current.mode;
    const nextCfg = structuredClone(prevCfg);
    nextCfg.coins[coin.id].gpu_intensity = proposal.intensity;
    nextCfg.thermal.gpu_reduce_c = proposal.reduceC;
    nextCfg.thermal.gpu_stop_c = proposal.stopC;
    try {
      const r = await api.put<MinerConfigSaved>('/miner/config', nextCfg);
      cfg = r.config;
      if (proposal.mode && proposal.mode !== prevMode && caps.has('perf')) await runAction('perf.set_mode', { mode: proposal.mode }, { silent: true });
      haptic('success');
      applied = prefs.goal;
      const label = GOALS.find((g) => g.value === prefs.goal)?.label ?? 'goal';
      toast.undo(`Optimized for ${label}`, async () => {
        try {
          const back = await api.put<MinerConfigSaved>('/miner/config', prevCfg);
          cfg = back.config;
          if (prevMode && proposal.mode && prevMode !== proposal.mode) await runAction('perf.set_mode', { mode: prevMode }, { silent: true });
          applied = null;
          toast.success('Restored previous settings');
        } catch (e) {
          toast.error(e);
        }
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      applying = false;
    }
  }

  const delta = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null ? null : b - a);
  const sign = (v: number, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(d)}`;
  const unsupported = $derived(caps.known && !caps.has('miner'));
</script>

<Page title="Optimize" subtitle="Trade hashrate against heat and noise">
  {#snippet header()}
    <Segmented options={GOALS} value={prefs.goal} onchange={(v) => (prefs.goal = v)} label="Goal" />
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="No Miner on This PC" body="The agent on this PC doesn't include the miner module." />
  {:else if err && !cfg}
    <EmptyState icon="warning" tone="bad" title="Couldn't Load Settings" body={err}>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={load}>Try Again</Button>{/snippet}
    </EmptyState>
  {:else if !cfg || !m || !current || !proposal || !now || !next}
    <div class="stack">
      <Skeleton h="180px" r="var(--r-card)" />
      <Skeleton h="140px" r="var(--r-card)" />
    </div>
  {:else}
    <div class="stack">
      <p class="blurb">{GOAL_BLURB[prefs.goal]}</p>

      <!-- projection -->
      <Card title="Projected" icon="trending-up" tint={prefs.goal === 'profit' ? 'good' : prefs.goal === 'quiet' ? 'cool' : 'accent'} meta={coin ? coin.name : undefined}>
        {#if coin?.hashrate == null}
          <p class="warnline"><Icon name="info" size={15} /> Not mining right now, so these are estimates from your settings. Start the miner for a live baseline.</p>
        {/if}
        <div class="proj num">
          <div class="pc">
            <span class="k">Hashrate</span>
            <b>{next.hash != null ? `${hashNum(next.hash, unit)}` : `${Math.round(next.hr * 100)}%`}<small>{next.hash != null ? unit : 'of now'}</small></b>
            {#if Math.abs(next.hr - 1) > 0.004}<span class="d" class:down={next.hr < 1} class:up={next.hr > 1}>{sign((next.hr - 1) * 100)}%</span>{:else}<span class="d">no change</span>{/if}
          </div>
          <div class="pc">
            <span class="k">GPU Temp</span>
            <b>{next.temp != null ? `${next.temp}°` : '–'}</b>
            {#if delta(now.temp, next.temp)}<span class="d" class:up={delta(now.temp, next.temp)! < 0} class:down={delta(now.temp, next.temp)! > 0}>{sign(delta(now.temp, next.temp)!)}°</span>{:else}<span class="d">no change</span>{/if}
          </div>
          <div class="pc">
            <span class="k">Power</span>
            <b>{next.power != null ? next.power : '–'}<small>W</small></b>
            {#if delta(now.power, next.power)}<span class="d" class:up={delta(now.power, next.power)! < 0} class:down={delta(now.power, next.power)! > 0}>{sign(delta(now.power, next.power)!)} W</span>{:else}<span class="d">no change</span>{/if}
          </div>
          <div class="pc">
            <span class="k">Net / Day</span>
            <b>{money(next.net)}</b>
            {#if Math.abs(next.net - now.net) >= 0.005}<span class="d" class:up={next.net > now.net} class:down={next.net < now.net}>{next.net > now.net ? '+' : '−'}{money(Math.abs(next.net - now.net))}</span>{:else}<span class="d">no change</span>{/if}
          </div>
        </div>
        <p class="fine">Estimates from your current readings. Real results depend on room temperature and the pool.</p>
      </Card>

      <!-- changes -->
      <Card title="Changes" icon="sliders" tint="accent" meta={changes.length ? `${changes.length}` : undefined}>
        {#if changes.length}
          <ul class="changes">
            {#each changes as c (c.label)}
              <li>
                <span class="ci"><Icon name={c.icon} size={16} /></span>
                <span class="cl">{c.label}</span>
                <span class="cv num"><s>{c.from}</s><Icon name="chevron-right" size={13} stroke={2.4} /><b>{c.to}</b></span>
              </li>
            {/each}
          </ul>
          {#if proposal.mode && proposal.mode !== current.mode && !caps.has('perf')}
            <p class="fine">Performance modes aren't available on this PC, so only miner settings will change.</p>
          {/if}
          <div class="apply">
            {#if applied === prefs.goal}
              <div class="done"><Icon name="check-circle" size={18} /> Applied. You can undo from the notification.</div>
            {:else}
              <HoldButton label="Hold to Apply" holdingLabel="Applying…" icon="check" tone="accent" full busy={applying} onconfirm={apply} />
            {/if}
          </div>
        {:else}
          <div class="done"><Icon name="check-circle" size={18} /> Already tuned for {GOALS.find((g) => g.value === prefs.goal)?.label}.</div>
        {/if}
      </Card>

      <!-- AI -->
      {#if caps.has('ai') || !caps.known}
        <Card title="Why This" icon="sparkle" tint="accent">
          {#if aiErr}
            <div class="aierr">
              <span>{aiErr}</span>
              <Button size="sm" variant="tinted" icon="refresh" onclick={reason}>Retry</Button>
            </div>
          {:else if !tw.shown}
            <div class="thinking"><Spinner size={16} /> Thinking it through…</div>
          {:else}
            <div class="md">
              <!-- eslint-disable-next-line svelte/no-at-html-tags -->
              {@html md(tw.shown)}{#if !tw.done}<span class="caret"></span>{/if}
            </div>
          {/if}
          {#if aiActions.length}
            <div class="chips">
              {#each aiActions as a (a.id)}
                {#if a.dangerous}
                  <HoldButton label={a.title} icon="wand" tone="warn" duration={900} onconfirm={() => runAi(a)} />
                {:else}
                  <Button size="sm" variant="tinted" icon="wand" onclick={() => runAi(a)}>{a.title}</Button>
                {/if}
              {/each}
            </div>
          {/if}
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
  .blurb {
    margin: 0 2px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.4;
  }
  .warnline {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .proj {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-4) var(--sp-3);
  }
  .pc {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .k {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .pc b {
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    color: var(--label);
    line-height: 1.15;
  }
  .pc small {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    margin-left: 4px;
  }
  .d {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .d.up {
    color: var(--good);
  }
  .d.down {
    color: var(--warn);
  }
  .fine {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    line-height: 1.4;
  }
  .changes {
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
    border-bottom: 0.5px solid var(--separator);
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
    background: var(--accent-softer);
    color: var(--accent);
    flex: none;
  }
  .cl {
    flex: 1;
    color: var(--label);
    font-size: var(--fs-subhead);
  }
  .cv {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .cv s {
    text-decoration-thickness: 1px;
  }
  .cv b {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .apply {
    margin-top: var(--sp-4);
  }
  .done {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--good);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    padding: var(--sp-2) 0;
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
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
</style>
