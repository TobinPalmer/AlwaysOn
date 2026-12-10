<!--
  System: a Zebar-level view of the PC, every number driven by one snapshot store
  (monitor/system/snapshot.svelte.ts) so the hero, cards and sheets tick together.
    Hero rings (CPU · GPU · Memory · NPU; tap → chart, hold → top consumers) · history chart
    (5 min / 1 h / 24 h × CPU / GPU / Memory / Temp / Disk) · Processor (clusters, per-thread sheets,
    NPU) · Graphics (NVENC/NVDEC, GPU mode, displays) · Memory · Network row · Storage (disk I/O,
    SMART) · Sensors (threshold tiles, history sheets, "Why is it hot?") · About this PC.
  Data: topic `system` (2 s), GET /system/history?window_ms= (downsampled), GET /system/static,
  topics perf / network / miner for context.
  Deep links: ?sheet=cpu|gpu|mem|npu · ?sheet=core&core=3 · ?sheet=sensor&id=cpu-t · ?sheet=thermal
              ?metric=cpu|gpu|mem|temp|disk · ?range=5m|1h|24h
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Meter from './monitor/Meter.svelte';
  import { copyText, pref } from './monitor/util';
  import { RANGES, type RangeKey } from './monitor/history.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte';
  import { bytes, bytesParts, duration, pct, rate } from '$lib/core/format';
  import type { SystemStatic } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';
  import { snap } from './monitor/system/snapshot.svelte';
  import { COLOR, tone, toneColor, type Res } from './monitor/system/metrics';
  import Hero from './monitor/system/Hero.svelte';
  import HistoryCard, { type ChartMetric } from './monitor/system/HistoryCard.svelte';
  import ProcessorCard from './monitor/system/ProcessorCard.svelte';
  import GraphicsCard from './monitor/system/GraphicsCard.svelte';
  import StorageCard from './monitor/system/StorageCard.svelte';
  import SensorsList from './monitor/system/SensorsList.svelte';
  import ResourceSheet from './monitor/system/ResourceSheet.svelte';
  import CoreSheet from './monitor/system/CoreSheet.svelte';
  import SensorSheet from './monitor/system/SensorSheet.svelte';
  import ThermalSheet from './monitor/system/ThermalSheet.svelte';

  let { params }: PageProps = $props();

  $effect(() => snap.attach());

  let info = $state<SystemStatic | null>(null);
  let infoFailed = $state(false);
  async function loadStatic() {
    try {
      info = await api.get<SystemStatic>('/system/static');
      infoFailed = false;
    } catch {
      infoFailed = true;
    }
  }
  $effect(() => {
    loadStatic();
  });

  const s = $derived(snap.s);

  // ------------------------------------------------------------------ chart metric (hero ↔ chart)
  const METRICS: ChartMetric[] = ['cpu', 'gpu', 'mem', 'temp', 'disk'];
  const metricPref = pref<ChartMetric>('system.metric', 'cpu');
  const initial = untrack(() => (METRICS.includes(params?.metric as ChartMetric) ? (params.metric as ChartMetric) : metricPref.get()));
  let metric = $state<ChartMetric>(METRICS.includes(initial) ? initial : 'cpu');
  let chartEl = $state<HTMLDivElement>();

  function setMetric(m: ChartMetric) {
    metric = m;
    metricPref.set(m);
  }
  function pickRing(r: Res) {
    if (r === 'npu') return openRes('npu'); // the NPU isn't in /system/history; its sheet charts it
    setMetric(r);
    chartEl?.scrollIntoView({ behavior: settings.reducedMotion ? 'auto' : 'smooth', block: 'start' });
  }

  // ------------------------------------------------------------------ sheets
  let resOpen = $state(false);
  let res = $state<Res>('cpu');
  let coreOpen = $state(false);
  let core = $state(0);
  let sensorOpen = $state(false);
  let sensorId = $state('');
  let thermalOpen = $state(false);
  let thermalQ = $state('Why is it hot?');

  function openRes(r: Res) {
    res = r;
    resOpen = true;
  }
  function openCore(i: number) {
    core = i;
    coreOpen = true;
  }
  function openSensor(id: string) {
    sensorId = id;
    sensorOpen = true;
  }
  function openThermal(q: string) {
    thermalQ = q;
    thermalOpen = true;
  }

  // deep links (once)
  let linked = false;
  $effect(() => {
    if (linked) return;
    linked = true;
    untrack(deepLink);
  });
  function deepLink() {
    const r = params?.range as RangeKey | undefined;
    if (r && RANGES[r] && r !== snap.range) snap.setRange(r);
    const sh = params?.sheet;
    if (sh === 'cpu' || sh === 'gpu' || sh === 'mem' || sh === 'npu') openRes(sh);
    else if (sh === 'core') openCore(Math.max(0, (Number(params.core) || 1) - 1));
    else if (sh === 'sensor' && params.id) openSensor(params.id);
    else if (sh === 'thermal') openThermal(params.q || 'Why is it hot?');
  }

  // ------------------------------------------------------------------ memory
  const memTone = $derived(tone(snap.mem, 85, 95));

  // ------------------------------------------------------------------ network row
  const netValue = $derived.by(() => {
    if (!s) return '';
    const lat = snap.net?.latency_ms;
    // one shared unit when both directions agree ("↓ 1.3  ↑ 0.3 Mb/s") so the row fits a phone
    const split = (t: string) => {
      const i = t.lastIndexOf(' ');
      return i < 0 ? [t, ''] : [t.slice(0, i), t.slice(i + 1)];
    };
    const [dn, du] = split(rate(s.net.rx_bps / 8));
    const [up, uu] = split(rate(s.net.tx_bps / 8));
    const pair = du === uu ? `↓ ${dn}  ↑ ${up} ${uu}` : `↓ ${dn} ${du}  ↑ ${up} ${uu}`;
    return `${pair}${lat != null ? ` · ${Math.round(lat)} ms` : ''}`;
  });

  // ------------------------------------------------------------------ about
  const cpuName = $derived((s?.cpu.name ?? info?.cpu.name ?? '').replace(/\s+/g, ' ').replace(/\(R\)|\(TM\)/g, '').trim());
  const about = $derived.by(() => {
    if (!info) return [] as { title: string; value: string }[];
    const os = info.os;
    const osName = [os.name, os.version].filter(Boolean).join(' ') || os.family;
    return [
      { title: 'Name', value: info.hostname },
      { title: 'Model', value: [info.machine.vendor, info.machine.model].filter(Boolean).join(' ') || '–' },
      { title: 'OS', value: osName + (os.wsl ? ' (WSL)' : '') },
      ...(os.build ? [{ title: 'Build', value: os.build }] : []),
      ...(os.kernel && os.family !== 'windows' ? [{ title: 'Kernel', value: os.kernel }] : []),
      { title: 'Architecture', value: os.arch },
      { title: 'Processor', value: cpuName || info.cpu.name },
      { title: 'Cores', value: `${info.cpu.cores ?? '–'} cores · ${info.cpu.threads} threads` },
      ...(s?.npu ? [{ title: 'NPU', value: `${s.npu.name}${s.npu.tops ? ` · ${s.npu.tops} TOPS` : ''}` }] : []),
      { title: 'Memory', value: bytes(info.memory.total, 0) },
      ...info.gpus.map((g, i) => ({ title: info!.gpus.length > 1 ? `Graphics ${i + 1}` : 'Graphics', value: g.name + (g.vram ? ` · ${bytes(g.vram, 0)}` : '') })),
      ...(info.machine.bios ? [{ title: 'BIOS', value: info.machine.bios }] : []),
    ];
  });

  /** seconds since the last keyboard/mouse input (null on Linux → row hidden) */
  const idleText = $derived.by(() => {
    const i = s?.idle_s;
    if (i == null) return '';
    if (i < 60) return 'In use now';
    // minute granularity so the row doesn't tick every sample
    return `${duration(Math.floor(i / 60) * 60, i < 3600 ? 1 : 2)} ago`;
  });

  async function copy(label: string, v: string) {
    if (!v || v === '–') return;
    if (await copyText(v)) {
      haptic('success');
      toast.show(`${label} copied`, { icon: 'copy' });
    }
  }

  const aiData = $derived(
    s
      ? {
          cpu: snap.cpu,
          cpu_temp: snap.cpuTemp,
          gpu: s.gpu[0] ? { usage: snap.gpu, temp: snap.gpuTemp, power: s.gpu[0].power_w } : null,
          npu: snap.npu,
          mem_pct: snap.mem,
          top_cpu: s.top.cpu.slice(0, 3).map((p) => `${p.name} ${p.cpu.toFixed(0)}%`),
          uptime_h: Math.round(s.uptime_s / 3600),
          idle_min: s.idle_s != null ? Math.round(s.idle_s / 60) : null,
        }
      : null,
  );

  async function refresh() {
    await Promise.all([snap.hist.load(), loadStatic()]);
  }
</script>

<Page title="System" subtitle={info ? info.hostname : undefined} onrefresh={refresh}>
  <div class="stack">
    <Hero selected={metric} onpick={pickRing} onopen={openRes} ai={{ topic: 'system', title: 'System', data: aiData }} />

    <div class="anchor" bind:this={chartEl}>
      <HistoryCard {metric} onmetric={setMetric} />
    </div>

    <ProcessorCard oncore={openCore} onnpu={() => openRes('npu')} />

    {#each s?.gpu ?? [] as g (g.index)}
      <GraphicsCard {g} multi={(s?.gpu.length ?? 0) > 1} />
    {/each}

    <!-- memory -->
    <Card title="Memory" icon="memory" tint="good" stale={snap.stale} onclick={() => openRes('mem')} label="Memory, {snap.mem ?? 0}% used. Open top consumers">
      {#if s}
        {@const [uv, uu] = bytesParts(s.mem.used)}
        <div class="big">
          <span class="metric bignum">{uv}</span><span class="bigunit">&#8202;{uu}</span>
          <span class="bigof t-tertiary num">of {bytes(s.mem.total, 0)}</span>
          <span class="bigpct num" style="color:{toneColor(memTone, COLOR.mem)}">{snap.mem}%</span>
        </div>
        <Meter value={(snap.mem ?? 0) / 100} color={toneColor(memTone, COLOR.mem)} height={8} label="Memory used" />
        <div class="kv">
          <div><span class="t-tertiary">Available</span><span class="num">{bytes(s.mem.available)}</span></div>
          {#if s.mem.swap_total}
            <div><span class="t-tertiary">Page file</span><span class="num">{bytes(s.mem.swap_used)} of {bytes(s.mem.swap_total, 0)}</span></div>
          {/if}
        </div>
        {#if s.mem.swap_total}
          <Meter value={s.mem.swap_used / s.mem.swap_total} color="var(--label-3)" height={4} label="Page file used" />
        {/if}
        {#if s.top.mem.length}
          <p class="caption">Most memory: {s.top.mem.slice(0, 3).map((p) => `${p.name.replace(/\.exe$/i, '')} ${bytes(p.mem, 1)}`).join(' · ')}</p>
        {/if}
      {:else}
        <Skeleton lines={3} />
      {/if}
    </Card>

    <!-- network: one row, the Network page has the detail -->
    <ListGroup>
      {#if s}
        <ListRow title="Network" icon="network" iconTint="accent" to="network">
          {#snippet accessory()}<span class="netv num">{netValue}</span>{/snippet}
        </ListRow>
      {:else}
        <ListRow title="Network" icon="network" iconTint="accent"><Skeleton w="50%" h="14px" /></ListRow>
      {/if}
    </ListGroup>

    <StorageCard />

    <SensorsList onopen={openSensor} onwhy={openThermal} />

    <!-- about -->
    <ListGroup header="About this PC" footer={info ? 'Tap a row to copy it.' : undefined}>
      {#if info}
        {#each about as r (r.title)}
          <ListRow title={r.title} value={r.value} onclick={() => copy(r.title, r.value)} chevron={false} />
        {/each}
        {#if idleText}<ListRow title="Last input" value={idleText} />{/if}
        {#if s}<ListRow title="Up since" value={info.boot_time_ms ? new Date(info.boot_time_ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : duration(s.uptime_s)} />{/if}
      {:else if infoFailed}
        <ListRow title="Couldn't load PC details" subtitle="Pull down to try again" icon="warning" iconTint="warn" />
      {:else}
        {#each [0, 1, 2, 3] as i (i)}<ListRow title=" "><Skeleton w="60%" h="14px" /></ListRow>{/each}
      {/if}
    </ListGroup>
  </div>
</Page>

<ResourceSheet bind:open={resOpen} {res} />
<CoreSheet bind:open={coreOpen} bind:core />
<SensorSheet bind:open={sensorOpen} id={sensorId} />
<ThermalSheet bind:open={thermalOpen} question={thermalQ} />

<style>
  /* App-wide metric hues the page needs beyond the shared palette (requested as shared tokens).
     AreaChart resolves colours on the root element, so they live there. */
  :global(:root) {
    --sys-gpu: oklch(0.78 0.12 190);
    --sys-npu: oklch(0.74 0.15 330);
    --sys-disk: oklch(0.72 0.13 290);
  }
  :global(:root[data-theme='light']) {
    --sys-gpu: oklch(0.6 0.11 195);
    --sys-npu: oklch(0.58 0.17 335);
    --sys-disk: oklch(0.55 0.15 290);
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
  }
  .stack > :global(.group) {
    margin-bottom: 0;
    margin-top: var(--sp-1);
  }
  .netv {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: pre;
  }
  .anchor {
    scroll-margin-top: calc(env(safe-area-inset-top) + 64px);
  }

  /* memory */
  .big {
    display: flex;
    align-items: baseline;
    gap: 4px;
    margin-bottom: var(--sp-3);
  }
  .bignum {
    font-size: var(--fs-title1);
  }
  .bigunit {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    margin-left: -4px;
  }
  .bigof {
    font-size: var(--fs-subhead);
    margin-left: 4px;
  }
  .bigpct {
    margin-left: auto;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .kv {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-3);
    margin: var(--sp-3) 0 6px;
    font-size: var(--fs-footnote);
  }
  .kv > div {
    display: flex;
    gap: 6px;
  }
  .caption {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
