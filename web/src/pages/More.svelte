<!--
  More: the index of every feature page, grouped like iOS Settings. Driven entirely by
  ROUTES in routes.ts — page agents never edit this file. Search filters titles + summaries.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { GROUPS, ROUTES, type RouteDef, type PageProps } from '$lib/router/routes';
  import { caps, session } from '$lib/core/session.svelte';

  let { params: _params }: PageProps = $props();

  let query = $state('');

  const visible = $derived(
    ROUTES.filter((r) => r.group && (!r.cap || !caps.known || caps.has(r.cap))),
  );

  function matches(r: RouteDef, q: string) {
    if (!q) return true;
    const hay = `${r.title} ${r.summary ?? ''} ${r.path}`.toLowerCase();
    return q
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .every((t) => hay.includes(t));
  }

  const sections = $derived(
    GROUPS.map((g) => ({
      ...g,
      routes: visible.filter((r) => r.group === g.id && matches(r, query.trim())),
    })).filter((g) => g.routes.length > 0),
  );
</script>

<Page title="More" subtitle={session.info?.name ? `Everything on ${session.info.name}` : undefined}>
  {#snippet header()}
    <SearchField bind:value={query} placeholder="Search features" />
  {/snippet}

  {#each sections as s (s.id)}
    <ListGroup header={query ? undefined : s.title}>
      {#each s.routes as r (r.path)}
        <ListRow
          icon={r.icon}
          iconTint={r.tint ?? 'accent'}
          title={r.title}
          subtitle={r.summary}
          to={r.path}
        />
      {/each}
    </ListGroup>
  {:else}
    <EmptyState
      icon="search"
      title="No results"
      body={`Nothing matches “${query.trim()}”.`}
      compact
    />
  {/each}

  <p class="foot">AlwaysOn · {session.info?.version ? `agent ${session.info.version}` : 'not connected'}</p>
</Page>

<style>
  .foot {
    margin: var(--sp-6) 0 var(--sp-2);
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
