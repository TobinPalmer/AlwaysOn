<!--
  Schedule sheet: pick an action, then when it should happen —
    Timer   relative ("in 1 hour")                       → POST /power/{op} {delay_s}
    At      absolute time on a wheel ("at 1:00 AM")       → POST /power/{op} {delay_s}
    When…   download / render finishes, GPU idle N min,       → one-shot automation (POST /automations)
            miner stops, away N min (system.idle_s)
    Repeat  "every day at 4:00 AM"                         → recurring automation (POST /automations)
  Sleep/hibernate can arm a wake timer; restart/shutdown can wait until the user is idle
  (both backend gaps, sent as extra body fields).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import TimeWheel from './TimeWheel.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { duration, timeOfDay } from '$lib/core/format';
  import { ticker } from './clock.svelte.js';
  import {
    OPS, DELAYS, WEEKDAYS, nextAt, hm, hhmm, nextFire, relWhen, relParts, daysLabel, whenText, whenAt, whenAutomation, everyAutomation, selfDisarm,
    type PowerX, type WhenSpec, type WhenKind, type PowerJob, type Mode, type Extra,
  } from '../power';
  import type { PowerOp, SystemSample } from '$lib/types/system';
  import type { MinerStatus } from '$lib/types/miner';
  import type { Automation, ShellTopic, Weekday } from '$lib/types/extras';
  import type { PackagesTopic } from '$lib/types/packages';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    open: boolean;
    op: PowerOp;
    mode: Mode;
    minutes: number;
    /** minutes after midnight for At / Repeat */
    atMin: number;
    when?: WhenKind;
    ops: PowerOp[];
    st: PowerX | null;
    /** delayed op through the page (keeps optimistic state + toasts in one place) */
    onschedule: (op: PowerOp, delay_s: number, extra: Extra) => Promise<boolean>;
  }
  let { open = $bindable(), op = $bindable(), mode = $bindable(), minutes = $bindable(), atMin = $bindable(), when = $bindable('idle'), ops, st, onschedule }: Props = $props();

  const hasAuto = $derived(!caps.known || caps.has('automations'));
  const clock = ticker(() => open, 15000);
  const now = $derived(clock.now);
  const meta = $derived(OPS[op]);
  const sched = $derived(st?.scheduled ?? null);
  const sleepy = $derived(op === 'sleep' || op === 'hibernate');

  const MODES = $derived<{ value: Mode; label: string }[]>([
    { value: 'timer', label: 'Timer' },
    { value: 'at', label: 'At Time' },
    ...(hasAuto ? ([{ value: 'when', label: 'When…' }, { value: 'repeat', label: 'Repeat' }] as { value: Mode; label: string }[]) : []),
  ]);

  // ---------------------------------------------------------------- when… sources (only read while open)
  const system = topic<SystemSample>('system');
  const miner = topic<MinerStatus>('miner');
  const shell = topic<ShellTopic>('shell');
  const pkgs = topic<PackagesTopic>('packages');
  let jobs = $state<PowerJob[] | null>(null);
  let jobsErr = $state(false);
  $effect(() => {
    if (!open || mode !== 'when' || jobs) return;
    api
      .get<{ jobs: PowerJob[] }>('/power/jobs')
      .then((r) => (jobs = r.jobs ?? []))
      .catch(() => ((jobs = []), (jobsErr = true)));
  });
  let idleMin = $state(30);
  let gpuMin = $state(10);
  let jobId = $state<string | null>(null);

  interface Opt {
    kind: WhenKind;
    id: string;
    icon: IconName;
    tint: string;
    title: string;
    sub: string;
    progress?: number | null;
    job?: PowerJob;
  }
  const whenOpts = $derived.by<Opt[]>(() => {
    if (!open || mode !== 'when') return [];
    const out: Opt[] = [];
    for (const j of jobs ?? []) out.push({ kind: 'job', id: j.id, icon: j.kind === 'download' ? 'download' : j.kind === 'render' ? 'film' : 'activity', tint: 'var(--accent)', title: `The ${j.title} finishes`, sub: j.eta_s != null ? `${j.detail.split(' · ')[0]} · ≈ ${whenAt(now + j.eta_s * 1000, now)}` : j.detail, progress: j.progress, job: j });
    const mn = miner.value;
    if (mn?.state === 'mining') {
      const c = mn.coins?.find((x) => x.running);
      out.push({ kind: 'miner', id: 'miner', icon: 'pickaxe', tint: 'var(--warn)', title: 'The miner stops', sub: c ? `${c.symbol ?? c.id} is mining now · also when it crashes` : 'The miner is running now' });
    }
    if ((shell.value?.running ?? 0) > 0) out.push({ kind: 'shell', id: 'shell', icon: 'terminal', tint: 'var(--label-2)', title: 'Shell jobs finish', sub: `${shell.value!.running} running` });
    if (pkgs.value?.upgrade_all_running) out.push({ kind: 'packages', id: 'packages', icon: 'package', tint: 'var(--good)', title: 'Updates finish installing', sub: 'Upgrade all is running' });
    const idle = system.value?.idle_s;
    out.push({ kind: 'idle', id: 'idle', icon: 'hand', tint: 'var(--cool)', title: `I’m away for ${idleMin} min`, sub: idle != null ? (idle > 90 ? `No input for ${duration(idle, 1)} so far` : 'Someone is using the PC now') : 'No keyboard or mouse input' });
    const g = system.value?.gpu?.[0]?.usage;
    out.push({ kind: 'gpu', id: 'gpu', icon: 'gpu', tint: 'var(--good)', title: `The GPU is idle for ${gpuMin} min`, sub: `Under 10% load${g != null ? ` · ${Math.round(g)}% now` : ''} · good after a game or a render` });
    return out;
  });
  const selOpt = $derived(whenOpts.find((o) => (o.kind === 'job' ? o.id === jobId : o.kind === when)) ?? null);
  $effect(() => {
    // the first job is the default pick when a deep link didn't choose one
    if (open && mode === 'when' && jobs?.length && !jobId && when === 'job') jobId = jobs[0].id;
  });
  function pickWhen(o: Opt) {
    when = o.kind;
    jobId = o.kind === 'job' ? o.id : null;
  }
  const whenSpec = $derived<WhenSpec>(
    selOpt?.job
      ? { kind: 'job', job_id: selOpt.job.id, job_kind: selOpt.job.kind, app: selOpt.job.app, title: selOpt.job.title }
      : { kind: when === 'job' ? 'idle' : when, minutes: when === 'gpu' ? gpuMin : idleMin },
  );
  /** "Expected around tomorrow 1:40 AM" for the selected condition */
  const whenEta = $derived.by(() => {
    if (!selOpt) return null;
    if (selOpt.job?.eta_s != null) return `Expected around ${whenAt(now + selOpt.job.eta_s * 1000, now)}, when it finishes.`;
    if (selOpt.kind === 'idle') {
      const idle = system.value?.idle_s ?? 0;
      return idle > 90 ? `Earliest ${whenAt(now + Math.max(0, idleMin * 60 - idle) * 1000, now)} if no one touches it.` : `Fires ${idleMin} min after the last keyboard or mouse input.`;
    }
    if (selOpt.kind === 'gpu') return `Fires once GPU load stays under 10% for ${gpuMin} min straight.`;
    if (selOpt.kind === 'miner') return 'Fires a minute after mining stops for any reason.';
    return null;
  });

  // ---------------------------------------------------------------- repeat
  let days = $state<Weekday[]>([]);
  let idleOnly = $state(true);
  function toggleDay(d: Weekday) {
    const all = days.length ? days : WEEKDAYS.map((w) => w.id);
    const next = all.includes(d) ? all.filter((x) => x !== d) : [...all, d];
    days = next.length === 7 ? [] : next.length ? next : [d];
  }

  // ---------------------------------------------------------------- wake timer / idle guard (gaps)
  const wakeOk = $derived(!st?.wake || st.wake.timers_allowed);
  let wakeOn = $state(false);
  let wakeMin = $state(7 * 60);
  let idleGuard = $state(false);

  // ---------------------------------------------------------------- derived target time
  const targetMs = $derived(mode === 'timer' ? now + minutes * 60e3 : mode === 'at' ? nextAt(atMin, now) : null);
  const delayS = $derived(targetMs ? Math.max(60, Math.round((targetMs - now) / 1000)) : 0);
  const wakeAt = $derived(targetMs && wakeOn ? nextAt(wakeMin, targetMs) : null);

  const cta = $derived(
    mode === 'timer'
      ? `Schedule ${meta.short}`
      : mode === 'at'
        ? `${meta.short} at ${hm(atMin)}`
        : mode === 'when'
          ? `${meta.short} When ${selOpt?.kind === 'idle' ? 'Away' : selOpt?.kind === 'gpu' ? 'GPU Idles' : selOpt?.kind === 'miner' ? 'Miner Stops' : 'Done'}`
          : `${meta.short} ${daysLabel(days)}`,
  );

  let busy = $state(false);
  async function go() {
    if (busy) return;
    busy = true;
    try {
      if (mode === 'timer' || mode === 'at') {
        const extra: Extra = {};
        if (sleepy && wakeAt) extra.wake_at_ms = wakeAt;
        if (!sleepy && idleGuard) extra.require_idle_s = 900;
        if (await onschedule(op, delayS, extra)) open = false;
        return;
      }
      if (mode === 'when') {
        const a = await api.post<Automation>('/automations', whenAutomation(op, whenSpec));
        // one-shot: disable itself before running the power step (real automation.set_enabled)
        await api.put(`/automations/${a.id}`, { actions: selfDisarm(a) }).catch(() => {});
        haptic('success');
        toast.success(`${meta.label} armed — runs once when ${whenText(whenSpec)}`, { icon: 'automation', action: { label: 'View', run: () => nav.push('automations', { edit: a.id }) } });
      } else {
        const a = await api.post<Automation>('/automations', everyAutomation(op, atMin, days, idleOnly));
        haptic('success');
        toast.success(`${a.name}`, { icon: 'automation', action: { label: 'View', run: () => nav.push('automations', { edit: a.id }) } });
      }
      open = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }
</script>

<Sheet bind:open title="Schedule" subtitle={sched ? `Replaces ${OPS[sched.action].label.toLowerCase()} at ${timeOfDay(sched.at_ms)}` : undefined} detents={['auto']}>
  <div class="sch">
    <Segmented options={ops.map((o) => ({ value: o, label: OPS[o].short }))} bind:value={op} label="Action" size="sm" />
    <Segmented options={MODES} bind:value={mode} label="When" size="sm" />

    {#if mode === 'timer'}
      <div class="readout">
        <span class="big metric">{duration(minutes * 60, 2)}</span>
        <span class="at">{meta.label} {relWhen(targetMs!, now)}</span>
      </div>
      <div class="delays" role="listbox" aria-label="Delay">
        {#each DELAYS as d (d.min)}
          <Pressable class="delay {minutes === d.min ? 'on' : ''}" haptic="select" selected={minutes === d.min} role="option" onclick={() => (minutes = d.min)}>{d.label}</Pressable>
        {/each}
      </div>
      <div class="row">
        <span class="rl">Fine-tune</span>
        <Stepper bind:value={minutes} min={5} max={7 * 1440} step={5} label="delay" format={(v) => duration(v * 60, 2)} size="sm" />
      </div>
    {:else if mode === 'at'}
      <div class="wheel"><TimeWheel bind:value={atMin} label="{meta.label} at" /></div>
      {@const w = relParts(targetMs!, now)}
      <p class="cap">{meta.label} {w.lead}{w.sep}<b>{w.time}</b></p>
    {:else if mode === 'when'}
      <div class="list" role="listbox" aria-label="Condition">
        {#if jobs === null}
          <div class="loading"><Spinner size={18} /> Looking for running jobs…</div>
        {/if}
        {#each whenOpts as o (o.id)}
          {@const on = selOpt?.id === o.id}
          <Pressable class="opt {on ? 'on' : ''}" role="option" selected={on} haptic="select" onclick={() => pickWhen(o)} feedback="highlight">
            <span class="o-ic" style="--c:{o.tint}"><Icon name={o.icon} size={17} stroke={2.1} /></span>
            <span class="o-t">
              <b>{o.title}</b>
              <span>{o.sub}</span>
              {#if o.progress != null}<span class="bar" aria-hidden="true"><i style="transform:scaleX({o.progress})"></i></span>{/if}
            </span>
            <span class="o-ck" aria-hidden="true">{#if on}<Icon name="check" size={18} stroke={2.6} />{/if}</span>
          </Pressable>
        {/each}
      </div>
      {#if selOpt?.kind === 'idle'}
        <div class="row">
          <span class="rl">Away for</span>
          <Segmented options={[15, 30, 60].map((v) => ({ value: String(v), label: `${v} min` }))} value={String(idleMin)} onchange={(v) => (idleMin = Number(v))} label="Idle minutes" size="sm" />
        </div>
      {:else if selOpt?.kind === 'gpu'}
        <div class="row">
          <span class="rl">Idle for</span>
          <Segmented options={[5, 10, 30].map((v) => ({ value: String(v), label: `${v} min` }))} value={String(gpuMin)} onchange={(v) => (gpuMin = Number(v))} label="GPU idle minutes" size="sm" />
        </div>
      {/if}
      {#if whenEta}<p class="cap">{whenEta}</p>{/if}
      {#if jobsErr}<p class="cap">Job detection isn’t available on this PC yet.</p>{/if}
    {:else}
      <div class="wheel"><TimeWheel bind:value={atMin} label="{meta.label} every day at" /></div>
      <div class="days" role="group" aria-label="Days">
        {#each WEEKDAYS as d (d.id)}
          {@const on = !days.length || days.includes(d.id)}
          <Pressable class="day {on ? 'on' : ''}" pressed={on} label={d.long} haptic="select" onclick={() => toggleDay(d.id)}>{d.short}</Pressable>
        {/each}
      </div>
      <p class="cap"><b>{daysLabel(days)}</b> at {hm(atMin)} · next {relWhen(nextFire({ time: hhmm(atMin), weekdays: days }, now) ?? nextAt(atMin, now), now)}</p>
      <div class="row sw">
        <span class="rl"><Icon name="hand" size={16} stroke={2} /> Only if no one’s using it</span>
        <Switch checked={idleOnly} label="Only when idle" onchange={(v) => (idleOnly = v)} />
      </div>
    {/if}

    {#if (mode === 'timer' || mode === 'at') && sleepy}
      <div class="row sw" class:dim={!wakeOk}>
        <span class="rl"><Icon name="sunrise" size={16} stroke={2} /> Wake up at</span>
        {#if wakeOn}
          <Stepper bind:value={wakeMin} min={0} max={1425} step={15} label="wake time" format={hm} size="sm" />
        {/if}
        <Switch checked={wakeOn} disabled={!wakeOk} label="Wake up automatically" onchange={(v) => (wakeOn = v)} />
      </div>
      {#if wakeOn && wakeAt}<p class="cap">Wakes {relWhen(wakeAt, now)}, back online in about 10 s.</p>{/if}
      {#if !wakeOk}<p class="cap">Wake timers are off in this power plan.</p>{/if}
    {:else if (mode === 'timer' || mode === 'at') && meta.danger}
      <div class="row sw">
        <span class="rl"><Icon name="hand" size={16} stroke={2} /> Wait until I’m away</span>
        <Switch checked={idleGuard} label="Wait until idle" onchange={(v) => (idleGuard = v)} />
      </div>
      {#if idleGuard}<p class="cap">If the PC is in use at {targetMs ? timeOfDay(targetMs) : 'that time'}, it tries again every 15 min until it’s been idle for 15 min.</p>{/if}
    {/if}

    <Button variant={meta.danger ? 'destructive' : 'filled'} size="lg" full icon={mode === 'when' || mode === 'repeat' ? 'automation' : 'clock'} loading={busy} disabled={mode === 'when' && !selOpt} onclick={go}>
      {cta}
    </Button>
    {#if mode === 'when' || mode === 'repeat'}
      <p class="foot">Saved as an automation{mode === 'when' ? ' that runs once and turns itself off' : ''}. Change it any time in Automations.</p>
    {/if}
  </div>
</Sheet>

<style>
  .sch {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-5);
  }
  .readout {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: var(--sp-2) 0 0;
  }
  .big {
    font-size: var(--fs-large);
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
  }
  .at {
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .delays {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .delays :global(.delay) {
    min-height: 44px;
    display: grid !important;
    place-items: center;
    border-radius: var(--r-control);
    background: var(--surface);
    color: var(--label);
    font-weight: var(--w-semibold);
    font-size: var(--fs-subhead);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .delays :global(.delay.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 4px var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .row.dim {
    opacity: 0.5;
  }
  .rl {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    flex: 1;
    min-width: 0;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .rl :global(svg) {
    color: var(--label-3);
    flex: none;
  }
  .wheel {
    padding: var(--sp-2) 0;
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .cap {
    margin: calc(var(--sp-2) * -1) var(--sp-2) 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .cap b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .foot {
    margin: calc(var(--sp-2) * -1) var(--sp-2) 0;
    text-align: center;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .days {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 6px;
  }
  .days :global(.day) {
    aspect-ratio: 1;
    max-height: 44px;
    display: grid !important;
    place-items: center;
    border-radius: 50%;
    background: var(--surface);
    color: var(--label-2);
    font-weight: var(--w-semibold);
    font-size: var(--fs-subhead);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .days :global(.day.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .list {
    display: flex;
    flex-direction: column;
    border-radius: var(--r-card);
    background: var(--surface);
    overflow: hidden;
  }
  .loading {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .list :global(.opt) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    min-height: 60px;
    padding: 10px var(--sp-4);
    text-align: left;
    position: relative;
  }
  .list :global(.opt + .opt)::before {
    content: '';
    position: absolute;
    top: 0;
    left: 60px;
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  .o-ic {
    width: 32px;
    height: 32px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 9px;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 15%, transparent);
  }
  .o-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .o-t b {
    font-size: var(--fs-body);
    font-weight: var(--w-regular, 400);
    color: var(--label);
  }
  .o-t span {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.3;
  }
  .bar {
    display: block;
    height: 4px;
    margin-top: 5px;
    border-radius: 2px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 600ms var(--ease-out);
  }
  .o-ck {
    width: 20px;
    flex: none;
    color: var(--accent);
    display: grid;
    place-items: center;
  }
</style>
