<!--
  One page of a navigation stack: loads the route's component (cached) and provides layer context.
  States: cached → the page renders synchronously. Loading → nothing for 150 ms (fast loads never
  flash), then the route's title over a skeleton shaped by `route.skeleton` ('page' default, 'list',
  or 'none' = blank for pages with their own top bar). Tab roots are prefetched at idle (pages.ts), so
  switching tabs normally never shows this. Failed chunk → an error with Try Again
  (never a silent "Coming soon"). No `load` at all → the Placeholder.
-->
<script lang="ts">
  import type { Component } from 'svelte';
  import { onDestroy } from 'svelte';
  import { setLayer } from '$lib/router/layer';
  import { cached, load, loadError, preloadTabs } from '$lib/router/pages';
  import type { Entry } from '$lib/router/router.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import Placeholder from '$lib/ui/Placeholder.svelte';
  import Page from './Page.svelte';
  import Skeleton from './Skeleton.svelte';
  import EmptyState from './EmptyState.svelte';
  import Button from './Button.svelte';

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

  const SHOW_AFTER = 150;

  // svelte-ignore state_referenced_locally
  let Comp = $state<Component<PageProps> | null | undefined>(cached(entry.route));
  // svelte-ignore state_referenced_locally
  const missing = !entry.route.load;
  let error = $state<unknown>(null);
  let attempts = $state(0);
  let retrying = $state(false);
  let showLoading = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function start() {
    if (Comp || missing) return preloadTabs();
    clearTimeout(timer);
    timer = setTimeout(() => (showLoading = true), SHOW_AFTER);
    load(entry.route).then((c) => {
      clearTimeout(timer);
      retrying = false;
      if (c) {
        Comp = c;
        error = null;
        // the first page is up: warm the other tabs' chunks in idle time
        preloadTabs();
      } else {
        error = loadError(entry.route) ?? new Error('Page failed to load');
      }
    });
  }

  $effect(() => {
    start();
  });

  function retry() {
    attempts++;
    // browsers cache a failed dynamic import: after a failed retry, reload the app (keeps the URL)
    if (attempts > 1) {
      location.reload();
      return;
    }
    retrying = true;
    error = null;
    start();
  }

  // dev: once the broken module is fixed, a hot update retries automatically
  if (import.meta.hot) {
    const again = () => {
      if (error) {
        error = null;
        start();
      }
    };
    import.meta.hot.on('vite:afterUpdate', again);
    onDestroy(() => import.meta.hot?.off?.('vite:afterUpdate', again));
  }
  onDestroy(() => clearTimeout(timer));

  const offline = $derived(typeof navigator !== 'undefined' && navigator.onLine === false);
  const detail = $derived(
    error instanceof Error && import.meta.env.DEV ? error.message : offline ? 'You appear to be offline. Check your connection and try again.' : 'Something went wrong loading this page.',
  );
</script>

{#if Comp}
  <Comp params={entry.params} />
{:else if missing}
  <Placeholder route={entry.route} />
{:else if error}
  <Page title={entry.route.title} large={entry.route.tab === 'miner'}>
    <div class="err">
      <EmptyState icon="warning" tone="warn" title="Couldn't Open {entry.route.title}" body={detail}>
        {#snippet action()}
          <Button variant="tinted" icon="refresh" loading={retrying} onclick={retry}>{attempts > 0 ? 'Reload App' : 'Try Again'}</Button>
        {/snippet}
      </EmptyState>
    </div>
  </Page>
{:else if showLoading && (entry.route.skeleton ?? 'page') !== 'none'}
  <div class="fade">
    <Page title={entry.route.title} large={entry.route.tab === 'miner'}>
      <div class="loading" aria-busy="true" aria-label="Loading {entry.route.title}">
        {#if entry.route.skeleton === 'list'}
          {#each [[56, 44, 66], [48, 70]] as group, g (g)}
            <div class="rows surface">
              {#each group as w, i (i)}
                <div class="row">
                  <Skeleton w={30} h={30} r="8px" delay={0} />
                  <Skeleton w="{w}%" h={13} delay={0} />
                </div>
              {/each}
            </div>
          {/each}
        {:else}
          <Skeleton h={132} r="var(--r-card)" delay={0} />
          <div class="rows surface">
            {#each [62, 48, 70, 54] as w, i (i)}
              <div class="row">
                <Skeleton w={30} h={30} r="8px" delay={0} />
                <Skeleton w="{w}%" h={13} delay={0} />
              </div>
            {/each}
          </div>
          <Skeleton h={180} r="var(--r-card)" delay={0} />
        {/if}
      </div>
    </Page>
  </div>
{:else if showLoading}
  <div class="blank" aria-busy="true" aria-label="Loading {entry.route.title}"></div>
{/if}

<style>
  .fade {
    display: contents;
  }
  .fade :global(.page) {
    animation: ao-fade-in 220ms var(--ease-out) both;
  }
  .loading {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
  }
  .rows {
    overflow: hidden;
    padding: 2px 0;
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: var(--row-h);
    padding: 0 var(--sp-4);
  }
  .row {
    position: relative;
  }
  .row + .row::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: calc(var(--sp-4) + 30px + var(--sp-3));
    height: 0.5px;
    background: var(--separator);
  }
  .row :global(.sk-wrap:last-child) {
    flex: 1;
  }
  .err {
    padding-top: 10vh;
    /* dev error messages carry long module URLs */
    overflow-wrap: anywhere;
  }
  .blank {
    position: absolute;
    inset: 0;
  }
</style>
