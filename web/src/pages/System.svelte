<!--
  System: a Zebar-level view of the PC, every number driven by one snapshot store
  (monitor/system/snapshot.svelte.ts) so the hero, cards and sheets tick together.
    Hero rings (CPU · GPU · Memory · NPU; tap → that metric's history chart, hold → top consumers) ·
    history chart (5 min / 1 h / 24 h × CPU / GPU / Memory / NPU / Temp / Disk) · Processor (clusters, per-thread sheets,
    NPU) · Graphics (NVENC/NVDEC, GPU mode, displays) · Memory · Network row · Storage (disk I/O,
    SMART sheet) · Sensors (fans, folded "All sensors", history sheets, "Why is it loud/hot?") · About.
  Data: topic `system` (2 s), GET /system/history?window_ms= (downsampled), GET /system/static,
  topics perf / network / miner for context.
  Deep links: ?sheet=cpu|gpu|mem|npu · ?sheet=core&core=3 · ?sheet=sensor&id=cpu-t · ?sheet=thermal[&q=loud|hot]
              ?sheet=smart&drive=C · ?metric=cpu|gpu|mem|npu|temp|disk · ?range=5m|1h|24h
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import Meter from './monitor/Meter.svelte';
  import { copyText, pref } from './monitor/util';
  import { RANGES, type RangeKey } from './monitor/history.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import { ago, bytes, bytesParts, duration, rate } from '$lib/core/format';
  import type { PageProps } from '$lib/router/routes';
  import type { StaticX } from './monitor/system/types';
  import { snap } from './monitor/system/snapshot.svelte.js';
  import { friendlyName } from './monitor/processes/signatures';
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
  import SmartSheet from './monitor/system/SmartSheet.svelte';

  let { params }: PageProps = $props();

  $effect(() => snap.attach());

  let info = $state<StaticX | null>(null);
  let infoFailed = $state(false);
  async function loadStatic() {
    try {
      info = await api.get<StaticX>('/system/static');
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
  const METRICS: ChartMetric[] = ['cpu', 'gpu', 'mem', 'npu', 'temp', 'disk'];
  const metricPref = pref<ChartMetric>('system.metric', 'cpu');
  const initial = untrack(() => (METRICS.includes(params?.metric as ChartMetric) ? (params.metric as ChartMetric) : metricPref.get()));
  let metric = $state<ChartMetric>(METRICS.includes(initial) ? initial : 'cpu');
  let chartEl = $state<HTMLDivElement>();

  function setMetric(m: ChartMetric) {
    metric = m;
    metricPref.set(m);
  }
  /** ring tap: select that metric in the history card and bring it into view */
  function pickRing(r: Res) {
    setMetric(r);
    scrollToChart();
  }
  function scrollToChart() {
    chartEl?.scrollIntoView({ behavior: settings.reducedMotion ? 'auto' : 'smooth', block: 'start' });
  }
  /** hold menu / sheet → "Last hour": chart that resource over the range and bring the chart into view */
  function showRange(r: Res, range: RangeKey) {
    const fromSheet = resOpen;
    resOpen = false;
    setMetric(r);
    if (range !== snap.range) snap.setRange(range);
    // let a closing sheet hand the scroll back before moving the page
    setTimeout(scrollToChart, fromSheet ? 320 : 0);
  }

  // ------------------------------------------------------------------ sheets
  let resOpen = $state(false);
  let res = $state<Res>('cpu');
  let coreOpen = $state(false);
  let core = $state(0);
  let sensorOpen = $state(false);
  let sensorId = $state('');
  let thermalOpen = $state(false);
  /** only set by a ?q= deep link; otherwise the sheet names the symptom from the readings */
  let thermalQ = $state<string | undefined>(undefined);
  let smartOpen = $state(false);
  let smartDrive = $state('');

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
  function openThermal(q?: string) {
    thermalQ = q;
    thermalOpen = true;
  }
  function openSmart(mount: string) {
    smartDrive = mount;
    smartOpen = true;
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
    else if (sh === 'thermal') openThermal(params.q || undefined);
    else if (sh === 'smart' && params.drive) openSmart(params.drive);
  }

  // ------------------------------------------------------------------ memory
  const memTone = $derived(tone(snap.mem, 85, 95));

  // ------------------------------------------------------------------ network row
  // rates live in the subtitle so the title never truncates; latency is the short right-hand value
  const netSub = $derived(s ? `↓ ${rate(s.net.rx_bps / 8)}\u2003↑ ${rate(s.net.tx_bps / 8)}` : '');
  const netLat = $derived(snap.net?.latency_ms != null ? `${Math.round(snap.net.latency_ms)} ms` : undefined);

  // ------------------------------------------------------------------ about
  const cpuName = $derived((s?.cpu.name ?? info?.cpu.name ?? '').replace(/\s+/g, ' ').replace(/\(R\)|\(TM\)/g, '').trim());
  const join = (...p: (string | null | undefined)[]) => p.filter(Boolean).join(' ');
  /** The PC's OS and, separately, where the agent runs. "Windows 11 Pro 24H2 (WSL)" read as if the
   *  PC ran Linux; the agent's environment is its own row. */
  const osRows = $derived.by(() => {
    if (!info) return { os: '', runsIn: '' };
    const os = info.os;
    const rt = os.runtime ?? (os.wsl ? { kind: 'wsl' as const } : null);
    // agent inside WSL reports the Linux guest as `os`; the PC itself is the Windows host
    const guest = os.family === 'linux' && rt?.kind === 'wsl';
    const pcOs = guest ? (os.host_os ? join(os.host_os.name, os.host_os.version) : 'Windows') : join(os.name, os.version) || os.family;
    let runsIn = '';
    if (rt?.kind === 'wsl') {
      const distro = rt.distro ?? (guest ? join(os.name, os.version).replace(/\s+LTS$/, '') : null);
      runsIn = join('WSL', rt.wsl_version ? String(rt.wsl_version) : null) + (distro ? ` (${distro})` : '');
    } else if (rt?.kind === 'container') runsIn = 'Container' + (rt.distro ? ` (${rt.distro})` : '');
    return { os: pcOs, runsIn };
  });
  const about = $derived.by(() => {
    if (!info) return [] as { title: string; value: string; copy?: boolean }[];
    const os = info.os;
    return [
      { title: 'Name', value: info.hostname },
      { title: 'Model', value: [info.machine.vendor, info.machine.model].filter(Boolean).join(' ') || '–' },
      { title: 'OS', value: osRows.os },
      ...(os.build && os.family === 'windows' ? [{ title: 'Build', value: os.build }] : []),
      ...(osRows.runsIn ? [{ title: 'Agent runs in', value: osRows.runsIn }] : []),
      ...(os.kernel && os.family !== 'windows' ? [{ title: 'Kernel', value: os.kernel }] : []),
      { title: 'Architecture', value: os.arch },
      { title: 'Processor', value: cpuName || info.cpu.name },
      { title: 'Cores', value: `${info.cpu.cores ?? '–'} cores · ${info.cpu.threads} threads` },
      ...(s?.npu ? [{ title: 'NPU', value: `${s.npu.name}${s.npu.tops ? ` · ${s.npu.tops} TOPS` : ''}` }] : []),
      { title: 'Memory', value: bytes(info.memory.total, 0) },
      // video memory from the live sample (the Graphics card's figure), the static one only as a fallback
      ...info.gpus.map((g, i) => {
        const vram = s?.gpu[i]?.mem_total ?? g.vram;
        return { title: info!.gpus.length > 1 ? `Graphics ${i + 1}` : 'Graphics', value: g.name + (vram ? ` · ${bytes(vram, 0)}` : '') };
      }),
      ...(info.machine.bios ? [{ title: 'BIOS', value: info.machine.bios }] : []),
      ...(idleText ? [{ title: 'Last input', value: idleText, copy: false }] : []),
      ...(s ? [{ title: 'Up since', value: info.boot_time_ms ? new Date(info.boot_time_ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : duration(s.uptime_s), copy: false }] : []),
    ];
  });
  const aboutText = $derived(about.filter((r) => r.copy !== false).map((r) => `${r.title}: ${r.value}`).join('\n'));

  /** seconds since the last keyboard/mouse input (null on Linux → row hidden), in the app's shared
   *  relative-time wording ("22 min. ago"); anchored to the sample's time, minute granularity */
  const idleText = $derived.by(() => {
    const i = s?.idle_s;
    if (i == null || !s) return '';
    if (i < 60) return 'In use now';
    return ago(s.ts - Math.floor(i / 60) * 60e3, s.ts);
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
          top_cpu: s.top.cpu.slice(0, 3).map((p) => `${friendlyName(p.name, { short: true })} ${p.cpu.toFixed(0)}%`),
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
    <Hero selected={metric} onpick={pickRing} onopen={openRes} onrange={showRange} ai={{ topic: 'system', title: 'System', data: aiData }} />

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
          <!-- each app + size pair stays together; a pair that doesn't fit moves down whole -->
          <p class="caption">
            Most memory:
            {#each s.top.mem.slice(0, 3) as p, i (p.pid)}<span class="pair">{friendlyName(p.name, { short: true })}&nbsp;<span class="num">{bytes(p.mem, 1)}</span>{#if i < Math.min(3, s.top.mem.length) - 1}&nbsp;·{/if}</span>{' '}{/each}
          </p>
        {/if}
      {:else}
        <Skeleton lines={3} />
      {/if}
    </Card>

    <!-- network: one row, the Network page has the detail -->
    <ListGroup>
      {#if s}
        <ListRow title="Network" subtitle={netSub} value={netLat} icon="network" iconTint="accent" to="network" />
      {:else}
        <ListRow title="Network" icon="network" iconTint="accent"><Skeleton w="50%" h="14px" /></ListRow>
      {/if}
    </ListGroup>

    <StorageCard onsmart={openSmart} />

    <SensorsList onopen={openSensor} onwhy={() => openThermal()} />

    <!-- about: every row is label / value inline (long values wrap, never ellipsize); copy is in the
         long-press (right-click) menu, like Settings › General › About -->
    <ListGroup header="About this PC" class="about">
      {#if info}
        {#each about as r (r.title)}
          {#if r.copy === false}
            <div class="cm-row"><div class="ar"><span class="ak">{r.title}</span><span class="av num">{r.value}</span></div></div>
          {:else}
            <ContextMenu
              title="{r.title}: {r.value}"
              items={[
                { label: `Copy ${r.title}`, icon: 'copy', run: () => copy(r.title, r.value) },
                { label: 'Copy All Details', icon: 'clipboard', run: () => copy('PC details', aboutText) },
              ]}
            >
              <div class="ar" role="group" aria-label="{r.title}: {r.value}"><span class="ak">{r.title}</span><span class="av num">{r.value}</span></div>
            </ContextMenu>
          {/if}
        {/each}
      {:else if infoFailed}
        <ListRow title="Couldn't load PC details" subtitle="Pull down to try again" icon="warning" iconTint="warn" />
      {:else}
        {#each [0, 1, 2, 3] as i (i)}<ListRow title=" "><Skeleton w="60%" h="14px" /></ListRow>{/each}
      {/if}
    </ListGroup>
  </div>
</Page>

<ResourceSheet bind:open={resOpen} {res} onhour={(r) => showRange(r, '1h')} />
<CoreSheet bind:open={coreOpen} bind:core />
<SensorSheet bind:open={sensorOpen} id={sensorId} />
<ThermalSheet bind:open={thermalOpen} question={thermalQ} />
<SmartSheet bind:open={smartOpen} mount={smartDrive} />

<style>
  /* App-wide metric hues the page needs beyond the shared palette (requested as shared tokens).
     AreaChart resolves colours on the root element, so they live there. */
  :global(:root) {
    --sys-gpu: oklch(0.78 0.12 190);
    --sys-npu: oklch(0.74 0.15 330);
    --sys-disk: oklch(0.72 0.13 290);
    /* disk write: orange, its own hue next to violet Read (grey read as "disabled") */
    --sys-diskw: oklch(0.76 0.15 52);
  }
  :global(:root[data-theme='light']) {
    --sys-gpu: oklch(0.6 0.11 195);
    --sys-npu: oklch(0.58 0.17 335);
    --sys-disk: oklch(0.55 0.15 290);
    --sys-diskw: oklch(0.64 0.17 48);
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
  /* About rows: one style for all, label left / value right like Settings › About. Long hardware
     names wrap onto a second line instead of being ellipsized. */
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
  :global(.about) :global(:is(.cm-host, .cm-row) + :is(.cm-host, .cm-row)) .ar::before {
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
  .pair {
    white-space: nowrap;
  }
</style>
