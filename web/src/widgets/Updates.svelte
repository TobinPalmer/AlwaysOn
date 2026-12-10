<!--
  Updates (half): total pending updates across package managers, busiest managers listed.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte';
  import type { PackagesTopic } from '$lib/types/packages';

  const t = topic<PackagesTopic>('packages');
  const p = $derived(t.value);
  const top = $derived(
    p
      ? p.managers
          .filter((m) => m.updates.length)
          .sort((a, b) => b.updates.length - a.updates.length)
          .slice(0, 2)
          .map((m) => `${m.name} ${m.updates.length}`)
          .join(' · ')
      : '',
  );
</script>

<Card title="Updates" icon="package" tint="good" to="packages" stale={t.stale} class="half">
  {#if p}
    <div class="big">
      <span class="metric n" class:zero={!p.total_updates}><NumberRoll value={p.total_updates} /></span>
      {#if p.checking || p.upgrade_all_running}<Spinner size={18} />{/if}
    </div>
    <span class="cap">{p.upgrade_all_running ? 'Installing…' : p.total_updates === 1 ? 'update available' : p.total_updates ? 'updates available' : 'Everything is up to date'}</span>
    {#if top}<span class="sub">{top}</span>{/if}
  {:else}
    <Skeleton lines={2} />
  {/if}
</Card>

<style>
  .big {
    margin-top: auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .n {
    font-size: 40px;
    line-height: 1;
    font-weight: var(--w-regular);
    letter-spacing: -0.04em;
  }
  .n.zero {
    color: var(--good);
  }
  .cap {
    margin-top: var(--sp-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
