<!--
  Performance: ASUS modes, live fans, a draggable fan-curve editor per fan (CPU/GPU) for the active
  mode with presets and an AI designer (POST /ai/fan-curve → preview → confirm), GPU mode with the
  dGPU-in-use conflict flow, and links to the charge limit.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import FanCurveEditor from './control/FanCurveEditor.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { runProposed } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { DEFAULT_LIMITS, FAN_LABEL, MODE_META, PRESETS, AI_IDEAS, fromPairs, same, toPairs, validate, type Pair, type Preset } from './control/curve';
  import type { CurveLimits, CurvePoint, FanId, GpuMode, PerfCurves, PerfMode, PerfState, SystemSample } from '$lib/types/system';
  import type { AiFanCurveResponse } from '$lib/types/ai';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const perf = topic<PerfState>('perf');
  const sys = topic<SystemSample>('system');
  const has = (c: string) => !caps.known || caps.has(c);

  const p = $derived(perf.value);
  const mode = $derived(p?.mode ?? null);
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
      const r = await api.post<PerfState>('/perf/mode', { mode: m });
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

  // ------------------------------------------------------------------ live fans
  const fans = $derived(sys.value?.fans ?? []);
  const fanRpm = (id: FanId) => fans.find((f) => f.name.toLowerCase().includes(id))?.rpm ?? null;
  const cpuTemp = $derived(sys.value?.cpu.temp_c ?? null);
  const gpuTemp = $derived(sys.value?.gpu?.[0]?.temp_c ?? null);
  let hist = $state<{ cpu: number[]; gpu: number[] }>({ cpu: [], gpu: [] });
  let lastTs = 0;
  $effect(() => {
    const s = sys.value;
    if (!s || s.ts === lastTs) return;
    lastTs = s.ts;
    const c = fanRpm('cpu');
    const g = fanRpm('gpu');
    hist = {
      cpu: c == null ? hist.cpu : [...hist.cpu, c].slice(-40),
      gpu: g == null ? hist.gpu : [...hist.gpu, g].slice(-40),
    };
  });
  const spin = (rpm: number | null) => (rpm && rpm > 0 ? `${Math.max(0.28, 2.6 - rpm / 2600).toFixed(2)}s` : '0s');

  // ------------------------------------------------------------------ curves
  let fan = $state<FanId>('cpu');
  let draft = $state<Record<FanId, CurvePoint[] | null>>({ cpu: null, gpu: null });
  let limits = $state<CurveLimits>(DEFAULT_LIMITS);
  let saving = $state(false);
  let lastMode: PerfMode | null = null;

  $effect(() => {
    if (!has('fan_curves') || !mode || mode === lastMode) return;
    lastMode = mode;
    api
      .get<PerfCurves>('/perf/curves', { query: { mode } })
      .then((r) => r?.limits && (limits = r.limits))
      .catch(() => {});
  });

  const server = $derived<Record<FanId, CurvePoint[] | null>>({ cpu: p?.curves?.cpu.points ?? null, gpu: p?.curves?.gpu.points ?? null });
  const defaults = $derived<Record<FanId, CurvePoint[] | null>>({ cpu: p?.curves?.cpu.default ?? null, gpu: p?.curves?.gpu.default ?? null });
  const isCustom = $derived({ cpu: !!p?.curves?.cpu.custom, gpu: !!p?.curves?.gpu.custom });
  const dirty = $derived({ cpu: !!draft.cpu && !same(draft.cpu, server.cpu), gpu: !!draft.gpu && !same(draft.gpu, server.gpu) });
  const anyDirty = $derived(dirty.cpu || dirty.gpu);
  const shownPts = $derived(draft[fan] ?? server[fan]);
  const problem = $derived(shownPts ? validate(shownPts, limits) : null);
  const liveTemp = $derived(fan === 'cpu' ? cpuTemp : gpuTemp);
  const activePreset = $derived(PRESETS.find((x) => shownPts && same(fromPairs(x[fan]), shownPts))?.id ?? null);

  let editPts = $state<CurvePoint[]>([]);
  $effect(() => {
    const s = shownPts;
    if (s && !same(s, editPts)) editPts = s.map((x) => ({ ...x }));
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

  async function save(curves: Partial<Record<FanId, CurvePoint[]>>, msg?: string) {
    if (!mode) return;
    saving = true;
    try {
      const body: Record<string, unknown> = { mode };
      if (curves.cpu) body.cpu = toPairs(curves.cpu);
      if (curves.gpu) body.gpu = toPairs(curves.gpu);
      const r = await api.post<PerfState>('/perf/curves', body);
      if (r?.modes) perf.patch(() => r);
      draft = { cpu: null, gpu: null };
      haptic('success');
      toast.success(msg ?? (r?.applied === false ? `Saved for ${MODE_META[mode].label}` : 'Fan curve applied'), { icon: 'fan' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      saving = false;
    }
  }
  function applyDraft() {
    const c: Partial<Record<FanId, CurvePoint[]>> = {};
    if (dirty.cpu && draft.cpu) c.cpu = draft.cpu;
    if (dirty.gpu && draft.gpu) c.gpu = draft.gpu;
    for (const k of Object.keys(c) as FanId[]) {
      const err = validate(c[k]!, limits);
      if (err) return toast.warning(`${FAN_LABEL[k]}: ${err}`);
    }
    save(c);
  }
  async function resetFan() {
    if (!mode) return;
    const which = fan;
    const before = server[which];
    try {
      const r = await api.post<PerfState>('/perf/curves/reset', { fan: which, mode });
      if (r?.modes) perf.patch(() => r);
      draft = { ...draft, [which]: null };
      haptic('success');
      toast.undo(`${FAN_LABEL[which]} curve reset to default`, () => before && save({ [which]: before }, 'Custom curve restored'));
    } catch (e) {
      toast.error(e);
    }
  }

  // ------------------------------------------------------------------ AI designer
  let aiOpen = $state(false);
  let goal = $state('');
  let aiBusy = $state(false);
  let aiErr = $state<string | null>(null);
  let ai = $state<AiFanCurveResponse | null>(null);
  let aiFan = $state<FanId>('cpu');
  let aiApplying = $state(false);
  let aiCtl: AbortController | null = null;

  function openAi() {
    aiOpen = true;
    haptic('light');
  }
  async function design(text = goal) {
    const g = text.trim();
    if (!g || aiBusy) return;
    goal = g;
    aiBusy = true;
    aiErr = null;
    ai = null;
    aiCtl = new AbortController();
    try {
      ai = await api.post<AiFanCurveResponse>('/ai/fan-curve', { goal: g }, { timeoutMs: 90000, signal: aiCtl.signal });
      aiFan = fan;
      haptic('success');
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'aborted')) aiErr = e instanceof Error ? e.message : 'The assistant couldn’t design a curve';
    } finally {
      aiBusy = false;
    }
  }
  const aiPts = $derived(ai ? fromPairs(ai.curves[aiFan] as Pair[]) : null);
  function editAi() {
    if (!ai) return;
    draft = { cpu: fromPairs(ai.curves.cpu as Pair[]), gpu: fromPairs(ai.curves.gpu as Pair[]) };
    fan = aiFan;
    aiOpen = false;
    toast.show('Loaded into the editor — tweak, then Apply', { icon: 'sparkle' });
  }
  async function applyAi() {
    if (!ai || !mode) return;
    aiApplying = true;
    try {
      if (ai.proposal) {
        const pr = ai.proposal;
        await runProposed({ id: pr.proposal_id, action: pr.action, title: pr.title, args: pr.args, dangerous: pr.dangerous, proposal_id: pr.proposal_id });
        haptic('success');
        toast.success('AI fan curve applied', { icon: 'sparkle' });
      } else await save({ cpu: fromPairs(ai.curves.cpu as Pair[]), gpu: fromPairs(ai.curves.gpu as Pair[]) }, 'AI fan curve applied');
      aiOpen = false;
      ai = null;
      goal = '';
    } catch (e) {
      toast.error(e);
    } finally {
      aiApplying = false;
    }
  }
  $effect(() => {
    if (!aiOpen) aiCtl?.abort();
  });

  // ------------------------------------------------------------------ GPU mode
  const GPU: { id: GpuMode; label: string; sub: string }[] = [
    { id: 'eco', label: 'Eco', sub: 'Integrated GPU only · best battery' },
    { id: 'standard', label: 'Standard', sub: 'Optimus · discrete GPU on demand' },
    { id: 'ultimate', label: 'Ultimate', sub: 'Discrete GPU direct · needs reboot' },
  ];
  let gpuTarget = $state<GpuMode | null>(null);
  let gpuOpen = $state(false);
  let gpuBusy = $state(false);
  let gpuConflict = $state<string[] | null>(null);
  function pickGpu(m: GpuMode) {
    if (!p || m === p.gpu_mode) return;
    if (m === 'ultimate') {
      haptic('warning');
      toast.show('Ultimate needs a reboot — switch it in Armoury Crate', { icon: 'info' });
      return;
    }
    gpuTarget = m;
    gpuConflict = null;
    gpuOpen = true;
  }
  async function switchGpu(force = false) {
    if (!gpuTarget) return;
    gpuBusy = true;
    try {
      const r = await api.post<PerfState>('/perf/gpu-mode', { mode: gpuTarget, force: force || undefined }, { timeoutMs: 30000 });
      if (r?.modes) perf.patch(() => r);
      haptic('success');
      toast.success(gpuTarget === 'eco' ? 'Discrete GPU turned off' : 'Discrete GPU available', { icon: 'gpu' });
      gpuOpen = false;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        haptic('warning');
        const m = /\(([^)]+)\)/.exec(e.message);
        gpuConflict = m ? m[1].split(/,\s*/) : [];
      } else {
        haptic('error');
        toast.error(e);
      }
    } finally {
      gpuBusy = false;
    }
  }

  async function reload() {
    try {
      const r = await api.get<PerfState>('/perf');
      if (r) perf.patch(() => r);
    } catch (e) {
      toast.error(e);
    }
  }

  const BACKEND: Record<string, string> = { asus: 'ASUS Armoury controls', windows_power_mode: 'Windows power modes', platform_profile: 'Platform profile' };
</script>

<Page title="Performance" subtitle={p?.backend ? BACKEND[p.backend] : undefined} onrefresh={reload}>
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

      <!-- live fans -->
      <Card title="Fans" icon="fan" tint="cool" stale={sys.stale}>
        <div class="fans">
          {#each ['cpu', 'gpu'] as const as id (id)}
            {@const rpm = fanRpm(id)}
            {@const t = id === 'cpu' ? cpuTemp : gpuTemp}
            <div class="fan">
              <div class="f-top">
                <span class="blade" style="--spin:{spin(rpm)}" class:still={!rpm}><Icon name="fan" size={22} stroke={1.9} /></span>
                <span class="f-name">{FAN_LABEL[id]}</span>
                {#if t != null}<span class="f-temp num">{Math.round(t)}°</span>{/if}
              </div>
              {#if sys.value}
                <div class="f-rpm metric"><NumberRoll value={rpm} format={(n) => Math.round(n).toLocaleString()} /><small>RPM</small></div>
                {#if hist[id].length > 3}
                  <Sparkline data={hist[id]} color={id === 'cpu' ? 'var(--accent)' : 'var(--cool)'} height={28} min={0} />
                {:else}
                  <div class="lvl {id}" aria-hidden="true"><i style="transform:scaleX({Math.min(1, (rpm ?? 0) / 6000)})"></i></div>
                {/if}
              {:else}
                <Skeleton w="70%" h={30} r="8px" />
                <Skeleton h={28} r="6px" />
              {/if}
            </div>
          {/each}
        </div>
      </Card>

      <!-- fan curve -->
      {#if p?.fan_curves_supported !== false}
        <Card title="Fan Curve" icon="sliders" meta={mode ? MODE_META[mode].label : undefined} stale={perf.stale}>
          {#snippet accessory()}
            <Button size="sm" variant="tinted" icon="sparkle" onclick={openAi} disabled={!p}>Design</Button>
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
        <p class="foot">Drag a point to shape the curve. Curves are saved per mode and re-applied after sleep and reboots.</p>
      {/if}

      <!-- GPU -->
      {#if p?.gpu_mode_supported}
        <ListGroup header="Graphics" footer="Eco powers the discrete GPU down completely. Apps using it must be closed first.">
          {#each GPU as g (g.id)}
            <ListRow
              title={g.label}
              subtitle={g.sub}
              icon={g.id === 'eco' ? 'battery' : g.id === 'standard' ? 'gpu' : 'bolt'}
              iconTint={g.id === 'eco' ? 'good' : g.id === 'standard' ? 'accent' : 'bad'}
              checked={p.gpu_mode === g.id}
              disabled={g.id === 'ultimate' && p.gpu_mode !== 'ultimate'}
              onclick={() => pickGpu(g.id)}
            />
          {/each}
        </ListGroup>
      {/if}

      <!-- power -->
      {#if p}
        <ListGroup header="Power">
          {#if p.charge_limit_supported}
            <ListRow title="Charge Limit" icon="battery-charging" iconTint="good" value={p.charge_limit != null ? `${p.charge_limit}%` : 'Off'} to="battery" />
          {/if}
          {#if p.os_power_mode}
            <ListRow title="Windows Power Mode" icon="bolt" iconTint="warn" value={MODE_META[p.os_power_mode].label} subtitle={p.sync_windows_power_mode ? 'Follows the performance mode' : undefined} />
          {/if}
          <ListRow title="Power Options" icon="power" iconTint="neutral" to="power" />
        </ListGroup>
      {/if}
    </div>
  {/if}
</Page>

<!-- AI designer -->
<Sheet bind:open={aiOpen} title="Design a Fan Curve" subtitle={mode ? `For ${MODE_META[mode].label} mode` : undefined} detents={['large']}>
  <div class="ai">
    {#if !ai}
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
          <Pressable class="idea" haptic="select" onclick={() => design(idea)} disabled={aiBusy}>{idea}</Pressable>
        {/each}
      </div>
      {#if aiBusy}
        <div class="thinking" role="status">
          <span class="spark"><Icon name="sparkle" size={18} stroke={2} /></span>
          <span>Designing curves for the CPU and GPU…</span>
        </div>
        <Skeleton h={200} r="14px" />
      {:else if aiErr}
        <EmptyState compact tone="bad" icon="warning" title="Couldn’t design a curve" body={aiErr} />
      {/if}
      <Button variant="filled" size="lg" full icon="sparkle" loading={aiBusy} disabled={!goal.trim()} onclick={() => design()}>Design Curve</Button>
    {:else}
      <div class="goal"><Icon name="sparkle" size={14} stroke={2.2} />“{goal}”</div>
      <Segmented bind:value={aiFan} size="sm" label="Fan" options={[{ value: 'cpu', label: 'CPU', icon: 'cpu' }, { value: 'gpu', label: 'GPU', icon: 'gpu' }]} />
      {#if aiPts}
        <div class="preview">
          <FanCurveEditor points={aiPts} base={server[aiFan]} {limits} handles={false} tint={aiFan === 'cpu' ? 'accent' : 'cool'} label="Proposed {FAN_LABEL[aiFan]} curve" />
        </div>
        <div class="legend">
          <span class="lg"><i class="sw {aiFan}"></i>Proposed</span>
          <span class="lg"><i class="sw dash"></i>Current</span>
          {#if validate(aiPts, limits)}<span class="lg bad">{validate(aiPts, limits)}</span>{/if}
        </div>
      {/if}
      <div class="explain">{@html md(ai.explanation)}</div>
      <p class="fine">Applies to both fans in {mode ? MODE_META[mode].label : 'this'} mode. You can reset to the BIOS default any time.</p>
      <Button variant="filled" size="lg" full icon="check" loading={aiApplying} onclick={applyAi}>Apply Curves</Button>
      <div class="acts">
        <Button variant="gray" full icon="edit" onclick={editAi}>Edit First</Button>
        <Button variant="gray" full icon="refresh" onclick={() => (ai = null)}>Try Again</Button>
      </div>
    {/if}
  </div>
</Sheet>

<!-- GPU switch confirm -->
<Sheet bind:open={gpuOpen} title={gpuTarget === 'eco' ? 'Switch to Eco?' : 'Switch to Standard?'}>
  <div class="gpu-sheet">
    {#if gpuConflict}
      <div class="conflict">
        <span class="c-ic"><Icon name="warning" size={20} stroke={2.1} /></span>
        <div>
          <b>Apps are using the discrete GPU</b>
          <p>Close them first, or force the switch — they may crash and lose unsaved work.</p>
        </div>
      </div>
      {#if gpuConflict.length}
        <ListGroup>
          {#each gpuConflict as a (a)}<ListRow title={a} icon="apps" iconTint="neutral" mono />{/each}
        </ListGroup>
      {/if}
      <HoldButton label="Force Switch" holdingLabel="Keep holding…" icon="bolt" tone="bad" full busy={gpuBusy} onconfirm={() => switchGpu(true)} />
    {:else}
      <p class="lead">
        {gpuTarget === 'eco'
          ? 'The discrete GPU will power off for the longest battery life. Games, the miner and GPU-accelerated apps will stop using it.'
          : 'The discrete GPU becomes available again and wakes up automatically for apps that need it.'}
      </p>
      <HoldButton label={gpuTarget === 'eco' ? 'Hold to Switch to Eco' : 'Hold to Switch'} holdingLabel="Keep holding…" icon="gpu" tone={gpuTarget === 'eco' ? 'warn' : 'accent'} full busy={gpuBusy} onconfirm={() => switchGpu(false)} />
    {/if}
  </div>
</Sheet>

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
  .modes :global(.mode.tint-cool) { --c: var(--cool); }
  .modes :global(.mode.tint-bad) { --c: var(--bad); }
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

  /* fans */
  .fans {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-5);
  }
  .fan {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .f-top {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .blade {
    display: inline-grid;
    color: var(--label-2);
    animation: spin var(--spin) linear infinite;
  }
  .blade.still {
    animation: none;
  }
  @keyframes spin {
    to { transform: rotate(360deg); }
  }
  .f-temp {
    margin-left: auto;
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .f-rpm {
    font-size: var(--fs-title1);
    line-height: 1.1;
    display: flex;
    align-items: baseline;
    gap: 5px;
  }
  .f-rpm small {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    font-family: var(--font-ui);
    letter-spacing: 0;
    font-weight: var(--w-semibold);
  }

  .lvl {
    height: 6px;
    margin: 11px 0;
    border-radius: var(--r-pill);
    background: var(--fill-2);
    overflow: hidden;
  }
  .lvl i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
    transform-origin: left;
    transition: transform 900ms var(--ease-out);
  }
  .lvl.gpu i {
    background: var(--cool);
  }

  /* curve */
  .curve {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .editor,
  .preview {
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

  /* AI sheet */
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
  .thinking {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
  .spark {
    color: var(--accent);
    display: inline-grid;
    animation: ao-pulse 1.4s ease-in-out infinite;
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
  .explain {
    font-size: var(--fs-callout);
    line-height: 1.45;
    color: var(--label);
  }
  .explain :global(p) {
    margin: 0 0 var(--sp-2);
  }
  .fine {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }

  /* GPU sheet */
  .gpu-sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .gpu-sheet :global(.group) {
    margin: 0;
  }
  .lead {
    margin: 0;
    color: var(--label-2);
    font-size: var(--fs-callout);
    line-height: 1.4;
  }
  .conflict {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
  }
  .conflict b {
    font-size: var(--fs-headline);
  }
  .conflict p {
    margin: 2px 0 0;
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
  .c-ic {
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--warn);
    background: var(--warn-bg);
  }
  :global([data-motion='reduce']) .blade,
  :global([data-motion='reduce']) .spark {
    animation: none;
  }
</style>
