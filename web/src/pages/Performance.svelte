<!--
  Performance: ASUS modes (with AC/battery + game/miner automation rules underneath), live fans with
  package power and clocks, a draggable fan-curve editor per fan (ghost of the saved curve, RPM in
  the drag tooltip, two-finger shift) with presets and a streamed AI designer whose proposal morphs
  into the editor with notes and a steady-state prediction, a 10-minute post-apply watch that can
  nudge the curve (Keep / Revert), CPU boost + power limits, GPU mode (Eco conflict flow, Ultimate
  restart flow), and the Windows power plan picker.

  Deep links: ?sheet=design[&goal=…] · ?sheet=gpu&mode=eco|standard|ultimate · ?sheet=plan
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
  import PlanSheet from './control/perf/PlanSheet.svelte';
  import { PerfWatch } from './control/perf/watch.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { runProposed } from '$lib/core/ai';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { nav } from '$lib/router/router.svelte';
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
  const has = (c: string) => !caps.known || caps.has(c);

  const p = $derived(perf.value ?? null);
  const mode = $derived(p?.mode ?? null);
  const modeLabel = $derived(mode ? MODE_META[mode].label : 'this');
  const FALLBACK_MODES: PerfMode[] = ['silent', 'balanced', 'turbo'];
  const modeList = $derived(p?.modes.length ? p.modes : FALLBACK_MODES);
  const unsupported = $derived(!has('perf') || (p && !p.modes.length && !p.fan_curves_supported && !p.gpu_mode_supported));

  // ------------------------------------------------------------------ modes
  let pendingMode = $state<PerfMode | null>(null);
  async function setMode(m: PerfMode) {
    if (!p || m === mode || pendingMode) return;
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
  type Rule = { id: string; title: string; sub: string; icon: IconName; tint: 'accent' | 'good' | 'warn' | 'cool' | 'bad'; auto: Automation | null; go: Record<string, string | undefined> };
  const perfAutos = $derived((autos.value?.automations ?? []).filter((a) => a.actions.some((s) => s.action === 'perf.set_mode')));
  const modeOf = (a: Automation) => {
    const m = a.actions.find((s) => s.action === 'perf.set_mode')?.args?.mode as PerfMode | undefined;
    return m && MODE_META[m] ? MODE_META[m].label : null;
  };
  const isPower = (a: Automation) => a.trigger.type === 'power' || !!a.conditions?.some((c) => c.type === 'power');
  const isGame = (a: Automation) => a.trigger.type === 'metric' && a.trigger.path === 'windows';
  const isMiner = (a: Automation) => a.actions.some((s) => s.action.startsWith('miner.')) || (a.trigger.type === 'schedule' && modeOf(a) === 'Silent');
  const rules = $derived.by<Rule[]>(() => {
    const power = perfAutos.find(isPower) ?? null;
    const game = perfAutos.find((a) => a !== power && isGame(a)) ?? null;
    const miner = perfAutos.find((a) => a !== power && a !== game && isMiner(a)) ?? null;
    const on = (a: Automation) => {
      const m = modeOf(a);
      return `${a.name}${m ? ` → ${m}` : ''}`;
    };
    return [
      {
        id: 'power',
        title: 'On Battery & Charger',
        sub: power ? on(power) : 'Silent when unplugged, Balanced on the charger',
        icon: 'battery-charging',
        tint: 'good',
        auto: power,
        go: power ? { edit: power.id } : { ai: 'Switch to Silent mode when I unplug the laptop, and back to Balanced when it’s plugged in' },
      },
      {
        id: 'game',
        title: 'While Gaming',
        sub: game ? on(game) : 'Turbo and pause the miner when a game starts',
        icon: 'gamepad',
        tint: 'bad',
        auto: game,
        go: game ? { edit: game.id } : { template: 'pause-mining-gaming' },
      },
      {
        id: 'miner',
        title: 'While Mining',
        sub: miner ? on(miner) : 'Quiet fans overnight while the miner runs',
        icon: 'pickaxe',
        tint: 'warn',
        auto: miner,
        go: miner ? { edit: miner.id } : { template: 'quiet-night' },
      },
    ];
  });
  function openRule(r: Rule) {
    haptic('light');
    nav.push('automations', r.go);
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
  const liveTemp = $derived(fan === 'cpu' ? cpuTemp : gpuTemp);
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
    if (await save(c)) watch.start(m, c, {});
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
    (f, pts) => save({ [f]: pts }, null),
    () => limits,
  );
  onDestroy(() => watch.destroy());
  let fedTs = 0;
  $effect(() => {
    const s = sys.value;
    if (!s || s.ts === fedTs) return;
    fedTs = s.ts;
    const m = mode;
    const hs = sensors.value?.gpu_hotspot_c ?? null;
    untrack(() => void watch.feed({ cpu: s.cpu.temp_c ?? null, gpu: s.gpu?.[0]?.temp_c ?? null, hotspot: hs }, m));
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
    if (ok) watch.start(m, r.curves, r.predicted);
    return ok;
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
    { id: 'ultimate', label: 'Ultimate', sub: 'Discrete GPU direct · restarts the PC', icon: 'bolt', tint: 'bad' },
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

  // ------------------------------------------------------------------ Windows power plan
  let plans = $state<PowerPlans | null>(null);
  let plansErr = $state<string | null>(null);
  let planOpen = $state(false);
  const plansCap = $derived(has('power_plans'));
  async function loadPlans() {
    plansErr = null;
    try {
      plans = await api.get<PowerPlans>('/power/plans');
    } catch (e) {
      plansErr = e instanceof Error ? e.message : 'Couldn’t read the power plans';
    }
  }
  $effect(() => {
    if (plansCap) untrack(() => void loadPlans());
  });
  const activePlan = $derived(plans?.plans.find((x) => x.id === plans?.active) ?? plans?.plans.find((x) => x.active) ?? null);
  function openPlans() {
    if (!plans) void loadPlans();
    planOpen = true;
  }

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
      } else if (sheet === 'plan') openPlans();
    });
  });

  async function reload(quiet = false) {
    try {
      const r = await api.get<PerfStateX>('/perf');
      if (r) perf.patch(() => r);
      if (plansCap) void loadPlans();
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
            class="mode surface tint-{meta.tint} {mode === m ? 'on' : ''}"
            role="option"
            selected={mode === m}
            label="{meta.label} mode"
            disabled={!p || !!pendingMode}
            onclick={() => setMode(m)}
          >
            <span class="m-ic">
              {#if pendingMode === m}<Spinner size={18} />{:else}<Icon name={meta.icon} size={20} stroke={2.1} />{/if}
            </span>
            <span class="m-l">{meta.label}</span>
            <span class="m-s">{p?.custom_curve_modes.includes(m) ? 'Custom curve' : meta.blurb}</span>
          </Pressable>
        {/each}
      </div>

      {#if has('automations')}
        <ListGroup header="Switch Automatically" class="rules">
          {#each rules as r (r.id)}
            <ListRow title={r.title} subtitle={r.sub} icon={r.icon} iconTint={r.tint} chevron haptic={false} onclick={() => openRule(r)}>
              {#snippet accessory()}
                {#if r.auto}
                  <Badge tone={r.auto.enabled ? 'good' : 'neutral'} dot>{r.auto.enabled ? 'On' : 'Off'}</Badge>
                {:else}
                  <span class="add">Set Up</span>
                {/if}
              {/snippet}
            </ListRow>
          {/each}
        </ListGroup>
      {/if}

      <!-- live fans -->
      <FansCard sys={sys.value ?? null} sensors={sensors.value ?? null} stale={sys.stale} gpuMode={p?.gpu_mode ?? null} {rpm} />

      <WatchBanner {watch} />

      <!-- fan curve -->
      {#if p?.fan_curves_supported !== false}
        <Card title="Fan Curve" icon="sliders" stale={perf.stale}>
          {#snippet accessory()}
            <Button size="sm" variant="tinted" icon="sparkle" onclick={openDesign} disabled={!p}>Design</Button>
          {/snippet}
          <div class="curve">
            <Segmented
              bind:value={fan}
              size="sm"
              label="Fan"
              options={[
                { value: 'cpu', label: dirty.cpu ? 'CPU •' : 'CPU', icon: 'cpu' },
                { value: 'gpu', label: dirty.gpu ? 'GPU •' : 'GPU', icon: 'gpu' },
              ]}
            />
            {#if shownPts}
              <div class="editor">
                <FanCurveEditor
                  bind:points={editPts}
                  base={defaults[fan]}
                  ghost={dirty[fan] ? server[fan] : null}
                  rpm={rpm[fan]}
                  {limits}
                  live={liveTemp}
                  tint={fan === 'cpu' ? 'accent' : 'cool'}
                  label="{FAN_LABEL[fan]} fan curve"
                  disabled={saving}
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

            {#if anyDirty}
              <div class="acts">
                <Button variant="gray" full onclick={revert} disabled={saving}>Revert</Button>
                <Button variant="filled" full loading={saving} onclick={applyDraft} disabled={!!problem}>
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
        <ListGroup header="Power">
          {#if p.charge_limit_supported}
            <ListRow title="Charge Limit" icon="battery-charging" iconTint="good" value={p.charge_limit != null ? `${p.charge_limit}%` : 'Off'} to="battery" />
          {/if}
          {#if plansCap}
            <ListRow
              title="Windows Power Mode"
              icon="bolt"
              iconTint="warn"
              value={activePlan?.name ?? (plansErr ? 'Unavailable' : '')}
              subtitle={p.sync_windows_power_mode ? 'Follows the performance mode' : undefined}
              chevron
              onclick={openPlans}
            >
              {#snippet accessory()}
                {#if !plans && !plansErr}<Skeleton w="88px" h={14} />{/if}
              {/snippet}
            </ListRow>
          {:else if p.os_power_mode}
            <ListRow title="Windows Power Mode" icon="bolt" iconTint="warn" value={MODE_META[p.os_power_mode].label} subtitle={p.sync_windows_power_mode ? 'Follows the performance mode' : undefined} />
          {/if}
          <ListRow title="Power Options" icon="power" iconTint="neutral" to="power" />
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
/>

<GpuSheet bind:open={gpuOpen} target={gpuTarget} state={p} onstate={(s) => perf.patch(() => s)} />

<PlanSheet bind:open={planOpen} {plans} error={plansErr} syncs={!!p?.sync_windows_power_mode} onplans={(x) => (plans = x)} onreload={loadPlans} />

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
  .stack > :global(.group.rules) {
    margin-top: 0;
  }
  .add {
    font-size: var(--fs-subhead);
    color: var(--label-3);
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
    box-shadow: var(--shadow-card), inset 0 0 0 0 var(--c);
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .modes :global(.mode.tint-cool) {
    --c: var(--cool);
  }
  .modes :global(.mode.tint-bad) {
    --c: var(--bad);
  }
  .modes :global(.mode.on) {
    box-shadow: var(--shadow-card), inset 0 0 0 2px var(--c);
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
    font-weight: var(--w-semibold);
  }

  /* curve */
  .curve {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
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
  .foot {
    margin: -4px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
