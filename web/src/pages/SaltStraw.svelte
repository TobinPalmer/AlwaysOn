<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import SwipeDelete from './media/camera/SwipeDelete.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PageProps } from '$lib/router/routes';

  type Account = { email: string; password: string; first_name: string; last_name: string; created_at: string };
  type Latest = { subject: string; text?: string; received_at?: string };
  type Status = {
    accounts: Account[];
    reward?: unknown;
    menu_url: string;
    location: { name: string; address: string };
  };
  const menuUrl = 'https://order.thanx.com/saltandstraw?location=12659';
  let flavors = $state<string[]>([]);
  let refreshing = $state(false);

  let { params: _params }: PageProps = $props();
  let firstName = $state('Tobin');
  let lastName = $state('P');
  let email = $state('');
  let password = $state('Lmao123!');
  let accounts = $state<Account[]>([]);
  let selected = $state<Account | null>(null);
  let openAccount = $state<string | null>(null);
  let status = $state<Status | null>(null);
  let latest = $state<Latest | null>(null);
  let loading = $state(true);
  let signingUp = $state(false);
  let fetching = $state(false);
  async function refreshMenu() {
    if (refreshing) return;
    refreshing = true;
    try {
      const menu = await api.get<{ best_sellers: string[] }>('/saltstraw/menu');
      flavors = menu.best_sellers;
    } catch {
      flavors = [];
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
      email = '';
      toast.success('Salt & Straw account created');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Salt & Straw signup failed');
    } finally {
      signingUp = false;
    }
  }

  async function inbox(a: Account) {
    selected = a;
    fetching = true;
    latest = null;
    try {
      latest = await api.get<Latest>('/saltstraw/latest-email', { query: { email: a.email } });
      toast.success('Inbox loaded');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No email has arrived yet');
    } finally {
      fetching = false;
    }
  }

  async function remove(a: Account) {
    try {
      await api.del(`/saltstraw/accounts/${encodeURIComponent(a.email)}`);
      accounts = accounts.filter((x) => x.email !== a.email);
      openAccount = null;
      if (selected?.email === a.email) {
        selected = null;
        latest = null;
      }
      toast.success('Salt & Straw account deleted and backed up');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not delete account');
    }
  }

  onMount(() => { void refresh(); });
</script>

<Page title="Salt & Straw" subtitle="Abbot Kinney" onrefresh={refresh}>
  <ListGroup header="Pickup">
    <div class="account pickup">
      <strong>1357 Abbot Kinney Blvd, Venice</strong>
      {#if flavors.length}
        <span>Salt & Straw best sellers</span>
        <ul>
          {#each flavors as flavor}
            <li>{flavor}</li>
          {/each}
        </ul>
      {:else if refreshing}
        <span>Loading featured flavors…</span>
      {:else}
        <span>Flavor preview unavailable. Open the shop menu for today’s selection.</span>
      {/if}
      <a href={menuUrl} target="_blank" rel="noopener noreferrer">View live menu and order ↗</a>
      <span>Check availability and prices on Thanx. Sign in there to use a saved card if available, then review the total and confirm payment.</span>
    </div>
  </ListGroup>

  <p class="intro">
    Accounts use salt3@domain and continue upward. DuckMail keeps the selected domain and moves to another available domain automatically.
  </p>

  {#if accounts.length}
    <ListGroup header="Accounts">
      {#each accounts as a}
        <SwipeDelete
          label={a.email}
          onselect={() => inbox(a)}
          ondelete={() => remove(a)}
          open={openAccount === a.email}
          onopenchange={(o) => (openAccount = o ? a.email : null)}
        >
          <button class="account-row" class:selected={selected?.email === a.email}>
            <strong>{a.email}</strong>
            <span>{a.first_name} {a.last_name} · password {a.password}</span>
            <em>Open account, reward, and inbox</em>
          </button>
        </SwipeDelete>
      {/each}
    </ListGroup>
  {/if}

  {#if selected}
    <ListGroup header="Account details">
      <div class="account">
        <strong>{selected.email}</strong>
        <span>Password {selected.password}</span>
        <span>{status?.location.name} · {status?.location.address}</span>
      </div>
    </ListGroup>

    {#if latest}
      <ListGroup header="Inbox">
        <div class="email">
          <strong>{latest.subject}</strong>
          <span>{latest.received_at ? new Date(latest.received_at).toLocaleString() : ''}</span>
          <p>{latest.text}</p>
        </div>
      </ListGroup>
    {/if}

    <div class="actions">
      <Button full icon="link" label="Refresh selected inbox" loading={fetching} onclick={() => inbox(selected!)} />
    </div>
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
  .account, .email { display: grid; gap: 5px; padding: 14px 16px; }
  .account span, .email span, .email p { color: var(--label-2); font-size: var(--fs-subhead); margin: 0; }
  .account a, .account-row em { color: var(--accent); font-weight: var(--w-semibold); }
  .account-row { display: grid; width: 100%; gap: 5px; padding: 14px 16px; text-align: left; border: 0; border-bottom: 1px solid var(--separator); background: transparent; color: var(--label); font: inherit; }
  .account-row:last-child { border-bottom: 0; }
  .account-row span { color: var(--label-2); font-size: var(--fs-subhead); }
  .account-row em { font-size: var(--fs-footnote); font-style: normal; }
  .account-row.selected { background: var(--fill-1); }
  .pickup { gap: 10px; }
  .pickup ul { margin: 0; padding-left: 20px; line-height: 1.6; text-transform: capitalize; }
  .pickup a { background: var(--accent); color: white; padding: 14px; border-radius: 12px; text-align: center; text-decoration: none; }
</style>
