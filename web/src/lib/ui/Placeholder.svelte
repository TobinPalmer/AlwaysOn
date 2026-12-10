<!--
  Shown for routes registered in routes.ts without a `load` yet (and for unknown paths).
-->
<script lang="ts">
  import type { RouteDef } from '$lib/router/routes';
  import Page from './Page.svelte';
  import Icon from './Icon.svelte';
  import Button from './Button.svelte';
  import { nav } from '$lib/router/router.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';

  let { route }: { route: RouteDef } = $props();
  const missing = $derived(route.path === '404');
  const unsupported = $derived(!!route.cap && caps.known && !caps.has(route.cap));
</script>

<Page title={route.title} large={!!route.tab}>
  <div class="ph">
    <span class="chip tint-{route.tint ?? 'accent'}"><Icon name={route.icon} size={34} stroke={1.8} /></span>
    {#if missing}
      <h2>Page not found</h2>
      <p>This link doesn't lead anywhere in AlwaysOn.</p>
      <Button variant="tinted" onclick={() => nav.tab('home')}>Go Home</Button>
    {:else}
      <h2>{route.title}</h2>
      {#if route.summary}<p>{route.summary}</p>{/if}
      <span class="soon">{unsupported ? 'Not available on this PC' : 'Coming soon'}</span>
    {/if}
  </div>
</Page>

<style>
  .ph {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 12vh var(--sp-6) 0;
    gap: 8px;
    animation: ao-rise-in 500ms var(--ease-out) both;
  }
  .chip {
    --c: var(--accent);
    width: 76px;
    height: 76px;
    border-radius: 22px;
    display: grid;
    place-items: center;
    color: var(--c);
    background: color-mix(in oklab, var(--c) 14%, var(--surface));
    margin-bottom: 10px;
  }
  .tint-good { --c: var(--good); }
  .tint-warn { --c: var(--warn); }
  .tint-bad { --c: var(--bad); }
  .tint-cool { --c: var(--cool); }
  .tint-neutral { --c: var(--label-2); }
  h2 {
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    letter-spacing: -0.018em;
  }
  p {
    color: var(--label-2);
    font-size: var(--fs-body);
    max-width: 28ch;
    line-height: 1.4;
    margin-bottom: 8px;
  }
  .soon {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
</style>
