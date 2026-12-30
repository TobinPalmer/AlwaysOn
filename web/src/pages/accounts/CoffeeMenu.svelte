<script lang="ts">
  import { onMount } from 'svelte';
  import { enablePush, permission, support } from '$lib/core/push';
  import { settings } from '$lib/core/settings.svelte.js';
  import { api } from '$lib/core/api';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import CoffeeScreen from './CoffeeScreen.svelte';
  import { catalog, readLocal, remember } from './coffee-cache';

  type Device = { id: string; name: string };
  type Job = { id: string; running: boolean; drink: string; device: string; street: string; category: string; notified?: boolean;
    result?: { payment?: string; error?: string; total?: string; zero?: boolean; seen?: string[] } };
  let { street, zip, email }: { street: string; zip: string; email: string } = $props();
  let menu = $derived(catalog(street));
  let q = $state('');
  let filter = $state('All');
  let favorites = $state(readLocal<string[]>('ao.coffee.stars', []));
  let devices = $state<Device[]>([]);
  let device = $state('');
  let pending = $state(true);
  let visible = $state(false);
  let message = $state('');
  let push = $state(false);
  let reviewPanel: HTMLElement;
  let job = $state<Job | null>(null);
  let waiting = $derived(job?.result?.payment === 'entry');
  let locked = $derived(pending || !!job?.running);
  let groups = $derived(menu.map(g => ({ ...g, items: g.items.filter(p =>
    (filter === 'All' || filter === g.section || (filter === 'Favorites' && favorites.includes(p.name))) &&
    (p.name + ' ' + g.category).toLowerCase().includes(q.trim().toLowerCase())
  ) })).filter(g => g.items.length));
  let sections = $derived(['Favorites', 'All', ...new Set(menu.map(g => g.section))]);

  async function notifications() {
    const available = support();
    if (!available.ok) {
      message = available.reason === 'install' ? 'Add AlwaysOn to your Home Screen and enable notifications there.' : 'Web Push requires a supported browser and HTTPS.';
      return;
    }
    try {
      push = await enablePush({ ...settings.notifications, enabled: true }) === 'granted';
      if (push) settings.patch('notifications', { enabled: true });
      message = push ? 'Notifications enabled.' : 'Allow notifications in your phone settings.';
    } catch (e) { message = e instanceof Error ? e.message : 'Could not enable notifications.'; }
  }

  function star(name: string) {
    favorites = favorites.includes(name) ? favorites.filter(n => n !== name) : [...favorites, name];
    try { localStorage.setItem('ao.coffee.stars', JSON.stringify(favorites)); }
    catch { message = 'Could not save favorites on this device.'; }
  }

  function accept(next: Job | null) {
    const finished = next && !next.running && (job?.running || next.id !== localStorage.getItem('ao.coffee.last'));
    job = next;
    if (next && finished) {
      device = next.device;
      visible = true;
      if (next.result?.seen) remember(next.street, next.category, next.result.seen);
      localStorage.setItem('ao.coffee.last', next.id);
      reviewPanel?.scrollIntoView({ block: 'start' });
    }
  }

  onMount(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const original = job?.id;
        const latest = await api.get<Job | null>('/coffeebean/order', { retries: 0 });
        if (!stopped && !pending && original === job?.id) accept(latest);
      } catch { if (!stopped) message = 'Unable to refresh order status.'; }
      finally { if (!stopped) timer = setTimeout(poll, job?.running ? 3500 : 9000); }
    }
    api.get<{subscriptions: {mine:boolean}[]}>('/push/subscriptions').then(r => push = permission() === 'granted' && r.subscriptions.some(s => s.mine)).catch(() => {});
    api.get<{instances: Device[]}>('/android/instances').then(r => {
      devices = r.instances;
      device = devices[0]?.id ?? '';
      if (!device) message = 'No Android emulator is configured.';
    }).catch(e => message = e.message).finally(() => { pending = false; void poll(); });
    return () => { stopped = true; clearTimeout(timer); };
  });

  async function watchPayment() {
    if (locked || waiting || !push) return;
    pending = true;
    message = '';
    try {
      accept(await api.post<Job>('/coffeebean/order/payment', { device }, { timeoutMs: 30000 }));
    } catch (e) { message = e instanceof Error ? e.message : 'Unable to monitor payment.'; }
    finally { pending = false; }
  }

  async function prepare(drink: string, category: string) {
    if (locked || waiting || !device || !email) return;
    pending = true;
    visible = false;
    message = '';
    try {
      job = await api.post<Job>('/coffeebean/order', { email, device, street, zip, drink, category });
      reviewPanel?.scrollIntoView({ block: 'start' });
    } catch (e) { message = e instanceof Error ? e.message : 'Unable to prepare order'; }
    finally { pending = false; }
  }
</script>

<section aria-label="Coffee Bean menu" bind:this={reviewPanel}>
  {#if devices.length > 1}
    <select bind:value={device} aria-label="Android device" disabled={locked || waiting}>
      {#each devices as d}<option value={d.id}>{d.name}</option>{/each}
    </select>
  {/if}
  <div class="bar">
    <strong>{job?.running ? 'Preparing in Coffee Bean' : 'Regular drinks'}</strong>
    <Button size="sm" variant="plain" label={visible ? 'Hide app' : 'Open Coffee Bean'} disabled={locked || !device} onclick={() => visible = !visible} />
  </div>
  {#if job}
    <div class="status" role="status">
      <strong>{job.drink}</strong>
      <small>{job.street}</small>
      {#if job.running}
        <progress></progress>
        <span>Checking availability and your reward. Keep the computer online.</span>
      {:else if waiting}
        <strong>Complete card entry in Coffee Bean</strong>
        <span>Tap Add Card in the app. AlwaysOn checks for a $0.00 final checkout for up to 15 minutes.</span>
      {:else if job.result?.error}
        <span>{job.result.error}</span>
      {:else}
        <b>Order total {job.result?.total}</b>
        <span>{job.result?.payment === 'ready' ? 'Ready for final checkout' : 'Review in Coffee Bean'} · No order submitted</span>
      {/if}
      {#if job.notified === false}<small>Push delivery unavailable.</small>{/if}
    </div>
  {/if}
  {#if message}<small role="alert">{message}</small>{/if}
  {#if visible && !locked}
    <small>Review the total and handle payment in Coffee Bean. Use its on-screen keyboard for payment details.</small>
    {#key device}<CoffeeScreen {device} />{/key}
    {#if push && !waiting}<Button label="Notify after card entry" size="sm" variant="tinted" onclick={watchPayment} />{/if}
  {/if}
  <small>Tap a drink to prepare it using the signed-in account’s available reward. Only you can submit the order.</small>
  {#if !push}<Button size="sm" variant="tinted" icon="bell" label="Enable notifications" onclick={notifications} />{/if}
  <label class="search"><Icon name="search" size={19} /><input type="search" placeholder="Search drinks" bind:value={q} /></label>
  <div class="filters">
    {#each sections as section}
      <button class:active={filter === section} aria-pressed={filter === section} onclick={() => filter = section}>
        {section}{section === 'Favorites' ? ' · ' + favorites.length : ''}
      </button>
    {/each}
  </div>
  {#each groups as group}
    {@const canPrepare = group.section !== 'Bottled Beverages'}
    <div class="bar"><strong>{group.category}</strong><small>{canPrepare ? group.items.length : 'View only'}</small></div>
    <div class="items">
      {#each group.items as item (item.name)}
        <div class="item">
          <button class="product" disabled={locked || waiting || !device || !email || !canPrepare} onclick={() => prepare(item.name, group.category)}>
            {#if item.image}<img src={item.image} loading="lazy" alt="" referrerpolicy="no-referrer" onerror={e => e.currentTarget.setAttribute("hidden", "")} />{/if}
            <span>{item.name}</span>
          </button>
          <button class="star" class:favorite={favorites.includes(item.name)} aria-pressed={favorites.includes(item.name)} aria-label={'Favorite ' + item.name} onclick={() => star(item.name)}><Icon name="star" size={20} /></button>
        </div>
      {/each}
    </div>
  {:else}
    <p>{filter === 'Favorites' && !favorites.length ? 'Tap a star to save a drink here.' : 'No matching drinks.'}</p>
  {/each}
</section>

<style>
  section { display:grid; gap:12px; min-width:0; padding:0 2px 28px; }
  .bar,.search,.filters,.item,.product,.star { display:flex; align-items:center; gap:10px; min-width:0; }
  .bar { justify-content:space-between; margin-top:6px; }
  .status { display:grid; gap:6px; padding:15px; background:var(--fill-2); border-radius:16px; }
  .status b { font-size:1.3rem; }
  small,.status span { color:var(--label-2); font-size:var(--fs-footnote); line-height:1.45; }
  progress { width:100%; accent-color:var(--accent); }
  .search { background:var(--fill-2); border-radius:13px; padding:0 12px; }
  input,button,select { border:0; font:inherit; color:inherit; background:transparent; cursor:pointer; }
  input { width:100%; min-width:0; height:44px; font-size:16px; cursor:text; }
  .filters { overflow:auto; scrollbar-width:none; gap:7px; padding-bottom:4px; }
  .filters button { white-space:nowrap; border-radius:24px; background:var(--fill-2); padding:10px 14px; font-size:var(--fs-subhead); }
  .filters .active { background:var(--label); color:var(--bg); }
  .items { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr)); gap:1px 16px; }
  .item { border-bottom:1px solid var(--separator); }
  .product { flex:1; text-align:left; min-height:72px; padding:8px 0; font-size:var(--fs-subhead); font-weight:500; }
  .product:disabled { cursor:default; }
  img { width:64px; height:64px; object-fit:cover; border-radius:14px; background:#fff; }
  .star { justify-content:center; width:44px; height:44px; color:var(--label-2); }
  .favorite { color:#dc9420; }
  .favorite :global(svg) { fill:currentColor; }
</style>
