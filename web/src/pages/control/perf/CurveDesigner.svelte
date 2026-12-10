<!--
  AI fan-curve designer (sheet). Streams POST /ai/fan-curve as SSE (status → reasoning deltas →
  `curves` → `notes` → `done`): the reasoning types in as it arrives, the proposed curve morphs out
  of the current one as an overlay on the editor, 1–2 numbered notes explain the key points, and a
  steady-state prediction (from the last days of telemetry; its basis is spelled out: "Based on 7 days
  of telemetry at your usual 64–71° load") shows peak temperature, fan RPM and the noise change
  before anything is applied. Falls back to the plain JSON reply (typed in locally).
  The proposal is held to the goal (curve.ts constrainCurve): "quieter" never runs a fan faster than
  the current curve at any temperature, "cooler" never slower. If that leaves nothing worth
  changing, the headline says so ("Already near the quietest safe curve") and there's no Apply.
  Apply / Edit First / Save as Profile live in the sheet's pinned footer, disabled while the
  reply streams (Stop sits next to the goal).
  While text streams, unclosed markdown markers (`**`, `*`, `` ` ``) are held back until they close,
  so raw asterisks never flash. The chart always compares: the current curve is the dashed "Now"
  line (secondary label colour) under the proposal.
  After Apply the sheet stays open on the post-apply watch (PerfWatch): 10 minutes of predicted vs
  actual temperature (with a live trace) and noise (measured RPM vs what the old curve would run),
  with one-tap Revert. Done closes the sheet; the watch carries on in the page's pill.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import FanCurveEditor from '../FanCurveEditor.svelte';
  import { sse } from '$lib/core/sse';
  import { ApiError } from '$lib/core/api';
  import { md } from '$lib/core/md';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { CurveLimits, CurvePoint, FanId } from '$lib/types/system';
  import type { Proposal } from '$lib/types/ai';
  import { AI_IDEAS, FAN_LABEL, bandGain, constrainCurve, curveAt, fromPairs, goalKind, rpmAt, same, validate, type CurveNote, type Pair, type RpmTable } from '../curve';
  import { WATCH_MS, type PerfWatch } from './watch.svelte.js';
  import { basisLine, predict, sessionNoise, sessions, usualLoad, type FanPrediction, type PerfSession, type Prediction } from './predict';
  import AppIcon from './AppIcon.svelte';
  import { appIcon as gameIcon, loadInstalled } from '../../miner/apps.svelte.js';
  import type { IconName } from '$lib/ui/icons';
  import type { DesignResult } from './types';

  interface Props {
    open?: boolean;
    modeLabel: string;
    current: Record<FanId, CurvePoint[] | null>;
    limits: CurveLimits;
    rpm: Record<FanId, RpmTable>;
    /** prefill (deep link ?sheet=design&goal=…); starts designing right away */
    seed?: string;
    initialFan?: FanId;
    onapply: (r: DesignResult) => Promise<boolean>;
    onedit: (curves: Record<FanId, CurvePoint[]>, fan: FanId) => void;
    /** save the proposal as a named profile (tied to an app or schedule) instead of applying it now */
    onsave?: (curves: Record<FanId, CurvePoint[]>, goal: string) => void;
    /** the page's post-apply watch: after Apply the sheet shows predicted vs actual from it */
    watch?: PerfWatch;
  }
  let { open = $bindable(false), modeLabel, current, limits, rpm, seed = '', initialFan = 'cpu', onapply, onedit, onsave, watch }: Props = $props();

  type Phase = 'idle' | 'stream' | 'ready' | 'error' | 'watch';
  let phase = $state<Phase>('idle');
  let goal = $state('');
  let asked = $state('');
  let status = $state('');
  let text = $state('');
  let notes = $state<CurveNote[]>([]);
  let proposal = $state<Proposal | null>(null);
  let model = $state('');
  let err = $state<string | null>(null);
  let fan = $state<FanId>('cpu');
  let pred = $state<Prediction | null>(null);
  let predBusy = $state(false);
  let applying = $state(false);
  let ctl: AbortController | null = null;

  // the user's real sessions ("during YouTube") — noise context for the proposal
  let sess = $state<PerfSession[]>([]);
  const KIND_ICON: Record<PerfSession['kind'], IconName> = { game: 'gamepad', browse: 'globe', work: 'terminal', app: 'apps', mining: 'pickaxe', idle: 'moon', video: 'film', other: 'apps' };
  let curves = $state<Record<FanId, CurvePoint[]> | null>(null);
  /** the proposal had to be pulled back to honour the goal (shown under the chart) */
  let clamped = $state(false);
  const noise = $derived(curves ? sessionNoise(sess, current, curves, rpm).slice(0, 4) : []);
  const kind = $derived(goalKind(asked));
  /** temperature band the gain is judged over: where the PC usually sits under load */
  const band = $derived.by(() => {
    const l = usualLoad(sess) ?? pred?.load ?? null;
    return l ? { lo: l.lo - 5, hi: l.hi + 5 } : { lo: 50, hi: 85 };
  });
  /** does the (constrained) proposal actually move toward the goal? */
  const gain = $derived.by(() => {
    if (!curves || !kind) return true;
    const fans = (['cpu', 'gpu'] as FanId[]).filter((f) => current[f] && curves![f]);
    const g = fans.map((f) => bandGain(curves![f], current[f]!, rpm[f], band.lo, band.hi));
    if (kind === 'quiet') return g.some((x) => x.quieter >= 1) || noise.some((n) => n.db <= -1) || !!(pred && ((pred.cpu?.db ?? 0) <= -1 || (pred.gpu?.db ?? 0) <= -1));
    return g.some((x) => x.faster >= 3) || !!(pred && ((pred.cpu && pred.cpu.temp <= pred.cpu.observed - 1) || (pred.gpu && pred.gpu.temp <= pred.gpu.observed - 1)));
  });
  const noGain = $derived(phase === 'ready' && !!curves && !gain);
  const basis = $derived(basisLine(pred, sess));
  const headline = $derived.by(() => {
    if (noGain) return kind === 'quiet' ? 'Already near the quietest safe curve' : 'Already about as cool as these fans allow';
    const top = noise[0];
    if (!top) return '';
    const quieter = noise.filter((n) => n.db <= -1);
    const louder = noise.filter((n) => n.db >= 1);
    const names = (l: typeof noise) => l.slice(0, 2).map((n) => n.session.label).join(' and ');
    if (quieter.length && !louder.length) return `Quieter than now during ${names(quieter)}`;
    if (louder.length && !quieter.length) return `Louder than now during ${names(louder)}`;
    if (quieter.length) return `Quieter during ${names(quieter)}, louder during ${names(louder)}`;
    return 'Sounds about the same as now during your usual sessions';
  });


  const toCurve = (v: unknown): CurvePoint[] | null => {
    const pts = (v && typeof v === 'object' && 'points' in (v as object) ? (v as { points: unknown }).points : v) as unknown[];
    if (!Array.isArray(pts) || !pts.length) return null;
    return Array.isArray(pts[0]) ? fromPairs(pts as Pair[]) : (pts as CurvePoint[]).map((p) => ({ temp: p.temp, pct: p.pct }));
  };
  const toCurves = (v: unknown): Record<FanId, CurvePoint[]> | null => {
    const o = v as { cpu?: unknown; gpu?: unknown } | null;
    const c = toCurve(o?.cpu);
    const g = toCurve(o?.gpu);
    return c && g ? { cpu: c, gpu: g } : null;
  };

  // deep link: open with a goal → design immediately
  let seeded = '';
  $effect(() => {
    if (open && seed && seed !== seeded) {
      seeded = seed;
      design(seed);
    }
  });
  $effect(() => {
    if (!open) ctl?.abort();
  });
  // closing the sheet after Apply: start fresh next time (the watch carries on in the page pill)
  $effect(() => {
    if (open || phase !== 'watch') return;
    const t = setTimeout(() => {
      reset();
      goal = '';
    }, 450);
    return () => clearTimeout(t);
  });

  /**
   * Streaming markdown: drop a trailing marker that hasn't been closed yet ("fans **under 35%")
   * so it never shows as raw asterisks; it reappears, formatted, once the closing marker arrives.
   */
  function holdBack(s: string): string {
    let out = s;
    for (const mk of ['**', '`']) {
      if ((out.split(mk).length - 1) % 2) out = out.slice(0, out.lastIndexOf(mk));
    }
    // single-star italics (ignore '**' runs and "* " list bullets); a trailing lone '*' (half of a
    // '**' still on its way) is dropped by the same rule
    const singles: number[] = [];
    for (const m of out.matchAll(/\*+/g)) {
      if (m[0].length !== 1) continue;
      const i = m.index ?? 0;
      const bullet = /(^|\n)[ \t]*$/.test(out.slice(0, i)) && /\s/.test(out[i + 1] ?? '');
      if (!bullet) singles.push(i);
    }
    if (singles.length % 2) out = out.slice(0, singles[singles.length - 1]);
    return out;
  }
  const shownText = $derived(phase === 'stream' ? holdBack(text) : text);

  function reset() {
    ctl?.abort();
    phase = 'idle';
    text = '';
    status = '';
    curves = null;
    clamped = false;
    notes = [];
    proposal = null;
    pred = null;
    err = null;
    undone = false;
    beforeC = null;
  }

  async function typeIn(full: string, sig: AbortSignal) {
    if (settings.reducedMotion) return void (text = full);
    const words = full.match(/\S+\s*/g) ?? [full];
    for (let i = 0; i < words.length && !sig.aborted; i += 3) {
      text += words.slice(i, i + 3).join('');
      await new Promise((r) => setTimeout(r, 24));
    }
  }

  async function design(input = goal) {
    const g = input.trim();
    if (!g) return;
    reset();
    goal = g;
    asked = g;
    fan = initialFan;
    phase = 'stream';
    status = 'Thinking…';
    haptic('light');
    const c = (ctl = new AbortController());
    let final: Record<string, unknown> | null = null;
    try {
      for await (const ev of sse('/ai/fan-curve', { goal: g, stream: true }, { signal: c.signal })) {
        const j = ev.json as Record<string, unknown> | undefined;
        switch (ev.event) {
          case 'meta':
            model = String(j?.model ?? '');
            break;
          case 'status':
            status = String(j?.text ?? ev.data);
            break;
          case 'delta':
            text += String(j?.text ?? ev.data);
            break;
          case 'curves':
            curves = fit(toCurves(j));
            if (curves) onCurves(curves);
            break;
          case 'notes':
            notes = Array.isArray(j) ? (j as CurveNote[]) : [];
            break;
          case 'error':
            throw new Error(String(j?.error ?? j?.message ?? (ev.data || 'The assistant stopped')));
          case 'message':
          case 'done':
            if (j && typeof j === 'object' && ('curves' in j || 'explanation' in j)) final = j;
            break;
        }
      }
      if (final) {
        const fc = fit(toCurves(final.curves));
        if (fc && !curves) {
          curves = fc;
          onCurves(fc);
        }
        if (Array.isArray(final.notes) && !notes.length) notes = final.notes as CurveNote[];
        proposal = (final.proposal as Proposal | null) ?? null;
        model ||= String(final.model ?? '');
        if (!text && final.explanation) {
          status = 'Explaining…';
          await typeIn(String(final.explanation), c.signal);
        }
      }
      if (!curves) throw new Error('The assistant didn’t return a curve. Try describing it differently.');
      phase = 'ready';
      haptic('success');
    } catch (e) {
      if (c.signal.aborted || (e instanceof ApiError && e.code === 'aborted')) return;
      err = e instanceof Error ? e.message : 'The assistant couldn’t design a curve';
      phase = 'error';
      haptic('error');
    }
  }

  /** Hold the proposal to the goal, pointwise against the current curve (see header). */
  function fit(c: Record<FanId, CurvePoint[]> | null): Record<FanId, CurvePoint[]> | null {
    const k = goalKind(asked);
    if (!c || !k) return c;
    const out = { ...c };
    for (const f of ['cpu', 'gpu'] as FanId[]) {
      const cur = current[f];
      if (!cur) continue;
      out[f] = constrainCurve(k, c[f], cur, limits);
      if (!same(out[f], c[f])) clamped = true;
    }
    return out;
  }

  function onCurves(c: Record<FanId, CurvePoint[]>) {
    haptic('tick');
    if (!sess.length) {
      void loadInstalled();
      sessions().then((l) => (sess = l)).catch(() => {});
    }
    predBusy = true;
    predict(current, c, rpm)
      .then((p) => (pred = p))
      .catch(() => (pred = null))
      .finally(() => (predBusy = false));
  }

  const fanNotes = $derived(notes.filter((n) => n.fan === fan));
  const shown = $derived(curves?.[fan] ?? null);
  const problem = $derived(curves ? (validate(curves.cpu, limits) ?? validate(curves.gpu, limits)) : null);
  const fp = $derived<FanPrediction | null>(pred?.[fan] ?? null);
  const streaming = $derived(phase === 'stream');

  async function apply() {
    if (!curves) return;
    applying = true;
    const before = { cpu: current.cpu, gpu: current.gpu };
    const ok = await onapply({
      curves,
      proposal,
      predicted: { cpu: pred?.cpu?.temp ?? null, gpu: pred?.gpu?.temp ?? null },
      noise: { cpu: pred?.cpu?.db ?? null, gpu: pred?.gpu?.db ?? null },
    });
    applying = false;
    if (!ok) return;
    if (watch) {
      // stay open: show how the new curve does against the prediction
      beforeC = before;
      undone = false;
      phase = 'watch';
    } else {
      open = false;
      reset();
      goal = '';
    }
  }

  // ------------------------------------------------------------------ post-apply watch (phase 'watch')
  let beforeC = $state<Record<FanId, CurvePoint[] | null> | null>(null);
  let undone = $state(false);
  let reverting = $state(false);
  const ws = $derived(watch?.s ?? null);
  const wPred = $derived(ws?.predicted[fan] ?? fp?.temp ?? null);
  const wNow = $derived(ws?.last?.[fan] ?? null);
  const wPeak = $derived(ws?.max[fan] || null);
  const wNoisePred = $derived(ws?.noise?.[fan] ?? fp?.db ?? null);
  /** measured noise change: live RPM vs what the previous curve would run at the same temperature */
  const wNoiseNow = $derived.by(() => {
    const l = ws?.last;
    const b = beforeC?.[fan];
    if (!l || !b) return null;
    const t = l[fan];
    const r = fan === 'cpu' ? l.cpu_rpm : l.gpu_rpm;
    if (t == null || r == null) return null;
    const r0 = rpmAt(rpm[fan], curveAt(b, t));
    if (!r0 && !r) return 0;
    const db = 50 * Math.log10(Math.max(300, r) / Math.max(300, r0));
    return Math.max(-20, Math.min(20, Math.round(db * 10) / 10));
  });
  const warm = $derived(wPred != null && wPeak != null && wPeak > wPred + 1);
  const wState = $derived<'undone' | 'reverted' | 'held' | 'stopped' | 'watching'>(
    undone ? 'undone' : ws?.reverted ? 'reverted' : ws?.finished ? 'held' : ws ? 'watching' : 'stopped',
  );
  const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
  /** trace of the selected fan's temperature against the prediction, as SVG paths (300×64 box) */
  const trace = $derived.by(() => {
    const tr = (ws?.trace ?? []).map(([s, c, g]) => [s, fan === 'cpu' ? c : g] as const).filter((p): p is readonly [number, number] => p[1] != null);
    const vals = [...tr.map((p) => p[1]), ...(wPred != null ? [wPred] : [])];
    if (!vals.length) return null;
    const lo = Math.floor(Math.min(...vals) - 3);
    const hi = Math.ceil(Math.max(...vals) + 3);
    const X = (s: number) => Math.min(300, (s * 1000 * 300) / WATCH_MS);
    const Y = (v: number) => 4 + (1 - (v - lo) / Math.max(1, hi - lo)) * 56;
    const line = tr.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ');
    const last = tr[tr.length - 1];
    return { line, predY: wPred != null ? Y(wPred) : null, dot: last ? { x: X(last[0]), y: Y(last[1]) } : null };
  });

  async function revertWatch() {
    if (!watch || reverting) return;
    reverting = true;
    haptic('medium');
    try {
      if (await watch.revertNow()) {
        undone = true;
        haptic('success');
        toast.show('Previous fan curves restored', { icon: 'restart' });
      }
    } finally {
      reverting = false;
    }
  }
  function done() {
    haptic('light');
    open = false;
  }
  function edit() {
    if (!curves) return;
    onedit(curves, fan);
    open = false;
  }
  function save() {
    if (!curves || !onsave) return;
    onsave(curves, asked);
    open = false;
  }

  const signed = (n: number, unit = '') => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n)}${unit}`;
</script>

<Sheet bind:open title="Design a Fan Curve" subtitle="For {modeLabel} mode" detents={['auto']}>
  {#snippet footer()}
    <div class="foot">
      {#if phase === 'idle' || phase === 'error'}
        <Button variant="filled" size="lg" full icon="sparkle" disabled={!goal.trim()} onclick={() => design()}>Design Curve</Button>
      {:else if phase === 'watch'}
        {#if wState === 'watching' || wState === 'held'}
          <div class="acts">
            <Button variant="gray" full icon="restart" loading={reverting} onclick={revertWatch}>Revert</Button>
            <Button variant="filled" full onclick={done}>Done</Button>
          </div>
        {:else if wState === 'reverted'}
          <div class="acts">
            <Button variant="gray" full icon="check" onclick={() => (haptic('medium'), watch?.reapply())}>Apply Again</Button>
            <Button variant="filled" full onclick={done}>Done</Button>
          </div>
        {:else if wState === 'undone'}
          <div class="acts">
            <Button variant="gray" full icon="check" loading={applying} onclick={apply}>Apply Again</Button>
            <Button variant="filled" full onclick={done}>Done</Button>
          </div>
        {:else}
          <Button variant="filled" size="lg" full onclick={done}>Done</Button>
        {/if}
      {:else if noGain}
        <div class="acts">
          <Button variant="gray" full icon="edit" onclick={edit}>Edit Anyway</Button>
          <Button variant="filled" full onclick={() => (haptic('light'), reset())}>Try Another Goal</Button>
        </div>
      {:else}
        <Button variant="filled" size="lg" full icon="check" loading={applying} disabled={streaming || !curves || !!problem} onclick={apply}>
          {streaming ? 'Apply When Ready' : 'Apply Curves'}
        </Button>
        <div class="acts">
          <Button variant="gray" full icon="edit" disabled={streaming || !curves} onclick={edit}>Edit First</Button>
          {#if onsave}<Button variant="gray" full icon="star" disabled={streaming || !curves} onclick={save}>Save as Profile</Button>{/if}
        </div>
      {/if}
    </div>
  {/snippet}
  <div class="ai">
    {#if phase === 'idle' || phase === 'error'}
      <label class="field">
        <span class="sr-only">Describe the curve you want</span>
        <textarea
          bind:value={goal}
          rows="3"
          placeholder="Describe how it should sound and feel — “quiet while I’m on calls, but never let it get hot”"
          onkeydown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && design()}
        ></textarea>
      </label>
      <div class="ideas">
        {#each AI_IDEAS as idea (idea)}
          <Pressable class="idea" haptic="select" onclick={() => design(idea)}>{idea}</Pressable>
        {/each}
      </div>
      {#if err}
        <EmptyState compact tone="bad" icon="warning" title="Couldn’t design a curve" body={err} />
      {/if}
      <p class="fine">Uses the last few days of temperatures from this PC. Nothing changes until you apply it.</p>
    {:else}
      <div class="goal">
        <Icon name="sparkle" size={14} stroke={2.2} /><span>“{asked}”</span>
        {#if phase === 'ready'}
          <button type="button" class="chg" onclick={() => (haptic('light'), reset())}>Change</button>
        {:else if streaming}
          <button type="button" class="chg stop" onclick={() => (haptic('light'), reset())}><Icon name="stop" size={12} stroke={2.4} />Stop</button>
        {/if}
      </div>

      <Segmented bind:value={fan} size="sm" label="Fan" options={[{ value: 'cpu', label: 'CPU', icon: 'cpu' }, { value: 'gpu', label: 'GPU', icon: 'gpu' }]} />

      <div class="chart" class:busy={streaming && !curves}>
        {#if current[fan] || beforeC?.[fan]}
          <FanCurveEditor
            points={(phase === 'watch' ? beforeC?.[fan] : null) ?? current[fan]!}
            proposal={shown}
            notes={phase === 'ready' || (phase === 'stream' && notes.length) ? fanNotes : []}
            rpm={rpm[fan]}
            {limits}
            handles={false}
            compare
            tint={fan === 'cpu' ? 'accent' : 'cool'}
            label="{phase === 'watch' ? 'Applied' : 'Proposed'} {FAN_LABEL[fan]} curve"
          />
        {:else}
          <Skeleton h={230} r="14px" />
        {/if}
        {#if streaming && !curves}
          <div class="scan" aria-hidden="true"></div>
        {/if}
      </div>
      <div class="legend">
        <span class="lg"><i class="sw now"></i>{phase === 'watch' ? 'Before' : 'Now'}</span>
        {#if shown}<span class="lg"><i class="sw {fan}"></i>{phase === 'watch' ? 'Applied' : 'Proposed'}</span>{:else if streaming}<span class="lg wait">Proposal on its way…</span>{/if}
        {#if problem && phase !== 'watch'}<span class="lg bad">{problem}</span>{:else if clamped && curves && phase !== 'watch'}<span class="lg clamp"><Icon name="check" size={12} stroke={2.6} />{kind === 'quiet' ? 'Never louder than now at any temperature' : 'Never slower than now at any temperature'}</span>{/if}
      </div>

      {#if phase !== 'watch'}
        {#if fanNotes.length}
          <ol class="notes">
            {#each fanNotes as n, i (n.text)}
              <li style="--i:{i}"><span class="num-badge">{i + 1}</span><span>{n.text}</span></li>
            {/each}
          </ol>
        {/if}

        {#if noGain}
          <div class="verdict" role="status">
            <span class="v-ic"><Icon name="check-circle" size={18} stroke={2.2} /></span>
            <div>
              <b>{headline}</b>
              <small>
                {kind === 'quiet'
                  ? 'Your fans already run at or below what this goal asks for at your usual temperatures, so there’s nothing worth applying.'
                  : 'Your fans already ramp at least this hard at your usual temperatures, so there’s nothing worth applying.'}
                {basis ? ` ${basis}.` : ''}
              </small>
            </div>
          </div>
        {/if}
        {#if curves}
          <div class="predict" aria-label="Predicted at steady state">
            <div class="p-head">
              <span>Predicted at steady state · {FAN_LABEL[fan]}</span>
              {#if basis}<small>{basis}</small>{:else if predBusy}<small>Reading telemetry…</small>{/if}
            </div>
            {#if fp}
              <div class="stats">
                <div class="st">
                  <small>Max temp</small>
                  <b class="num">{fp.temp}°</b>
                  <em class:up={fp.temp > fp.observed} class:down={fp.temp < fp.observed}>{fp.temp === fp.observed ? 'same as now' : `${signed(fp.temp - fp.observed, '°')} vs now`}</em>
                </div>
                <div class="st">
                  <small>Fan at peak</small>
                  <b class="num">{fp.rpm.toLocaleString()}<span>RPM</span></b>
                  <em>{fp.rpmNow ? `${signed(fp.rpm - fp.rpmNow)} RPM` : 'was off'}</em>
                </div>
                <div class="st">
                  <small>Noise</small>
                  <b class="num">{signed(fp.db)}<span>dB</span></b>
                  <em class:down={fp.db < -0.5} class:up={fp.db > 0.5}>{fp.db < -0.5 ? 'quieter' : fp.db > 0.5 ? 'louder' : 'about the same'}</em>
                </div>
              </div>
            {:else if predBusy}
              <Skeleton h={58} r="12px" />
            {:else}
              <p class="fine">Not enough history yet to predict temperatures — the watch after applying will keep an eye on it.</p>
            {/if}
          </div>
          {#if noise.length && !noGain}
            <section class="sess" aria-label="Noise during your usual sessions">
              <h3>{headline}</h3>
              <ul>
                {#each noise as n, i (n.session.id)}
                  {@const src = n.session.icon_url ?? (n.session.app ? gameIcon(n.session.app) : null)}
                  <li style="--i:{i}">
                    {#if src}
                      <AppIcon {src} name={n.session.label} size={26} fallback={KIND_ICON[n.session.kind]} />
                    {:else}
                      <span class="k"><Icon name={KIND_ICON[n.session.kind]} size={15} stroke={2} /></span>
                    {/if}
                    <span class="s-l">{n.session.label}<small>{n.session.hours < 1 ? `${Math.round(n.session.hours * 60)} min` : `${n.session.hours.toFixed(1)} h`} a day</small></span>
                    <b class="num" class:down={n.db <= -1} class:up={n.db >= 1}>{Math.abs(n.db) < 1 ? 'Same' : `${signed(Math.round(n.db))} dB`}</b>
                  </li>
                {/each}
              </ul>
            </section>
          {/if}
        {/if}

        <div class="explain" class:streaming>
          {#if streaming}
            <p class="status" role="status"><span class="spark"><Icon name="sparkle" size={15} stroke={2.2} /></span>{status}</p>
          {/if}
          {#if shownText}<div class="md">{@html md(shownText)}</div>{:else if streaming}<Skeleton h={14} w="92%" /><Skeleton h={14} w="74%" />{/if}
        </div>

        {#if phase === 'ready' && !noGain}
          <p class="fine">Applies to both fans in {modeLabel} mode{model ? ` · ${model}` : ''}. After applying I’ll watch the temperatures for 10 minutes.</p>
        {/if}
      {:else}
        <section class="wcard" class:warm class:calm={wState === 'held'} aria-label="After applying: predicted vs actual" aria-live="polite">
          <div class="w-head">
            <span class="w-ic" class:bad={wState === 'reverted'} class:good={wState === 'held' || wState === 'undone'}>
              <Icon name={wState === 'reverted' || wState === 'undone' ? 'restart' : wState === 'held' ? 'check-circle' : warm ? 'thermometer' : 'timeline'} size={16} stroke={2.2} />
            </span>
            <div class="w-t">
              {#if wState === 'watching'}
                <b>{warm ? 'Running warmer than predicted' : 'On track so far'}</b>
                <small>{mmss(watch?.left ?? 0)} left of the 10-minute watch</small>
              {:else if wState === 'held'}
                <b>The new curve held up</b>
                <small>{wPeak != null && wPred != null ? `Peak ${wPeak}° vs ${wPred}° predicted over 10 minutes` : 'Finished the 10-minute watch'}</small>
              {:else if wState === 'reverted'}
                <b>Reverted automatically</b>
                <small>{ws?.reverted ? `${ws.reverted.sensor} reached ${ws.reverted.temp}°, past the ${ws.reverted.limit}° limit` : 'It ran too hot'}</small>
              {:else if wState === 'undone'}
                <b>Previous curves restored</b>
                <small>The fans are back on the curves you had before</small>
              {:else}
                <b>Applied</b>
                <small>Not watching this change</small>
              {/if}
            </div>
          </div>
          {#if wState === 'watching'}
            <div class="w-bar" aria-hidden="true"><i style="transform: scaleX({watch?.progress ?? 0})"></i></div>
          {/if}
          {#if wState !== 'undone'}
            <div class="w-cols">
              <div class="w-col">
                <small>Temperature · {FAN_LABEL[fan]}</small>
                <div class="w-vals">
                  <span><em>Predicted</em><b class="num">{wPred != null ? `${wPred}°` : '—'}</b></span>
                  <span><em>Actual</em><b class="num" class:up={warm}>{wNow != null ? `${Math.round(wNow)}°` : '—'}</b></span>
                </div>
                {#if wPeak != null}<em class="w-fine">Peak so far {wPeak}°</em>{/if}
              </div>
              <div class="w-col">
                <small>Noise vs before</small>
                <div class="w-vals">
                  <span><em>Predicted</em><b class="num">{wNoisePred != null ? `${signed(Math.round(wNoisePred))} dB` : '—'}</b></span>
                  <span><em>Actual</em><b class="num" class:down={wNoiseNow != null && wNoiseNow <= -1} class:up={wNoiseNow != null && wNoiseNow >= 1}>{wNoiseNow != null ? `${signed(Math.round(wNoiseNow))} dB` : '—'}</b></span>
                </div>
                <em class="w-fine">From measured fan speed</em>
              </div>
            </div>
            {#if trace}
              <div class="w-trace" class:cool={fan === 'gpu'}>
                <svg viewBox="0 0 300 64" preserveAspectRatio="none" aria-hidden="true">
                  {#if trace.predY != null}<line class="pl" x1="0" x2="300" y1={trace.predY} y2={trace.predY} />{/if}
                  {#if trace.line}<path class="al" d={trace.line} />{/if}
                </svg>
                {#if trace.dot}<i class="w-dot" style="left: {(trace.dot.x / 300) * 100}%; top: {(trace.dot.y / 64) * 100}%"></i>{/if}
                <div class="w-ax"><span>Applied</span><span>+5 min</span><span>+10 min</span></div>
              </div>
              <div class="legend w-lg">
                <span class="lg"><i class="sw now"></i>Predicted</span>
                <span class="lg"><i class="sw {fan}"></i>Actual</span>
              </div>
            {/if}
          {/if}
        </section>
      {/if}
    {/if}
  </div>
</Sheet>

<style>
  .ai {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .field {
    display: block;
    background: var(--fill-3);
    border-radius: var(--r-control);
    padding: var(--sp-3) var(--sp-4);
  }
  textarea {
    width: 100%;
    border: 0;
    outline: 0;
    resize: none;
    background: transparent;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    line-height: 1.35;
  }
  textarea::placeholder {
    color: var(--label-3);
  }
  .ideas {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .ideas :global(.idea) {
    padding: 8px 12px;
    border-radius: var(--r-pill);
    background: var(--accent-softer);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    min-height: 36px;
    display: inline-flex !important;
    align-items: center;
  }
  .goal {
    display: flex;
    gap: 6px;
    align-items: baseline;
    color: var(--label-2);
    font-size: var(--fs-subhead);
    font-style: italic;
  }
  .goal :global(svg) {
    color: var(--accent);
    flex: none;
    align-self: center;
  }
  .goal span {
    flex: 1;
    min-width: 0;
  }
  .chg {
    flex: none;
    border: 0;
    background: none;
    padding: 4px 2px;
    min-height: 32px;
    color: var(--accent);
    font: inherit;
    font-style: normal;
    font-size: var(--fs-subhead);
    cursor: pointer;
  }
  .sess {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    animation: ao-rise-in 360ms var(--ease-out) both;
  }
  .sess h3 {
    margin: 0;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .sess ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .sess li {
    display: flex;
    align-items: center;
    gap: 10px;
    animation: ao-fade-in 300ms var(--ease-out) both;
    animation-delay: calc(var(--i) * 60ms);
  }
  .k {
    flex: none;
    width: 26px;
    height: 26px;
    border-radius: 7px;
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .s-l {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .s-l small {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .sess b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .sess b.down {
    color: var(--good);
  }
  .sess b.up {
    color: var(--warn);
  }
  .chart {
    position: relative;
    margin: 0 -4px;
    overflow: hidden;
    border-radius: 14px;
  }
  .scan {
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: linear-gradient(90deg, transparent, var(--accent-softer), transparent);
    width: 40%;
    animation: scan 1.6s var(--ease-in-out, ease-in-out) infinite;
  }
  @keyframes scan {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(260%);
    }
  }
  :global([data-motion='reduce']) .scan {
    animation: none;
    opacity: 0;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    margin-top: -8px;
  }
  .lg {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .lg.bad {
    color: var(--bad);
  }
  .sw {
    width: 14px;
    height: 3px;
    border-radius: 2px;
    background: var(--accent);
  }
  .sw.gpu {
    background: var(--cool);
  }
  .sw.now {
    background: repeating-linear-gradient(90deg, var(--label-2) 0 4px, transparent 4px 7px);
  }
  .lg.wait {
    color: var(--label-3);
    animation: ao-pulse 1.4s ease-in-out infinite;
  }
  :global([data-motion='reduce']) .lg.wait {
    animation: none;
  }
  /* ---------------------------------------------------------------- post-apply watch */
  .wcard {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    border-radius: var(--r-control);
    background: var(--fill-3);
    animation: ao-rise-in 360ms var(--ease-out) both;
  }
  .w-head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .w-ic {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: var(--accent-softer);
  }
  .warm .w-ic {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 14%, transparent);
  }
  .w-ic.good {
    color: var(--good);
    background: color-mix(in srgb, var(--good) 14%, transparent);
  }
  .w-ic.bad {
    color: var(--bad);
    background: color-mix(in srgb, var(--bad) 14%, transparent);
  }
  .w-t {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .w-t b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .w-t small {
    font-size: var(--fs-caption1);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .w-bar {
    height: 4px;
    border-radius: 2px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .w-bar i {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: 0 50%;
    transition: transform 1s linear;
  }
  .warm .w-bar i {
    background: var(--warn);
  }
  .w-cols {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-3);
  }
  .w-col {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .w-col + .w-col {
    padding-left: var(--sp-3);
    border-left: 0.5px solid var(--separator);
  }
  .w-col > small {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .w-vals {
    display: flex;
    gap: var(--sp-3);
  }
  .w-vals span {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .w-vals em,
  .w-fine {
    font-style: normal;
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
  .w-vals b {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
  }
  .w-vals span:first-child b {
    color: var(--label-2);
  }
  .w-vals b.up {
    color: var(--warn);
  }
  .w-vals b.down {
    color: var(--good);
  }
  .w-trace {
    position: relative;
    --tc: var(--accent);
  }
  .w-trace.cool {
    --tc: var(--cool);
  }
  .w-trace svg {
    display: block;
    width: 100%;
    height: 64px;
    overflow: visible;
  }
  .w-trace .pl {
    stroke: var(--label-2);
    stroke-width: 1.5;
    stroke-dasharray: 4 3;
    opacity: 0.8;
    vector-effect: non-scaling-stroke;
  }
  .w-trace .al {
    fill: none;
    stroke: var(--tc);
    stroke-width: 2.25;
    stroke-linecap: round;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
  }
  .w-dot {
    position: absolute;
    width: 9px;
    height: 9px;
    margin: -4.5px 0 0 -4.5px;
    border-radius: 50%;
    background: var(--tc);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--tc) 25%, transparent);
  }
  .w-ax {
    display: flex;
    justify-content: space-between;
    margin-top: 4px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
  .w-lg {
    margin-top: -4px;
  }
  :global([data-motion='reduce']) .wcard {
    animation: none;
  }
  :global([data-motion='reduce']) .w-bar i {
    transition: none;
  }
  .notes {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .notes li {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    font-size: var(--fs-subhead);
    color: var(--label);
    line-height: 1.35;
    animation: ao-rise-in 420ms var(--ease-out) both;
    animation-delay: calc(var(--i) * 120ms);
  }
  .num-badge {
    flex: none;
    width: 20px;
    height: 20px;
    margin-top: 1px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--label);
    color: var(--surface);
    font-size: var(--fs-caption2);
    font-weight: var(--w-bold);
  }
  .predict {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-control);
    background: var(--fill-3);
    animation: ao-rise-in 360ms var(--ease-out) both;
  }
  .p-head {
    display: flex;
    flex-direction: column;
    gap: 1px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .p-head small {
    font-weight: var(--w-regular);
    color: var(--label-3);
    font-size: var(--fs-caption1);
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-3);
  }
  .st {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .st small {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .st b {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    color: var(--label);
    display: flex;
    align-items: baseline;
    gap: 3px;
    white-space: nowrap;
  }
  .st b span {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }
  .st em {
    font-style: normal;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .st em.up {
    color: var(--warn);
  }
  .st em.down {
    color: var(--good);
  }
  .explain {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: var(--fs-callout);
    line-height: 1.45;
    color: var(--label);
  }
  .explain :global(p) {
    margin: 0 0 var(--sp-2);
  }
  .explain.streaming .md > :global(:last-child)::after {
    content: '';
    display: inline-block;
    width: 7px;
    height: 1em;
    margin-left: 2px;
    vertical-align: -2px;
    border-radius: 2px;
    background: var(--accent);
    animation: ao-pulse 1s ease-in-out infinite;
  }
  .explain .status {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .spark {
    color: var(--accent);
    display: inline-grid;
    animation: ao-pulse 1.4s ease-in-out infinite;
  }
  :global([data-motion='reduce']) .spark {
    animation: none;
  }
  .fine {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .acts {
    display: flex;
    gap: var(--sp-3);
  }
  /* pinned below the scrolling content (Sheet footer): the sheet sits above the tab bar, and its
     panel already pads for env(safe-area-inset-bottom), so this only needs its own rhythm */
  .foot {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding-bottom: var(--sp-1);
  }
  .chg.stop {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .lg.clamp {
    color: var(--good);
  }
  .verdict {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-control);
    background: var(--good-bg);
    animation: ao-rise-in 360ms var(--ease-out) both;
  }
  .verdict b {
    display: block;
    font-size: var(--fs-callout);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .verdict small {
    display: block;
    margin-top: 2px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .v-ic {
    flex: none;
    color: var(--good);
    margin-top: 1px;
  }
</style>
