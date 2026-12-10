<!--
  One page of a navigation stack: loads the route's component (cached) and provides layer context.
-->
<script lang="ts">
  import type { Component } from 'svelte';
  import { setLayer } from '$lib/router/layer';
  import { cached, load } from '$lib/router/pages';
  import type { Entry } from '$lib/router/router.svelte';
  import type { PageProps } from '$lib/router/routes';
  import Placeholder from '$lib/ui/Placeholder.svelte';
  import Page from './Page.svelte';
  import Skeleton from './Skeleton.svelte';

  interface Props {
    entry: Entry;
    prevTitle: string | null;
    active: boolean;
  }
  let { entry, prevTitle, active }: Props = $props();

  setLayer({
    get entry() {
      return entry;
    },
    get prevTitle() {
      return prevTitle;
    },
    get active() {
      return active;
    },
  });

  // svelte-ignore state_referenced_locally
  let Comp = $state<Component<PageProps> | null | undefined>(cached(entry.route));
  // svelte-ignore state_referenced_locally
  let failed = $state(!entry.route.load);

  $effect(() => {
    if (Comp || failed) return;
    load(entry.route).then((c) => {
      if (c) Comp = c;
      else failed = true;
    });
  });
</script>

{#if Comp}
  <Comp params={entry.params} />
{:else if failed}
  <Placeholder route={entry.route} />
{:else}
  <Page title={entry.route.title}>
    <div class="loading">
      <Skeleton h={120} r="var(--r-card)" />
      <Skeleton h={64} r="var(--r-card)" />
      <Skeleton h={180} r="var(--r-card)" />
    </div>
  </Page>
{/if}

<style>
  .loading {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
  }
</style>
