<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import AccountRow from './accounts/AccountRow.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import AndroidScreen from './android/AndroidScreen.svelte';
  import { devices, type Device } from './android/device';
  import type { PageProps } from '$lib/router/routes';

  type Account = { cart_linked?: boolean; email: string; password: string; first_name: string; last_name: string; created_at: string };
  type Status = {
    accounts: Account[];
    reward?: unknown;
    menu_url: string;
    location: { name: string; address: string };
  };
  const menuUrl = 'https://order.thanx.com/saltandstraw?location=12659';
  type Option = { id: number; name: string; price: number; max_quantity: number | null };
  type Group = { id: number; name: string; options: Option[]; min_selections: number; max_selections: number | null };
  type Scoop = { id: number; name: string; price: number; groups: Group[] };
  let scoops = $state<Scoop[]>([]);
  let index = $state(0);
  let scoop = $derived(scoops[index]);
  let picks = $state<number[]>([]);
  let accounts = $state<Account[]>([]);
  let cartEmail = $state('');
  let cartId = $state('');
  let linked = $derived(accounts.find(a => a.email === cartEmail)?.cart_linked);
  let adding = $state(false);
  let message = $state('');
  const money = (price: number) => '$' + price.toFixed(2);
  const count = (id: number) => picks.filter(p => p === id).length;
  const size = (g: Group) => g.options.reduce((n, o) => n + count(o.id), 0);
  let chosen = $derived(scoop?.groups.flatMap(g => g.options.filter(o => count(o.id))) ?? []);
  let price = $derived(chosen.reduce((n, o) => n + Math.round(o.price * 100) * count(o.id), Math.round((scoop?.price ?? 0) * 100)));
  let complete = $derived(scoop?.groups.every(g => size(g) >= g.min_selections && size(g) <= (g.max_selections ?? Infinity)));

  function choose(g: Group, o: Option, quantity: number) {
    message = '';
    picks = picks.filter(id => g.max_selections === 1 ? !g.options.some(x => x.id === id) : id !== o.id);
    picks.push(...Array(quantity).fill(o.id));
  }

  async function add() {
    if (adding || !complete || !cartEmail) return;
    adding = true;
    message = '';
    try {
      const result = await api.post<{ confirmed: boolean; validated: boolean; total: number | null }>('/saltstraw/cart/items', {
        email: cartEmail, cart_id: cartId.trim(), item_id: scoop.id, options: picks, price_cents: price
      }, { timeoutMs: 55000 });
      message = result.validated
        ? 'Added and validated.' + (result.total == null ? '' : ' Cart total ' + money(result.total))
        : result.confirmed ? 'Added to your cart. Check pickup availability on Thanx.'
        : 'Item sent. Check your cart on Thanx before adding anything else.';
      const account = accounts.find(a => a.email === cartEmail);
      if (account) account.cart_linked = true;
      cartId = '';
      picks = [];
    } catch (e) {
      message = (e instanceof Error ? e.message : 'Could not confirm item.') + ' Check Thanx before retrying.';
    } finally {
      adding = false;
    }
  }
  let refreshing = $state(false);

  let { params: _params }: PageProps = $props();
  let firstName = $state('Tobin');
  let lastName = $state('P');
  let email = $state('');
  let password = $state('Lmao123!');
  let selected = $state<Account | null>(null);
  let openAccount = $state<string | null>(null);
  let status = $state<Status | null>(null);

  let loading = $state(true);
  let signingUp = $state(false);
  type AndroidInstance = { id: string; name: string; running: boolean };
  let androidInstances = $state<(AndroidInstance & Device)[]>([]);
  let activeDevice = $state<Device | null>(null);
  let resetDevice = $state('');
  let resetting = $state(false);

  async function refreshMenu() {
    if (refreshing || adding) return;
    picks = [];
    index = 0;
    message = "";
    refreshing = true;
    try {
      const menu = await api.get<{ scoops: Scoop[] }>('/saltstraw/menu');
      scoops = menu.scoops ?? [];
    } catch {
      scoops = [];
    } finally {
      refreshing = false;
    }
  }

  async function refresh() {
    await Promise.all([load(), refreshMenu()]);
  }

  async function load() {
    loading = true;
    try {
      status = await api.get<Status>('/saltstraw');
      accounts = status.accounts ?? [];
      if (selected) selected = accounts.find((a) => a.email === selected?.email) ?? null;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load Salt & Straw accounts');
    } finally {
      loading = false;
    }
  }

  async function signup() {
    signingUp = true;
    try {
      const r = await api.post<{ account: Account }>('/saltstraw/signup', {
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        email: email.trim() || undefined,
        password,
      });
      await load();
      selected = r.account;
      const device = androidInstances[0];
      if (device) {
        try {
          activeDevice = await api.post<Device>('/android/instances/' + device.id + '/start', {}, { timeoutMs: 150000 });
        } catch { activeDevice = device; }
      }
      email = '';
      toast.success('Salt & Straw account created');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Salt & Straw signup failed');
    } finally {
      signingUp = false;
    }
  }

  async function remove(a: Account) {
    try {
      await api.del(`/saltstraw/accounts/${encodeURIComponent(a.email)}`);
      accounts = accounts.filter((x) => x.email !== a.email);
      openAccount = null;
      if (selected?.email === a.email) {
        selected = null;
      }
      toast.success('Salt & Straw account deleted and backed up');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not delete account');
    }
  }

  async function resetAfterOrder() {
    if (!resetDevice || !window.confirm('Confirm that you placed the Salt & Straw order. Reset this emulator now?')) return;
    resetting = true;
    try {
      await api.post(`/android/instances/${resetDevice}/reset`, { confirmation: 'RESET_DEVICE_DATA' }, { timeoutMs: 300000 });
      toast.success('Salt & Straw emulator reset and ready for the next order');
      activeDevice = null;
      await loadDevices();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not reset the Salt & Straw emulator'); }
    finally { resetting = false; }
  }
  async function loadDevices() {
    try { androidInstances = await devices(); if (!resetDevice) resetDevice = androidInstances[0]?.id ?? ''; }
    catch { androidInstances = []; }
  }

  onMount(() => { void refresh(); void loadDevices(); });
</script>

<Page title="Salt & Straw" subtitle="Abbot Kinney" onrefresh={refresh}>
  <ListGroup header="Pickup">
    <div class="account pickup">
      <strong>1357 Abbot Kinney Blvd, Venice</strong>
      {#if refreshing}
        <span>Loading pickup flavors…</span>
      {:else if scoop}
        <label>Scoop
          <select bind:value={index} disabled={adding} onchange={() => { picks = []; message = ''; }}>
            {#each scoops as item, i}
              <option value={i}>{item.name} · {money(item.price)}</option>
            {/each}
          </select>
        </label>
        {#each scoop.groups as g (g.id)}
          {@const full = size(g) >= (g.max_selections ?? Infinity)}
          <fieldset disabled={adding}>
            <legend>{g.name}</legend>
            <span>{g.min_selections ? 'Choose ' + g.min_selections : 'Optional'}{g.max_selections && g.max_selections !== g.min_selections ? ' to ' + g.max_selections : ''}</span>
            {#each g.options as o (o.id)}
              <label class="choice">
                {#if (o.max_quantity ?? 1) > 1}
                  <select aria-label={o.name} value={count(o.id)} onchange={e => choose(g, o, Number(e.currentTarget.value))}>
                    {#each Array((o.max_quantity ?? 1) + 1) as _, n}
                      <option value={n} disabled={size(g) - count(o.id) + n > (g.max_selections ?? Infinity)}>{n}</option>
                    {/each}
                  </select>
                {:else if g.max_selections === 1}
                  <input type="radio" name={String(g.id)} checked={!!count(o.id)} onchange={() => choose(g, o, 1)} />
                {:else}
                  <input type="checkbox" checked={!!count(o.id)} disabled={full && !count(o.id)} onchange={e => choose(g, o, +e.currentTarget.checked)} />
                {/if}
                {o.name}
                {#if o.price}<span>+{money(o.price)}</span>{/if}
              </label>
            {/each}
          </fieldset>
        {/each}
        <strong>{scoop.name} · {money(price / 100)}</strong>
        <span>{chosen.map(o => (count(o.id) > 1 ? count(o.id) + ' × ' : '') + o.name).join(' · ')}</span>
        {#if accounts.length}
          <label>Thanx account
            <select bind:value={cartEmail} disabled={adding} onchange={() => { cartId = ''; message = ''; }}>
              <option value="">Select an account</option>
              {#each accounts as account}<option value={account.email}>{account.email}</option>{/each}
            </select>
          </label>
          {#if cartEmail}
            <span>{linked ? 'Using the saved pickup cart for this account.' : 'AlwaysOn will look for a pending cart. Some phone carts need to be linked once.'}</span>
            <label>{linked ? 'Use a different cart ID' : 'Phone cart ID (optional)'}
              <input placeholder={linked ? 'Leave blank for saved cart' : 'Look up on Thanx'} bind:value={cartId} disabled={adding} />
            </label>
          {/if}
          <Button full label="Add to existing cart" disabled={adding || !complete || !accounts.some(a => a.email === cartEmail)} loading={adding} onclick={add} />
          <span role="status">{message}</span>
        {/if}
        <span>Adding requires an existing Abbot Kinney cart on the same account. Review your cart and confirm payment on Thanx.</span>
      {:else}
        <span>Pickup menu unavailable.</span>
        <Button label="Retry" onclick={refreshMenu} />
      {/if}
      <a href={menuUrl} target="_blank" rel="noopener noreferrer">Open Thanx ↗</a>
    </div>
  </ListGroup>

  <p class="intro">
    Accounts use salt3@domain and continue upward. DuckMail keeps the selected domain and moves to another available domain automatically.
  </p>

  {#if activeDevice}
    <ListGroup header="Salt & Straw app">
      <div class="account pickup">
        <span>Account created. Finish the email sign-in in this app, then place your order there.</span>
        <AndroidScreen device={activeDevice} email={selected?.email} reset={() => resetAfterOrder()} />
      </div>
    </ListGroup>
  {/if}

  {#if androidInstances.length}
    <ListGroup header="After checkout">
      <div class="account pickup">
        <span>Open Thanx, review the cart, and press its final order button yourself. After the order is confirmed, reset the emulator to remove its account and order data.</span>
        <select bind:value={resetDevice} aria-label="Salt & Straw emulator">
          {#each androidInstances as device}<option value={device.id}>{device.name} · {device.running ? 'online' : 'offline'}</option>{/each}
        </select>
        <Button full label="Order confirmed — reset emulator" variant="destructive" loading={resetting} disabled={!resetDevice} onclick={resetAfterOrder} />
      </div>
    </ListGroup>
  {/if}

  {#if accounts.length}
    <ListGroup header="Accounts">
      {#each accounts as a (a.email)}
        <AccountRow
          service="saltstraw"
          account={a}
          selected={selected?.email === a.email}
          onselect={() => selected = selected?.email === a.email ? null : a}
          ondelete={() => remove(a)}
          open={openAccount === a.email}
          onopenchange={(o) => (openAccount = o ? a.email : null)}
          location={status ? `${status.location.name} · ${status.location.address}` : undefined}
        />
      {/each}
    </ListGroup>
  {/if}

  <ListGroup header="Create account">
    <div class="field"><label for="first">First name</label><input id="first" bind:value={firstName} /></div>
    <div class="field"><label for="last">Last name</label><input id="last" bind:value={lastName} /></div>
    <div class="field"><label for="email">Email (optional)</label><input id="email" type="email" bind:value={email} placeholder="salt3@niceground.shop" /></div>
    <div class="field"><label for="password">Password</label><input id="password" type="text" bind:value={password} /></div>
  </ListGroup>

  <div class="actions">
    <Button full label="Create Salt & Straw account" loading={signingUp || loading} disabled={loading} onclick={signup} />
  </div>
</Page>

<style>
  .intro { color: var(--label-2); margin: 0 4px 16px; line-height: 1.45; }
  .field { display: flex; flex-direction: column; gap: 6px; padding: 14px 16px; border-bottom: 1px solid var(--separator); }
  .field:last-child { border-bottom: 0; }
  .field label { color: var(--label-2); font-size: var(--fs-footnote); }
  .field input { min-height: 40px; border: 1px solid var(--separator); border-radius: 10px; background: var(--fill-1); color: var(--label); padding: 0 10px; font: inherit; }
  .actions { display: grid; gap: 10px; margin: 4px; }
  .account { display: grid; gap: 5px; padding: 14px 16px; }
  .account span { color: var(--label-2); font-size: var(--fs-subhead); margin: 0; }
  .account a { color: var(--accent); font-weight: var(--w-semibold); }
  .pickup { gap: 10px; }
  .pickup { grid-template-columns: minmax(0, 1fr); }
  .pickup fieldset { min-width: 0; border: 0; margin: 8px 0; padding: 0; }
  .pickup legend { font-weight: var(--w-semibold); padding: 0; }
  .pickup select, .pickup input:not([type]) { display: block; width: 100%; min-height: 44px; border: 1px solid var(--separator); background: var(--fill-1); color: var(--label); border-radius: 10px; padding: 6px; font: inherit; }
  .choice { display: flex; align-items: center; gap: 10px; min-height: 44px; border-bottom: 1px solid var(--separator); }
  .choice input { accent-color: var(--accent); width: 19px; height: 19px; flex-shrink: 0; }
  .choice select { width: auto; }
  .choice span { margin-left: auto; }
  .pickup a { background: var(--accent); color: white; padding: 14px; border-radius: 12px; text-align: center; text-decoration: none; }
</style>
