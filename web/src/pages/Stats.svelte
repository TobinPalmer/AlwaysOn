<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { api } from '$lib/core/api';
  import { usage } from '$lib/core/stats.svelte.js';
  import { getLayer } from '$lib/router/layer';
  import { findRoute, type PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();
  type Counts = { total: number; years: Record<string, number> };
  let accounts = $state<{ coffeebean: Counts; saltstraw: Counts }>();
  let error = $state(false);
  const layer = getLayer();
  const now = new Date();
  const current = String(now.getFullYear());
  let year = $state(current);
  let wrapped = $state(now.getMonth() === 11 && now.getDate() === 31);
  const years = $derived([...new Set([
    current, ...Object.keys(usage.history), ...Object.keys(accounts?.coffeebean.years ?? {}),
    ...Object.keys(accounts?.saltstraw.years ?? {}),
  ])].sort().reverse());
  const stats = $derived(usage.history[year]);
  const pages = $derived(Object.entries(stats?.visits ?? {}).sort((a, b) => b[1] - a[1]));
  const visits = $derived(pages.reduce((total, [, count]) => total + count, 0));
  const days = $derived(stats?.days.length ?? 0);
  const favorite = $derived(pages.length && findRoute(pages[0][0]));
  const services = $derived([
    { title: 'Coffee Bean', count: accounts?.coffeebean, path: 'coffeebean' },
    { title: 'Salt & Straw', count: accounts?.saltstraw, path: 'saltstraw' },
  ]);
  async function load() {
    error = false;
    try { accounts = await api.get('/stats'); }
    catch { error = true; }
  }
  $effect(() => { if (layer?.active) void load(); });
</script>

<Page title="Stats & Wrapped" onrefresh={load}>
  <div class="tools">
    <select aria-label="Year" bind:value={year}>
      {#each years as option}<option value={option}>{option}</option>{/each}
    </select>
    <Button variant="tinted" icon="sparkle" label={wrapped ? 'Close Wrapped' : 'View Wrapped'} onclick={() => wrapped = !wrapped} />
  </div>
  {#if wrapped}
    <section class="wrapped">
      <h2>{year} Wrapped</h2>
      {#if favorite}
        <p>You opened {favorite.title} {pages[0][1] === 1 ? 'once' : pages[0][1] + ' times'}, more than or as often as any other page.</p>
      {:else}
        <p>No page visits recorded for {year}.</p>
      {/if}
      {#if accounts}
        {@const made = accounts.coffeebean.years[year] ?? 0}
        <span>You created {made} Coffee Bean {made === 1 ? 'account' : 'accounts'}.</span>
      {/if}
    </section>
  {/if}
  <div class="summary">
    <div><strong>{visits.toLocaleString()}</strong>Page visits</div>
    <div><strong>{days}</strong>Active days</div>
    <div><strong>{pages.length}</strong>Pages used</div>
  </div>
  <h2>Accounts created</h2>
  <div class="surface ledger">
    <div class="line muted"><span>Service</span><span>{year}</span><span>All time</span></div>
    {#each services as item}
      <a class="line" href={'#/' + item.path}>
        <strong>{item.title}</strong>
        <span>{item.count ? item.count.years[year] ?? 0 : '—'}</span>
        <span>{item.count?.total ?? '—'}</span>
      </a>
    {/each}
  </div>
  {#if error}
    <p class="muted">Couldn’t refresh accounts. <button onclick={load}>Try again</button></p>
  {:else}
    <p class="muted">Includes accounts moved to backup on this computer.</p>
  {/if}
  <h2>Most visited</h2>
  {#each pages as [path, count]}
    {@const route = findRoute(path)}
    {#if route}
      <div class="rank">
        <Icon name={route.icon} size={21} />
        <div>{route.title}<div class="track"><div style:width={count / pages[0][1] * 100 + '%'}></div></div></div>
        <strong>{count.toLocaleString()}</strong>
      </div>
    {/if}
  {:else}
    <p class="muted">Open a page to start tracking visits.</p>
  {/each}
  <p class="muted">{usage.persistent ? 'Page visits are stored on this device from the day tracking began.' : 'Storage unavailable. Visits will only last for this session.'}</p>
</Page>

<style>
  .tools, .summary { display:flex; align-items:center; justify-content:space-between; gap:8px; margin:8px 0 20px; }
  select { font:inherit; background:var(--surface); padding:10px; border-radius:10px; color:var(--label); }
  .wrapped { padding:22px; background:#302060; color:#fff; border-radius:var(--r-card); margin-bottom:20px; }
  .wrapped h2 { font-family:var(--font-rounded); color:#e2c6ff; font-size:var(--fs-title1); letter-spacing:-.03em; margin:0; }
  .wrapped p { margin:14px 0; font-size:var(--fs-title3); text-wrap:pretty; }
  .summary { color:var(--label-2); font-size:var(--fs-footnote); padding:0 6px; }
  .summary strong { display:block; color:var(--label); font:700 var(--fs-title1) var(--font-rounded); }
  h2 { margin:24px 0 10px 4px; font-size:var(--fs-title3); }
  .ledger { padding:0 16px; font-variant-numeric:tabular-nums; }
  .line { color:var(--label); display:grid; grid-template-columns:1fr auto 68px; gap:8px; align-items:center; text-align:right; min-height:48px; text-decoration:none; }
  .line + .line { border-top:1px solid var(--separator); }
  .line > :first-child { text-align:left; }
  .muted { color:var(--label-2); font-size:var(--fs-footnote); }
  p.muted { margin:9px 5px; }
  .muted button { color:var(--accent); }
  .rank { display:grid; gap:14px; grid-template-columns:22px 1fr auto; align-items:center; padding:10px 6px; }
  .track { margin-top:6px; background:var(--fill-3); }
  .track, .track div { height:5px; border-radius:3px; }
  .track div { background:var(--accent); }
</style>
