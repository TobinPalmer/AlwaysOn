<!--
  Battery: level + charging state with time remaining, a live level/power history, the ASUS charge
  limit (60 / 80 / 100, optimistic), health (full vs design capacity, cycles) and pack details.
  Data: topic `system` (battery), topic `perf` (charge limit), GET /system/history, POST /perf/charge-limit.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import AreaChart, { type Series } from '$lib/ui/AreaChart.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Meter from './monitor/Meter.svelte';
  import { LiveHistory } from './monitor/history.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { duration, pct, temp } from '$lib/core/format';
  import type { BatteryInfo, PerfState, SystemSample } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const sys = topic<SystemSample>('system');
  const perf = topic<PerfState>('perf');
  const hist = new LiveHistory(180);
  const has = (c: string) => !caps.known || caps.has(c);

  $effect(() => {
    hist.load();
  });
  $effect(() => {
    const v = sys.value;
    if (v) hist.push(v);
  });

  const b = $derived<BatteryInfo | null | undefined>(sys.value ? sys.value.battery : undefined);
  const limit = $derived(perf.value?.charge_limit ?? null);
  const limitSupported = $derived(has('charge_limit') && (perf.value ? perf.value.charge_limit_supported : false));
  const held = $derived(!!b && b.plugged && limit != null && limit < 100 && b.percent >= limit - 1 && b.state !== 'charging');

  // ------------------------------------------------------------------ hero
  const levelColor = $derived(!b ? 'var(--label-3)' : b.percent <= 10 ? 'var(--bad)' : b.percent <= 20 ? 'var(--warn)' : 'var(--good)');
  const headline = $derived.by(() => {
    if (!b) return '';
    if (b.state === 'charging') return 'Charging';
    if (held) return 'Charge on hold';
    if (b.state === 'full') return 'Fully charged';
    if (b.plugged) return 'Plugged in';
    if (b.percent <= 10) return 'Battery critically low';
    if (b.percent <= 20) return 'Battery low';
    return 'On battery';
  });
  const detail = $derived.by(() => {
    if (!b) return '';
    if (b.state === 'charging') {
      const to = limit != null && limit < 100 ? `${limit}%` : 'full';
      return b.time_to_full_s ? `${duration(b.time_to_full_s, 2)} until ${to}` : `Charging to ${to}`;
    }
    if (held) return `Held at ${limit}% to protect the battery`;
    if (b.plugged) return 'Running on AC power';
    return b.time_to_empty_s ? `About ${duration(b.time_to_empty_s, 2)} remaining` : 'Estimating time remaining…';
  });

  // ------------------------------------------------------------------ charge limit
  const PRESETS = [
    { value: 60, label: '60%', note: 'Maximum lifespan. Best if this PC almost never leaves the desk.' },
    { value: 80, label: '80%', note: 'Balanced. Keeps the cells out of high-stress charge levels while staying useful unplugged.' },
    { value: 100, label: '100%', note: 'Full capacity. Use before a trip, then switch back — sitting at 100% ages the battery fastest.' },
  ];
  let limitDraft = $state<string>('80');
  let saving = $state(false);
  $effect(() => {
    if (!saving && limit != null) limitDraft = String(limit);
  });
  const limitOptions = $derived.by(() => {
    const opts = PRESETS.map((p) => ({ value: String(p.value), label: p.label }));
    if (limit != null && !PRESETS.some((p) => p.value === limit)) opts.splice(PRESETS.filter((p) => p.value < limit).length, 0, { value: String(limit), label: `${limit}%` });
    return opts;
  });
  const limitNote = $derived(PRESETS.find((p) => String(p.value) === limitDraft)?.note ?? `Custom limit set elsewhere. Charging stops at ${limitDraft}%.`);

  async function setLimit(v: string) {
    const n = Number(v);
    const prev = limit;
    if (!Number.isFinite(n) || n === prev) return;
    saving = true;
    haptic('medium');
    perf.patch((p) => ({ ...p, charge_limit: n }));
    try {
      const r = await api.post<PerfState>('/perf/charge-limit', { limit: n });
      if (r && 'charge_limit' in r) perf.patch(() => r);
      haptic('success');
      toast.show(`Charging will stop at ${n}%`, { icon: 'battery-charging' });
    } catch (e) {
      perf.patch((p) => ({ ...p, charge_limit: prev }));
      limitDraft = prev == null ? limitDraft : String(prev);
      haptic('error');
      toast.error(e);
    } finally {
      saving = false;
    }
  }

  // ------------------------------------------------------------------ history
  type HMetric = 'level' | 'power';
  let hm = $state<HMetric>('level');
  const pts = $derived(hist.points.filter((p) => p.battery != null));
  const chart = $derived.by((): { series: Series[]; max?: number; format: (v: number) => string } => {
    if (hm === 'power')
      return {
        series: [{ label: 'Power', values: pts.map((p) => p.battery_w ?? 0), color: 'var(--warn)' }],
        format: (v) => `${v.toFixed(v < 10 ? 1 : 0)} W`,
      };
    const s: Series[] = [{ label: 'Level', values: pts.map((p) => p.battery ?? 0), color: 'var(--good)' }];
    if (limit != null && limit < 100) s.push({ label: 'Limit', values: pts.map(() => limit), color: 'var(--label-3)', dashed: true, fill: false });
    return { series: s, max: 100, format: (v) => pct(v) };
  });
  const change = $derived.by(() => {
    if (pts.length < 2) return null;
    const d = (pts.at(-1)!.battery ?? 0) - (pts[0].battery ?? 0);
    const m = Math.max(1, Math.round((pts.at(-1)!.ts - pts[0].ts) / 60000));
    return { d, m };
  });

  const span = $derived.by(() => {
    if (pts.length < 2) return 'Last 10 minutes';
    const m = Math.round((pts.at(-1)!.ts - pts[0].ts) / 60000);
    return m < 2 ? 'Last minute' : `Last ${Math.min(m, 10)} minutes`;
  });

  // ------------------------------------------------------------------ health
  const health = $derived(b?.health_pct ?? (b?.full_wh && b?.design_wh ? (b.full_wh / b.design_wh) * 100 : null));
  const healthWord = $derived(health == null ? '' : health >= 90 ? 'Excellent' : health >= 80 ? 'Good' : health >= 70 ? 'Worn' : 'Service recommended');
  const healthColor = $derived(health == null ? 'var(--label-3)' : health >= 80 ? 'var(--good)' : health >= 70 ? 'var(--warn)' : 'var(--bad)');
  const wh = (n: number | null | undefined) => (n == null ? '–' : `${n.toFixed(1)} Wh`);

  const aiData = $derived(
    b
      ? {
          percent: b.percent,
          state: b.state,
          plugged: b.plugged,
          health_pct: health,
          cycles: b.cycles,
          charge_limit: limit,
          power_w: b.power_w,
          temp_c: b.temp_c,
        }
      : null,
  );
</script>

<Page title="Battery" subtitle={b ? (b.vendor ?? undefined) : undefined} onrefresh={() => hist.load()}>
  {#if b === null}
    <div class="empty">
      <EmptyState icon="battery" title="No battery" body="This PC runs on mains power only, so there's nothing to show here." />
    </div>
  {:else}
    <div class="stack">
      <!-- hero -->
      <Card title="Status" icon={b?.plugged ? 'battery-charging' : 'battery'} tint={levelColor === 'var(--bad)' ? 'bad' : levelColor === 'var(--warn)' ? 'warn' : 'good'} stale={sys.stale} ai={{ topic: 'battery', title: 'Battery', data: aiData }}>
        {#if b}
          <div class="hero">
            <Ring value={b.percent / 100} size={148} stroke={14} color={levelColor} label="Battery {Math.round(b.percent)}%">
              <span class="pct">
                <span class="metric pctnum"><NumberRoll value={Math.round(b.percent)} /></span><span class="pctsign">%</span>
              </span>
              {#if b.plugged}
                <span class="plug" class:charging={b.state === 'charging'}>
                  <Icon name={b.state === 'charging' ? 'bolt' : 'power'} size={15} stroke={2.4} />
                </span>
              {/if}
            </Ring>
            <div class="herotext">
              <h2 class="t-title3">{headline}</h2>
              <p class="t-subhead t-secondary">{detail}</p>
              <div class="chips">
                {#if b.power_w != null && b.power_w > 0}
                  <span class="chip num"><Icon name="bolt" size={13} stroke={2.4} />{b.power_w.toFixed(1)} W {b.state === 'charging' ? 'in' : 'out'}</span>
                {/if}
                {#if limit != null && limit < 100 && limitSupported}
                  <span class="chip num"><Icon name="shield" size={13} stroke={2.4} />Limit {limit}%</span>
                {/if}
                {#if b.temp_c != null}
                  <span class="chip num" class:warmchip={b.temp_c >= 40}><Icon name="thermometer" size={13} stroke={2.4} />{temp(b.temp_c)}</span>
                {/if}
              </div>
            </div>
          </div>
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
          <p class="note">{limitNote}</p>
        </Card>
      {:else if perf.value}
        <p class="foot">This PC doesn't expose a charge limit. ASUS laptops with Armoury Crate support do.</p>
      {/if}

      <!-- history -->
      <Card title={span} icon="chart" meta={change ? `${change.d > 0 ? '+' : ''}${change.d.toFixed(0)}% in ${change.m} min` : undefined}>
        <Segmented
          options={[
            { value: 'level', label: 'Level' },
            { value: 'power', label: 'Power' },
          ]}
          bind:value={hm}
          size="sm"
          label="History metric"
        />
        <div class="chart">
          {#if !hist.loaded && pts.length < 2}
            <Skeleton h="150px" r="12px" />
          {:else if pts.length < 2}
            <EmptyState compact icon="chart" title="Collecting samples" body="The chart fills in over the next minute." />
          {:else}
            <AreaChart series={chart.series} height={150} max={chart.max} format={chart.format} xLabel={(i, n) => hist.label(hist.points.length - n + i, hist.points.length)} label="Battery history" />
          {/if}
        </div>
      </Card>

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
          <p class="note">
            {#if health == null}
              Windows didn't report capacity data for this pack.
            {:else if health >= 80}
              Your battery holds {Math.round(health)}% of its original charge. Batteries are considered healthy above 80%.
            {:else}
              Your battery holds noticeably less charge than when new. Consider a replacement if runtime matters to you.
            {/if}
          </p>
        {:else}
          <Skeleton lines={3} />
        {/if}
      </Card>

      <!-- details -->
      {#if b}
        <ListGroup header="Details">
          <ListRow title="Energy now" value={wh(b.energy_wh)} />
          <ListRow title="Full charge capacity" value={wh(b.full_wh)} />
          <ListRow title="Design capacity" value={wh(b.design_wh)} />
          {#if b.voltage_v != null}<ListRow title="Voltage" value="{b.voltage_v.toFixed(2)} V" />{/if}
          {#if b.temp_c != null}<ListRow title="Temperature" value={temp(b.temp_c) + 'C'} />{/if}
          <ListRow title="Power source" value={b.plugged ? 'AC adapter' : 'Battery'} />
          {#if b.vendor}<ListRow title="Manufacturer" value={b.vendor} />{/if}
          {#if b.model}<ListRow title="Model" value={b.model} mono />{/if}
        </ListGroup>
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
  .plug {
    position: absolute;
    left: 50%;
    bottom: 26px;
    transform: translateX(-50%);
    color: var(--label-3);
    display: grid;
  }
  .plug.charging {
    color: var(--good);
    animation: ao-pulse 2.4s ease-in-out infinite;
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
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 6px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 9px;
    border-radius: var(--r-pill);
    background: var(--fill);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .warmchip {
    color: var(--warn);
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
  .chart {
    margin-top: var(--sp-3);
    min-height: 150px;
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
</style>
