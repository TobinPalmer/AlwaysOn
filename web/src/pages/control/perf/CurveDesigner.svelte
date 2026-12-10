<!--
  AI fan-curve designer (sheet). Streams POST /ai/fan-curve as SSE (status → reasoning deltas →
  `curves` → `notes` → `done`): the reasoning types in as it arrives, the proposed curve morphs out
  of the current one as an overlay on the editor, 1–2 numbered notes explain the key points, and a
  steady-state prediction (from the last 24 h of telemetry) shows peak temperature, fan RPM and the
  noise change before anything is applied. Falls back to the plain JSON reply (typed in locally).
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
  import { settings } from '$lib/core/settings.svelte.js';
  import type { CurveLimits, CurvePoint, FanId } from '$lib/types/system';
  import type { Proposal } from '$lib/types/ai';
  import { AI_IDEAS, FAN_LABEL, fromPairs, validate, type CurveNote, type Pair, type RpmTable } from '../curve';
  import { predict, sessionNoise, sessions, type FanPrediction, type PerfSession, type Prediction } from './predict';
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
  }
  let { open = $bindable(false), modeLabel, current, limits, rpm, seed = '', initialFan = 'cpu', onapply, onedit, onsave }: Props = $props();

  // the user's real sessions ("during YouTube") — noise context for the proposal
  let sess = $state<PerfSession[]>([]);
  const KIND_ICON: Record<PerfSession['kind'], IconName> = { video: 'film', game: 'gamepad', mining: 'pickaxe', work: 'terminal', idle: 'moon', other: 'apps' };
  let curves = $state<Record<FanId, CurvePoint[]> | null>(null);
  const noise = $derived(curves ? sessionNoise(sess, current, curves, rpm).slice(0, 4) : []);
  const headline = $derived.by(() => {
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

  type Phase = 'idle' | 'stream' | 'ready' | 'error';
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

  function reset() {
    ctl?.abort();
    phase = 'idle';
    text = '';
    status = '';
    curves = null;
    notes = [];
    proposal = null;
    pred = null;
    err = null;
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
            curves = toCurves(j);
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
        const fc = toCurves(final.curves);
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
    const ok = await onapply({ curves, proposal, predicted: { cpu: pred?.cpu?.temp ?? null, gpu: pred?.gpu?.temp ?? null } });
    applying = false;
    if (ok) {
      open = false;
      reset();
      goal = '';
    }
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
      <Button variant="filled" size="lg" full icon="sparkle" disabled={!goal.trim()} onclick={() => design()}>Design Curve</Button>
      <p class="fine">Uses the last 24 hours of temperatures from this PC. Nothing changes until you apply it.</p>
    {:else}
      <div class="goal">
        <Icon name="sparkle" size={14} stroke={2.2} /><span>“{asked}”</span>
        {#if phase === 'ready'}<button type="button" class="chg" onclick={() => (haptic('light'), reset())}>Change</button>{/if}
      </div>

      <Segmented bind:value={fan} size="sm" label="Fan" options={[{ value: 'cpu', label: 'CPU', icon: 'cpu' }, { value: 'gpu', label: 'GPU', icon: 'gpu' }]} />

      <div class="chart" class:busy={streaming && !curves}>
        {#if current[fan]}
          <FanCurveEditor
            points={current[fan]!}
            proposal={shown}
            notes={phase === 'ready' || notes.length ? fanNotes : []}
            rpm={rpm[fan]}
            {limits}
            handles={false}
            tint={fan === 'cpu' ? 'accent' : 'cool'}
            label="Proposed {FAN_LABEL[fan]} curve"
          />
        {:else}
          <Skeleton h={230} r="14px" />
        {/if}
        {#if streaming && !curves}
          <div class="scan" aria-hidden="true"></div>
        {/if}
      </div>
      <div class="legend">
        <span class="lg"><i class="sw now"></i>Now</span>
        <span class="lg"><i class="sw {fan}"></i>Proposed</span>
        {#if problem}<span class="lg bad">{problem}</span>{/if}
      </div>

      {#if fanNotes.length}
        <ol class="notes">
          {#each fanNotes as n, i (n.text)}
            <li style="--i:{i}"><span class="num-badge">{i + 1}</span><span>{n.text}</span></li>
          {/each}
        </ol>
      {/if}

      {#if curves}
        <div class="predict" aria-label="Predicted at steady state">
          <div class="p-head">
            <span>Predicted at steady state</span>
            {#if pred}<small>{FAN_LABEL[fan]} · from the {pred.basis}</small>{/if}
          </div>
          {#if fp}
            <div class="stats">
              <div class="st">
                <small>Max temp</small>
                <b class="num">{fp.temp}°</b>
                <em class:up={fp.temp > fp.observed} class:down={fp.temp < fp.observed}>{fp.temp === fp.observed ? 'same as today' : `${signed(fp.temp - fp.observed, '°')} vs today`}</em>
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
        {#if noise.length}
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
        {#if text}<div class="md">{@html md(text)}</div>{:else if streaming}<Skeleton h={14} w="92%" /><Skeleton h={14} w="74%" />{/if}
      </div>

      {#if phase === 'ready'}
        <p class="fine">Applies to both fans in {modeLabel} mode{model ? ` · ${model}` : ''}. After applying I’ll watch the temperatures for 10 minutes.</p>
        <Button variant="filled" size="lg" full icon="check" loading={applying} disabled={!!problem} onclick={apply}>Apply Curves</Button>
        <div class="acts">
          <Button variant="gray" full icon="edit" onclick={edit}>Edit First</Button>
          {#if onsave}<Button variant="gray" full icon="star" onclick={save}>Save as Profile</Button>{/if}
        </div>
      {:else}
        <Button variant="gray" full onclick={() => (haptic('light'), reset())}>Stop</Button>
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
    background: var(--label-3);
    opacity: 0.6;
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
    justify-content: space-between;
    align-items: baseline;
    gap: var(--sp-2);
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
</style>
