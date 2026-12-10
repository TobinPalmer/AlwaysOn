<!--
  Windows power plan picker (GET /power/plans, POST /power/plan {id}). Optimistic check-mark move
  with a select haptic; rolls back on error. Plans come from powercfg, so names are whatever the
  PC has (Balanced / High performance / Ultimate Performance / OEM plans).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import type { PowerPlans } from '$lib/types/system';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    open?: boolean;
    plans: PowerPlans | null;
    error?: string | null;
    syncs?: boolean;
    onplans: (p: PowerPlans) => void;
    onreload: () => void;
  }
  let { open = $bindable(false), plans, error = null, syncs = false, onplans, onreload }: Props = $props();

  let busy = $state<string | null>(null);

  const META: { re: RegExp; icon: IconName; tint: 'good' | 'accent' | 'warn' | 'bad' | 'neutral'; sub: string }[] = [
    { re: /saver|efficien|eco/i, icon: 'leaf', tint: 'good', sub: 'Lower clocks and a dimmer screen for battery life' },
    { re: /ultimate/i, icon: 'bolt', tint: 'bad', sub: 'No power saving at all — for benchmarks and rendering' },
    { re: /high|performance|best/i, icon: 'gauge', tint: 'warn', sub: 'Keeps the CPU ready at higher clocks' },
    { re: /balanc|recommend/i, icon: 'sliders', tint: 'accent', sub: 'Speed when you need it, savings when you don’t' },
  ];
  const meta = (name: string) => META.find((m) => m.re.test(name)) ?? { icon: 'power' as IconName, tint: 'neutral' as const, sub: 'Custom plan' };

  async function pick(id: string) {
    if (!plans || id === plans.active || busy) return;
    const prev = plans;
    haptic('select');
    busy = id;
    onplans({ active: id, plans: plans.plans.map((p) => ({ ...p, active: p.id === id })) });
    try {
      const r = await api.post<PowerPlans>('/power/plan', { id });
      if (r?.plans) onplans(r);
      haptic('success');
      toast.success(`${prev.plans.find((p) => p.id === id)?.name ?? 'Power plan'} is on`, { icon: 'bolt' });
    } catch (e) {
      onplans(prev);
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
</script>

<Sheet bind:open title="Windows Power Plan" subtitle="powercfg">
  <div class="plans">
    {#if plans?.plans.length}
      <ListGroup footer={syncs ? 'AlwaysOn also nudges Windows’ power mode to follow Silent, Balanced and Turbo. A plan you pick here stays until you change it.' : 'Changes apply immediately and persist across restarts.'}>
        {#each plans.plans as pl (pl.id)}
          {@const m = meta(pl.name)}
          <ListRow title={pl.name} subtitle={m.sub} icon={m.icon} iconTint={m.tint} checked={pl.active} haptic={false} onclick={() => pick(pl.id)}>
            {#snippet accessory()}
              {#if busy === pl.id}<Spinner size={16} />{/if}
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {:else if error}
      <EmptyState compact tone="bad" icon="warning" title="Couldn’t load power plans" body={error} action={{ label: 'Try Again', onclick: onreload }} />
    {:else if plans}
      <EmptyState compact icon="power" title="No power plans" body="Windows didn’t report any power plans on this PC." />
    {:else}
      <Skeleton h={62} r="14px" />
      <Skeleton h={62} r="14px" />
      <Skeleton h={62} r="14px" />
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
</style>
