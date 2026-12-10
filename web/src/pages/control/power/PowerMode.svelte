<!--
  Power Mode: one source of truth per setting.
    Performance Mode → the Performance page (fan/firmware mode; may also drive the Windows mode)
    Power Plan       → the shared PlanSheet (GET /power/plans + POST /power/plan, cap `power_plans`)
    Battery          → link only; the charge limit lives on Battery
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import PlanSheet from '../PlanSheet.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { MODE_META } from '../curve';
  import type { PerfState, PowerPlans } from '$lib/types/system';

  interface Props {
    perf: PerfState | null;
    /** open the plan picker (deep link `?sheet=plan`) */
    planOpen?: boolean;
  }
  let { perf, planOpen = $bindable(false) }: Props = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  let plans = $state<PowerPlans | null>(null);
  let error = $state<string | null>(null);

  const active = $derived(plans?.plans.find((p) => p.active) ?? null);
  const footer = $derived(perf?.sync_windows_power_mode ? 'Performance Mode also sets the Windows power mode. The power plan controls sleep timers and processor power.' : undefined);
</script>

{#if (perf && perf.modes.length) || has('power_plans') || has('battery')}
  <ListGroup header="Power Mode" {footer}>
    {#if perf && perf.modes.length && has('perf')}
      <ListRow title="Performance Mode" icon="gauge" iconTint="warn" value={perf.mode ? MODE_META[perf.mode].label : '—'} to="performance" />
    {/if}
    {#if has('power_plans')}
      <ListRow title="Power Plan" icon="bolt" iconTint="accent" value={active?.name ?? (error ? 'Unavailable' : '…')} disabled={!!error && !plans} chevron onclick={() => ((planOpen = true), haptic('light'))} />
    {/if}
    {#if has('battery')}
      <ListRow title="Battery & Charge Limit" icon="battery-charging" iconTint="good" to="battery" />
    {/if}
  </ListGroup>
{/if}

<PlanSheet bind:open={planOpen} bind:plans bind:error syncs={perf?.sync_windows_power_mode ?? false} />
