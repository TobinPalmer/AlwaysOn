<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import CoffeeMenu from './accounts/CoffeeMenu.svelte';
  let tab = $state<'menu' | 'accounts'>('menu');
  let orderEmail = $state(localStorage.getItem('ao.coffee.account') ?? '');
  import AccountRow from './accounts/AccountRow.svelte';
  type Account = { email: string; password: string; first_name: string; last_name: string; birthday: string; created_at: string; location_id?: number };
  type Store = { id: number; name: string; street: string; city: string; state: string; zip: string; phone?: string };
  type Status = { accounts: Account[]; locations?: Store[]; location?: Store };
  const defaultStore: Store = { id: 308877, name: 'Third St Promenade, Santa Monica', street: '1312 Third St Promenade', city: 'Santa Monica', state: 'CA', zip: '90401' };
  let shops = $state<Store[]>([defaultStore]);
  let storeId = $state(defaultStore.id);
  let store = $derived(shops.find((s) => s.id === storeId) ?? defaultStore);
  let { params: _params }: PageProps = $props();
  let firstName = $state('Tobin'); let lastName = $state('P'); let email = $state(''); let password = $state('Lmao123!'); let birthday = $state('2002-01-04');
  let accounts = $state<Account[]>([]); let selected = $state<Account | null>(null); let openAccount = $state<string | null>(null); let loading = $state(true); let signingUp = $state(false);
  async function load() { loading = true; try { const r = await api.get<Status>('/coffeebean'); accounts = r.accounts ?? []; if (!accounts.some(a => a.email === orderEmail)) orderEmail = accounts.at(-1)?.email ?? ''; if (r.locations?.length) shops = r.locations.some(s => s.id === defaultStore.id) ? r.locations : [defaultStore, ...r.locations]; if (!shops.some(s => s.id === storeId)) storeId = defaultStore.id; if (selected) selected = accounts.find((a) => a.email === selected?.email) ?? null; } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not load Coffee Bean accounts'); } finally { loading = false; } }
  async function signup() { signingUp = true; try { const r = await api.post<{ account: Account }>('/coffeebean/signup', { first_name: firstName.trim(), last_name: lastName.trim(), email: email.trim() || undefined, password, birthday, location_id: storeId }, { timeoutMs: 300000 }); await load(); selected = r.account; email = ''; toast.success('Coffee Bean account created'); } catch (e) { toast.error(e instanceof Error ? e.message : 'Coffee Bean signup failed'); } finally { signingUp = false; } }
  async function remove(a: Account) { try { await api.del(`/coffeebean/accounts/${encodeURIComponent(a.email)}`); accounts = accounts.filter((x) => x.email !== a.email); openAccount = null; if (selected?.email === a.email) { selected = null; } toast.success('Coffee Bean account deleted and backed up'); } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not delete account'); } }
  $effect(() => { void load(); });
</script>
<Page title="Coffee Bean" subtitle={store.name} onrefresh={load}>
  <div class="tabs">
    <Button label="Drinks" variant={tab === 'menu' ? 'filled' : 'gray'} onclick={() => tab = 'menu'} />
    <Button label="Accounts" variant={tab === 'accounts' ? 'filled' : 'gray'} onclick={() => tab = 'accounts'} />
  </div>
  <ListGroup header="Location">
    <div class="location">
      <label for="coffee-store">Coffee Bean store</label>
      <select id="coffee-store" bind:value={storeId} disabled={loading}>
        {#each shops as shop}<option value={shop.id}>{shop.name} · {shop.city}</option>{/each}
      </select>
      <strong>{store.street}, {store.city}, {store.state} {store.zip}</strong>
      {#if tab === 'menu' && accounts.length}
        <label for="order-account">Signed-in account</label>
        <select id="order-account" bind:value={orderEmail} onchange={e => localStorage.setItem('ao.coffee.account', e.currentTarget.value)}>
          {#each accounts as a}<option value={a.email}>{a.email}</option>{/each}
        </select>
      {/if}
    </div>
  </ListGroup>

  {#if tab === 'menu'}
    {#if !loading && !accounts.length}<p class="intro">Sign in under Accounts to prepare a drink.</p>{/if}
    <CoffeeMenu street={store.street} zip={store.zip} email={orderEmail} />
  {:else}
  <p class="intro">Select an account to order. Logging in with a different account signs the previous one out.</p>
  {#if accounts.length}
    <ListGroup header="Accounts">
      {#each accounts as a (a.email)}
        <AccountRow
          service="coffeebean"
          account={a}
          selected={selected?.email === a.email}
          onselect={() => { selected = selected?.email === a.email ? null : a; if (selected) { orderEmail = a.email; localStorage.setItem('ao.coffee.account', a.email); } }}
          ondelete={() => remove(a)}
          open={openAccount === a.email}
          onopenchange={(o) => (openAccount = o ? a.email : null)}
          location={`${store.name} · ${store.street}`}
          {store}
        />
      {/each}
    </ListGroup>
  {/if}

  <ListGroup header="Create account"><div class="field"><label for="first">First name</label><input id="first" bind:value={firstName} /></div><div class="field"><label for="last">Last name</label><input id="last" bind:value={lastName} /></div><div class="field"><label for="email">Email (optional)</label><input id="email" type="email" bind:value={email} placeholder="cb3@niceground.shop" /></div><div class="field"><label for="password">Password</label><input id="password" type="text" bind:value={password} /></div><div class="field"><label for="birthday">Birthday</label><input id="birthday" type="date" bind:value={birthday} /></div></ListGroup>
  <div class="actions"><Button full label="Create Coffee Bean account" loading={signingUp || loading} disabled={loading} onclick={signup} /></div>
  {/if}
</Page>
<style>
  .tabs { display:flex; gap:8px; margin-bottom:12px; }
  .location { display: grid; gap: 8px; padding: 14px 16px; }.location label { color: var(--label-2); font-size: var(--fs-footnote); }.location select { min-height: 44px; border: 1px solid var(--separator); border-radius: 10px; background: var(--fill-2); color: var(--label); padding: 0 10px; font: inherit; }
  .intro { color: var(--label-2); margin: 0 4px 16px; line-height: 1.45; }.field { display: flex; flex-direction: column; gap: 6px; padding: 14px 16px; border-bottom: 1px solid var(--separator); }.field:last-child { border-bottom: 0; }.field label { color: var(--label-2); font-size: var(--fs-footnote); }.field input { min-height: 40px; border: 1px solid var(--separator); border-radius: 10px; background: var(--fill-2); color: var(--label); padding: 0 10px; font: inherit; }.actions { display: grid; gap: 10px; margin: 4px; }
</style>
