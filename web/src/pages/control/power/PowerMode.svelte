<!--
  Power Mode: one source of truth per setting — every row navigates to where the setting lives.
    Performance Mode → the Performance page (fan/firmware mode; may also drive the Windows mode)
    Power Plan       → Performance's plan sheet (`performance?plan=1`); the value is the active plan
                       from the real GET /power/plans (cap `power_plans`)
    Battery          → link only; the charge limit lives on Battery
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { api } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte.js';
  import { MODE_META } from '../curve';
  import type { PerfState, PowerPlans } from '$lib/types/system';

  interface Props {
    perf: PerfState | null;
  }
  let { perf }: Props = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  let plans = $state<PowerPlans | null>(null);
  let failed = $state(false);
  $effect(() => {
    if (!has('power_plans')) return;
    api.get<PowerPlans>('/power/plans').then(
      (r) => ((plans = r), (failed = false)),
      () => (failed = true),
    );
  });

  const active = $derived(plans?.plans.find((p) => p.active) ?? plans?.plans.find((p) => p.id === plans?.active) ?? null);
  const footer = $derived(perf?.sync_windows_power_mode ? 'Performance Mode also sets the Windows power mode. The power plan controls sleep timers and processor power.' : undefined);
</script>

{#if (perf && perf.modes.length) || has('power_plans') || has('battery')}
  <ListGroup header="Power Mode" {footer}>
    {#if perf && perf.modes.length && has('perf')}
      <ListRow title="Performance Mode" icon="gauge" iconTint="warn" value={perf.mode ? MODE_META[perf.mode].label : '—'} to="performance" />
    {/if}
    {#if has('power_plans')}
      <ListRow title="Power Plan" icon="bolt" iconTint="accent" value={active?.name ?? (failed ? 'Unavailable' : '…')} to="performance" params={{ plan: '1' }} />
    {/if}
    {#if has('battery')}
      <ListRow title="Battery & Charge Limit" icon="battery-charging" iconTint="good" to="battery" />
    {/if}
  </ListGroup>
{/if}
