<!--
  Compact battery block for Performance / Power: the ASUS charge limit (60 / 80 / 100,
  optimistic), "Full Charge Once" for a trip, and health + cycles linking to the Battery page.
  Same API as the Battery page (read-only reuse): topics `system` (battery), `perf` (charge_limit),
  `perf.charge_once`*; POST /perf/charge-limit, GET/POST/DELETE /perf/charge-limit/once*.
  Renders nothing on desktops (no battery).
    <BatteryInline />                       // ListGroup with a "Battery" header
    <BatteryInline header={null} footer="…" />
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { has } from './display.svelte.js';
  import type { BatteryInfo, PerfState, SystemSample } from '$lib/types/system';
  import type { ChargeOnce } from '../../monitor/battery/analysis';

  interface Props {
    header?: string | null;
    footer?: string;
  }
  let { header = 'Battery', footer }: Props = $props();

  type PerfOnce = PerfState & { charge_once?: ChargeOnce | null };
  const sys = topic<SystemSample>('system');
  const perf = topic<PerfOnce>('perf');
  const onceTopic = topic<ChargeOnce>('perf.charge_once');

  const b = $derived<BatteryInfo | null | undefined>(sys.value ? sys.value.battery : undefined);
  const stale = $derived(sys.value ? sys.stale : false);
  const limit = $derived(perf.value?.charge_limit ?? null);
  const limitSupported = $derived(has('charge_limit') && !!perf.value?.charge_limit_supported);

  // ------------------------------------------------------------------ full charge once (probed)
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
  const once = $derived<ChargeOnce | null>((onceSupported ? onceTopic.value : undefined) ?? perf.value?.charge_once ?? onceLocal);
  const onceActive = $derived(onceSupported && !!once?.active);
  const baseLimit = $derived(onceActive && once?.previous != null ? once.previous : limit);

  function applyOnce(r: PerfOnce | null | undefined) {
    if (r && 'charge_limit' in r) perf.patch((p) => ({ ...p, ...r }));
    if (r?.charge_once) {
      onceLocal = r.charge_once;
      onceTopic.patch(() => r.charge_once!);
    }
  }
  let onceBusy = $state(false);
  async function toggleOnce() {
    onceBusy = true;
    haptic(onceActive ? 'light' : 'medium');
    const was = onceActive;
    try {
      applyOnce(was ? await api.del<PerfOnce>('/perf/charge-limit/once') : await api.post<PerfOnce>('/perf/charge-limit/once', { hours: 12 }));
      haptic('success');
      if (was) toast.show(`Charge limit back to ${once?.previous ?? baseLimit}%`, { icon: 'shield' });
      else toast.show(`Charging to 100% — back to ${baseLimit ?? 80}% after you unplug`, { icon: 'briefcase' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      onceBusy = false;
    }
  }

  // ------------------------------------------------------------------ charge limit (optimistic)
  const PRESETS = [60, 80, 100];
  const options = $derived.by(() => {
    const opts = PRESETS.map((v) => ({ value: String(v), label: `${v}%` }));
    const l = baseLimit;
    if (l != null && !PRESETS.includes(l)) opts.splice(PRESETS.filter((p) => p < l).length, 0, { value: String(l), label: `${l}%` });
    return opts;
  });
  async function setLimit(n: number) {
    const prev = limit;
    if (n === prev && !onceActive) return;
    haptic('medium');
    perf.patch((p) => ({ ...p, charge_limit: n }));
    try {
      const r = await api.post<PerfOnce>('/perf/charge-limit', { limit: n });
      if (r && 'charge_limit' in r) applyOnce(r);
      if (onceActive) void loadOnce();
      haptic('success');
      toast.show(`Charging will stop at ${n}%`, { icon: 'battery-charging' });
    } catch (e) {
      perf.patch((p) => ({ ...p, charge_limit: prev }));
      haptic('error');
      toast.error(e);
    }
  }

  // ------------------------------------------------------------------ health
  const health = $derived(b?.health_pct ?? (b?.full_wh && b?.design_wh ? (b.full_wh / b.design_wh) * 100 : null));
  const healthWord = $derived(health == null ? 'Details, history and alerts' : health >= 90 ? 'Excellent' : health >= 80 ? 'Good' : health >= 70 ? 'Worn' : 'Service recommended');
  const healthValue = $derived([health != null ? `${Math.round(health)}%` : null, b?.cycles != null ? `${b.cycles} cycles` : null].filter(Boolean).join(' · '));
  const limitSub = $derived(
    onceActive ? `100% once · back to ${once?.previous}% after unplugging` : baseLimit == null ? undefined : baseLimit >= 100 ? 'Charges to full every time' : `Stops charging at ${baseLimit}% to slow wear`,
  );
</script>

{#if has('battery') && b !== null}
  <ListGroup header={header ?? undefined} {footer} class="ao-battery-inline">
    {#if b === undefined}
      <div class="sk"><Skeleton w="40%" /><Skeleton w="88px" h="28px" r="8px" /></div>
      <div class="sk"><Skeleton w="55%" /><Skeleton w="64px" /></div>
    {:else}
      {#if limitSupported && baseLimit != null}
        <ListRow title="Charge Limit" subtitle={limitSub} icon="shield" iconTint="good" disabled={stale}>
          {#snippet accessory()}
            <span class="acc" inert={stale}><Segmented size="sm" {options} value={String(baseLimit)} onchange={(v) => setLimit(Number(v))} label="Charge limit" /></span>
          {/snippet}
        </ListRow>
        {#if onceSupported && (baseLimit < 100 || onceActive)}
          <ListRow
              title="Full Charge Once"
              subtitle={onceActive ? (b.percent >= 99 ? 'Ready at 100%' : `Charging to 100% · ${Math.round(b.percent)}% now`) : `For a trip, then back to ${baseLimit}%`}
              icon="briefcase"
              iconTint="cool"
              disabled={stale}
            >
              {#snippet accessory()}
                <span class="acc" inert={stale}><Button variant={onceActive ? 'gray' : 'tinted'} size="sm" loading={onceBusy} onclick={toggleOnce}>{onceActive ? 'Cancel' : 'Charge'}</Button></span>
              {/snippet}
            </ListRow>
        {/if}
      {/if}
      <ListRow title="Battery Health" subtitle={healthWord} value={healthValue} icon="battery" iconTint={health != null && health < 80 ? 'warn' : 'good'} to="battery" />
    {/if}
  </ListGroup>
{/if}

<style>
  /* two-line subtitles (ListRow truncates by default) */
  :global(.ao-battery-inline .lrow .sub) {
    white-space: normal;
  }
  .acc {
    display: flex;
  }
  .sk {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: var(--row-h);
    padding: 0 var(--sp-4);
  }
  .sk + .sk {
    border-top: 0.5px solid var(--separator);
  }
</style>
