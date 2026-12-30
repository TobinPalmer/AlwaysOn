<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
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
  type OrderResult = {
    status: 'ready' | 'submitted';
    submitted: boolean;
    account: string;
    item: string;
    reward: string;
    location: string;
    checkout_url: string;
    card: string;
    message: string;
  };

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
  let ordering = $state(false);
  let confirming = $state(false);
  let submitting = $state(false);
  let result = $state<OrderResult | null>(null);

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

  async function prepareOrder() {
    ordering = true;
    confirming = false;
    result = null;
    try {
      result = await api.post<OrderResult>('/saltstraw/order', { confirm: true, submit: false });
      toast.success('Scoop order prepared');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not prepare the order');
    } finally {
      ordering = false;
    }
  }

  async function submitOrder() {
    if (!result || result.status !== 'ready') return;
    submitting = true;
    try {
      result = await api.post<OrderResult>('/saltstraw/order', { confirm: true, submit: true });
      confirming = false;
      toast.success('Order handoff sent');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not send the order');
    } finally {
      submitting = false;
    }
  }

  $effect(() => {
    void load();
  });
</script>

<Page title="Salt & Straw" subtitle="Accounts, rewards, and Abbot Kinney scoop order" onrefresh={load}>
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
      <Button full label="Prepare full single scoop order" loading={ordering} onclick={prepareOrder} />
    </div>
  {/if}

  {#if result}
    <ListGroup header={result.status === 'submitted' ? 'Order sent' : 'Order ready'}>
      <div class="account order-summary">
        <strong>{result.message}</strong>
        <span>Payment method {result.card}</span>
        <span>{result.item} · {result.reward} · {result.location}</span>
        {#if result.status === 'ready'}
          <Button full label="Confirm order" onclick={() => (confirming = true)} disabled={confirming || submitting} />
        {:else}
          <a href={result.checkout_url} target="_blank" rel="noreferrer">Continue to Thanx checkout</a>
        {/if}
      </div>
    </ListGroup>
  {/if}

  {#if confirming && result?.status === 'ready'}
    <ListGroup header="Confirm order">
      <div class="hold-confirm">
        <strong>Hold to send the order</strong>
        <p>Keep holding for three seconds. Releasing early cancels the send.</p>
        <HoldButton
          full
          duration={3000}
          label="Hold to send order"
          holdingLabel="Keep holding…"
          icon="check"
          tone="accent"
          busy={submitting}
          onconfirm={submitOrder}
        />
        <Button full variant="plain" label="Cancel" onclick={() => (confirming = false)} disabled={submitting} />
      </div>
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
  .account, .email { display: grid; gap: 5px; padding: 14px 16px; }
  .account span, .email span, .email p { color: var(--label-2); font-size: var(--fs-subhead); margin: 0; }
  .account a, .account-row em { color: var(--accent); font-weight: var(--w-semibold); }
  .account-row { display: grid; width: 100%; gap: 5px; padding: 14px 16px; text-align: left; border: 0; border-bottom: 1px solid var(--separator); background: transparent; color: var(--label); font: inherit; }
  .account-row:last-child { border-bottom: 0; }
  .account-row span { color: var(--label-2); font-size: var(--fs-subhead); }
  .account-row em { font-size: var(--fs-footnote); font-style: normal; }
  .account-row.selected { background: var(--fill-1); }
  .order-summary { gap: 9px; }
  .hold-confirm { display: grid; gap: 12px; padding: 16px; }
  .hold-confirm p { color: var(--label-2); margin: 0; line-height: 1.4; }
</style>
