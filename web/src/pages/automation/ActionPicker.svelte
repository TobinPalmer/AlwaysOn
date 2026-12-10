<!--
  "Add Action" picker: searchable, grouped list of everything the PC's action registry offers.
  Tapping a row commits immediately (no Done button), like the Shortcuts app's action drawer.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Button from '$lib/ui/Button.svelte';
  import FormSheet from './FormSheet.svelte';
  import { pickerGroups } from './catalog';

  interface Props {
    open?: boolean;
    specs: ActionSpec[];
    error?: boolean;
    exclude?: string[];
    /** actions that are hidden by default but belong in this builder (e.g. shortcut.run in shortcuts) */
    include?: string[];
    onpick: (id: string) => void;
    onretry?: () => void;
  }
  let { open = $bindable(false), specs, error = false, exclude = [], include = [], onpick, onretry }: Props = $props();

  let query = $state('');
  $effect(() => {
    if (!open) query = '';
  });

  const groups = $derived(pickerGroups(specs, { exclude, include }));
  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => ({ ...g, items: g.items.filter(({ meta, spec }) => `${meta.title} ${spec.title} ${spec.id} ${g.title}`.toLowerCase().includes(q)) }))
      .filter((g) => g.items.length);
  });

  function pick(id: string) {
    onpick(id);
    open = false;
  }
</script>

<FormSheet bind:open title="Add Action" noDone>
  <div class="search">
    <SearchField bind:value={query} placeholder="Search actions" cancel={false} />
  </div>
  {#if error && !specs.length}
    <EmptyState icon="warning" tone="warn" title="Couldn’t load actions" body="The PC didn’t answer. Check the connection and try again.">
      {#snippet action()}
        {#if onretry}<Button variant="tinted" icon="refresh" onclick={onretry}>Try Again</Button>{/if}
      {/snippet}
    </EmptyState>
  {:else if !specs.length}
    <div class="sk">
      {#each [5, 3, 4] as n, gi (gi)}
        <div class="sk-group surface">
          {#each Array(n) as _, i (i)}
            <div class="sk-row"><Skeleton w={30} h={30} r="8px" delay={0} /><Skeleton w="{48 + ((i * 17) % 30)}%" h={14} delay={0} /></div>
          {/each}
        </div>
      {/each}
    </div>
  {:else if !filtered.length}
    <EmptyState compact icon="search" title="No matching actions" body="Try another word, like “volume”, “miner” or “lock”." />
  {:else}
    {#each filtered as g (g.id)}
      <ListGroup header={g.title}>
        {#each g.items as { meta, spec } (spec.id)}
          <ListRow icon={meta.icon} iconTint={g.tint} title={meta.title} subtitle={spec.dangerous ? 'Protected · asks before it runs' : undefined} haptic="select" onclick={() => pick(spec.id)} chevron={false}>
            {#snippet accessory()}<span class="add" aria-hidden="true">+</span>{/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/each}
  {/if}
</FormSheet>

<style>
  .search {
    padding: 0 0 var(--sp-4);
  }
  .add {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: var(--accent-soft);
    font-size: 18px;
    font-weight: var(--w-semibold);
    line-height: 1;
  }
  .sk {
    display: flex;
    flex-direction: column;
    gap: var(--sp-6);
  }
  .sk-group {
    border-radius: var(--r-card);
    padding: var(--sp-2) var(--sp-4);
  }
  .sk-row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 48px;
  }
  .sk-row :global(.sk-wrap:last-child) {
    flex: 1;
  }
</style>
