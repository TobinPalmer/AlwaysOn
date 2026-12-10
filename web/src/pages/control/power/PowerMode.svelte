<!--
  Power Mode: one source of truth per setting.
    Performance Mode → the Performance page (fan/firmware mode; may also drive the Windows mode)
    Power Plan       → real picker over GET /power/plans + POST /power/plan (cap `power_plans`)
    Battery          → link only; the charge limit lives on Battery
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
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
  let err = $state<string | null>(null);
  let busy = $state<string | null>(null);

  async function load() {
    try {
      plans = await api.get<PowerPlans>('/power/plans');
      err = null;
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
  }
  $effect(() => {
    if (has('power_plans') && !plans) load();
  });
  $effect(() => {
    if (planOpen && has('power_plans')) load();
  });

  const active = $derived(plans?.plans.find((p) => p.active) ?? null);
  const BLURB: Record<string, string> = {
    balanced: 'Full speed when needed, saves energy when idle',
    'high performance': 'Favours performance; uses more energy',
    'ultimate performance': 'No power-saving latency at all; best for mining rigs',
    'power saver': 'Saves energy by reducing performance',
  };

  async function pick(id: string) {
    if (!plans || busy || plans.active === id) return;
    const before = plans;
    busy = id;
    plans = { active: id, plans: plans.plans.map((p) => ({ ...p, active: p.id === id })) };
    try {
      plans = await api.post<PowerPlans>('/power/plan', { id });
      haptic('success');
      toast.success(`Power plan: ${plans.plans.find((p) => p.active)?.name ?? 'changed'}`, { icon: 'bolt' });
    } catch (e) {
      plans = before;
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }

  const footer = $derived(perf?.sync_windows_power_mode ? 'Performance Mode also sets the Windows power mode. The power plan controls sleep timers and processor power.' : undefined);
</script>

{#if (perf && perf.modes.length) || has('power_plans') || has('battery')}
  <ListGroup header="Power Mode" {footer}>
    {#if perf && perf.modes.length && has('perf')}
      <ListRow title="Performance Mode" icon="gauge" iconTint="warn" value={perf.mode ? MODE_META[perf.mode].label : '—'} to="performance" />
    {/if}
    {#if has('power_plans')}
      <ListRow title="Power Plan" icon="bolt" iconTint="accent" value={active?.name ?? (err ? 'Unavailable' : '…')} disabled={!!err && !plans} chevron onclick={() => ((planOpen = true), haptic('light'))} />
    {/if}
    {#if has('battery')}
      <ListRow title="Battery & Charge Limit" icon="battery-charging" iconTint="good" to="battery" />
    {/if}
  </ListGroup>
{/if}

<Sheet bind:open={planOpen} title="Power Plan" subtitle="Windows power scheme">
  <div class="sh">
    {#if !plans}
      {#if err}
        <p class="err">{err}</p>
      {:else}
        <Skeleton h={200} r="var(--r-card)" />
      {/if}
    {:else}
      <ListGroup footer="Applies immediately. Sleep and display timeouts follow the plan unless Keep Awake is on.">
        {#each plans.plans as p (p.id)}
          <ListRow title={p.name} subtitle={BLURB[p.name.toLowerCase()]} checked={p.active} haptic="select" disabled={!!busy && busy !== p.id} onclick={() => pick(p.id)} />
        {/each}
      </ListGroup>
    {/if}
  </div>
</Sheet>

<style>
  .sh {
    padding-bottom: var(--sp-5);
  }
  .sh :global(.group) {
    margin: 0;
  }
  .err {
    text-align: center;
    color: var(--label-3);
    font-size: var(--fs-subhead);
  }
</style>
