<!--
  Storage: free space on every fixed drive (topic `system` → disks).
  small  — up to three drives as label + free space + a fill bar (fullest first when they don't fit).
  medium — every drive with name, used of total, free, plus live disk read/write in the footer.
  Bars turn amber ≥ 85 % and red ≥ 95 % used (always paired with the number).
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { bytes } from '$lib/core/format';
  import type { DiskSample, SystemSample } from '$lib/types/system';
  import type { WidgetProps } from './index';

  let { size = 'small' }: WidgetProps = $props();
  const small = $derived(size === 'small');

  const t = topic<SystemSample>('system');
  const s = $derived(t.value);

  const frac = (d: DiskSample) => (d.total ? d.used / d.total : 0);
  const tone = (f: number) => (f >= 0.95 ? 'bad' : f >= 0.85 ? 'warn' : 'ok');
  /** "C:\" → "C:", "/" → "/", "/mnt/data" → "data" */
  const short = (d: DiskSample) => {
    const m = d.mount.replace(/[\\/]+$/, '');
    if (/^[A-Za-z]:$/.test(m)) return m.toUpperCase();
    return m ? (m.split(/[\\/]/).pop() ?? m) : '/';
  };

  const disks = $derived((s?.disks ?? []).filter((d) => d.total > 0));
  // small fits three; show the fullest ones (the ones you care about) when there are more
  const shown = $derived(small && disks.length > 3 ? [...disks].sort((a, b) => frac(b) - frac(a)).slice(0, 3) : disks);
  const free = $derived(disks.reduce((a, d) => a + Math.max(0, d.total - d.used), 0));
  const worst = $derived(disks.reduce((m, d) => Math.max(m, frac(d)), 0));
  const io = $derived(s?.disk_io);
</script>

<Card
  title="Storage"
  icon="disk"
  tint={worst >= 0.95 ? 'bad' : worst >= 0.85 ? 'warn' : 'accent'}
  to="system"
  stale={t.stale}
  meta={!small && disks.length > 1 ? `${bytes(free)} free` : undefined}
  class={small ? 'half' : ''}
>
  {#if s}
    {#if !disks.length}
      <span class="empty"><Icon name="disk" size={18} />No drives reported</span>
    {:else if small}
      <div class="list" class:few={shown.length < 3}>
        {#each shown as d (d.mount)}
          {@const f = frac(d)}
          <div class="drv">
            <div class="line">
              <span class="nm">{short(d)}</span>
              <span class="fr num" class:warn={tone(f) === 'warn'} class:bad={tone(f) === 'bad'}>{bytes(d.total - d.used, 0)} free</span>
            </div>
            <div class="bar tone-{tone(f)}" role="meter" aria-label="{short(d)} {Math.round(f * 100)}% used" aria-valuenow={Math.round(f * 100)} aria-valuemin={0} aria-valuemax={100}>
              <span style="transform: scaleX({f})"></span>
            </div>
          </div>
        {/each}
      </div>
    {:else}
      <div class="rows">
        {#each disks as d (d.mount)}
          {@const f = frac(d)}
          <div class="row">
            <div class="line">
              <span class="nm">{d.name && d.name !== short(d) ? `${d.name} (${short(d)})` : short(d)}{#if d.removable}<span class="tag">USB</span>{/if}</span>
              <span class="pc num" class:warn={tone(f) === 'warn'} class:bad={tone(f) === 'bad'}>{Math.round(f * 100)}%</span>
            </div>
            <div class="bar wide tone-{tone(f)}" role="meter" aria-label="{short(d)} {Math.round(f * 100)}% used" aria-valuenow={Math.round(f * 100)} aria-valuemin={0} aria-valuemax={100}>
              <span style="transform: scaleX({f})"></span>
            </div>
            <div class="line cap num">
              <span>{bytes(d.used)} of {bytes(d.total)} used</span>
              <span>{bytes(d.total - d.used)} free</span>
            </div>
          </div>
        {/each}
      </div>
      {#if io}
        <div class="foot num">
          <span><Icon name="arrow-down" size={13} stroke={2.25} />Read {bytes(io.read_bytes_s)}/s</span>
          <span><Icon name="arrow-up" size={13} stroke={2.25} />Write {bytes(io.write_bytes_s)}/s</span>
        </div>
      {/if}
    {/if}
  {:else if small}
    <div class="list">
      {#each [0, 1] as i (i)}<div class="drv"><Skeleton w="80%" h={12} /><Skeleton h={6} r="3px" /></div>{/each}
    </div>
  {:else}
    <div class="rows">
      {#each [0, 1] as i (i)}<div class="row"><Skeleton w="50%" h={14} /><Skeleton h={8} r="4px" /><Skeleton w="70%" h={11} /></div>{/each}
    </div>
  {/if}
</Card>

<style>
  .list {
    margin-top: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .list.few {
    gap: 14px;
  }
  .drv {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .line {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-2);
    min-width: 0;
  }
  .nm {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .fr {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
  }
  .warn {
    color: var(--warn) !important;
  }
  .bad {
    color: var(--bad) !important;
  }
  .bar {
    position: relative;
    height: 6px;
    border-radius: 3px;
    background: var(--track);
    overflow: hidden;
  }
  .bar.wide {
    height: 8px;
    border-radius: 4px;
  }
  .bar span {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--accent);
    transform-origin: left;
    transition: transform 700ms var(--ease-out);
  }
  .bar.tone-warn span {
    background: var(--warn);
  }
  .bar.tone-bad span {
    background: var(--bad);
  }
  .rows {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .row {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .pc {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .cap {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .tag {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    background: var(--fill-2);
    padding: 1px 5px;
    border-radius: 4px;
  }
  .foot {
    display: flex;
    gap: var(--sp-4);
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .foot span {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .empty {
    margin-top: auto;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
</style>
