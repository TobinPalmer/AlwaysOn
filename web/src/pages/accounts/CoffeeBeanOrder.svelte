<script lang="ts">
  import { onMount } from 'svelte';
  import Button from '$lib/ui/Button.svelte';
  import { api } from '$lib/core/api';

  type Device = { id: string; name: string };
  type Reward = { available: boolean | null; detail?: string };
  let { email, store }: { email: string; store?: { street: string; zip: string } } = $props();
  let devices = $state<Device[]>([]);
  let device = $state('');
  let busy = $state('Finding Android devices…');
  let message = $state('');
  let reward = $state<Reward>();
  let visible = $state(false);
  let frame = $state('');
  let path = $derived('/android/instances/' + device);
  let start: { x: number; y: number; pointer: number } | undefined;

  onMount(() => {
    api.get<{ instances: Device[] }>('/android/instances').then(({ instances }) => {
      devices = instances;
      device = instances[0]?.id ?? '';
      if (!device) message = 'Set up an Android emulator with Coffee Bean installed on this computer.';
    }).catch(e => message = e.message).finally(() => busy = '');
  });

  $effect(() => {
    if (!visible || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const url = path + '/screenshot';
    async function refresh() {
      try {
        if (document.hidden || start) return;
        const response = await api.get<Response>(url, { raw: true, retries: 0, signal: controller.signal, query: { t: Date.now() } });
        const blob = await response.blob();
        if (controller.signal.aborted || start) return;
        if (frame) URL.revokeObjectURL(frame);
        frame = URL.createObjectURL(blob);
      } catch {
        if (!controller.signal.aborted) message = 'Screen unavailable. Check the Android connection.';
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 1300);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  });

  onMount(() => () => { if (frame) URL.revokeObjectURL(frame); });

  type Cart = {
    store: string; ready: string; subtotal: string; review: string; applied?: boolean; rewards: string;
    items: { name: string; size: string; price: string }[];
  };
  type Result = {
    error?: string; reward?: Reward; confirmChange?: boolean; category?: string;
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
    if (frame) URL.revokeObjectURL(frame);
    frame = '';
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
        message = 'Review Coffee Bean’s checkout screen below. Complete any remaining steps there.';
      }
    } catch (e) {
      issue = true;
      message = e instanceof Error ? e.message : 'Could not control Coffee Bean.';
    } finally { busy = ''; }
  }

  async function input(body: object) {
    if (busy) return;
    busy = 'Updating…';
    try {
      await api.post(path + '/input', body);
      await new Promise(resolve => setTimeout(resolve, 350));
      message = '';
    } catch (e) { message = e instanceof Error ? e.message : 'Touch failed'; }
    finally { busy = ''; }
  }

  function point(event: PointerEvent) {
    const img = event.currentTarget as HTMLImageElement;
    const rect = img.getBoundingClientRect();
    return {
      x: Math.round((event.clientX - rect.left) * img.naturalWidth / rect.width),
      y: Math.round((event.clientY - rect.top) * img.naturalHeight / rect.height),
      pointer: event.pointerId
    };
  }
  function down(e: PointerEvent) {
    if (busy || !e.isPrimary) return;
    (e.currentTarget as HTMLImageElement).setPointerCapture(e.pointerId);
    start = point(e);
  }
  function up(e: PointerEvent) {
    if (!start || start.pointer !== e.pointerId) return;
    const { x, y } = start;
    start = undefined;
    const end = point(e);
    void input(Math.hypot(end.x-x, end.y-y) > 20
      ? { kind: 'swipe', x, y, end_x: end.x, end_y: end.y, ms: 460 }
      : { kind: 'tap', x, y });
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
  {#if visible && frame}
    <img src={frame} draggable="false" alt="Live Coffee Bean app" onpointerdown={down} onpointerup={up} onpointercancel={() => start = undefined} />
    <div class="controls">
      <Button size="sm" label="Back" variant="gray" disabled={!!busy} onclick={() => input({ kind: 'key', key: 'BACK' })} />
      <Button size="sm" label="Type" variant="gray" disabled={!!busy} onclick={() => { const text = window.prompt('Enter text for Android'); if (text) void input({ kind: 'text', text }); }} />
    </div>
  {/if}
</section>

<style>
  section, .basket { display: grid; gap: 12px; padding: 16px; border-top: 1px solid var(--separator); }
  .controls, .line { display: flex; align-items: center; gap: 8px; }
  .controls { flex-wrap: wrap; }
  .line { justify-content: space-between; }
  .reward, .basket, .drinks { border-radius: 12px; background: var(--fill-1); padding: 12px; font-size: var(--fs-subhead); }
  .drinks { padding: 0; overflow: hidden; }
  .drinks button { width: 100%; font: inherit; text-align: left; background: transparent; border: 0; color: var(--label); padding: 14px 12px; cursor: pointer; }
  .drinks button + button, .total { border-top: 1px solid var(--separator); }
  .total { padding-top: 12px; }
  .drinks b { color: var(--accent); white-space: nowrap; }
  .drinks button:disabled { opacity: .55; }
  small { display: block; color: var(--label-2); font-size: var(--fs-footnote); line-height: 1.4; }
  .issue { color: var(--red, #d34c45); }
  img { width: min(100%, 34svh); justify-self: center; border-radius: 12px; touch-action: none; user-select: none; -webkit-touch-callout: none; }
</style>
