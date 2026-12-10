<!--
  Battery: level + charging state with the power adapter (wattage, live draw, and a warning when a
  low-wattage USB-C charger can't sustain the GPU), the ASUS charge limit (60 / 80 / 100,
  optimistic) with "Charge to 100% once" (travel mode), 24 h / 7 d history with charging /
  on-battery shading, what used the battery while unplugged, health with wear trend, cycle history
  and an AI "Battery care" insight with a one-tap limit action, pack details, and battery alerts / a
  morning full-charge schedule stored as Automations.
  Data: topics `system` (battery), `perf` (charge limit), `perf.charge_once`*, `battery.adapter`*
  (or `system.battery.adapter`*), `automations`; GET /system/history, POST /perf/charge-limit,
  GET/POST/DELETE /perf/charge-limit/once*, GET /battery/health-history, GET /battery/apps*,
  /automations.   (* proposed — hidden when the agent lacks them)
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Button from '$lib/ui/Button.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import Meter from './monitor/Meter.svelte';
  import PlugGlyph from './monitor/battery/PlugGlyph.svelte';
  import HistoryCard from './monitor/battery/HistoryCard.svelte';
  import HealthTrend from './monitor/battery/HealthTrend.svelte';
  import CareInsight from './monitor/battery/CareInsight.svelte';
  import AlertsGroup from './monitor/battery/AlertsGroup.svelte';
  import AppsCard from './monitor/battery/AppsCard.svelte';
  import { adapterLabel, adapterShortfall, ago, hm, wearPerMonth, type Adapter, type ChargeOnce, type HealthHistory } from './monitor/battery/analysis';
  import { copyText } from './monitor/util';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import type { BatteryInfo, PerfState, SystemSample } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const sys = topic<SystemSample>('system');
  const perf = topic<PerfState & { charge_once?: ChargeOnce | null }>('perf');
  const onceTopic = topic<ChargeOnce>('perf.charge_once');
  const adapterTopic = topic<Adapter | null>('battery.adapter');
  const has = (c: string) => !caps.known || caps.has(c);
  let historyCard = $state<{ reload: () => void }>();
  let appsCard = $state<{ reload: () => void }>();

  const b = $derived<BatteryInfo | null | undefined>(sys.value ? sys.value.battery : undefined);
  const limit = $derived(perf.value?.charge_limit ?? null);
  const limitSupported = $derived(has('charge_limit') && (perf.value ? perf.value.charge_limit_supported : false));

  // ------------------------------------------------------------------ charge to 100% once
  // Proposed agent feature; probed with GET once and hidden when the agent doesn't know it.
  let onceSupported = $state(false);
  let onceLocal = $state<ChargeOnce | null>(null);
  async function loadOnce() {
    try {
      const r = await api.get<ChargeOnce>('/perf/charge-limit/once', { timeoutMs: 8000 });
      if (r && typeof r === 'object' && 'active' in r) {
        onceLocal = r;
        onceSupported = true;
      }
    } catch {
      onceSupported = false;
    }
  }
  let probed = false;
  $effect(() => {
    if (limitSupported && !probed) {
      probed = true;
      untrack(loadOnce);
    }
  });
  const onceLive = $derived(onceSupported ? onceTopic.value : undefined);
  const once = $derived<ChargeOnce | null>(onceLive ?? perf.value?.charge_once ?? onceLocal);
  const onceActive = $derived(onceSupported && !!once?.active);
  /** the everyday limit (what the segmented control shows), not the temporary 100 % */
  const baseLimit = $derived(onceActive && once?.previous != null ? once.previous : limit);
  const target = $derived(limit ?? 100);
  const held = $derived(!!b && b.plugged && limit != null && limit < 100 && b.percent >= limit - 1 && b.state !== 'charging');

  let onceBusy = $state(false);
  function applyOnce(r: (PerfState & { charge_once?: ChargeOnce }) | null | undefined) {
    if (r && 'charge_limit' in r) perf.patch((p) => ({ ...p, ...r }));
    if (r?.charge_once) {
      onceLocal = r.charge_once;
      onceTopic.patch(() => r.charge_once!);
    }
  }
  async function startOnce() {
    onceBusy = true;
    haptic('medium');
    try {
      applyOnce(await api.post<PerfState & { charge_once?: ChargeOnce }>('/perf/charge-limit/once', { hours: 12 }));
      haptic('success');
      toast.show(`Charging to 100% — back to ${baseLimit ?? 80}% after you unplug`, { icon: 'briefcase' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      onceBusy = false;
    }
  }
  async function cancelOnce() {
    onceBusy = true;
    haptic('light');
    try {
      applyOnce(await api.del<PerfState & { charge_once?: ChargeOnce }>('/perf/charge-limit/once'));
      haptic('success');
      toast.show(`Charge limit back to ${once?.previous ?? baseLimit}%`, { icon: 'shield' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      onceBusy = false;
    }
  }
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const untilLabel = $derived(once?.until_ms ? clock.format(once.until_ms) : null);

  // ------------------------------------------------------------------ hero
  const levelColor = $derived(!b ? 'var(--label-3)' : b.percent <= 10 ? 'var(--bad)' : b.percent <= 20 ? 'var(--warn)' : 'var(--good)');
  const headline = $derived.by(() => {
    if (!b) return '';
    if (b.state === 'charging') return onceActive ? 'Charging to 100%' : 'Charging';
    if (held) return 'Charge on hold';
    if (b.state === 'full' || (b.plugged && b.percent >= 99)) return 'Fully charged';
    if (b.plugged) return 'Plugged in';
    if (b.percent <= 10) return 'Battery critically low';
    if (b.percent <= 20) return 'Battery low';
    return 'On battery';
  });
  const detail = $derived.by(() => {
    if (!b) return '';
    if (b.state === 'charging') {
      if (onceActive) return `To 100% this once, then back to ${once?.previous}%`;
      return target < 100 ? `Stops at ${target}% to protect the battery` : 'Charging to full';
    }
    if (held) return `Held at ${limit}% to protect the battery`;
    if (onceActive && b.plugged) return `Ready to go — back to ${once?.previous}% when you unplug`;
    if (b.plugged) return 'Running on AC power';
    return b.time_to_empty_s ? `About ${hm(b.time_to_empty_s * 1000)} remaining` : 'Estimating time remaining…';
  });
  const glyph = $derived<'charging' | 'hold' | 'plug' | null>(!b || !b.plugged ? null : b.state === 'charging' ? 'charging' : held ? 'hold' : 'plug');
  const glyphLabel = $derived(glyph === 'charging' ? 'Charging' : glyph === 'hold' ? 'Plugged in, charging paused at the limit' : glyph === 'plug' ? 'Plugged in' : undefined);
  const tempC = (t: number) => `${Math.round(t)}°C`;
  const tempLevel = $derived(b?.temp_c == null ? null : b.temp_c >= 50 ? 'hot' : b.temp_c > 40 ? 'warm' : null);
  const toFull = $derived(b?.state === 'charging' && b.time_to_full_s ? `${target < 100 ? `${target}%` : 'Full'} in ${hm(b.time_to_full_s * 1000)}` : null);

  // ------------------------------------------------------------------ power adapter
  const adapter = $derived.by((): Adapter | null => {
    if (!b?.plugged) return null;
    const own = (b as BatteryInfo & { adapter?: Adapter | null }).adapter;
    return own ?? adapterTopic.value ?? null;
  });
  const adapterLine = $derived.by(() => {
    if (!adapter) return null;
    const draw = adapter.drawing_w != null && adapter.drawing_w > 0 ? ` · drawing ${Math.round(adapter.drawing_w)} W` : '';
    return adapterLabel(adapter) + draw;
  });
  const gpu = $derived(sys.value?.gpu?.[0]);
  const gpuShort = $derived(gpu?.name ? gpu.name.replace(/^(NVIDIA|AMD|Intel)\s+/i, '').replace(/^(GeForce|Radeon|Arc)\s+/i, '').replace(/\s+(Laptop GPU|Laptop|GPU)$/i, '') : 'GPU');
  /** a charger too small for the GPU: "can't keep up" (and "right now" when it's already maxed out) */
  const power = $derived.by(() => {
    if (!adapter) return null;
    const short = adapterShortfall(adapter, gpu?.power_limit_w);
    const demand = adapter.demand_w ?? null;
    const now = demand != null && demand > adapter.watts + 1;
    if (short == null && !now) return null;
    const kind = adapter.kind === 'usb-c-pd' ? 'USB-C charger' : 'charger';
    const w = Math.round(adapter.watts);
    if (now)
      return {
        level: 'bad' as const,
        title: `This ${w} W ${kind} can't keep up right now`,
        body: `The PC wants about ${Math.round(demand!)} W, so the battery is covering the other ${Math.round(demand! - adapter.watts)} W and will keep draining. Use the barrel charger that came with it.`,
      };
    return {
      level: 'warn' as const,
      title: `This ${w} W ${kind} can't keep up while gaming`,
      body: `The ${gpuShort} alone can pull ${Math.round(gpu?.power_limit_w ?? 150)} W, so under load the battery will drain. Fine for everyday work; use the barrel charger for games and mining.`,
    };
  });

  // ------------------------------------------------------------------ charge limit
  const PRESETS = [
    { value: 60, label: '60%', note: 'Maximum lifespan. Best if this PC almost never leaves the desk.' },
    { value: 80, label: '80%', note: 'Balanced. Keeps the cells out of high-stress charge levels while staying useful unplugged.' },
    { value: 100, label: '100%', note: 'Full capacity every time. For an occasional trip, “Charge to 100% once” is gentler.' },
  ];
  let limitDraft = $state<string>('80');
  let saving = $state(false);
  $effect(() => {
    if (!saving && baseLimit != null) limitDraft = String(baseLimit);
  });
  const limitOptions = $derived.by(() => {
    const opts = PRESETS.map((p) => ({ value: String(p.value), label: p.label }));
    const l = baseLimit;
    if (l != null && !PRESETS.some((p) => p.value === l)) opts.splice(PRESETS.filter((p) => p.value < l).length, 0, { value: String(l), label: `${l}%` });
    return opts;
  });
  const limitNote = $derived(PRESETS.find((p) => String(p.value) === limitDraft)?.note ?? `Custom limit set elsewhere. Charging stops at ${limitDraft}%.`);

  async function setLimit(v: string) {
    const n = Number(v);
    if (!Number.isFinite(n) || (n === limit && !onceActive)) return;
    haptic('medium');
    try {
      await applyLimit(n);
      haptic('success');
      toast.show(`Charging will stop at ${n}%`, { icon: 'battery-charging' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  /** Optimistic limit change; rolls back and rethrows on failure (no toast or haptic). */
  async function applyLimit(n: number) {
    const prev = limit;
    saving = true;
    perf.patch((p) => ({ ...p, charge_limit: n }));
    limitDraft = String(n);
    try {
      const r = await api.post<PerfState & { charge_once?: ChargeOnce }>('/perf/charge-limit', { limit: n });
      if (r && 'charge_limit' in r) applyOnce(r);
      if (onceActive) loadOnce();
    } catch (e) {
      perf.patch((p) => ({ ...p, charge_limit: prev }));
      limitDraft = baseLimit == null ? limitDraft : String(baseLimit);
      throw e;
    } finally {
      saving = false;
    }
  }

  // ------------------------------------------------------------------ health
  const health = $derived(b?.health_pct ?? (b?.full_wh && b?.design_wh ? (b.full_wh / b.design_wh) * 100 : null));
  const healthWord = $derived(health == null ? '' : health >= 90 ? 'Excellent' : health >= 80 ? 'Good' : health >= 70 ? 'Worn' : 'Service recommended');
  const healthColor = $derived(health == null ? 'var(--label-3)' : health >= 80 ? 'var(--good)' : health >= 70 ? 'var(--warn)' : 'var(--bad)');
  const wh = (n: number | null | undefined) => (n == null ? '–' : `${n.toFixed(1)} Wh`);

  /** undefined = loading, null = the agent doesn't keep health history */
  let hh = $state<HealthHistory | null | undefined>(undefined);
  async function loadHealth() {
    try {
      const r = await api.get<HealthHistory>('/battery/health-history', { timeoutMs: 10000 });
      hh = r && Array.isArray(r.points) ? r : null;
    } catch {
      hh = null;
    }
  }
  let healthAsked = false;
  $effect(() => {
    if (b && !healthAsked) {
      healthAsked = true;
      untrack(loadHealth);
    }
  });
  const trend = $derived(hh?.points?.length && hh.points.length > 2 ? hh.points : null);
  const wear = $derived(hh ? wearPerMonth(hh.points) : null);
  const trendSummary = $derived.by(() => {
    if (!trend) return null;
    const first = trend[0];
    const last = trend.at(-1)!;
    const months = Math.max(1, Math.round((last.ts - first.ts) / (30.4 * 86400e3)));
    const lost = (first.full_wh / first.design_wh - last.full_wh / last.design_wh) * 100;
    const cpm = (last.cycles - first.cycles) / months;
    return { months, lost, cpm };
  });

  const r1 = (n: number) => Math.round(n * 10) / 10;
  const careData = $derived.by(() => {
    if (!b || health == null || hh === undefined) return null;
    const base = baseLimit ?? 100;
    const yearsTo80 = wear != null && wear > 0.01 ? Math.max(0, (health - 80) / wear / 12) : null;
    // a 60 % ceiling roughly halves calendar ageing vs 100 % and cuts it ~30 % vs 80 %
    const gain = yearsTo80 == null || base <= 60 ? 0 : yearsTo80 * (base >= 100 ? 0.45 : 0.3);
    return {
      health_pct: r1(health),
      cycles: b.cycles,
      full_wh: b.full_wh,
      design_wh: b.design_wh,
      months_of_history: trendSummary?.months ?? null,
      wear_pct_per_month: wear == null ? null : Math.round(wear * 100) / 100,
      years_to_80: yearsTo80 == null ? null : r1(yearsTo80),
      years_gain_at_60: r1(gain),
      time_at_full_pct: hh?.stats?.time_at_full_pct ?? null,
      docked_pct: hh?.stats?.docked_pct ?? null,
      avg_temp_c: hh?.stats?.avg_temp_c ?? b.temp_c,
      peak_temp_c: hh?.stats?.peak_temp_c ?? null,
      charge_limit: base,
      plugged: b.plugged,
    };
  });
  const aiOn = $derived(has('ai'));

  // ------------------------------------------------------------------ details
  async function copy(label: string, v: string) {
    if (!v || v === '–') return;
    if (await copyText(v)) {
      haptic('success');
      toast.show(`${label} copied`, { icon: 'copy' });
    } else {
      haptic('error');
    }
  }
  const details = $derived.by(() => {
    if (!b) return [];
    // only the facts not already on the page (level, rate, temperature, capacity and cycles are above)
    const x = b as BatteryInfo & { chemistry?: string | null; serial?: string | null };
    const rows: { title: string; value: string; mono?: boolean }[] = [];
    if (b.voltage_v != null) rows.push({ title: 'Voltage', value: `${b.voltage_v.toFixed(2)} V` });
    rows.push({ title: 'Power source', value: adapter ? adapterLabel(adapter) : b.plugged ? 'AC adapter' : 'Battery' });
    if (b.vendor) rows.push({ title: 'Manufacturer', value: b.vendor });
    if (b.model) rows.push({ title: 'Model', value: b.model });
    const chem = x.chemistry ?? hh?.pack?.chemistry;
    if (chem) rows.push({ title: 'Chemistry', value: chemistryName(chem) });
    const serial = x.serial ?? hh?.pack?.serial;
    if (serial) rows.push({ title: 'Serial number', value: serial, mono: true });
    return rows;
  });
  const detailsText = $derived(details.map((r) => `${r.title}: ${r.value}`).join('\n'));
  /** Windows battery-report codes → words */
  function chemistryName(c: string): string {
    const k = c.trim().toLowerCase();
    if (k === 'lion' || k === 'li-ion' || k === 'li') return 'Lithium-ion';
    if (k === 'lip' || k === 'lipo' || k === 'li-poly') return 'Lithium polymer';
    if (k === 'nimh') return 'Nickel-metal hydride';
    return c;
  }

  /** live one-liner under the large title */
  const pageSub = $derived.by(() => {
    if (!b) return undefined;
    const parts: string[] = [];
    if (health != null) parts.push(`${Math.round(health)}% health`);
    if (b.cycles != null) parts.push(`${b.cycles} cycles`);
    if (parts.length) return parts.join(' · ');
    return b.vendor ?? undefined;
  });

  // hero chips: one row that scrolls sideways, faded at whichever edge has more to show
  let chipsEl = $state<HTMLDivElement>();
  let fadeL = $state(false);
  let fadeR = $state(false);
  function edges() {
    const el = chipsEl;
    if (!el) return;
    fadeL = el.scrollLeft > 2;
    fadeR = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
  }
  $effect(() => {
    const el = chipsEl;
    if (!el) return;
    const ro = new ResizeObserver(edges);
    ro.observe(el);
    for (const c of el.children) ro.observe(c);
    edges();
    return () => ro.disconnect();
  });

  const aiData = $derived(
    b
      ? {
          percent: b.percent,
          state: b.state,
          plugged: b.plugged,
          health_pct: health,
          cycles: b.cycles,
          charge_limit: limit,
          charge_once: onceActive ? { previous: once?.previous, until_ms: once?.until_ms } : null,
          power_w: b.power_w,
          temp_c: b.temp_c,
          adapter: adapter ? { watts: adapter.watts, name: adapter.name, kind: adapter.kind, drawing_w: adapter.drawing_w, demand_w: adapter.demand_w ?? null } : null,
        }
      : null,
  );

  function refresh() {
    historyCard?.reload();
    appsCard?.reload();
    loadHealth();
    if (onceSupported) loadOnce();
  }
</script>

<Page title="Battery" subtitle={pageSub} onrefresh={refresh}>
  {#if b === null}
    <div class="empty">
      <EmptyState icon="battery" title="No battery" body="This PC runs on mains power only, so there's nothing to show here." />
    </div>
  {:else}
    <div class="stack">
      <!-- status -->
      <Card title="Status" icon={b?.plugged ? 'battery-charging' : 'battery'} tint={levelColor === 'var(--bad)' ? 'bad' : levelColor === 'var(--warn)' ? 'warn' : 'good'} stale={sys.stale} ai={{ topic: 'battery', title: 'Battery', data: aiData }}>
        {#if b}
          <div class="hero">
            <Ring value={b.percent / 100} size={148} stroke={14} color={levelColor} label="Battery {Math.round(b.percent)}%">
              <span class="pct">
                <span class="metric pctnum"><NumberRoll value={Math.round(b.percent)} /></span><span class="pctsign">%</span>
              </span>
              {#if glyph}
                <span class="glyph" class:charging={glyph === 'charging'} class:hold={glyph === 'hold'}>
                  <PlugGlyph kind={glyph} size={glyph === 'charging' ? 15 : 16} stroke={2.2} label={glyphLabel} />
                </span>
              {/if}
            </Ring>
            <div class="herotext">
              <h2 class="t-title3">{headline}</h2>
              <p class="t-subhead t-secondary">{detail}</p>
              {#if adapterLine}
                <p class="adapter num" class:short={!!power}><Icon name="power" size={13} stroke={2.4} /><span>{adapterLine}</span></p>
              {/if}
            </div>
          </div>
          <div class="chipwrap" class:fl={fadeL} class:fr={fadeR}>
            <div class="chips" bind:this={chipsEl} onscroll={edges}>
                {#if onceActive}
                  <span class="chip once num" title="Or at {untilLabel ?? 'the 12-hour mark'}, whichever comes first">
                    <Icon name="briefcase" size={13} stroke={2.2} />Back to {once?.previous}% after it unplugs
                  </span>
                {/if}
                {#if toFull}
                  <span class="chip num"><Icon name="clock" size={13} stroke={2.4} />{toFull}</span>
                {/if}
                {#if b.power_w != null && b.power_w > 0}
                  <span class="chip num"><Icon name="bolt" size={13} stroke={2.4} />{b.power_w.toFixed(1)} W {b.state === 'charging' ? 'in' : 'out'}</span>
                {/if}
                {#if limit != null && limit < 100 && limitSupported}
                  <span class="chip num"><Icon name="shield" size={13} stroke={2.4} />Limit {limit}%</span>
                {/if}
                {#if b.temp_c != null}
                  <span class="chip num" class:warm={tempLevel === 'warm'} class:hot={tempLevel === 'hot'} title={tempLevel ? 'Warm batteries age faster' : undefined}>
                    <Icon name="thermometer" size={13} stroke={2.4} />{tempC(b.temp_c)}
                  </span>
                {/if}
            </div>
          </div>
          {#if power}
            <div class="pwarn {power.level}" role="note">
              <span class="wicon"><Icon name="warning" size={16} stroke={2.2} /></span>
              <div class="wtext">
                <span class="wt">{power.title}</span>
                <span class="wb">{power.body}</span>
              </div>
            </div>
          {/if}
        {:else}
          <div class="hero">
            <Skeleton w="148px" h="148px" r="50%" />
            <div class="herotext"><Skeleton w="60%" h="22px" /><Skeleton w="80%" h="14px" /></div>
          </div>
        {/if}
      </Card>

      <!-- charge limit -->
      {#if limitSupported}
        <Card title="Charge limit" icon="shield" tint="good">
          <Segmented options={limitOptions} bind:value={limitDraft} onchange={(v) => setLimit(String(v))} label="Charge limit" />
          <p class="note">{onceActive ? `Charging to 100% for now. Picking a limit ends “100% once”.` : limitNote}</p>
          {#if onceSupported && (baseLimit ?? 100) < 100}
            <div class="once" class:on={onceActive}>
              <span class="oicon"><Icon name="briefcase" size={18} stroke={2} /></span>
              <div class="otext">
                <span class="ot">{onceActive ? (b && b.percent >= 99 ? 'Ready at 100%' : 'Charging to 100% once') : 'Charge to 100% once'}</span>
                <span class="os">
                  {#if onceActive}
                    Back to {once?.previous}% when you unplug{untilLabel ? ` or at ${untilLabel}` : ''}.
                  {:else}
                    For a trip. Returns to {baseLimit}% when you unplug, or after 12 hours.
                  {/if}
                </span>
              </div>
              {#if onceActive}
                <Button variant="gray" size="sm" loading={onceBusy} onclick={cancelOnce}>Cancel</Button>
              {:else}
                <Button variant="tinted" size="sm" loading={onceBusy} onclick={startOnce}>Charge</Button>
              {/if}
            </div>
          {/if}
        </Card>
      {:else if perf.value}
        <p class="foot">This PC doesn't expose a charge limit. ASUS laptops with Armoury Crate support do.</p>
      {/if}

      <!-- history -->
      <HistoryCard bind:this={historyCard} {b} sample={sys.value} {limit} {target} />

      <!-- what used the battery while unplugged -->
      {#if b}
        <AppsCard bind:this={appsCard} plugged={b.plugged} />
      {/if}

      <!-- health -->
      <Card title="Health" icon="battery" tint={health != null && health < 80 ? 'warn' : 'good'}>
        {#if b}
          <div class="health">
            <div>
              <span class="metric hnum" style="color:{healthColor}">{health == null ? '–' : `${Math.round(health)}%`}</span>
              <span class="hword">{healthWord || 'Unknown'}</span>
            </div>
            {#if b.cycles != null}
              <div class="cyc">
                <span class="metric hnum">{b.cycles}</span>
                <span class="hword">cycles</span>
              </div>
            {/if}
          </div>
          {#if b.full_wh && b.design_wh}
            <div class="cap">
              <Meter value={b.full_wh / b.design_wh} color={healthColor} height={8} label="Full charge capacity vs design" />
              <div class="caplbl num">
                <span>{wh(b.full_wh)} now</span>
                <span class="t-tertiary">{wh(b.design_wh)} when new</span>
              </div>
            </div>
          {/if}

          {#if hh === undefined}
            <div class="trend"><Skeleton h="92px" r="10px" /></div>
          {:else if trend && trendSummary}
            <div class="trend">
              <div class="trhead">
                <span class="t-eyebrow">Wear trend</span>
                <span class="trsum num">−{trendSummary.lost.toFixed(1)}% in {trendSummary.months} months · ~{Math.round(trendSummary.cpm)} cycles/month</span>
              </div>
              <HealthTrend points={trend} />
              <div class="legend">
                <span><i class="lline"></i>Health</span>
                <span><i class="lbar"></i>Cycles each month</span>
              </div>
            </div>
          {/if}

          {#if hh && (hh.last_calibrated_ms || hh.report_ms)}
            <dl class="facts">
              {#if hh.last_calibrated_ms}
                <div><dt>Last calibrated</dt><dd>{ago(hh.last_calibrated_ms)}</dd></div>
              {/if}
              {#if hh.report_ms}
                <div><dt>Battery report</dt><dd>{ago(hh.report_ms)}</dd></div>
              {/if}
            </dl>
          {/if}

          <p class="note">
            {#if health == null}
              Windows didn't report capacity data for this pack.
            {:else if health >= 80}
              Your battery holds {Math.round(health)}% of its original charge. Batteries are considered healthy above 80%.
            {:else}
              Your battery holds noticeably less charge than when new. Consider a replacement if runtime matters to you.
            {/if}
          </p>

          {#if aiOn && health != null}
            <CareInsight data={careData} limit={baseLimit} setlimit={applyLimit} />
          {/if}
        {:else}
          <Skeleton lines={3} />
        {/if}
      </Card>

      <!-- details -->
      {#if b}
        <ListGroup header="Details" class="bdetails">
          <!-- copy lives in the long-press (right-click) menu, like System › About this PC -->
          {#each details as r (r.title)}
            <ContextMenu
              title="{r.title}: {r.value}"
              items={[
                { label: `Copy ${r.title}`, icon: 'copy', run: () => copy(r.title, r.value) },
                { label: 'Copy All Details', icon: 'clipboard', run: () => copy('Battery details', detailsText) },
              ]}
            >
              <div class="ar" role="group" aria-label="{r.title}: {r.value}"><span class="ak">{r.title}</span><span class="av num" class:mono={r.mono}>{r.value}</span></div>
            </ContextMenu>
          {/each}
        </ListGroup>
      {/if}

      <!-- alerts & automations -->
      {#if b && has('automations')}
        <AlertsGroup baseLimit={baseLimit ?? 80} scheduleSupported={limitSupported} open={params.alert ?? params.sheet} />
      {/if}
    </div>
  {/if}
</Page>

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
  .empty {
    padding-top: 15vh;
  }

  .hero {
    display: flex;
    align-items: center;
    gap: var(--sp-5);
    padding: var(--sp-2) 0;
  }
  .pct {
    display: inline-flex;
    align-items: baseline;
  }
  .pctnum {
    font-size: 2.6rem;
    line-height: 1;
  }
  .pctsign {
    font-family: var(--font-rounded);
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    margin-left: 1px;
  }
  .glyph {
    position: absolute;
    left: 50%;
    bottom: 24px;
    transform: translateX(-50%);
    color: var(--label-3);
    display: grid;
  }
  .glyph.charging {
    color: var(--good);
    animation: ao-pulse 2.4s ease-in-out infinite;
  }
  .glyph.hold {
    color: var(--label-2);
  }
  @media (prefers-reduced-motion: reduce) {
    .glyph.charging {
      animation: none;
    }
  }
  .herotext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .herotext h2,
  .herotext p {
    margin: 0;
  }
  .adapter {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-top: 2px !important;
    font-size: var(--fs-footnote);
    font-weight: 500;
    color: var(--label-2);
    line-height: 1.3;
  }
  .adapter :global(svg) {
    flex-shrink: 0;
    color: var(--label-3);
  }
  .adapter.short :global(svg) {
    color: var(--warn);
  }
  .pwarn {
    display: flex;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    padding: var(--sp-3);
    border-radius: var(--r-md, 12px);
    background: var(--warn-bg);
  }
  .pwarn.bad {
    background: var(--bad-bg);
  }
  .wicon {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 20px;
    height: 20px;
    color: var(--warn);
  }
  .pwarn.bad .wicon {
    color: var(--bad);
  }
  .wtext {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .wt {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    line-height: 1.3;
  }
  .wb {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .chipwrap {
    position: relative;
    margin: var(--sp-3) calc(-1 * var(--card-pad, var(--sp-4))) 0;
  }
  .chips {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    padding: 0 var(--card-pad, var(--sp-4));
    scroll-padding: 0 var(--card-pad, var(--sp-4));
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  /* edge fades only where there's more to scroll to */
  .chipwrap::before,
  .chipwrap::after {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    width: 28px;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.2s;
    z-index: 1;
  }
  .chipwrap::before {
    left: 0;
    background: linear-gradient(to right, var(--surface), transparent);
  }
  .chipwrap::after {
    right: 0;
    background: linear-gradient(to left, var(--surface), transparent);
  }
  .chipwrap.fl::before,
  .chipwrap.fr::after {
    opacity: 1;
  }
  .chip {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 9px;
    border-radius: var(--r-pill);
    background: var(--fill);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    white-space: nowrap;
  }
  .chip.once {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .chip.warm {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .chip.hot {
    background: var(--bad-bg);
    color: var(--bad);
  }

  .note {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.45;
  }
  .foot {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }

  .once {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    min-height: 44px;
  }
  .oicon {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    background: var(--fill);
    color: var(--label-2);
    flex-shrink: 0;
    transition: background-color 0.2s, color 0.2s;
  }
  .once.on .oicon {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .otext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .ot {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .os {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }

  .health {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
  }
  .health > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .cyc {
    align-items: flex-end;
  }
  .hnum {
    font-size: var(--fs-title1);
    line-height: 1.1;
  }
  .hword {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    font-weight: 500;
  }
  .cap {
    margin-top: var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .caplbl {
    display: flex;
    justify-content: space-between;
    font-size: var(--fs-footnote);
    font-weight: 500;
  }
  .trend {
    margin-top: var(--sp-4);
  }
  .trhead {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: var(--sp-2);
    margin-bottom: 6px;
  }
  .trsum {
    font-size: var(--fs-caption1);
    color: var(--label-2);
    font-weight: 500;
    text-align: right;
  }
  .legend {
    display: flex;
    gap: var(--sp-4);
    margin-top: 4px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    font-weight: 500;
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .lline {
    width: 12px;
    height: 2px;
    border-radius: 1px;
    background: var(--good);
  }
  .lbar {
    width: 6px;
    height: 9px;
    border-radius: 1.5px;
    background: var(--cool);
    opacity: 0.55;
  }
  /* details: label / value inline like System › About this PC; long values wrap, never ellipsize */
  .ar {
    position: relative;
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-4);
    min-height: var(--row-h);
    padding: 11px var(--sp-4) 11px 0;
    margin-left: var(--sp-4);
    box-sizing: border-box;
  }
  /* the lifted copy in the long-press menu needs the row's own surface */
  :global(.lift-inner) .ar {
    margin-left: 0;
    padding-left: var(--sp-4);
    border-radius: 12px;
    background: var(--surface);
  }
  :global(.bdetails) :global(.cm-host + .cm-host) .ar::before {
    content: '';
    position: absolute;
    inset: 0 0 auto 0;
    height: 0.5px;
    background: var(--separator);
  }
  .ak {
    flex-shrink: 0;
    font-size: var(--fs-body);
    line-height: 22px;
    color: var(--label);
  }
  .av {
    min-width: 0;
    font-size: var(--fs-body);
    line-height: 22px;
    color: var(--label-3);
    text-align: right;
    text-wrap: pretty;
    overflow-wrap: break-word;
  }
  .facts {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-3);
    margin: var(--sp-4) 0 0;
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .facts dt {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: 500;
  }
  .facts dd {
    margin: 2px 0 0;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
</style>
