<!--
  Shared Windows power-plan picker, used by both Performance and Power so the copy and behaviour match.
  GET /power/plans, POST /power/plan {id}. The check mark moves optimistically with a select haptic,
  and rolls back on error. Plan names are whatever the PC has (Balanced / High performance /
  Ultimate Performance / OEM plans), so the descriptions are matched by name.

    <PlanSheet bind:open bind:plans syncs={perf.sync_windows_power_mode} />

  `plans` is bindable so the page row can show the active plan. The sheet loads it on mount (when
  the PC has the `power_plans` cap) and again every time it opens.
-->
<script lang="ts" module>
  import type { IconName } from '$lib/ui/icons';

  type Tint = 'good' | 'accent' | 'warn' | 'bad' | 'neutral';
  const META: { re: RegExp; icon: IconName; tint: Tint; sub: string }[] = [
    { re: /saver|efficien|eco/i, icon: 'leaf', tint: 'good', sub: 'Slower and cooler, with a dimmer screen. Best on battery.' },
    { re: /ultimate/i, icon: 'star', tint: 'bad', sub: 'Never slows down to save power. For gaming, rendering and mining; uses the most energy.' },
    { re: /high|performance|best/i, icon: 'speedtest', tint: 'warn', sub: 'Keeps the processor at higher speeds. Uses more energy.' },
    { re: /balanc|recommend/i, icon: 'sliders', tint: 'accent', sub: 'Full speed when you need it, saves energy when idle. Recommended.' },
  ];
  /** Icon, tint and a plain-language description for a Windows power plan name. */
  export function planMeta(name: string): { icon: IconName; tint: Tint; sub: string } {
    return META.find((m) => m.re.test(name)) ?? { icon: 'power', tint: 'neutral', sub: 'A custom plan set up on this PC.' };
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PowerPlans } from '$lib/types/system';

  interface Props {
    open?: boolean;
    plans?: PowerPlans | null;
    /** load error (bindable, so the page row can say "Unavailable") */
    error?: string | null;
    /** Performance Mode also drives the Windows power mode */
    syncs?: boolean;
  }
  let { open = $bindable(false), plans = $bindable(null), error = $bindable(null), syncs = false }: Props = $props();

  const enabled = $derived(!caps.known || caps.has('power_plans'));
  let busy = $state<string | null>(null);

  async function load() {
    if (!enabled) return;
    try {
      plans = await api.get<PowerPlans>('/power/plans');
      error = null;
    } catch (e) {
      error = e instanceof ApiError ? e.message : 'The PC didn’t answer.';
    }
  }
  onMount(() => {
    if (!plans) load();
  });
  $effect(() => {
    if (open) load();
  });

  async function pick(id: string) {
    if (!plans || id === plans.active || busy) return;
    const prev = plans;
    haptic('select');
    busy = id;
    plans = { active: id, plans: plans.plans.map((p) => ({ ...p, active: p.id === id })) };
    try {
      const r = await api.post<PowerPlans>('/power/plan', { id });
      if (r?.plans) plans = r;
      haptic('success');
      toast.success(`${prev.plans.find((p) => p.id === id)?.name ?? 'Power plan'} is on`, { icon: 'battery' });
    } catch (e) {
      plans = prev;
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }

  const footer = $derived(
    syncs
      ? 'Performance Mode also adjusts Windows’ power mode. The plan you pick here sets how eagerly Windows saves power, and stays until you change it.'
      : 'Applies right away and stays after a restart. Sleep and screen timeouts follow the plan unless Keep Awake is on.',
  );
</script>

<Sheet bind:open title="Power Plan" subtitle="How eagerly Windows saves power" detents={['auto']}>
  <div class="plans">
    {#if plans?.plans.length}
      <ListGroup {footer}>
        {#each plans.plans as pl (pl.id)}
          {@const m = planMeta(pl.name)}
          <ListRow title={pl.name} subtitle={m.sub} icon={m.icon} iconTint={m.tint} checked={pl.active} haptic={false} disabled={!!busy && busy !== pl.id} onclick={() => pick(pl.id)}>
            {#snippet accessory()}
              {#if busy === pl.id}<Spinner size={16} />{/if}
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {:else if error}
      <EmptyState compact tone="bad" icon="warning" title="Couldn’t load power plans" body={error} action={{ label: 'Try Again', onclick: load }} />
    {:else if plans}
      <EmptyState compact icon="power" title="No power plans" body="Windows didn’t report any power plans on this PC." />
    {:else}
      <Skeleton h={66} r="14px" />
      <Skeleton h={66} r="14px" />
      <Skeleton h={66} r="14px" />
    {/if}
  </div>
</Sheet>

<style>
  .plans {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding-bottom: var(--sp-4);
  }
  .plans :global(.group) {
    margin: 0;
  }
  /* descriptions wrap instead of truncating (ListRow has no `lines` prop yet) */
  .plans :global(.lrow .sub) {
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
  }
</style>
