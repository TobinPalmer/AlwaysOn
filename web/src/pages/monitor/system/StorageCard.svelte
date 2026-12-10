<!--
  Storage: machine-wide disk I/O (live + a chart for the chosen range), then each drive with free
  space, its own read/write throughput and SMART health. Removable drives get an external-drive glyph.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import AreaChart from '$lib/ui/AreaChart.svelte';
  import Meter from '../Meter.svelte';
  import DriveGlyph from './DriveGlyph.svelte';
  import { bytes } from '$lib/core/format';
  import { RANGES } from '../history.svelte';
  import { snap } from './snapshot.svelte';
  import { COLOR, axisBps, bps } from './metrics';
  import type { DiskX, HistP } from './types';

  const s = $derived(snap.s);
  const disks = $derived((s?.disks ?? []).slice().sort((a, b) => Number(a.removable) - Number(b.removable) || a.mount.localeCompare(b.mount)));
  const io = $derived(s?.disk_io ?? (disks.length ? { read_bytes_s: disks.reduce((a, d) => a + (d.read_bytes_s ?? 0), 0), write_bytes_s: disks.reduce((a, d) => a + (d.write_bytes_s ?? 0), 0) } : null));
  const pts = $derived((snap.hist.points as HistP[]).filter((p) => p.disk_read != null));

  const title = (d: DiskX) => {
    const m = d.mount.replace(/\\$/, '');
    if (d.name && d.name !== m) return `${d.name} (${m})`;
    return /^[A-Z]:$/i.test(m) ? `Local Disk (${m})` : m;
  };
  const SMART = {
    healthy: { label: 'Healthy', color: 'var(--good)', icon: 'check-circle' },
    warning: { label: 'Needs attention', color: 'var(--warn)', icon: 'warning' },
    failing: { label: 'Failing — back up now', color: 'var(--bad)', icon: 'error' },
  } as const;
</script>

{#if disks.length}
  <Card title="Storage" icon="disk" tint="neutral" padding="none" stale={snap.stale}>
    {#if io}
      <div class="io">
        <div class="iohead">
          <div class="iov">
            <span class="iol"><span class="dot" style="background:{COLOR.disk}"></span>Read</span>
            <span class="metric ion">{bps(io.read_bytes_s)}</span>
          </div>
          <div class="iov">
            <span class="iol"><span class="dot" style="background:{COLOR.diskw}"></span>Write</span>
            <span class="metric ion">{bps(io.write_bytes_s)}</span>
          </div>
          <span class="iorange t-tertiary">{RANGES[snap.range].label}</span>
        </div>
        {#if pts.length >= 2}
          <AreaChart
            series={[
              { label: 'Read', values: pts.map((p) => p.disk_read ?? 0), color: COLOR.disk },
              { label: 'Write', values: pts.map((p) => p.disk_write ?? 0), color: COLOR.diskw, fill: false },
            ]}
            height={72}
            grid={false}
            format={axisBps}
            xLabel={snap.hist.label}
            label="Disk throughput, {RANGES[snap.range].title}"
          />
        {/if}
      </div>
    {/if}
    <div class="disks">
      {#each disks as d (d.mount)}
        {@const used = d.total ? d.used / d.total : 0}
        {@const sm = d.smart ? SMART[d.smart.status] : null}
        <div class="disk">
          <span class="dchip" class:removable={d.removable}>
            {#if d.removable}<DriveGlyph />{:else}<Icon name="disk" size={17} stroke={2} />{/if}
          </span>
          <div class="dmain">
            <div class="dhead">
              <span class="dname">{title(d)}</span>
              <span class="dfree num">{bytes(Math.max(0, d.total - d.used))} free</span>
            </div>
            <Meter value={used} color={used > 0.9 ? 'var(--bad)' : used > 0.8 ? 'var(--warn)' : COLOR.disk} label="{title(d)} used" />
            <span class="dsub num">{bytes(d.used)} of {bytes(d.total, 0)} · {d.fs}{d.removable ? ' · USB' : ''}</span>
            {#if d.read_bytes_s != null || d.write_bytes_s != null}
              <span class="dio num" class:idle={!d.read_bytes_s && !d.write_bytes_s}>
                <Icon name="arrow-down" size={11} stroke={2.6} />{bps(d.read_bytes_s ?? 0)}
                <Icon name="arrow-up" size={11} stroke={2.6} />{bps(d.write_bytes_s ?? 0)}
              </span>
            {/if}
            {#if sm && d.smart}
              <span class="smart" style="--c:{sm.color}">
                <Icon name={sm.icon} size={12} stroke={2.4} />
                <span>{sm.label}{#if d.smart.wear_pct != null}{` · ${d.smart.wear_pct}% wear`}{/if}{#if d.smart.temp_c != null}{` · ${Math.round(d.smart.temp_c)}°`}{/if}</span>
              </span>
            {:else if d.removable}
              <span class="smart muted">Health isn't reported over USB</span>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  </Card>
{/if}

<style>
  .io {
    padding: 0 var(--card-pad) var(--sp-3);
    border-bottom: 0.5px solid var(--separator);
  }
  .iohead {
    display: flex;
    align-items: flex-end;
    gap: var(--sp-5);
    margin-bottom: var(--sp-2);
  }
  .iov {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .iol {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .ion {
    font-size: var(--fs-title3);
    white-space: nowrap;
  }
  .iorange {
    margin-left: auto;
    font-size: var(--fs-caption1);
    padding-bottom: 4px;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
  }
  .disks {
    padding: 0 0 var(--sp-1);
  }
  .disk {
    display: flex;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--card-pad);
  }
  .disk + .disk {
    border-top: 0.5px solid var(--separator);
    margin-left: calc(var(--card-pad) + 42px);
    padding-left: 0;
  }
  .disk + .disk .dchip {
    margin-left: -42px;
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
  .dmain {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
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
  .dio {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .dio :global(svg:nth-of-type(2)) {
    margin-left: var(--sp-2);
  }
  .dio.idle {
    color: var(--label-3);
  }
  .smart {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .smart :global(svg) {
    color: var(--c);
    flex-shrink: 0;
  }
  .smart.muted {
    color: var(--label-3);
  }
</style>
