<script lang="ts">
  import { onMount } from 'svelte';
  import Button from '$lib/ui/Button.svelte';
  import { api } from '$lib/core/api';

  import CoffeeScreen from './CoffeeScreen.svelte';
  import { remember } from './coffee-cache';
  type Device = { id: string; name: string };
  type Reward = { available: boolean | null; detail?: string };
  let { email, store }: { email: string; store?: { street: string; zip: string } } = $props();
  let devices = $state<Device[]>([]);
  let device = $state('');
  let busy = $state('Finding Android devices…');
  let message = $state('');
  let reward = $state<Reward>();
  let visible = $state(false);
  onMount(() => {
    api.get<{ instances: Device[] }>('/android/instances').then(({ instances }) => {
      devices = instances;
      device = instances[0]?.id ?? '';
      if (!device) message = 'Set up an Android emulator with Coffee Bean installed on this computer.';
    }).catch(e => message = e.message).finally(() => busy = '');
  });

  type Cart = {
    store: string; ready: string; subtotal: string; review: string; applied?: boolean; rewards: string;
    items: { name: string; size: string; price: string }[];
  };
  type Result = {
    total?: string; error?: string; reward?: Reward; confirmChange?: boolean; category?: string;
    categories?: string[]; drinks?: string[]; cart?: Cart; checkout?: boolean;
  };
  const progress = {
    connect: 'Signing in, checking rewards and opening pickup…',
    browse: 'Loading drinks…', more: 'Loading more drinks…',
    regular: 'Adding a regular drink and checking the cart…',
    cart: 'Reading your cart…', apply: 'Checking the discount…', checkout: 'Opening checkout…'
  };
  let category = $state('');
  let categories = $state<string[]>([]);
  let drinks = $state<string[]>([]);
  let cart = $state<Cart>();
  let connected = $state(false);
  let checkout = $state(false);
  let issue = $state(false);

  function reset() {
    reward = undefined;
    connected = checkout = visible = issue = false;
    cart = undefined;
    message = category = '';
    drinks = [];
    categories = [];
  }

  async function run(action: keyof typeof progress, drink = '', group = category) {
    if (busy || !device) return;
    if (action === 'checkout' && (!cart || !window.confirm('Continue to Coffee Bean checkout at ' + cart.store + '? Subtotal ' + cart.subtotal + '.'))) return;
    if (action === 'connect') reset();
    busy = progress[action];
    message = '';
    issue = false;
    const body = { action, device, email, drink, category: group, street: store?.street ?? '', zip: store?.zip ?? '', review: cart?.review ?? '' };
    const send = (clear = false) => api.post<Result>('/coffeebean/apk', { ...body, clear }, { timeoutMs: 630000 });
    try {
      let result = await send();
      if (result.confirmChange) {
        if (!window.confirm('Coffee Bean will clear the previous store’s basket. Switch stores?')) {
          message = 'Store change cancelled.';
          return;
        }
        result = await send(true);
      }
      if (result.reward) reward = result.reward;
      if (result.error || result.confirmChange) throw new Error(result.error || 'Unable to switch stores.');
      if (result.drinks) {
        remember(store?.street ?? '', result.category ?? '', result.drinks, action === 'connect');
        connected = true;
        if (action === 'more' && drinks.join('|') === result.drinks.join('|')) message = 'End of this category. Select a category to start again.';
        drinks = result.drinks;
        category = result.category ?? '';
        if (result.categories?.length) categories = result.categories;
        cart = undefined;
      }
      if (result.cart) cart = result.cart;
      if (result.checkout) {
        checkout = true;
        connected = false;
        visible = true;
        message = 'Order total ' + result.total + '. Review in Coffee Bean. Nothing was submitted.';
      }
    } catch (e) {
      issue = true;
      message = e instanceof Error ? e.message : 'Could not control Coffee Bean.';
    } finally { busy = ''; }
  }

</script>

<section aria-label="Coffee Bean pickup">
  <div class="line"><strong>Order pickup</strong>
    <Button size="sm" variant="plain" label={visible ? 'Hide screen' : 'Debug screen'} disabled={!device || !!busy} onclick={() => visible = !visible} />
  </div>
  {#if devices.length > 1}
    <select aria-label="Android device" bind:value={device} disabled={!!busy} onchange={reset}>
      {#each devices as d}<option value={d.id}>{d.name}</option>{/each}
    </select>
  {/if}
  {#if !checkout}
    <Button size="sm" full={!connected} variant={connected ? 'gray' : 'filled'} label={connected ? 'Reload store & rewards' : 'Log in'} disabled={!device || !!busy} onclick={() => run('connect')} />
  {/if}
  {#if reward && !checkout}
    <div class="reward">
      <div class="line"><b>Free regular drink</b>
        <span>{cart?.applied ? 'Applied' : reward.available === true ? 'Available' : reward.available === false ? 'None available' : 'Unconfirmed'}</span>
      </div>
      {#if reward.detail}<small>{reward.detail}</small>{/if}
    </div>
  {/if}
  {#if busy || message}<small class:issue role="status">{busy || message}</small>{/if}
  {#if connected && cart}
    <div class="basket">
      <strong>{cart.store}</strong>
      <small>{cart.ready}</small>
      {#each cart.items as item}
        <div class="line"><span>{item.name}<small>{item.size}</small></span><b>{item.price}</b></div>
      {/each}
      <div class="line total">Subtotal <strong>{cart.subtotal}</strong></div>
    </div>
    <div class="controls">
      <Button size="sm" variant="gray" label="Add another" disabled={!!busy} onclick={() => run('browse')} />
      <Button size="sm" variant="tinted" label={cart.applied ? 'Reward applied' : 'Apply reward'} disabled={!!busy || cart.applied || cart.rewards === '0'} onclick={() => run('apply')} />
    </div>
    {#if issue}
      <Button size="sm" variant="gray" label="Refresh cart" disabled={!!busy} onclick={() => run('cart')} />
    {/if}
    <Button full label="Checkout" disabled={!!busy || issue} onclick={() => run('checkout')} />
  {:else if connected}
    <div class="line"><strong>Regular drinks</strong>
      <Button size="sm" variant="plain" label="View cart" disabled={!!busy} onclick={() => run('cart')} />
    </div>
    <div class="controls">
      {#each categories as group}
        <Button size="sm" variant={group === category ? 'filled' : 'gray'} label={group} disabled={!!busy} onclick={() => run('browse', '', group)} />
      {/each}
    </div>
    <div class="drinks">
      {#each drinks as drink}
        <button class="line" disabled={!!busy} onclick={() => run('regular', drink)}>
          <span>{drink}</span><b>+ Add</b>
        </button>
      {/each}
    </div>
    <Button size="sm" variant="tinted" label="More drinks" disabled={!!busy} onclick={() => run('more')} />
  {/if}
  {#if visible && !busy}<CoffeeScreen {device} />{/if}
</section>

<style>
  section, .basket { display: grid; gap: 12px; padding: 16px; border-top: 1px solid var(--separator); }
  .controls, .line { display: flex; align-items: center; gap: 8px; }
  .controls { flex-wrap: wrap; }
  .line { justify-content: space-between; }
  .reward, .basket, .drinks { border-radius: 12px; background: var(--fill-2); padding: 12px; font-size: var(--fs-subhead); }
  .drinks { padding: 0; overflow: hidden; }
  .drinks button { width: 100%; font: inherit; text-align: left; background: transparent; border: 0; color: var(--label); padding: 14px 12px; cursor: pointer; }
  .drinks button + button, .total { border-top: 1px solid var(--separator); }
  .total { padding-top: 12px; }
  .drinks b { color: var(--accent); white-space: nowrap; }
  .drinks button:disabled { opacity: .55; }
  small { display: block; color: var(--label-2); font-size: var(--fs-footnote); line-height: 1.4; }
  .issue { color: var(--red, #d34c45); }
</style>
