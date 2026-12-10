<!--
  Storage: machine-wide disk I/O (live value + a sparkline per direction for the chosen range, each
  scaled to its own peak), then each drive with free space, its own read/write throughput and SMART
  health. Removable drives get an external-drive glyph. The header total is never less than the sum
  of the drives; when the agent's `disk_io` is higher (volumes we don't list), the gap is labelled.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Meter from '../Meter.svelte';
  import DriveGlyph from './DriveGlyph.svelte';
  import IoSpark from './IoSpark.svelte';
  import { bytes } from '$lib/core/format';
  import { RANGES } from '../history.svelte.js';
  import { snap } from './snapshot.svelte.js';
  import { COLOR, bps } from './metrics';
  import type { DiskX, HistP } from './types';

  const s = $derived(snap.s);
  const disks = $derived((s?.disks ?? []).slice().sort((a, b) => Number(a.removable) - Number(b.removable) || a.mount.localeCompare(b.mount)));
  const perDrive = $derived(disks.some((d) => d.read_bytes_s != null || d.write_bytes_s != null));
  const sum = $derived({
    r: disks.reduce((a, d) => a + (d.read_bytes_s ?? 0), 0),
    w: disks.reduce((a, d) => a + (d.write_bytes_s ?? 0), 0),
  });
  /** Machine total: the agent's figure, but never below what the listed drives add up to. */
  const io = $derived.by(() => {
    const t = s?.disk_io;
    if (!t && !perDrive) return null;
    return { r: Math.max(t?.read_bytes_s ?? 0, sum.r), w: Math.max(t?.write_bytes_s ?? 0, sum.w) };
  });
  /** Traffic the drive list doesn't account for (other volumes, network shares); hidden when it's noise. */
  const other = $derived.by(() => {
    if (!io || !perDrive) return null;
    const gap = (tot: number, part: number) => (tot - part > Math.max(tot * 0.05, 100e3) ? tot - part : 0);
    const r = gap(io.r, sum.r);
    const w = gap(io.w, sum.w);
    return r || w ? { r, w } : null;
  });
  const pts = $derived((snap.hist.points as HistP[]).filter((p) => p.disk_read != null));
  const lanes = $derived(
    io
      ? [
          { key: 'r', label: 'Read', now: io.r, color: COLOR.disk, values: pts.map((p) => p.disk_read ?? 0) },
          { key: 'w', label: 'Write', now: io.w, color: COLOR.diskw, values: pts.map((p) => p.disk_write ?? 0) },
        ].map((l) => ({ ...l, peak: Math.max(l.now, ...l.values) }))
      : [],
  );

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
  /** Health shown on the drive row. The drive's own SMART verdict often still says "OK" while
   *  reallocated sectors or a worn-out NAND already deserve a look, so those raise it too. */
  function health(d: DiskX) {
    const m = d.smart;
    if (!m) return null;
    const why: string[] = [];
    if (m.reallocated != null && m.reallocated > 0) why.push(`${m.reallocated.toLocaleString()} reallocated sector${m.reallocated === 1 ? '' : 's'}`);
    if (m.wear_pct != null && m.wear_pct > 80) why.push(`${m.wear_pct}% of rated life used`);
    const level = m.status === 'failing' ? 'failing' : m.status === 'warning' || why.length ? 'warning' : 'healthy';
    const detail = level === 'healthy' ? [...(m.wear_pct != null ? [`${m.wear_pct}% wear`] : []), ...(m.temp_c != null ? [`${Math.round(m.temp_c)}°`] : [])] : why.length ? why : m.status === 'warning' ? ['SMART reports a problem'] : [];
    return { ...SMART[level], level, detail: detail.join(' · ') };
  }
</script>

{#if disks.length}
  <Card title="Storage" icon="disk" tint="neutral" padding="none" stale={snap.stale}>
    {#if io}
      {@const chart = pts.length >= 2}
      <div class="io">
        {#each lanes as l (l.key)}
          <div class="lane">
            <div class="iov">
              <span class="iol"><span class="dot" style="background:{l.color}"></span>{l.label}</span>
              <span class="metric ion">{bps(l.now)}</span>
              {#if chart}<span class="peak num">peak {bps(l.peak)}</span>{/if}
            </div>
            {#if chart}
              <IoSpark values={l.values} color={l.color} height={44} label="{l.label} throughput, {RANGES[snap.range].title}, peak {bps(l.peak)}" />
            {/if}
          </div>
        {/each}
        {#if chart}
          <div class="xax num" aria-hidden="true">
            <span>{snap.hist.label(0, pts.length)}</span>
            <span>{snap.hist.label(pts.length - 1, pts.length)}</span>
          </div>
        {/if}
        {#if other}
          <p class="other num">
            Includes other volumes:
            {#if other.r}<Icon name="arrow-down" size={10} stroke={2.6} />{bps(other.r)}{/if}
            {#if other.w}<Icon name="arrow-up" size={10} stroke={2.6} />{bps(other.w)}{/if}
          </p>
        {/if}
      </div>
    {/if}
    <div class="disks">
      {#each disks as d (d.mount)}
        {@const used = d.total ? d.used / d.total : 0}
        {@const sm = health(d)}
        {@const alert = sm != null && sm.level !== 'healthy'}
        <div class="disk" class:alert style={alert ? `--c:${sm.color}` : undefined}>
          <span class="dchip" class:removable={d.removable}>
            {#if alert}<Icon name={sm.icon} size={17} stroke={2.2} />{:else if d.removable}<DriveGlyph />{:else}<Icon name="disk" size={17} stroke={2} />{/if}
          </span>
          <div class="dmain">
            <div class="dhead">
              <span class="dname">{title(d)}</span>
              {#if alert}
                <span class="dflag">{sm.level === 'failing' ? 'Back up now' : 'Needs attention'}</span>
              {:else}
                <span class="dfree num">{bytes(Math.max(0, d.total - d.used))} free</span>
              {/if}
            </div>
            <Meter value={used} color={used > 0.9 ? 'var(--bad)' : used > 0.8 ? 'var(--warn)' : COLOR.disk} label="{title(d)} used" />
            <span class="dsub num">{#if alert}{bytes(Math.max(0, d.total - d.used))} free · {/if}{bytes(d.used)} of {bytes(d.total, 0)} · {d.fs}{d.removable ? ' · USB' : ''}</span>
            {#if d.read_bytes_s != null || d.write_bytes_s != null}
              <span class="dio num" class:idle={!d.read_bytes_s && !d.write_bytes_s}>
                <Icon name="arrow-down" size={11} stroke={2.6} />{bps(d.read_bytes_s ?? 0)}
                <Icon name="arrow-up" size={11} stroke={2.6} />{bps(d.write_bytes_s ?? 0)}
              </span>
            {/if}
            {#if sm}
              <span class="smart" class:warnline={alert} style="--c:{sm.color}">
                <Icon name={sm.icon} size={12} stroke={2.4} />
                <span>{alert ? (sm.detail || sm.label) : sm.label}{#if !alert && sm.detail}{` · ${sm.detail}`}{/if}{#if alert && d.smart?.model}<span class="t-tertiary">{` · ${d.smart.model}`}</span>{/if}</span>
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
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .lane {
    display: grid;
    grid-template-columns: 7.25rem minmax(0, 1fr);
    align-items: center;
    gap: var(--sp-3);
  }
  .iov {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .peak {
    font-size: var(--fs-caption2);
    color: var(--label-3);
    white-space: nowrap;
  }
  .xax {
    display: flex;
    justify-content: space-between;
    margin-left: calc(7.25rem + var(--sp-3));
    margin-top: calc(-1 * var(--sp-1));
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
  .other {
    margin: 0;
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 3px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .other :global(svg) {
    margin-left: var(--sp-1);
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
  /* a drive that needs attention says so on its own row: tinted chip, flag in place of free space */
  .disk.alert .dchip {
    color: var(--c);
    background: color-mix(in oklch, var(--c) 18%, transparent);
  }
  .dflag {
    flex-shrink: 0;
    padding: 1px 8px;
    border-radius: 999px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--c);
    background: color-mix(in oklch, var(--c) 16%, transparent);
  }
  .smart.warnline {
    color: var(--label);
  }
</style>
