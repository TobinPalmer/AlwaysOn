<!--
  Legacy import (old pearl/WSL setup): shows what was imported and previews what an import would
  add before committing. Preview uses `GET /miner/import-legacy/preview` (backend gap); on agents
  without it, falls back to the last import's numbers and says so.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { dayDate, duration, num } from '$lib/core/format';
  import type { MinerLegacyImport, MinerLegacyStatus } from '$lib/types/miner';
  import { saveLegacyResult } from '../prefs.svelte.js';
  import type { LegacyPreview } from './data';
  import { joinMeta } from '../shared';

  interface Props {
    open?: boolean;
    legacy: MinerLegacyStatus | undefined;
    ondone?: () => void;
  }
  let { open = $bindable(false), legacy, ondone }: Props = $props();

  const NAMES: Record<string, string> = { prl: 'Pearl', erg: 'Ergo', xmr: 'Monero' };
  const coinList = (ids: string[] | null | undefined) => (ids?.length ? ids.map((id) => NAMES[id] ?? id.toUpperCase()).join(', ') : '–');

  let pv = $state<LegacyPreview | null>(null);
  let pvState = $state<'loading' | 'ok' | 'unavailable' | 'error'>('loading');
  let pvErr = $state('');
  let busy = $state(false);

  async function preview() {
    pvState = 'loading';
    try {
      pv = await api.get<LegacyPreview>('/miner/import-legacy/preview', { query: { force: 1 } });
      pvState = 'ok';
    } catch (e) {
      pv = null;
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) pvState = 'unavailable';
      else {
        pvState = 'error';
        pvErr = (e as Error).message;
      }
    }
  }
  $effect(() => {
    if (open) void preview();
  });

  const again = $derived(pv ? pv.already_imported : !!legacy?.imported);
  const addSeconds = $derived(pv?.mining_seconds ?? null);

  async function commit() {
    busy = true;
    try {
      const r = await api.post<MinerLegacyImport>('/miner/import-legacy', { force: true });
      if (!r.found) {
        haptic('warning');
        toast.warning('No old pearl setup found on this PC');
        return;
      }
      saveLegacyResult(r);
      haptic('success');
      toast.success(`Imported ${r.fields} setting${r.fields === 1 ? '' : 's'}${r.history_points ? ` and ${num(r.history_points)} history points` : ''}`);
      open = false;
      ondone?.();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }
</script>

<Sheet bind:open title="Old Pearl Miner" subtitle={pv?.dir ?? 'Settings and stats from the WSL setup'} detents={['large']} closeButton>
  <div class="body">
    {#if legacy?.imported}
      <ListGroup header="Already Imported" footer={legacy.imported_ms ? `Imported ${dayDate(legacy.imported_ms)}. These are part of your All Time totals.` : undefined}>
        <ListRow title="Mining Time" value={legacy.mining_seconds ? duration(legacy.mining_seconds) : '–'} icon="clock" iconTint="good" chevron={false} />
        <ListRow title="History Points" value={legacy.history_points != null ? num(legacy.history_points) : '–'} icon="history" iconTint="cool" chevron={false} />
        <ListRow title="Settings" value={legacy.fields != null ? joinMeta(legacy.fields, coinList(legacy.coins)) : '–'} icon="settings" iconTint="neutral" chevron={false} />
      </ListGroup>
    {/if}

    {#if pvState === 'loading'}
      <ListGroup header="Import Would Add">
        <div class="sk"><Skeleton lines={3} h={18} delay={0} /></div>
      </ListGroup>
    {:else if pvState === 'ok' && pv && !pv.found}
      <div class="note surface">
        <Icon name="info" size={20} />
        <p>No old pearl setup found{pv.dir ? ` at ${pv.dir}` : ''}. Nothing to import.</p>
      </div>
    {:else if pvState === 'ok' && pv}
      <ListGroup
        header="Import Would Add"
        footer={pv.first_ms && pv.last_ms ? `History from ${dayDate(pv.first_ms)} to ${dayDate(pv.last_ms)}. Nothing changes until you tap Import.` : 'Nothing changes until you tap Import.'}
      >
        <ListRow title="Settings" subtitle={coinList(pv.coins)} value={`${pv.fields}`} icon="settings" iconTint="neutral" chevron={false} />
        <ListRow title="Mining Time" value={addSeconds ? `+${duration(addSeconds)}` : 'None'} icon="clock" iconTint={again && addSeconds ? 'warn' : 'good'} chevron={false} />
        <ListRow
          title="History Points"
          subtitle={pv.new_history_points != null && pv.new_history_points < pv.history_points ? `${num(pv.history_points - pv.new_history_points)} already here are skipped` : undefined}
          value={`+${num(pv.new_history_points ?? pv.history_points)}`}
          icon="history"
          iconTint="cool"
          chevron={false}
        />
      </ListGroup>
      {#if again && addSeconds}
        <div class="note warn surface" role="note">
          <Icon name="warning" size={20} />
          <p>Already imported. Importing again adds {duration(addSeconds)} of mining time a second time and overwrites settings you've changed since.</p>
        </div>
      {/if}
    {:else}
      <div class="note surface">
        <Icon name="info" size={20} />
        <p>
          {pvState === 'unavailable'
            ? "This PC's agent can't preview an import yet."
            : `Couldn't preview the import: ${pvErr}.`}
          {legacy?.imported && legacy.mining_seconds
            ? ` Last time it added ${duration(legacy.mining_seconds)} of mining time and ${num(legacy.history_points ?? 0)} history points; importing again adds them again.`
            : ' Importing reads the old setup and copies its settings, mining time and history.'}
        </p>
      </div>
    {/if}

    {#if !(pvState === 'ok' && pv && !pv.found)}
      <Button full variant={again ? 'gray' : 'filled'} icon="download" loading={busy} disabled={pvState === 'loading'} onclick={commit}>
        {again ? 'Import Again' : 'Import'}
      </Button>
    {/if}
  </div>
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    padding: var(--sp-2) var(--sp-4) var(--sp-6);
  }
  .sk {
    padding: var(--sp-3) var(--sp-4);
  }
  .note {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
    color: var(--label-3);
    margin: 0 0 var(--sp-5);
  }
  .note.warn {
    color: var(--warn);
  }
  .note p {
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
  }
</style>
