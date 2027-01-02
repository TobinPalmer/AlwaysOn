<!--
  A Control tile's full module, inline — what iOS Control Center shows when you long-press a module.
  Opened by long-pressing (or tapping) Fans, Performance, Volume and Brightness on the Control tab.
    fans    live RPM + temps, the current fan curve (read-only chart with "you are here" dots),
            boost for 15 / 30 / 60 min, "Why is the fan loud?" (AI), Edit Fan Curves → Performance
    perf    Silent / Balanced / Turbo with what each does, the OS power plan (GET /power/plans,
            POST /power/plan {id}; cap power_plans), "Which mode should I use?" (AI)
    audio   master volume + mute, output device (POST /audio/device {id}), per-app volume from
            audio.sessions (POST /audio/session {id, volume?, muted?}, optimistic + coalesced)
    display brightness (POST /display/brightness {value}), Night Light on/off + warmth, Display Off
  Every module ends with Edit Controls / Remove, the same as the tile's old long-press menu.
-->
<script lang="ts" module>
  export type ModuleKind = 'fans' | 'perf' | 'audio' | 'display';
</script>

<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { coalesce, optimistic } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { num } from '$lib/core/format';
  import { level } from '$lib/ui/levels';
  import { planMeta } from '$pages/control/PlanSheet.svelte';
  import { ctl, MODES } from './ctl.svelte.js';
  import { boost } from './boost.svelte.js';
  import { quick } from './quick.svelte.js';
  import { fanSnapshot, fanContext, perfContext } from './explain';
  import type { CurvePoint, PowerPlans } from '$lib/types/system';
  import type { DisplayState } from '$lib/types/desktop';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    open?: boolean;
    kind: ModuleKind;
    onedit: () => void;
    onremove: () => void;
    ondisplayoff: () => void;
  }
  let { open = $bindable(false), kind, onedit, onremove, ondisplayoff }: Props = $props();

  const TITLE: Record<ModuleKind, string> = { fans: 'Fans', perf: 'Performance', audio: 'Sound', display: 'Display' };
  const display = topic<DisplayState>('display');
  const close = () => (open = false);

  const snap = () => fanSnapshot(ctl.system.value, ctl.perf.value, boost.active, ctl.miner.value);
  function explainFans() {
    close();
    overlays.openExplain(fanContext(snap()), 'Why is the fan loud?');
  }
  function explainPerf() {
    close();
    overlays.openExplain(perfContext(snap()), 'Which mode should I use right now?');
  }
  function go(path: string) {
    close();
    nav.push(path);
  }

  // ------------------------------------------------------------------ fans
  const sys = $derived(ctl.system.value);
  const fans = $derived(sys?.fans ?? []);
  const cpuFan = $derived(fans.find((f) => /cpu/i.test(f.name)) ?? fans[0]);
  const gpuFan = $derived(fans.find((f) => /gpu/i.test(f.name)) ?? (fans.length > 1 ? fans[1] : undefined));
  const cpuT = $derived(sys?.cpu.temp_c ?? null);
  const gpuT = $derived(sys?.gpu?.[0]?.temp_c ?? null);
  const curves = $derived(ctl.perf.value?.curves ?? null);
  const canBoost = $derived(!!(ctl.perf.value?.fan_curves_supported || ctl.perf.value?.fan_boost_supported));
  const tempTint = (t: number | null, m: 'cpu_temp' | 'gpu_temp') => {
    const lv = level(m, t);
    return lv === 'warn' || lv === 'bad' ? lv : '';
  };

  // chart geometry: 20–100 °C × 0–100 %
  const W = 300;
  const H = 120;
  const x = (t: number) => ((Math.min(100, Math.max(20, t)) - 20) / 80) * W;
  const y = (p: number) => H - (Math.min(100, Math.max(0, p)) / 100) * H;
  const path = (pts: CurvePoint[] | null | undefined) => (pts?.length ? pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.temp).toFixed(1)},${y(p.pct).toFixed(1)}`).join(' ') : '');
  /** fan duty the curve asks for at temperature t (linear between points) */
  function dutyAt(pts: CurvePoint[] | null | undefined, t: number | null): number | null {
    if (!pts?.length || t == null) return null;
    if (t <= pts[0].temp) return pts[0].pct;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      if (t <= b.temp) return a.pct + ((b.pct - a.pct) * (t - a.temp)) / (b.temp - a.temp || 1);
    }
    return pts[pts.length - 1].pct;
  }
  const cpuDuty = $derived(dutyAt(curves?.cpu.points, cpuT));
  const gpuDuty = $derived(dutyAt(curves?.gpu.points, gpuT));
  const curveLabel = $derived(
    !curves
      ? ''
      : `Fan curve for ${MODES[curves.mode].label} mode${curves.cpu.custom || curves.gpu.custom ? ', customised' : ''}.` +
          (cpuDuty != null && cpuT != null ? ` CPU at ${Math.round(cpuT)} degrees runs its fan at ${Math.round(cpuDuty)} percent.` : '') +
          (gpuDuty != null && gpuT != null ? ` GPU at ${Math.round(gpuT)} degrees runs its fan at ${Math.round(gpuDuty)} percent.` : ''),
  );

  // axis ticks, placed as % of the svg box (viewBox has a 6-unit margin on every side)
  const VX = (t: number) => ((6 + x(t)) / (W + 12)) * 100;
  const VY = (p: number) => ((6 + y(p)) / (H + 12)) * 100;
  const X_TICKS = [20, 40, 60, 80, 100];
  const Y_TICKS = [100, 50, 0];

  // scrub: drag (or arrow-key) across the chart → a guide line, pins on both curves and a bubble
  // reading "72°C · CPU 65% · GPU 58%". Ticks a haptic every 5 °C.
  let scrub = $state<number | null>(null);
  let plotEl = $state<HTMLDivElement>();
  let scrubPid = -1;
  const scrubCpu = $derived(scrub == null ? null : dutyAt(curves?.cpu.points, scrub));
  const scrubGpu = $derived(scrub == null ? null : dutyAt(curves?.gpu.points, scrub));
  const scrubText = $derived(scrub == null ? '' : `${scrub}°C · CPU ${Math.round(scrubCpu ?? 0)}% · GPU ${Math.round(scrubGpu ?? 0)}%`);
  function setScrub(t: number) {
    const v = Math.round(Math.min(100, Math.max(20, t)));
    if (scrub != null && Math.floor(v / 5) !== Math.floor(scrub / 5)) haptic('tick');
    scrub = v;
  }
  function scrubAt(e: PointerEvent) {
    const r = plotEl?.getBoundingClientRect();
    if (!r?.width) return;
    const fx = ((e.clientX - r.left) / r.width) * (W + 12) - 6;
    setScrub(20 + (fx / W) * 80);
  }
  function scrubDown(e: PointerEvent) {
    if (e.button > 0) return;
    scrubPid = e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    haptic('select');
    scrubAt(e);
  }
  function scrubMove(e: PointerEvent) {
    if (e.pointerId === scrubPid) scrubAt(e);
  }
  function scrubEnd(e: PointerEvent) {
    if (e.pointerId !== scrubPid) return;
    scrubPid = -1;
    scrub = null;
  }
  function scrubKey(e: KeyboardEvent) {
    const step = e.shiftKey ? 10 : e.key === 'PageUp' || e.key === 'PageDown' ? 10 : 1;
    const base = scrub ?? Math.round(cpuT ?? 60);
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'PageUp') next = base + step;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'PageDown') next = base - step;
    else if (e.key === 'Home') next = 20;
    else if (e.key === 'End') next = 100;
    else if (e.key === 'Escape' && scrub != null) next = null;
    else return;
    e.preventDefault();
    if (next == null) scrub = null;
    else setScrub(next);
  }

  let now = $state(Date.now());
  $effect(() => {
    if (!open || !boost.state.active) return;
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });
  const boostLeft = $derived(boost.state.until_ms ? Math.max(0, boost.state.until_ms - now) : 0);

  // ------------------------------------------------------------------ perf: OS power plans
  let plans = $state<PowerPlans | null>(null);
  let planBusy = $state<string | null>(null);
  $effect(() => {
    if (!open || kind !== 'perf' || !ctl.has('power_plans')) return;
    api
      .get<PowerPlans>('/power/plans', { retries: 0 })
      .then((p) => (plans = p))
      .catch(() => (plans = null));
  });
  async function setPlan(id: string) {
    if (!plans || planBusy || plans.active === id) return;
    const prev = plans;
    planBusy = id;
    plans = { active: id, plans: prev.plans.map((p) => ({ ...p, active: p.id === id })) };
    try {
      plans = await api.post<PowerPlans>('/power/plan', { id });
      haptic('success');
    } catch (e) {
      plans = prev;
      haptic('error');
      toast.error(e);
    } finally {
      planBusy = null;
    }
  }

  // ------------------------------------------------------------------ audio
  const audio = $derived(ctl.audio.value);
  let vol = $state(0);
  let volDrag = false;
  let volT: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const v = audio?.volume;
    if (!volDrag && v != null) vol = v;
  });
  const sendVol = coalesce((v: number) => api.post('/audio/volume', { value: v }), 90);
  function onVol(v: number) {
    volDrag = true;
    clearTimeout(volT);
    ctl.audio.patch((a) => ({ ...a, volume: v, muted: a.muted && v > 0 ? false : a.muted }));
    sendVol(v);
  }
  async function setDevice(id: string) {
    const prev = audio;
    if (!prev || prev.devices.find((d) => d.id === id)?.default) return;
    ctl.audio.patch((a) => ({ ...a, devices: a.devices.map((d) => ({ ...d, default: d.id === id })) }));
    try {
      await api.post('/audio/device', { id });
      haptic('success');
    } catch (e) {
      ctl.audio.patch(() => prev);
      haptic('error');
      toast.error(e);
    }
  }

  // per-app: the drag patches the topic optimistically, so the slider simply follows the session value
  const sessions = $derived(audio?.sessions ?? []);
  const sendApp = new Map<string, (v: number) => void>();
  function appSender(id: string) {
    let f = sendApp.get(id);
    if (!f) {
      f = coalesce(
        (v: number) =>
          api.post('/audio/session', { id, volume: v }).catch((e) => {
            haptic('error');
            toast.error(e);
          }),
        90,
      );
      sendApp.set(id, f);
    }
    return f;
  }
  function onApp(id: string, v: number) {
    ctl.audio.patch((a) => ({ ...a, sessions: a.sessions?.map((s) => (s.id === id ? { ...s, volume: v, muted: v > 0 ? false : s.muted } : s)) }));
    appSender(id)(v);
  }
  function toggleApp(id: string) {
    const s = sessions.find((x) => x.id === id);
    if (!s) return;
    const muted = !s.muted;
    const patch = (m: boolean) => ctl.audio.patch((a) => ({ ...a, sessions: a.sessions?.map((x) => (x.id === id ? { ...x, muted: m } : x)) }));
    optimistic({ apply: () => patch(muted), rollback: () => patch(!muted), run: () => api.post('/audio/session', { id, muted }) });
  }
  const appIcon = (app: string): IconName => (app === 'system' ? 'bell' : /spotify|music|vlc|itunes/i.test(app) ? 'music' : /chrome|edge|firefox|brave|opera/i.test(app) ? 'globe' : /discord|teams|zoom|slack/i.test(app) ? 'mic' : 'speaker');

  // ------------------------------------------------------------------ display
  let bri = $state(0);
  let briDrag = false;
  let briT: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const b = display.value?.brightness;
    if (!briDrag && b != null) bri = b;
  });
  const sendBri = coalesce((v: number) => api.post('/display/brightness', { value: v }), 120);
  function onBri(v: number) {
    briDrag = true;
    clearTimeout(briT);
    sendBri(v);
  }
  let warm = $state(0.45);
  let warmDrag = false;
  $effect(() => {
    const s = quick.night?.strength;
    if (!warmDrag && s != null) warm = s;
  });
  const sendWarm = coalesce((v: number) => quick.setNightStrength(v).catch((e) => toast.error(e)), 200);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
</script>

<Sheet bind:open title={TITLE[kind]} detents={['large']} closeButton>
  {#if kind === 'fans'}
    <ListGroup header="Right Now">
      {#each [{ l: 'CPU Fan', f: cpuFan, t: cpuT, m: 'cpu_temp' as const, d: cpuDuty }, { l: 'GPU Fan', f: gpuFan, t: gpuT, m: 'gpu_temp' as const, d: gpuDuty }] as r (r.l)}
        <ListRow title={ctl.perf.value?.fan_boost_supported ? (r.f?.name ?? r.l) : r.l} subtitle={r.d != null ? `Curve asks for ${Math.round(r.d)}%` : undefined} icon="fan" iconTint="neutral">
          {#snippet accessory()}
            <span class="reading num">
              {r.f ? `${num(r.f.rpm)} rpm` : '–'}
              {#if r.t != null}<span class="temp {tempTint(r.t, r.m)}">{Math.round(r.t)}°</span>{/if}
            </span>
          {/snippet}
        </ListRow>
      {/each}
    </ListGroup>

    {#if curves}
      <ListGroup header="Fan Curve · {MODES[curves.mode].label}" footer={curves.cpu.custom || curves.gpu.custom ? 'Your custom curve. Dots show where each fan is right now.' : 'The built-in curve for this mode. Dots show where each fan is right now.'}>
        <div class="chart">
          <p class="sr-only">{curveLabel}</p>
          <div class="frame">
            <div class="yax num" aria-hidden="true">
              {#each Y_TICKS as p (p)}<span style="top: {VY(p)}%">{p}%</span>{/each}
            </div>
            <div
              class="plot"
              class:scrubbing={scrub != null}
              bind:this={plotEl}
              role="slider"
              tabindex="0"
              aria-label="Fan speed at temperature. Use the arrow keys to explore the curve"
              aria-valuemin={20}
              aria-valuemax={100}
              aria-valuenow={scrub ?? Math.round(cpuT ?? 60)}
              aria-valuetext={scrub != null ? `${scrub} degrees: CPU fan ${Math.round(scrubCpu ?? 0)} percent, GPU fan ${Math.round(scrubGpu ?? 0)} percent` : 'Not exploring'}
              onpointerdown={scrubDown}
              onpointermove={scrubMove}
              onpointerup={scrubEnd}
              onpointercancel={scrubEnd}
              onkeydown={scrubKey}
              onblur={() => (scrub = null)}
            >
              <svg viewBox="-6 -6 {W + 12} {H + 12}" aria-hidden="true" preserveAspectRatio="none">
                {#each [40, 60, 80] as t (t)}<line class="grid" x1={x(t)} x2={x(t)} y1="0" y2={H} />{/each}
                {#each [25, 75] as p (p)}<line class="grid" x1="0" x2={W} y1={y(p)} y2={y(p)} />{/each}
                {#each [0, 50, 100] as p (p)}<line class="grid major" x1="0" x2={W} y1={y(p)} y2={y(p)} />{/each}
                <path class="c gpu" d={path(curves.gpu.points)} />
                <path class="c cpu" d={path(curves.cpu.points)} />
                <g class="here">
                  {#if gpuDuty != null && gpuT != null}<circle class="dot gpu" cx={x(gpuT)} cy={y(gpuDuty)} r="5" />{/if}
                  {#if cpuDuty != null && cpuT != null}<circle class="dot cpu" cx={x(cpuT)} cy={y(cpuDuty)} r="5" />{/if}
                </g>
                {#if scrub != null}
                  <line class="guide" x1={x(scrub)} x2={x(scrub)} y1="0" y2={H} />
                  {#if scrubGpu != null}<circle class="dot gpu" cx={x(scrub)} cy={y(scrubGpu)} r="5" />{/if}
                  {#if scrubCpu != null}<circle class="dot cpu" cx={x(scrub)} cy={y(scrubCpu)} r="5" />{/if}
                {/if}
              </svg>
              {#if scrub != null}
                <span class="bubble num" aria-hidden="true" style="left: clamp(84px, {VX(scrub)}%, calc(100% - 84px))">{scrubText}</span>
              {/if}
            </div>
            <span></span>
            <div class="xax num" aria-hidden="true">
              {#each X_TICKS as t (t)}<span style="left: {VX(t)}%">{t}°C</span>{/each}
            </div>
          </div>
          <div class="legend num" aria-hidden="true">
            <span><i class="cpu"></i>CPU{#if cpuT != null && cpuDuty != null}<em>{Math.round(cpuT)}°C · {Math.round(cpuDuty)}%</em>{/if}</span>
            <span><i class="gpu"></i>GPU{#if gpuT != null && gpuDuty != null}<em>{Math.round(gpuT)}°C · {Math.round(gpuDuty)}%</em>{/if}</span>
            <span class="tip">Drag to explore</span>
          </div>
        </div>
      </ListGroup>
    {/if}

    <ListGroup header="Fan Boost" footer={ctl.perf.value?.fan_boost_supported ? 'Runs the fans at their hardware maximum, then restores automatic cooling.' : canBoost ? 'Runs the fans flat out, then puts your curve back.' : 'This PC doesn’t allow fan control.'}>
      {#if boost.state.active}
        <ListRow title="End Boost" subtitle="{Math.ceil(boostLeft / 60000)} min left" icon="wind" iconTint="cool" haptic={false} onclick={() => ctl.stopBoost()}>
          {#snippet accessory()}{#if boost.busy}<Spinner size={16} />{/if}{/snippet}
        </ListRow>
      {:else}
        {#each [15, 30, 60] as m (m)}
          <ListRow title="Boost for {m} Minutes" icon="wind" iconTint="cool" disabled={!canBoost || boost.busy} haptic={false} onclick={() => ctl.startBoost(m)} />
        {/each}
      {/if}
    </ListGroup>

    <ListGroup>
      <ListRow title="Why Is the Fan Loud?" icon="sparkle" iconTint="accent" onclick={explainFans} chevron />
      {#if ctl.perf.value?.fan_curves_supported}<ListRow title="Edit Fan Curves" icon="sliders" iconTint="warn" onclick={() => go('performance')} chevron />{/if}
    </ListGroup>
  {:else if kind === 'perf'}
    <ListGroup header="Mode">
      {#each ctl.modes as md (md)}
        <ListRow title={MODES[md].label} subtitle={MODES[md].blurb} icon={MODES[md].icon} iconTint={MODES[md].tint} checked={ctl.mode === md} disabled={ctl.modeBusy} haptic={false} onclick={() => ctl.setMode(md)} />
      {:else}
        <ListRow title="Not supported on this PC" icon="gauge" iconTint="neutral" />
      {/each}
    </ListGroup>
    {#if ctl.has('power_plans') && plans?.plans.length}
      <ListGroup header="Power Plan" footer="The Windows plan sets how eagerly the processor slows down when idle.">
        {#each plans.plans as p (p.id)}
          {@const meta = planMeta(p.name)}
          <ListRow title={p.name} icon={meta.icon} iconTint={meta.tint} checked={p.active} disabled={!!planBusy} haptic="select" onclick={() => setPlan(p.id)}>
            {#snippet accessory()}{#if planBusy === p.id}<Spinner size={16} />{/if}{/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/if}
    <ListGroup>
      <ListRow title="Which Mode Should I Use?" icon="sparkle" iconTint="accent" onclick={explainPerf} chevron />
      <ListRow title="Why Is the Fan Loud?" icon="fan" iconTint="cool" onclick={explainFans} chevron />
      <ListRow title="Performance Settings" icon="sliders" iconTint="warn" onclick={() => go('performance')} chevron />
    </ListGroup>
  {:else if kind === 'audio'}
    <ListGroup header="Volume">
      <div class="slab">
        <Slider bind:value={vol} variant="block" icon={(v) => (ctl.muted || v === 0 ? 'volume-mute' : 'volume')} label="Volume" showValue format={pct} disabled={!audio} oninput={onVol} onchange={() => (volT = setTimeout(() => (volDrag = false), 800))} />
      </div>
      <ListRow title="Mute" icon={ctl.muted ? 'volume-mute' : 'volume'} iconTint={ctl.muted ? 'bad' : 'neutral'}>
        {#snippet accessory()}<Switch checked={ctl.muted} label="Mute" disabled={!audio} onchange={() => ctl.toggleMute()} />{/snippet}
      </ListRow>
    </ListGroup>

    {#if audio && audio.devices.length > 1}
      <ListGroup header="Output" footer={audio.can_switch ? undefined : 'Switching outputs isn’t supported on this PC.'}>
        {#each audio.devices as d (d.id)}
          <ListRow title={d.name} icon={/head|airpod|bud/i.test(d.name) ? 'headphones' : 'speaker'} iconTint="neutral" checked={d.default} disabled={!audio.can_switch} haptic="select" onclick={() => setDevice(d.id)} />
        {/each}
      </ListGroup>
    {/if}

    {#if sessions.length}
      <ListGroup header="Apps">
        {#each sessions as s (s.id)}
          <div class="app">
            <button class="mute-btn" class:muted={s.muted} aria-pressed={s.muted} aria-label="Mute {s.name}" onclick={() => toggleApp(s.id)}>
              <Icon name={s.muted ? 'volume-mute' : appIcon(s.app)} size={18} stroke={2} />
            </button>
            <div class="ab">
              <span class="an">{s.name}</span>
              <Slider
                value={s.volume}
                variant="line"
                label="{s.name} volume"
                tone={s.muted ? 'neutral' : 'accent'}
                bubble={false}
                oninput={(v) => onApp(s.id, v)}
              />
            </div>
            <span class="av num" aria-hidden="true">{s.muted ? 'Muted' : pct(s.volume)}</span>
          </div>
        {/each}
      </ListGroup>
    {/if}
    <ListGroup>
      <ListRow title="Sound Mixer & Now Playing" icon="music" iconTint="bad" onclick={() => go('media')} chevron />
    </ListGroup>
  {:else if kind === 'display'}
    <ListGroup header="Brightness" footer={display.value?.brightness == null ? 'This display doesn’t report brightness (external monitors usually don’t).' : undefined}>
      <div class="slab">
        <Slider bind:value={bri} variant="block" icon={(v) => (v < 0.35 ? 'moon' : 'sun')} label="Brightness" showValue format={pct} disabled={display.value?.brightness == null} oninput={onBri} onchange={() => (briT = setTimeout(() => (briDrag = false), 800))} />
      </div>
    </ListGroup>
    {#if quick.night || ctl.has('night_light')}
      <ListGroup header="Night Light" footer={quick.night?.enabled ? 'Warmer colours after dark are easier on the eyes.' : 'Moving the warmth slider turns Night Light on.'}>
        <ListRow title="Night Light" icon="sunset" iconTint={quick.night?.enabled ? 'warn' : 'neutral'}>
          {#snippet accessory()}<Switch checked={!!quick.night?.enabled} label="Night Light" disabled={!quick.night} onchange={(on) => ctl.setNight(on)} />{/snippet}
        </ListRow>
        <div class="slab">
          <Slider
            bind:value={warm}
            variant="line"
            icon="sun"
            iconEnd="sunset"
            label="Night Light warmth"
            format={pct}
            disabled={!quick.night}
            oninput={(v) => {
              warmDrag = true;
              sendWarm(v);
            }}
            onchange={() => setTimeout(() => (warmDrag = false), 800)}
          />
        </div>
      </ListGroup>
    {/if}
    <ListGroup>
      <ListRow
        title="Turn Display Off"
        subtitle="Wakes on mouse or keyboard"
        icon="display-off"
        iconTint="neutral"
        disabled={!ctl.canOp('display_off')}
        onclick={() => {
          close();
          ondisplayoff();
        }}
        chevron
      />
    </ListGroup>
  {/if}

  <ListGroup>
    <ListRow
      title="Edit Controls"
      icon="edit"
      iconTint="neutral"
      onclick={() => {
        close();
        onedit();
      }}
    />
    <ListRow
      title="Remove from Control"
      icon="minus"
      iconTint="bad"
      destructive
      onclick={() => {
        close();
        onremove();
      }}
    />
  </ListGroup>
</Sheet>

<style>
  .reading {
    display: inline-flex;
    align-items: baseline;
    gap: 8px;
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .temp {
    min-width: 2.4em;
    text-align: right;
    font-weight: var(--w-medium);
    color: var(--label-2);
  }
  .temp.warn {
    color: var(--warn);
  }
  .temp.bad {
    color: var(--bad);
  }

  .chart {
    padding: 40px 16px 12px 10px;
  }
  /* [y labels][plot] / [ ][x labels] */
  .frame {
    display: grid;
    grid-template-columns: 34px 1fr;
    grid-template-rows: 140px auto;
  }
  .yax,
  .xax {
    position: relative;
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
  .yax span {
    position: absolute;
    right: 6px;
    transform: translateY(-50%);
    line-height: 1;
  }
  .xax {
    height: 20px;
  }
  .xax span {
    position: absolute;
    top: 6px;
    transform: translateX(-50%);
    white-space: nowrap;
    line-height: 1;
  }
  .xax span:first-child {
    transform: translateX(-30%);
  }
  .xax span:last-child {
    transform: translateX(-70%);
  }
  .plot {
    position: relative;
    height: 140px;
    touch-action: pan-y;
    cursor: ew-resize;
    border-radius: 6px;
    outline: none;
  }
  .plot:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .plot svg {
    display: block;
    width: 100%;
    height: 100%;
    overflow: visible;
  }
  .grid {
    stroke: var(--separator);
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
    opacity: 0.6;
  }
  .grid.major {
    opacity: 1;
  }
  .here {
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .scrubbing .here {
    opacity: 0.3;
  }
  .guide {
    stroke: var(--label-3);
    stroke-width: 1.5;
    stroke-dasharray: 3 3;
    vector-effect: non-scaling-stroke;
  }
  .bubble {
    position: absolute;
    top: -34px;
    transform: translateX(-50%);
    padding: 4px 10px;
    border-radius: var(--r-pill);
    background: var(--label);
    color: var(--surface);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    pointer-events: none;
    box-shadow: 0 4px 14px oklch(0 0 0 / 0.2);
    animation: bubble-in var(--dur-ui) var(--ease-out);
  }
  @keyframes bubble-in {
    from {
      opacity: 0;
      transform: translateX(-50%) translateY(4px) scale(0.96);
    }
  }
  :global([data-motion='reduce']) .bubble {
    animation: none;
  }
  .c {
    fill: none;
    stroke-width: 2.5;
    stroke-linejoin: round;
    stroke-linecap: round;
    vector-effect: non-scaling-stroke;
  }
  .c.cpu {
    stroke: var(--accent);
  }
  .c.gpu {
    stroke: var(--warn);
  }
  .dot {
    stroke: var(--surface);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
  }
  .dot.cpu {
    fill: var(--accent);
  }
  .dot.gpu {
    fill: var(--warn);
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    margin: 8px 0 0 6px;
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .legend em {
    font-style: normal;
    color: var(--label);
    font-weight: var(--w-medium);
    margin-left: 2px;
  }
  .legend .tip {
    margin-left: auto;
    color: var(--label-3);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .legend i {
    width: 12px;
    height: 3px;
    border-radius: 2px;
  }
  .legend i.cpu {
    background: var(--accent);
  }
  .legend i.gpu {
    background: var(--warn);
  }

  .slab {
    padding: 12px 16px;
  }
  .slab :global(.slider) {
    width: 100%;
  }

  .app {
    display: grid;
    grid-template-columns: 44px 1fr auto;
    align-items: center;
    gap: 10px;
    padding: 6px 16px 6px 10px;
    min-height: 60px;
  }
  .app + .app {
    border-top: 0.5px solid var(--separator);
  }
  .mute-btn {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .mute-btn.muted {
    background: color-mix(in oklch, var(--bad) 18%, transparent);
    color: var(--bad);
  }
  .ab {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .an {
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .av {
    min-width: 3.2em;
    text-align: right;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
</style>
