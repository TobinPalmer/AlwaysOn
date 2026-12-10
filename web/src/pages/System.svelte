<!--
  System: a Zebar-level view of the PC. Live rings, a 10-minute chart you can switch between
  CPU / GPU / memory / temperature / network, per-thread load, GPU detail (VRAM, power vs limit,
  clocks), memory + page file, drives, sensors (temps, fans, power) and the machine's identity.
  Data: topic `system` (2 s), GET /system/history (10 min ring), GET /system/static.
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
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Meter from './monitor/Meter.svelte';
  import { LiveHistory } from './monitor/history.svelte';
  import { axisRate, copyText, ghz, heat, load, pref } from './monitor/util';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { bytes, bytesParts, duration, pct, rate, temp } from '$lib/core/format';
  import type { SystemSample, SystemStatic, DiskSample } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const sys = topic<SystemSample>('system');
  const hist = new LiveHistory(180);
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
    hist.load();
    loadStatic();
  });
  $effect(() => {
    const v = sys.value;
    if (v) hist.push(v);
  });

  const s = $derived(sys.value);
  const gpu = $derived(s?.gpu?.[0] ?? null);

  // ------------------------------------------------------------------ chart
  type Metric = 'cpu' | 'gpu' | 'mem' | 'temp' | 'net';
  const metricPref = pref<Metric>('system.metric', 'cpu');
  let metric = $state<Metric>(metricPref.get());
  const metricOptions = $derived(
    [
      { value: 'cpu', label: 'CPU' },
      ...(s && !s.gpu.length ? [] : [{ value: 'gpu', label: 'GPU' }]),
      { value: 'mem', label: 'Memory' },
      { value: 'temp', label: 'Temp' },
      { value: 'net', label: 'Network' },
    ] as { value: Metric; label: string }[],
  );

  const pts = $derived(hist.points);
  const nums = (a: (number | null)[]) => a.map((v) => v ?? 0);
  const chart = $derived.by((): { series: Series[]; max?: number; format: (v: number) => string } => {
    switch (metric) {
      case 'gpu':
        return { series: [{ label: 'GPU', values: nums(pts.map((p) => p.gpu)), color: 'var(--cool)' }], max: 100, format: (v) => pct(v) };
      case 'mem':
        return { series: [{ label: 'Memory', values: pts.map((p) => p.mem), color: 'var(--good)' }], max: 100, format: (v) => pct(v) };
      case 'temp':
        return {
          series: [
            { label: 'CPU', values: nums(pts.map((p) => p.cpu_temp)), color: 'var(--warn)' },
            { label: 'GPU', values: nums(pts.map((p) => p.gpu_temp)), color: 'var(--cool)', fill: false },
          ],
          max: 100,
          format: (v) => `${Math.round(v)}°`,
        };
      case 'net':
        return {
          series: [
            { label: 'Down', values: pts.map((p) => p.rx_bps / 8), color: 'var(--accent)' },
            { label: 'Up', values: pts.map((p) => p.tx_bps / 8), color: 'var(--good)', fill: false },
          ],
          format: (v) => rate(v),
        };
      default:
        return { series: [{ label: 'CPU', values: pts.map((p) => p.cpu), color: 'var(--accent)' }], max: 100, format: (v) => pct(v) };
    }
  });
  const legend = $derived(
    chart.series.map((x) => {
      const v = x.values.filter((n) => Number.isFinite(n));
      const avg = v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
      const peak = v.length ? Math.max(...v) : null;
      return { label: x.label ?? '', color: x.color, avg, peak };
    }),
  );
  const span = $derived.by(() => {
    if (pts.length < 2) return 'Last 10 minutes';
    const m = Math.round((pts.at(-1)!.ts - pts[0].ts) / 60000);
    return m < 2 ? 'Last minute' : `Last ${Math.min(m, 10)} minutes`;
  });

  // ------------------------------------------------------------------ CPU
  const cores = $derived(s?.cpu.per_core ?? []);
  const coreCols = $derived(cores.length > 16 ? Math.ceil(cores.length / 2) : Math.max(cores.length, 1));
  const busiest = $derived.by(() => {
    if (!cores.length) return null;
    let i = 0;
    cores.forEach((c, j) => {
      if (c > cores[i]) i = j;
    });
    return { i, v: cores[i] };
  });
  const cpuName = $derived((s?.cpu.name ?? info?.cpu.name ?? '').replace(/\s+/g, ' ').replace(/\(R\)|\(TM\)/g, '').trim());

  // ------------------------------------------------------------------ sensors
  /** colour only when a temperature is worth noticing */
  // a GPU pinned at 100% is normal (games, the miner); only heat makes it worth a colour change
  const gpuTint = (t: number | null | undefined) => (t != null && t >= 80 ? heat(t, 80, 88) : 'var(--cool)');
  const hot = (c: number | null | undefined, w: number, b: number) => (c != null && c >= w ? heat(c, w, b) : undefined);
  interface Sensor {
    key: string;
    title: string;
    sub?: string;
    value: string;
    color: string;
    icon: 'thermometer' | 'fan' | 'bolt' | 'battery';
    spin?: number; // seconds per turn for fans
  }
  const sensors = $derived.by((): Sensor[] => {
    if (!s) return [];
    const out: Sensor[] = [];
    if (s.cpu.temp_c != null) out.push({ key: 'cpu-t', title: 'CPU package', value: temp(s.cpu.temp_c), color: hot(s.cpu.temp_c, 85, 95) ?? 'var(--label-2)', icon: 'thermometer' });
    s.gpu.forEach((g) => {
      if (g.temp_c != null) out.push({ key: `gpu-t-${g.index}`, title: s.gpu.length > 1 ? `GPU ${g.index + 1}` : 'GPU core', value: temp(g.temp_c), color: hot(g.temp_c, 80, 88) ?? 'var(--label-2)', icon: 'thermometer' });
    });
    if (s.battery?.temp_c != null) out.push({ key: 'bat-t', title: 'Battery', value: temp(s.battery.temp_c), color: hot(s.battery.temp_c, 40, 45) ?? 'var(--label-2)', icon: 'thermometer' });
    s.fans.forEach((f) => {
      out.push({
        key: `fan-${f.name}`,
        title: `${f.name} fan`,
        value: f.rpm > 0 ? `${f.rpm.toLocaleString()} rpm` : 'Off',
        color: f.rpm > 0 ? 'var(--label-2)' : 'var(--label-3)',
        icon: 'fan',
        spin: f.rpm > 0 ? Math.max(0.25, Math.min(3, 2400 / f.rpm)) : 0,
      });
    });
    s.gpu.forEach((g) => {
      if (g.power_w != null)
        out.push({ key: `gpu-p-${g.index}`, title: 'GPU power', sub: g.power_limit_w ? `Limit ${Math.round(g.power_limit_w)} W` : undefined, value: `${g.power_w.toFixed(g.power_w < 10 ? 1 : 0)} W`, color: 'var(--label-2)', icon: 'bolt' });
    });
    if (s.battery?.power_w != null && s.battery.power_w > 0)
      out.push({ key: 'bat-p', title: s.battery.state === 'charging' ? 'Charging rate' : 'Battery drain', value: `${s.battery.power_w.toFixed(1)} W`, color: 'var(--label-2)', icon: 'battery' });
    if (s.battery?.voltage_v != null) out.push({ key: 'bat-v', title: 'Battery voltage', value: `${s.battery.voltage_v.toFixed(2)} V`, color: 'var(--label-2)', icon: 'bolt' });
    return out;
  });

  // ------------------------------------------------------------------ storage
  const disks = $derived(
    (s?.disks ?? []).slice().sort((a, b) => Number(a.removable) - Number(b.removable) || a.mount.localeCompare(b.mount)),
  );
  const diskTitle = (d: DiskSample) => {
    const m = d.mount.replace(/\\$/, '');
    if (d.name && d.name !== m) return `${d.name} (${m})`;
    return /^[A-Z]:$/i.test(m) ? `Local Disk (${m})` : m;
  };

  // ------------------------------------------------------------------ about
  const about = $derived.by(() => {
    if (!info) return [] as { title: string; value: string }[];
    const os = info.os;
    const osName = [os.name, os.version].filter(Boolean).join(' ') || os.family;
    const rows = [
      { title: 'Name', value: info.hostname },
      { title: 'Model', value: [info.machine.vendor, info.machine.model].filter(Boolean).join(' ') || '–' },
      { title: 'OS', value: osName + (os.wsl ? ' (WSL)' : '') },
      ...(os.build ? [{ title: 'Build', value: os.build }] : []),
      ...(os.kernel && os.family !== 'windows' ? [{ title: 'Kernel', value: os.kernel }] : []),
      { title: 'Architecture', value: os.arch },
      { title: 'Processor', value: cpuName || info.cpu.name },
      { title: 'Cores', value: `${info.cpu.cores ?? '–'} cores · ${info.cpu.threads} threads` },
      { title: 'Memory', value: bytes(info.memory.total, 0) },
      ...info.gpus.map((g, i) => ({ title: info!.gpus.length > 1 ? `Graphics ${i + 1}` : 'Graphics', value: g.name + (g.vram ? ` · ${bytes(g.vram, 0)}` : '') })),
      ...(info.machine.bios ? [{ title: 'BIOS', value: info.machine.bios }] : []),
    ];
    return rows;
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
          cpu: Math.round(s.cpu.usage),
          cpu_temp: s.cpu.temp_c,
          gpu: gpu ? { usage: gpu.usage, temp: gpu.temp_c, power: gpu.power_w } : null,
          mem_pct: Math.round(s.mem.percent),
          top_cpu: s.top.cpu.slice(0, 3).map((p) => `${p.name} ${p.cpu.toFixed(0)}%`),
          uptime_h: Math.round(s.uptime_s / 3600),
        }
      : null,
  );

  async function refresh() {
    await Promise.all([hist.load(), loadStatic()]);
  }
</script>

<Page title="System" subtitle={info ? info.hostname : undefined} onrefresh={refresh}>
  <div class="stack">
    <!-- hero: right now -->
    <Card title="Right now" icon="activity" stale={sys.stale} ai={{ topic: 'system', title: 'System', data: aiData }}>
      {#if s}
        <div class="rings">
          {@render ring('CPU', s.cpu.usage, load(s.cpu.usage), s.cpu.temp_c != null ? temp(s.cpu.temp_c) : ghz(s.cpu.freq_mhz))}
          {#if gpu}
            {@render ring('GPU', gpu.usage ?? 0, gpu.usage == null ? 'var(--label-3)' : gpuTint(gpu.temp_c), gpu.temp_c != null ? temp(gpu.temp_c) : '–')}
          {/if}
          {@render ring('Memory', s.mem.percent, load(s.mem.percent, 80, 92), bytes(s.mem.used, 1))}
        </div>
        <div class="strip">
          <div><span class="t-caption t-tertiary">Uptime</span><span class="num">{duration(s.uptime_s, 2)}</span></div>
          <div><span class="t-caption t-tertiary">Processes</span><span class="num">{s.process_count}</span></div>
          {#if s.load}
            <div><span class="t-caption t-tertiary">Load</span><span class="num">{s.load.one.toFixed(2)}</span></div>
          {:else}
            <div><span class="t-caption t-tertiary">Clock</span><span class="num">{ghz(s.cpu.freq_mhz)}</span></div>
          {/if}
        </div>
      {:else}
        <div class="rings">
          {#each [0, 1, 2] as i (i)}<div class="ringcol"><Skeleton w="84px" h="84px" r="50%" /><Skeleton w="48px" h="12px" /></div>{/each}
        </div>
        <div class="strip"><Skeleton h="34px" /></div>
      {/if}
    </Card>

    {#snippet ring(label: string, value: number, color: string, sub: string)}
      <div class="ringcol">
        <Ring value={value / 100} size={84} stroke={9} {color} label="{label} {Math.round(value)}%">
          <span class="ringval metric"><NumberRoll value={Math.round(value)} />%</span>
        </Ring>
        <span class="ringlbl">{label}</span>
        <span class="ringsub num">{sub}</span>
      </div>
    {/snippet}

    <!-- chart -->
    <Card title={span} icon="chart" padding="normal">
      <Segmented
        options={metricOptions}
        bind:value={metric}
        size="sm"
        label="Chart metric"
        onchange={(v) => metricPref.set(v as Metric)}
      />
      <div class="chart">
        {#if !hist.loaded && pts.length < 2}
          <Skeleton h="168px" r="12px" />
        {:else if pts.length < 2}
          <EmptyState compact icon="chart" title="Collecting samples" body="The chart fills in over the next few seconds." />
        {:else}
          <AreaChart series={chart.series} height={168} max={chart.max} format={metric === 'net' ? axisRate : chart.format} xLabel={hist.label} label="{span} – {metric}" />
        {/if}
      </div>
      {#if pts.length >= 2}
        <div class="legend">
          {#each legend as l (l.label)}
            <div class="lg">
              <span class="dot" style="background:{l.color}"></span>
              <span class="lgname">{l.label}</span>
              <span class="num t-secondary">avg {l.avg == null ? '–' : chart.format(l.avg)}</span>
              <span class="num t-tertiary">peak {l.peak == null ? '–' : chart.format(l.peak)}</span>
            </div>
          {/each}
        </div>
      {/if}
    </Card>

    <!-- processor -->
    <Card title="Processor" icon="cpu" stale={sys.stale}>
      {#if s}
        <p class="model">{cpuName || 'CPU'}</p>
        <div class="stats">
          {@render stat('Usage', pct(s.cpu.usage), load(s.cpu.usage))}
          {@render stat('Clock', ghz(s.cpu.freq_mhz))}
          {@render stat('Temp', temp(s.cpu.temp_c), hot(s.cpu.temp_c, 85, 95))}
          {@render stat('Threads', String(s.cpu.threads))}
        </div>
        {#if cores.length}
          <div class="cores" style="--cols:{coreCols}" role="img" aria-label="Per-thread load">
            {#each cores as c, i (i)}
              <div class="core" title="Thread {i + 1}: {Math.round(c)}%">
                <span class="fill" style="transform:scaleY({Math.max(0.03, c / 100)});background:{load(c)}"></span>
              </div>
            {/each}
          </div>
          {#if busiest}
            <p class="caption">
              Busiest thread <span class="num">#{busiest.i + 1}</span> at <span class="num">{Math.round(busiest.v)}%</span>
              {#if s.cpu.cores}· {s.cpu.cores} cores{/if}
            </p>
          {/if}
        {/if}
      {:else}
        <Skeleton lines={3} />
      {/if}
    </Card>

    {#snippet stat(label: string, value: string, color?: string)}
      {@const m = /^([\d.,]+)\s*(.*)$/.exec(value)}
      <div class="stat">
        <span class="statv metric" style={color ? `color:${color}` : ''}>{#if m}{m[1]}<span class="unit">{m[2]}</span>{:else}{value}{/if}</span>
        <span class="statl">{label}</span>
      </div>
    {/snippet}

    <!-- graphics -->
    {#each s?.gpu ?? [] as g (g.index)}
      <Card title={s && s.gpu.length > 1 ? `Graphics ${g.index + 1}` : 'Graphics'} icon="gpu" tint="cool" stale={sys.stale}>
        <p class="model">{g.name.replace(/^NVIDIA\s+/i, 'NVIDIA ')}</p>
        <div class="stats">
          {@render stat('Usage', pct(g.usage), g.usage == null ? undefined : gpuTint(g.temp_c))}
          {@render stat('Temp', temp(g.temp_c), hot(g.temp_c, 80, 88))}
          {@render stat('Power', g.power_w == null ? '–' : `${Math.round(g.power_w)} W`)}
          {@render stat('Fan', pct(g.fan_pct))}
        </div>
        {#if g.mem_total}
          <div class="mrow">
            <div class="mhead"><span>Video memory</span><span class="num t-secondary">{bytes(g.mem_used ?? 0)} of {bytes(g.mem_total, 0)}</span></div>
            <Meter value={(g.mem_used ?? 0) / g.mem_total} color="var(--cool)" label="Video memory" />
          </div>
        {/if}
        {#if g.power_w != null && g.power_limit_w}
          <div class="mrow">
            <div class="mhead"><span>Power draw</span><span class="num t-secondary">{Math.round(g.power_w)} of {Math.round(g.power_limit_w)} W</span></div>
            <Meter value={g.power_w / g.power_limit_w} color={g.power_w / g.power_limit_w > 0.9 ? 'var(--warn)' : 'var(--cool)'} label="Power draw" />
          </div>
        {/if}
        {#if g.clock_mhz || g.mem_clock_mhz}
          <p class="caption">Core <span class="num">{ghz(g.clock_mhz)}</span> · Memory <span class="num">{ghz(g.mem_clock_mhz)}</span> · via {g.source === 'nvml' ? 'NVML' : 'nvidia-smi'}</p>
        {/if}
      </Card>
    {/each}

    <!-- memory -->
    <Card title="Memory" icon="memory" tint="good" stale={sys.stale}>
      {#if s}
        {@const [uv, uu] = bytesParts(s.mem.used)}
        <div class="big">
          <span class="metric bignum">{uv}</span><span class="bigunit">{uu}</span>
          <span class="bigof t-tertiary num">of {bytes(s.mem.total, 0)}</span>
          <span class="bigpct num" style="color:{load(s.mem.percent, 80, 92)}">{pct(s.mem.percent)}</span>
        </div>
        <Meter value={s.mem.percent / 100} color={load(s.mem.percent, 80, 92) === 'var(--accent)' ? 'var(--good)' : load(s.mem.percent, 80, 92)} height={8} label="Memory used" />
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

    <!-- network -->
    <Card title="Network" icon="network" to="network" stale={sys.stale}>
      {#if s}
        <div class="net">
          <div class="netcol">
            <span class="netlbl"><Icon name="arrow-down" size={13} stroke={2.4} /> Down</span>
            <span class="metric netv">{rate(s.net.rx_bps / 8)}</span>
            <Sparkline data={pts.slice(-60).map((p) => p.rx_bps)} color="var(--accent)" height={28} label="Download" />
          </div>
          <div class="netcol">
            <span class="netlbl"><Icon name="arrow-up" size={13} stroke={2.4} /> Up</span>
            <span class="metric netv">{rate(s.net.tx_bps / 8)}</span>
            <Sparkline data={pts.slice(-60).map((p) => p.tx_bps)} color="var(--good)" height={28} label="Upload" />
          </div>
        </div>
      {:else}
        <Skeleton lines={2} />
      {/if}
    </Card>

    <!-- storage -->
    {#if disks.length}
      <Card title="Storage" icon="disk" tint="neutral" padding="none">
        <div class="disks">
          {#each disks as d (d.mount)}
            {@const used = d.total ? d.used / d.total : 0}
            <div class="disk">
              <span class="dchip" class:removable={d.removable}><Icon name={d.removable ? 'download' : 'disk'} size={17} stroke={2} /></span>
              <div class="dmain">
                <div class="dhead">
                  <span class="dname">{diskTitle(d)}</span>
                  <span class="dfree num">{bytes(Math.max(0, d.total - d.used))} free</span>
                </div>
                <Meter value={used} color={used > 0.9 ? 'var(--bad)' : used > 0.8 ? 'var(--warn)' : 'var(--accent)'} label="{diskTitle(d)} used" />
                <span class="dsub num">{bytes(d.used)} of {bytes(d.total, 0)} used · {d.fs}{d.removable ? ' · Removable' : ''}</span>
              </div>
            </div>
          {/each}
        </div>
      </Card>
    {/if}

    <!-- sensors -->
    {#if sensors.length}
      <ListGroup header="Sensors" footer="Readings update every 2 seconds.">
        {#each sensors as x (x.key)}
          <ListRow title={x.title} subtitle={x.sub}>
            {#snippet leading()}
              <span class="schip" class:fan={x.icon === 'fan'} class:hot={x.color === 'var(--bad)'} class:warm={x.color === 'var(--warn)'}>
                <span class="sicon" class:spin={!!x.spin} style={x.spin ? `--spin:${x.spin}s` : ''}><Icon name={x.icon} size={17} stroke={2} /></span>
              </span>
            {/snippet}
            {#snippet accessory()}
              <span class="sval num" style="color:{x.color}">{x.value}</span>
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/if}

    <!-- about -->
    <ListGroup header="About this PC" footer={info ? 'Tap a row to copy it.' : undefined}>
      {#if info}
        {#each about as r (r.title)}
          <ListRow title={r.title} value={r.value} onclick={() => copy(r.title, r.value)} chevron={false} />
        {/each}
        {#if s}<ListRow title="Up since" value={info.boot_time_ms ? new Date(info.boot_time_ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : duration(s.uptime_s)} />{/if}
      {:else if infoFailed}
        <ListRow title="Couldn't load PC details" subtitle="Pull down to try again" icon="warning" iconTint="warn" />
      {:else}
        {#each [0, 1, 2, 3] as i (i)}<ListRow title=" "><Skeleton w="60%" h="14px" /></ListRow>{/each}
      {/if}
    </ListGroup>
  </div>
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

  /* hero */
  .rings {
    display: flex;
    justify-content: space-around;
    padding: var(--sp-2) 0 var(--sp-1);
  }
  .ringcol {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    min-width: 84px;
  }
  .ringval {
    font-size: var(--fs-title3);
    display: inline-flex;
    align-items: baseline;
  }
  .ringlbl {
    margin-top: 4px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .ringsub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .strip {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .strip > div {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    font-size: var(--fs-subhead);
    font-weight: 500;
  }
  .strip > :global(:only-child) {
    grid-column: 1 / -1;
  }

  /* chart */
  .chart {
    margin-top: var(--sp-3);
    min-height: 168px;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1) var(--sp-5);
    margin-top: var(--sp-3);
    font-size: var(--fs-footnote);
  }
  .lg {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .lgname {
    font-weight: var(--w-semibold);
    margin-right: 2px;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }

  /* cards */
  .model {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: var(--sp-2);
  }
  .stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .statv {
    font-size: var(--fs-title3);
    white-space: nowrap;
  }
  .unit {
    font-size: 0.68em;
    font-weight: var(--w-semibold);
    margin-left: 2px;
    opacity: 0.75;
    letter-spacing: 0;
  }
  .statl {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .cores {
    display: grid;
    grid-template-columns: repeat(var(--cols), 1fr);
    gap: 3px;
    margin-top: var(--sp-4);
  }
  .core {
    position: relative;
    height: 34px;
    border-radius: 3px;
    background: var(--track);
    overflow: hidden;
  }
  .fill {
    position: absolute;
    inset: 0;
    transform-origin: bottom;
    border-radius: 3px;
    transition:
      transform 700ms var(--ease-out),
      background-color 400ms;
  }
  .caption {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .mrow {
    margin-top: var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .mhead {
    display: flex;
    justify-content: space-between;
    font-size: var(--fs-footnote);
    font-weight: 500;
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

  /* network */
  .net {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-4);
  }
  .netcol {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .netlbl {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }
  .netv {
    font-size: var(--fs-title3);
    margin-bottom: 4px;
    white-space: nowrap;
  }

  /* storage */
  .disks {
    padding: 0 0 var(--sp-1);
  }
  .disk {
    display: flex;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--card-pad);
  }
  .disk + .disk .dmain {
    position: relative;
  }
  .disk + .disk {
    border-top: 0.5px solid var(--separator);
    margin-left: calc(var(--card-pad) + 42px);
    padding-left: 0;
  }
  .disk + .disk .dchip {
    margin-left: calc(-42px);
  }
  .dchip {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--label-2);
    background: var(--fill);
  }
  .dchip.removable {
    color: var(--cool);
  }
  .dmain {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .dhead {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-2);
    align-items: baseline;
  }
  .dname {
    font-weight: var(--w-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dfree {
    flex-shrink: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .dsub {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }

  /* sensors */
  .schip {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--on-accent);
    background: var(--accent);
  }
  .schip.fan {
    background: var(--cool);
  }
  .schip.warm {
    background: var(--warn);
  }
  .schip.hot {
    background: var(--bad);
  }
  .sicon {
    display: grid;
    place-items: center;
  }
  .sicon.spin {
    animation: spin var(--spin, 1s) linear infinite;
  }
  .sval {
    font-size: var(--fs-body);
    font-weight: 500;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .sicon.spin {
      animation: none;
    }
    .fill {
      transition: none;
    }
  }
</style>
