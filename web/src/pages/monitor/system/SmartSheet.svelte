<!--
  Drive health (Storage → a drive that reports SMART). A plain-language verdict first
  ("Healthy · 3% of rated writes used", or what's wrong and what to do), then the raw attributes.
  Deep link: ?sheet=smart&drive=C
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { bytes } from '$lib/core/format';
  import { snap } from './snapshot.svelte.js';
  import { healthOf, WEAR_WARN } from './smart';
  import { LIMITS } from './metrics';
  import type { DiskX } from './types';

  interface Props {
    open?: boolean;
    /** mount, e.g. "C:\" (a bare "C" also matches) */
    mount: string;
  }
  let { open = $bindable(false), mount }: Props = $props();

  const norm = (m: string) => m.replace(/[:\\/]+$/, '').toUpperCase();
  let last = $state.raw<DiskX | null>(null);
  const live = $derived((snap.s?.disks ?? []).find((d) => norm(d.mount) === norm(mount)) ?? null);
  $effect(() => {
    if (live) last = live;
  });
  const d = $derived(live ?? (last && norm(last.mount) === norm(mount) ? last : null));
  const m = $derived(d?.smart ?? null);
  const h = $derived(d ? healthOf(d) : null);
  const letter = $derived(d ? d.mount.replace(/\\$/, '') : '');
  const title = $derived(d ? (d.name && d.name !== letter ? `${d.name} (${letter})` : `Local Disk (${letter})`) : 'Drive health');

  function hours(n: number) {
    const days = n / 24;
    const span = days >= 365 ? `${(days / 365).toFixed(1)} years` : `${Math.round(days)} days`;
    return `${n.toLocaleString()} h · ${span}`;
  }
  const STATUS = { healthy: 'Passed', warning: 'Warning', failing: 'Failed' } as const;
</script>

<Sheet bind:open {title} subtitle={m?.model ?? undefined} detents={['medium', 'large']} closeButton>
  <div class="sheet">
    {#if d && m && h}
      <div class="surface verdict" style="--c:{h.color}">
        <span class="vchip"><Icon name={h.icon} size={22} stroke={2.2} /></span>
        <div class="vtext">
          <p class="vline">{h.verdict}</p>
          {#if h.advice}<p class="vsub">{h.advice}</p>{/if}
        </div>
      </div>

      <ListGroup header="SMART attributes" footer={m.interface === 'NVMe' || m.spare_pct != null ? 'Read from the drive’s NVMe health log.' : undefined}>
        <ListRow title="Drive’s own verdict" value={STATUS[m.status]} />
        {#if m.wear_pct != null}
          <ListRow title="Percentage used">
            {#snippet accessory()}<span class="num" class:warnv={m.wear_pct! > WEAR_WARN}>{m.wear_pct}%</span>{/snippet}
          </ListRow>
        {/if}
        {#if m.written_bytes != null}<ListRow title="Data written" value={bytes(m.written_bytes, 1)} />{/if}
        {#if m.spare_pct != null}<ListRow title="Available spare" value="{m.spare_pct}%" />{/if}
        {#if m.reallocated != null}
          <ListRow title={m.interface === 'NVMe' ? 'Media errors' : 'Reallocated sectors'}>
            {#snippet accessory()}<span class="num" class:warnv={m.reallocated! > 0}>{m.reallocated!.toLocaleString()}</span>{/snippet}
          </ListRow>
        {/if}
        {#if m.temp_c != null}
          <ListRow title="Temperature">
            {#snippet accessory()}<span class="num" class:warnv={m.temp_c! >= LIMITS.ssd[0]}>{Math.round(m.temp_c!)}°</span>{/snippet}
          </ListRow>
        {/if}
        {#if m.power_on_hours != null}<ListRow title="Powered on" value={hours(m.power_on_hours)} />{/if}
        {#if m.unsafe_shutdowns != null}<ListRow title="Unsafe shutdowns" value={m.unsafe_shutdowns.toLocaleString()} />{/if}
      </ListGroup>

      <ListGroup header="Drive">
        {#if m.model}<ListRow title="Model" value={m.model} />{/if}
        {#if m.interface}<ListRow title="Interface" value={m.interface} />{/if}
        <ListRow title="Capacity" value={bytes(d.total, 0)} />
        <ListRow title="File system" value={d.fs} />
      </ListGroup>
    {:else}
      <ListGroup><ListRow title="This drive doesn’t report its health" icon="warning" iconTint="warn" chevron={false} /></ListGroup>
    {/if}
  </div>
</Sheet>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
  }
  .sheet :global(.group) {
    margin: 0;
  }
  .verdict {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: var(--card-pad);
  }
  .vchip {
    width: 40px;
    height: 40px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 11px;
    color: var(--c);
    background: color-mix(in oklch, var(--c) 18%, transparent);
  }
  .vtext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    align-self: center;
  }
  .vline {
    margin: 0;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    text-wrap: pretty;
  }
  .vsub {
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .num {
    color: var(--label-3);
  }
  .num.warnv {
    color: var(--warn);
    font-weight: var(--w-semibold);
  }
</style>
