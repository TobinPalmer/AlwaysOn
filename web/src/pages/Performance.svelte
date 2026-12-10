<!--
  Performance: ASUS modes; "Switch Automatically" (On Charger / On Battery → mode, backed by their
  own automations, plus per-app & scheduled profiles on performance/profiles); live fans with
  package power and clocks; a draggable fan-curve editor per fan (ghost of the saved curve, RPM in
  the drag tooltip, two-finger shift) with presets and a streamed AI designer (before/after overlay,
  noise in the context of your real sessions, Save as Profile); a 10-minute post-apply thermal watch
  that auto-reverts and notifies (live-activity pill); CPU boost + a Power Limits disclosure
  (presets, undervolt / clock offsets, Stability Guard); GPU mode (Eco conflict flow with real app
  icons and "Switch When These Close", Ultimate restart flow); and the Windows power plan.

  Deep links: ?sheet=design[&goal=…] · ?sheet=gpu&mode=eco|standard|ultimate · ?sheet=plan
              · ?sheet=profile[&from=design] (new profile)
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import FanCurveEditor from './control/FanCurveEditor.svelte';
  import FansCard from './control/perf/FansCard.svelte';
  import WatchBanner from './control/perf/WatchBanner.svelte';
  import LimitsCard from './control/perf/LimitsCard.svelte';
  import CurveDesigner from './control/perf/CurveDesigner.svelte';
  import GpuSheet from './control/perf/GpuSheet.svelte';
  import PlanSheet from './control/PlanSheet.svelte';
  import AutoSwitch from './control/perf/AutoSwitch.svelte';
  import ProfileSheet from './control/perf/ProfileSheet.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import { PerfWatch, systemNotify } from './control/perf/watch.svelte.js';
  import { CurveTest } from './control/perf/curveTest.svelte.js';
  import { clockAt, overrideChoices, profiles, type ProfileInput, type ProfilesState } from './control/perf/profiles.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { runProposed } from '$lib/core/ai';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { DEFAULT_LIMITS, FALLBACK_RPM, FAN_LABEL, MODE_META, PRESETS, fromPairs, same, toPairs, validate, type Preset, type RpmTable } from './control/curve';
  import type { CurveLimits, CurvePoint, FanId, GpuMode, PerfCurves, PerfMode, PowerPlans, SystemSample } from '$lib/types/system';
  import type { Automation, AutomationsTopic } from '$lib/types/extras';
  import type { IconName } from '$lib/ui/icons';
  import type { PageProps } from '$lib/router/routes';
  import type { DesignResult, PerfSensors, PerfStateX, RpmTables } from './control/perf/types';

  let { params }: PageProps = $props();

  const perf = topic<PerfStateX>('perf');
  const sys = topic<SystemSample>('system');
  const sensors = topic<PerfSensors>('perf.sensors');
  const autos = topic<AutomationsTopic>('automations');
  const profLive = topic<ProfilesState>('perf.profiles');
  const has = (c: string) => !caps.known || caps.has(c);

  const p = $derived(perf.value ?? null);
  const mode = $derived(p?.mode ?? null);
  const modeLabel = $derived(mode ? MODE_META[mode].label : 'this');
  const FALLBACK_MODES: PerfMode[] = ['silent', 'balanced', 'turbo'];
  const modeList = $derived(p?.modes.length ? p.modes : FALLBACK_MODES);
  const unsupported = $derived(!has('perf') || (p && !p.modes.length && !p.fan_curves_supported && !p.gpu_mode_supported));

  let pendingMode = $state<PerfMode | null>(null);

  // ------------------------------------------------------------------ profiles in control
  // When an app/schedule profile drives the PC, the mode cards show the profile's mode and a footer
  // says who is in control (and until when), with a 1-hour Override; manual and automatic never
  // look contradictory. A manual pick while a profile is in control is that same 1-hour override.
  $effect(() => {
    const v = profLive.value;
    if (v?.profiles) untrack(() => (profiles.state = v));
  });
  $effect(() => {
    if (has('perf') && !untrack(() => profiles.state || profiles.loading)) void profiles.load();
  });
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });
  const ctrl = $derived.by(() => {
    const s = profiles.state;
    const a = s?.active;
    if (!s || !a?.profile_id || (s.override && s.override.until > now)) return null;
    const profile = s.profiles.find((x) => x.id === a.profile_id);
    return profile ? { profile, until: a.until ?? null, source: a.source } : null;
  });
  const paused = $derived.by(() => {
    const o = profiles.state?.override;
    if (!o || o.until <= now) return null;
    return { until: o.until, profile: profiles.state?.profiles.find((x) => x.id === o.profile_id) ?? null };
  });
  /** the mode the PC is actually in: the profile's while one is in control */
  const shownMode = $derived<PerfMode | null>(pendingMode ?? ctrl?.profile.mode ?? mode);
  let overriding = $state(false);
  let ctrlMenu = $state<ContextMenu>();
  async function overrideFor(minutes: number, m?: PerfMode) {
    const name = ctrl?.profile.name ?? 'Profile';
    overriding = true;
    if (m) pendingMode = m;
    haptic('medium');
    try {
      const s = await profiles.override(minutes, m);
      if (m) perf.patch((v) => ({ ...v, mode: m }));
      draft = { cpu: null, gpu: null };
      await reload(true);
      const until = s?.override?.until ?? Date.now() + minutes * 60_000;
      const md = s?.override?.mode ?? m ?? mode;
      toast.undo(minutes === 60 ? `${name} paused for 1 hr` : `${name} paused until ${clockAt(until)}`, () => void resumeProfiles(), {
        icon: 'clock',
        detail: `${md ? `${MODE_META[md].label} ` : 'Manual '}until ${clockAt(until)}`,
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      overriding = false;
      pendingMode = null;
    }
  }
  async function resumeProfiles() {
    overriding = true;
    try {
      await profiles.resume();
      draft = { cpu: null, gpu: null };
      await reload(true);
      haptic('success');
    } catch (e) {
      toast.error(e);
    } finally {
      overriding = false;
    }
  }

  // ------------------------------------------------------------------ modes
  async function setMode(m: PerfMode) {
    if (!p || m === shownMode || pendingMode || overriding) return;
    if (ctrl) return void overrideFor(60, m);
    const prev = p.mode;
    pendingMode = m;
    haptic('medium');
    perf.patch((v) => ({ ...v, mode: m }));
    try {
      const r = await api.post<PerfStateX>('/perf/mode', { mode: m });
      if (r?.modes) perf.patch(() => r);
      draft = { cpu: null, gpu: null };
    } catch (e) {
      perf.patch((v) => ({ ...v, mode: prev }));
      haptic('error');
      toast.error(e);
    } finally {
      pendingMode = null;
    }
  }

  // ------------------------------------------------------------------ automatic switching (Automations)
  /** our writes land before the automations topic catches up: upsert locally */
  function upsertAuto(a: Automation) {
    if (!autos.value) return;
    autos.patch((v) => ({ ...v, automations: v.automations.some((x) => x.id === a.id) ? v.automations.map((x) => (x.id === a.id ? a : x)) : [...v.automations, a] }));
  }

  // ------------------------------------------------------------------ curves
  let fan = $state<FanId>('cpu');
  let draft = $state<Record<FanId, CurvePoint[] | null>>({ cpu: null, gpu: null });
  let limits = $state<CurveLimits>(DEFAULT_LIMITS);
  let rpm = $state<Record<FanId, RpmTable>>({ ...FALLBACK_RPM });
  let saving = $state(false);
  let lastMode: PerfMode | null = null;

  $effect(() => {
    if (!has('fan_curves') || !mode || mode === lastMode) return;
    lastMode = mode;
    api
      .get<PerfCurves & { rpm?: RpmTables }>('/perf/curves', { query: { mode } })
      .then((r) => {
        if (r?.limits) limits = r.limits;
        if (r?.rpm) rpm = { cpu: r.rpm.cpu ?? FALLBACK_RPM.cpu, gpu: r.rpm.gpu ?? FALLBACK_RPM.gpu };
      })
      .catch(() => {});
  });

  const server = $derived<Record<FanId, CurvePoint[] | null>>({ cpu: p?.curves?.cpu.points ?? null, gpu: p?.curves?.gpu.points ?? null });
  const defaults = $derived<Record<FanId, CurvePoint[] | null>>({ cpu: p?.curves?.cpu.default ?? null, gpu: p?.curves?.gpu.default ?? null });
  const isCustom = $derived({ cpu: !!p?.curves?.cpu.custom, gpu: !!p?.curves?.gpu.custom });
  const dirty = $derived({ cpu: !!draft.cpu && !same(draft.cpu, server.cpu), gpu: !!draft.gpu && !same(draft.gpu, server.gpu) });
  const anyDirty = $derived(dirty.cpu || dirty.gpu);
  const shownPts = $derived(draft[fan] ?? server[fan]);
  const problem = $derived(shownPts ? validate(shownPts, limits) : null);
  const cpuTemp = $derived(sys.value?.cpu.temp_c ?? null);
  const gpuTemp = $derived(sys.value?.gpu?.[0]?.temp_c ?? null);
  /** one live reading per sensor, shared by the fan tiles and the curve's "now" chip */
  const temps = $derived<Record<FanId, number | null>>({ cpu: cpuTemp, gpu: gpuTemp });
  const liveTemp = $derived(temps[fan]);
  const activePreset = $derived(PRESETS.find((x) => shownPts && same(fromPairs(x[fan]), shownPts))?.id ?? null);

  let editPts = $state<CurvePoint[]>([]);
  $effect(() => {
    const s = shownPts;
    if (s && !same(s, untrack(() => editPts))) editPts = s.map((x) => ({ ...x }));
  });
  function onEdit(pts: CurvePoint[]) {
    draft = { ...draft, [fan]: pts };
  }
  function usePreset(pr: Preset) {
    if (test.busy) return;
    haptic('select');
    draft = { cpu: fromPairs(pr.cpu), gpu: fromPairs(pr.gpu) };
  }
  function revert() {
    haptic('light');
    draft = { cpu: null, gpu: null };
  }

  /** Write curves for the active mode. `msg = null` → silent (the watch's own nudges). */
  async function save(curves: Partial<Record<FanId, CurvePoint[]>>, msg?: string | null): Promise<boolean> {
    if (!mode) return false;
    saving = true;
    try {
      const body: Record<string, unknown> = { mode };
      if (curves.cpu) body.cpu = toPairs(curves.cpu);
      if (curves.gpu) body.gpu = toPairs(curves.gpu);
      const r = await api.post<PerfStateX>('/perf/curves', body);
      if (r?.modes) perf.patch(() => r);
      draft = { cpu: null, gpu: null };
      if (msg !== null) {
        haptic('success');
        toast.success(msg ?? (r?.applied === false ? `Saved for ${modeLabel}` : 'Fan curve applied'), { icon: 'fan' });
      }
      return true;
    } catch (e) {
      haptic('error');
      toast.error(e);
      return false;
    } finally {
      saving = false;
    }
  }
  async function applyDraft() {
    if (!mode) return;
    const c: Partial<Record<FanId, CurvePoint[]>> = {};
    if (dirty.cpu && draft.cpu) c.cpu = draft.cpu;
    if (dirty.gpu && draft.gpu) c.gpu = draft.gpu;
    for (const k of Object.keys(c) as FanId[]) {
      const err = validate(c[k]!, limits);
      if (err) return toast.warning(`${FAN_LABEL[k]}: ${err}`);
    }
    const m = mode;
    const before = { cpu: server.cpu, gpu: server.gpu };
    if (await save(c)) watch.start(m, c, before, {});
  }
  async function resetFan() {
    if (!mode) return;
    const which = fan;
    const before = server[which];
    try {
      const r = await api.post<PerfStateX>('/perf/curves/reset', { fan: which, mode });
      if (r?.modes) perf.patch(() => r);
      draft = { ...draft, [which]: null };
      haptic('success');
      toast.undo(`${FAN_LABEL[which]} curve reset to default`, () => void (before && save({ [which]: before }, 'Custom curve restored')));
    } catch (e) {
      toast.error(e);
    }
  }

  // ------------------------------------------------------------------ post-apply watch
  const watch = new PerfWatch(
    (curves) => save(curves, null),
    (title, body) => {
      haptic('warning');
      toast.warning(title, { detail: body, icon: 'restart', duration: 8000, action: { label: 'Apply Again', run: () => void watch.reapply() } });
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') void systemNotify(title, body);
    },
  );
  onDestroy(() => watch.destroy());

  // ------------------------------------------------------------------ 30-second test drive
  const test = new CurveTest((s) => perf.patch(() => s));
  onDestroy(() => test.destroy());
  async function testDraft() {
    if (!mode || test.busy) return;
    const fans = (['cpu', 'gpu'] as const).filter((f) => dirty[f] && draft[f]);
    for (const f of fans) {
      const err = validate(draft[f]!, limits);
      if (err) return toast.warning(`${FAN_LABEL[f]}: ${err}`);
    }
    haptic('medium');
    try {
      await test.start({ mode, fans, draft: { cpu: draft.cpu ?? undefined, gpu: draft.gpu ?? undefined }, saved: { ...server }, custom: { ...isCustom }, rpm: { ...rpm } });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  const testLine = $derived.by(() => {
    const r = test.result;
    if (!r) return '';
    return r.fans
      .map((f) => {
        const t = f.peak != null ? `peak ${FAN_LABEL[f.fan]} ${Math.round(f.peak)}°` : `${FAN_LABEL[f.fan]} temp unavailable`;
        const d = f.db == null ? '' : Math.abs(f.db) < 0.5 ? ' · same noise' : ` · ${f.db < 0 ? '−' : '+'}${Math.abs(f.db).toFixed(1)} dB${f.measured ? '' : ' (est.)'}`;
        return t + d;
      })
      .join(' · ')
      .replace(/^p/, 'P');
  });
  let fedTs = 0;
  $effect(() => {
    const s = sys.value;
    if (!s || s.ts === fedTs) return;
    fedTs = s.ts;
    const m = mode;
    const hs = sensors.value?.gpu_hotspot_c ?? null;
    const fanRpm = (k: FanId) => s.fans?.find((f) => f.name.toLowerCase().includes(k))?.rpm ?? null;
    const sample = { cpu: s.cpu.temp_c ?? null, gpu: s.gpu?.[0]?.temp_c ?? null, hotspot: hs, cpu_rpm: fanRpm('cpu'), gpu_rpm: fanRpm('gpu') };
    untrack(() => {
      watch.feed(sample, m);
      test.feed(sample);
    });
  });

  // ------------------------------------------------------------------ AI designer
  let designOpen = $state(false);
  let designSeed = $state('');
  function openDesign() {
    designSeed = '';
    designOpen = true;
    haptic('light');
  }
  async function applyDesign(r: DesignResult): Promise<boolean> {
    if (!mode) return false;
    const m = mode;
    const before = { cpu: server.cpu, gpu: server.gpu };
    let ok: boolean;
    if (r.proposal?.proposal_id) {
      try {
        const pr = r.proposal;
        await runProposed({ id: pr.proposal_id, action: pr.action, title: pr.title, args: { ...pr.args, cpu: toPairs(r.curves.cpu), gpu: toPairs(r.curves.gpu), mode: m }, dangerous: pr.dangerous, proposal_id: pr.proposal_id });
        draft = { cpu: null, gpu: null };
        haptic('success');
        toast.success('AI fan curves applied', { icon: 'sparkle' });
        void reload(true);
        ok = true;
      } catch (e) {
        haptic('error');
        toast.error(e);
        ok = false;
      }
    } else ok = await save(r.curves, 'AI fan curves applied');
    if (ok) watch.start(m, r.curves, before, r.predicted, r.noise);
    return ok;
  }
  // ------------------------------------------------------------------ profiles (Save as Profile from the designer)
  let profileOpen = $state(false);
  let profileSeed = $state<Partial<ProfileInput> | null>(null);
  function saveDesignAsProfile(curves: Record<FanId, CurvePoint[]>, goal: string) {
    profileSeed = { name: goal ? goal.replace(/^./, (c) => c.toUpperCase()).slice(0, 32) : 'AI Curve', mode: mode ?? 'balanced', curve: 'custom', curves: { cpu: toPairs(curves.cpu), gpu: toPairs(curves.gpu) } };
    designOpen = false;
    profileOpen = true;
  }

  function editDesign(curves: Record<FanId, CurvePoint[]>, f: FanId) {
    draft = { cpu: curves.cpu, gpu: curves.gpu };
    fan = f;
    toast.show('Loaded into the editor — tweak, then Apply', { icon: 'sparkle' });
  }

  // ------------------------------------------------------------------ GPU mode
  const GPU: { id: GpuMode; label: string; sub: string; icon: IconName; tint: 'good' | 'accent' | 'bad' }[] = [
    { id: 'eco', label: 'Eco', sub: 'Integrated GPU only · best battery', icon: 'leaf', tint: 'good' },
    { id: 'standard', label: 'Standard', sub: 'Optimus · discrete GPU on demand', icon: 'gpu', tint: 'accent' },
    { id: 'ultimate', label: 'Ultimate', sub: 'Discrete GPU direct · restarts the PC', icon: 'cpu', tint: 'bad' },
  ];
  let gpuTarget = $state<GpuMode | null>(null);
  let gpuOpen = $state(false);
  function pickGpu(m: GpuMode) {
    if (!p) return;
    if (m === p.gpu_mode && !p.gpu_mode_pending) return;
    // the current mode while a switch is queued → offer to cancel it
    gpuTarget = m === p.gpu_mode ? (p.gpu_mode_pending ?? m) : m;
    gpuOpen = true;
  }

  // ------------------------------------------------------------------ Windows power plan (shared sheet loads it)
  let plans = $state<PowerPlans | null>(null);
  let plansErr = $state<string | null>(null);
  let planOpen = $state(false);
  const plansCap = $derived(has('power_plans'));
  const activePlan = $derived(plans?.plans.find((x) => x.id === plans?.active) ?? plans?.plans.find((x) => x.active) ?? null);
  function openPlans() {
    haptic('light');
    planOpen = true;
  }

  let cancelling = $state(false);
  async function cancelDeferred() {
    if (!p) return;
    cancelling = true;
    try {
      const r = await api.post<PerfStateX>('/perf/gpu-mode', { mode: p.gpu_mode, cancel_deferred: true });
      if (r?.modes) perf.patch(() => r);
      haptic('light');
    } catch (e) {
      toast.error(e);
    } finally {
      cancelling = false;
    }
  }

  const powerFoot = $derived.by(() => {
    if (!p?.sync_windows_power_mode) return undefined;
    const WIN: Record<PerfMode, string> = { silent: 'Best Power Efficiency', balanced: 'Balanced', turbo: 'Best Performance' };
    const os = p.os_power_mode ? WIN[p.os_power_mode] : null;
    return `Windows’ own power mode follows the performance mode${os ? ` (now ${os})` : ''}. The power plan is separate and stays as you set it.`;
  });

  // ------------------------------------------------------------------ deep links
  let linked = '';
  $effect(() => {
    const key = JSON.stringify(params ?? {});
    if (key === linked) return;
    linked = key;
    untrack(() => {
      const sheet = params?.sheet;
      if (sheet === 'design') {
        designSeed = params.goal ?? '';
        designOpen = true;
      } else if (sheet === 'gpu') {
        const m = params.mode as GpuMode | undefined;
        if (m === 'eco' || m === 'standard' || m === 'ultimate') {
          gpuTarget = m;
          gpuOpen = true;
        }
      } else if (sheet === 'plan' || params?.plan === '1') planOpen = true;
      else if (sheet === 'profile') {
        profileSeed = null;
        profileOpen = true;
      }
    });
  });

  async function reload(quiet = false) {
    try {
      const r = await api.get<PerfStateX>('/perf');
      if (r) perf.patch(() => r);
    } catch (e) {
      if (!quiet) toast.error(e);
    }
  }

  const BACKEND: Record<string, string> = { asus: 'ASUS Armoury controls', windows_power_mode: 'Windows power modes', platform_profile: 'Platform profile' };
</script>

<Page title="Performance" subtitle={p?.backend ? BACKEND[p.backend] : undefined} onrefresh={() => reload()}>
  {#if unsupported}
    <EmptyState icon="gauge" title="Performance controls unavailable" body="This PC doesn’t expose performance modes, fan curves or GPU switching to AlwaysOn." />
  {:else}
    <div class="stack">
      <!-- modes -->
      <div class="modes" role="listbox" aria-label="Performance mode">
        {#each modeList as m (m)}
          {@const meta = MODE_META[m]}
          <Pressable
            class="mode surface tint-{meta.tint} {shownMode === m ? 'on' : ''}"
            role="option"
            selected={shownMode === m}
            label="{meta.label} mode"
            disabled={!p || !!pendingMode || overriding}
            onclick={() => setMode(m)}
          >
            <span class="m-ic">
              {#if pendingMode === m}<Spinner size={18} />{:else}<Icon name={meta.icon} size={20} stroke={2.1} />{/if}
            </span>
            <span class="m-chk" aria-hidden="true"><Icon name="check-circle" size={20} stroke={2.2} /></span>
            <span class="m-l">{meta.label}</span>
            <span class="m-s">{ctrl && ctrl.profile.mode === m ? `${ctrl.profile.name} profile` : p?.custom_curve_modes.includes(m) ? 'Custom curve' : meta.blurb}</span>
          </Pressable>
        {/each}
      </div>
      {#if ctrl || paused}
        <div class="ctrl" role="status">
          <span class="c-ic"><Icon name={ctrl ? (ctrl.profile.icon ?? 'timeline') : 'clock'} size={15} stroke={2.2} /></span>
          {#if ctrl}
            <p>
              <b>{ctrl.profile.name} profile</b> is in control {ctrl.source === 'app' ? 'while its app is open' : ctrl.until ? `until ${clockAt(ctrl.until)}` : 'for now'}
            </p>
            <ContextMenu bind:this={ctrlMenu} title="{ctrl.profile.name} profile" items={[
              ...overrideChoices(new Date(now)).map((c) => ({ label: c.minutes === 60 ? `Override for 1 Hour · ${c.detail}` : `Override ${c.label.replace(/^For/, 'for')}`, icon: 'clock' as IconName, run: () => void overrideFor(c.minutes) })),
              { label: 'Edit Schedule…', icon: 'timeline', run: () => nav.push('performance/profiles') },
            ]}>
              <Button size="sm" variant="plain" loading={overriding} onclick={() => (haptic('light'), ctrlMenu?.show())}>Override</Button>
            </ContextMenu>
          {:else if paused}
            <p>
              <b>Manual until {clockAt(paused.until)}</b>{paused.profile ? ` · ${paused.profile.name} resumes after` : ' · profiles resume after'}
            </p>
            <Button size="sm" variant="plain" loading={overriding} onclick={resumeProfiles}>Resume Now</Button>
          {/if}
        </div>
      {/if}

      {#if has('automations')}
        <AutoSwitch automations={autos.value?.automations ?? null} modes={modeList} onlocal={upsertAuto} />
      {/if}

      <!-- live fans -->
      <FansCard sys={sys.value ?? null} sensors={sensors.value ?? null} stale={sys.stale} gpuMode={p?.gpu_mode ?? null} {rpm} {temps} curves={server} ondesign={p?.fan_curves_supported !== false ? openDesign : undefined} designDisabled={!p} />

      <WatchBanner {watch} />

      <!-- fan curve -->
      {#if p?.fan_curves_supported !== false}
        <Card title="Fan Curve" icon="sliders" stale={perf.stale}>
          <div class="curve">
            <div class="fanseg">
              <Segmented
                bind:value={fan}
                size="sm"
                label="Fan"
                options={[
                  { value: 'cpu', label: 'CPU', icon: 'cpu' },
                  { value: 'gpu', label: 'GPU', icon: 'gpu' },
                ]}
              />
              {#each ['cpu', 'gpu'] as const as f, i (f)}
                {#if dirty[f]}
                  <span class="dirty" style="--i:{i}" title="{FAN_LABEL[f]} has unsaved edits"><Badge tone="accent" dot /><span class="sr-only">{FAN_LABEL[f]} edited</span></span>
                {/if}
              {/each}
            </div>
            {#if shownPts}
              <div class="editor">
                <FanCurveEditor
                  bind:points={editPts}
                  base={defaults[fan]}
                  ghost={dirty[fan] ? server[fan] : null}
                  rpm={rpm[fan]}
                  {limits}
                  live={liveTemp}
                  liveLabel={FAN_LABEL[fan]}
                  tint={fan === 'cpu' ? 'accent' : 'cool'}
                  label="{FAN_LABEL[fan]} fan curve"
                  disabled={saving || test.busy}
                  oninput={onEdit}
                  oncommit={onEdit}
                />
              </div>
              <div class="legend">
                <span class="lg"><i class="sw {fan}"></i>{dirty[fan] ? 'Edited' : isCustom[fan] ? 'Custom' : 'Default'}</span>
                {#if dirty[fan]}<span class="lg"><i class="sw ghost"></i>Saved</span>{/if}
                {#if defaults[fan] && !same(defaults[fan], shownPts)}<span class="lg"><i class="sw dash"></i>BIOS default</span>{/if}
                <span class="lg"><i class="sw hot"></i>≥{limits.hot_min_pct}% from {limits.hot_temp}°</span>
              </div>
            {:else}
              <Skeleton h={230} r="14px" />
            {/if}

            <div class="presets" role="group" aria-label="Presets">
              {#each PRESETS as pr (pr.id)}
                <Pressable class="preset {activePreset === pr.id ? 'on' : ''}" label="{pr.label} preset: {pr.hint}" selected={activePreset === pr.id} onclick={() => usePreset(pr)}>
                  <Icon name={pr.icon} size={18} stroke={2} />{pr.label}
                </Pressable>
              {/each}
            </div>

            {#if problem && dirty[fan]}
              <p class="warnline"><Icon name="warning" size={14} stroke={2.2} />{problem}</p>
            {/if}

            {#if test.phase !== 'idle'}
              <div class="trial" role="status" aria-live="polite">
                {#if test.phase === 'done' && test.result}
                  <span class="t-ic {test.result.reverted ? 'ok' : 'bad'}"><Icon name={test.result.reverted ? 'check-circle' : 'warning'} size={18} stroke={2.2} /></span>
                  <div class="t-tx">
                    <b>{testLine}</b>
                    <span>{test.result.reverted ? `${test.result.stopped ? 'Stopped early. ' : ''}Back on your saved curve.` : 'Couldn’t put the saved curve back. Apply or reset it now.'}</span>
                  </div>
                  <Button size="sm" variant="plain" onclick={() => test.dismiss()}>Done</Button>
                {:else}
                  <span class="t-ic"><Spinner size={16} /></span>
                  <div class="t-tx">
                    <b>{test.phase === 'applying' ? 'Applying the test curve…' : test.phase === 'reverting' ? 'Reverting to your saved curve…' : `Testing · ${Math.ceil(test.left / 1000)} s left`}</b>
                    <span>
                      {#each test.fans as f, i (f)}{i ? ' · ' : ''}{FAN_LABEL[f]} {test.live[f] != null ? `${Math.round(test.live[f]!)}°` : '–'}{/each}
                    </span>
                    <i class="t-bar" aria-hidden="true"><i style="transform: scaleX({test.progress})"></i></i>
                  </div>
                  {#if test.phase === 'running'}<Button size="sm" variant="plain" onclick={() => test.stop()}>Stop</Button>{/if}
                {/if}
              </div>
            {:else if anyDirty}
              <div class="trial">
                <span class="t-ic"><Icon name="play" size={16} stroke={2.2} /></span>
                <div class="t-tx"><b>Try it before you apply</b><span>Runs for 30 s, reports temps and noise, then reverts</span></div>
                <Button size="sm" variant="gray" onclick={testDraft} disabled={saving || !!problem || watch.active}>Test 30 s</Button>
              </div>
            {/if}
            {#if anyDirty}
              <div class="acts">
                <Button variant="gray" full onclick={revert} disabled={saving || test.busy}>Revert</Button>
                <Button variant="filled" full loading={saving} onclick={applyDraft} disabled={!!problem || test.busy}>
                  {dirty.cpu && dirty.gpu ? 'Apply Both' : `Apply ${FAN_LABEL[dirty.cpu ? 'cpu' : 'gpu']}`}
                </Button>
              </div>
            {:else if isCustom[fan]}
              <div class="acts">
                <Button variant="gray" full icon="restart" onclick={resetFan}>Reset {FAN_LABEL[fan]} to Default</Button>
              </div>
            {/if}
          </div>
        </Card>
        <p class="foot">Drag a point, or two fingers to move the whole curve. Curves are saved per mode and re-applied after sleep and restarts.</p>
      {/if}

      <!-- CPU boost & power limits -->
      {#if p}
        <LimitsCard {mode} modeLabel={mode ? MODE_META[mode].label : ''} />
      {/if}

      <!-- GPU -->
      {#if p?.gpu_mode_supported}
        <ListGroup
          header="Graphics"
          footer={p.gpu_mode_pending
            ? `${GPU.find((g) => g.id === p.gpu_mode_pending)?.label} turns on the next time this PC restarts.`
            : 'Eco powers the discrete GPU down completely. Ultimate wires the display to it directly and needs a restart.'}
        >
          {#if p.gpu_mode_deferred && p.gpu_mode_deferred !== p.gpu_mode}
            <ListRow
              title="Switching to {GPU.find((g) => g.id === p.gpu_mode_deferred)?.label} Soon"
              subtitle={p.gpu_mode_deferred_waiting?.length ? `Waiting for ${p.gpu_mode_deferred_waiting.join(', ')} to close` : 'When the apps using the GPU close'}
              icon="clock"
              iconTint="cool"
            >
              {#snippet accessory()}
                <Button size="sm" variant="plain" onclick={cancelDeferred} loading={cancelling}>Cancel</Button>
              {/snippet}
            </ListRow>
          {/if}
          {#each GPU as g (g.id)}
            {@const queued = p.gpu_mode_pending === g.id}
            <ListRow
              title={g.label}
              subtitle={queued ? 'Turns on after the next restart' : g.sub}
              icon={g.icon}
              iconTint={g.tint}
              checked={p.gpu_mode === g.id && !p.gpu_mode_pending}
              haptic="select"
              onclick={() => pickGpu(g.id)}
            >
              {#snippet accessory()}
                {#if queued}
                  <Badge tone="warn" dot>Pending restart</Badge>
                {:else if p.gpu_mode === g.id && p.gpu_mode_pending}
                  <span class="add">Current</span>
                {/if}
              {/snippet}
            </ListRow>
          {/each}
        </ListGroup>
      {/if}

      <!-- power -->
      {#if p}
        <ListGroup header="Power" class="wrap2" footer={powerFoot}>
          {#if p.charge_limit_supported}
            <ListRow title="Charge Limit" icon="battery-charging" iconTint="good" value={p.charge_limit != null ? `${p.charge_limit}%` : 'Off'} to="battery" />
          {/if}
          {#if plansCap}
            <ListRow title="Power Plan" icon="battery" iconTint="warn" value={activePlan?.name ?? (plansErr ? 'Unavailable' : '')} chevron haptic={false} onclick={openPlans}>
              {#snippet accessory()}
                {#if !plans && !plansErr}<Skeleton w="88px" h={14} />{/if}
              {/snippet}
            </ListRow>
          {:else if p.os_power_mode}
            <ListRow title="Windows Power Mode" icon="sliders" iconTint="warn" value={({ silent: 'Efficiency', balanced: 'Balanced', turbo: 'Performance' } as const)[p.os_power_mode]} />
          {/if}
          <ListRow title="Sleep & Wake" subtitle="Scheduled shut down, keep awake and wake timers" icon="power" iconTint="neutral" to="power" />
        </ListGroup>
      {/if}
    </div>
  {/if}
</Page>

<CurveDesigner
  bind:open={designOpen}
  modeLabel={mode ? MODE_META[mode].label : 'this'}
  current={server}
  {limits}
  {rpm}
  seed={designSeed}
  initialFan={fan}
  onapply={applyDesign}
  onedit={editDesign}
  onsave={saveDesignAsProfile}
  {watch}
/>

<GpuSheet bind:open={gpuOpen} target={gpuTarget} state={p} onstate={(s) => perf.patch(() => s)} />

{#if plansCap}
  <PlanSheet bind:open={planOpen} bind:plans bind:error={plansErr} syncs={!!p?.sync_windows_power_mode} />
{/if}

<ProfileSheet bind:open={profileOpen} seed={profileSeed} currentMode={mode} modes={modeList} gpuModes={p?.gpu_mode_supported ? ['eco', 'standard', 'ultimate'] : []} />

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
  }
  .stack > :global(.group) {
    margin-bottom: 0;
    margin-top: var(--sp-3);
  }
  .add {
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .stack :global(.group.wrap2 .lrow .sub) {
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  /* modes */
  .modes {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--gap);
  }
  .modes :global(.mode) {
    --c: var(--accent);
    display: flex !important;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 14px 14px 13px;
    border-radius: var(--r-card);
    text-align: left;
    position: relative;
  }
  /* selection ring: a pseudo-element that fades/scales in (no box-shadow animation) */
  .modes :global(.mode)::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 2px var(--c);
    opacity: 0;
    transform: scale(0.97);
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform var(--dur-spring-snappy, var(--dur-ui)) var(--spring-snappy, var(--ease-out));
    pointer-events: none;
  }
  .modes :global(.mode.on)::after {
    opacity: 1;
    transform: none;
  }
  .modes :global(.mode.tint-cool) {
    --c: var(--cool);
  }
  .modes :global(.mode.tint-bad) {
    --c: var(--bad);
  }
  .m-chk {
    position: absolute;
    top: 12px;
    right: 12px;
    color: var(--c);
    opacity: 0;
    transform: scale(0.6);
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  .modes :global(.mode.on .m-chk) {
    opacity: 1;
    transform: none;
  }
  :global([data-motion='reduce']) .m-chk,
  :global([data-motion='reduce']) .modes :global(.mode)::after {
    transition: none;
  }
  .m-ic {
    width: 38px;
    height: 38px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--label-2);
    margin-bottom: var(--sp-2);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out),
      transform var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  .modes :global(.mode.on .m-ic) {
    background: var(--c);
    color: var(--surface);
    transform: scale(1.06);
  }
  .m-l {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .m-s {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .modes :global(.mode.on .m-s) {
    color: var(--c);
  }
  /* who is in control: a profile (with Override) or a manual override (with Resume) */
  .ctrl {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: calc(var(--sp-2) - var(--gap));
    padding: 6px 6px 6px var(--sp-3);
    border-radius: var(--r-control);
    background: var(--fill-3);
    animation: ao-rise-in 320ms var(--ease-out) both;
  }
  .c-ic {
    flex: none;
    width: 26px;
    height: 26px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: var(--accent-softer);
  }
  .ctrl p {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.3;
    color: var(--label-2);
  }
  .ctrl b {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ctrl :global(.btn) {
    flex: none;
  }
  :global([data-motion='reduce']) .ctrl {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .ctrl {
      animation: none;
    }
  }

  /* curve */
  .curve {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .fanseg {
    position: relative;
  }
  .dirty {
    position: absolute;
    top: 50%;
    left: calc((var(--i) * 50%) + 25% + 34px);
    translate: 0 -50%;
    display: flex;
    pointer-events: none;
    animation: dot-in 260ms var(--spring-bouncy, var(--ease-out)) both;
  }
  @keyframes dot-in {
    from {
      opacity: 0;
      transform: scale(0.3);
    }
  }
  .editor {
    margin: var(--sp-1) -4px 0;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    margin-top: -4px;
  }
  .lg {
    display: inline-flex;
    align-items: center;
    gap: 6px;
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
  .sw.ghost {
    background: var(--label-3);
    opacity: 0.45;
  }
  .sw.dash {
    background: repeating-linear-gradient(90deg, var(--label-3) 0 4px, transparent 4px 7px);
  }
  .sw.hot {
    height: 9px;
    width: 12px;
    background: repeating-linear-gradient(45deg, var(--bad-bg) 0 2px, transparent 2px 4px);
    box-shadow: inset 0 0 0 1px var(--bad-bg);
  }
  .presets {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: var(--sp-2);
  }
  .presets :global(.preset) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 58px;
    padding: 8px 4px;
    border-radius: var(--r-control);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .presets :global(.preset.on) {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .warnline {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--warn);
    font-size: var(--fs-footnote);
  }
  .acts {
    display: flex;
    gap: var(--sp-3);
    animation: ao-rise-in 360ms var(--ease-out) both;
  }
  .trial {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 8px 8px 8px var(--sp-3);
    border-radius: var(--r-control);
    background: var(--fill-3);
    animation: ao-rise-in 320ms var(--ease-out) both;
  }
  .t-ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .t-ic.ok {
    color: var(--good);
    background: color-mix(in srgb, var(--good) 14%, transparent);
  }
  .t-ic.bad {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 14%, transparent);
  }
  .t-tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .t-tx b {
    font-size: var(--fs-subhead);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .t-tx span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .t-bar {
    display: block;
    height: 3px;
    margin-top: 4px;
    border-radius: 2px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .t-bar > i {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 250ms linear;
  }
  @media (prefers-reduced-motion: reduce) {
    .trial {
      animation: none;
    }
    .t-bar > i {
      transition: none;
    }
  }
  .foot {
    margin: -4px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
