<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import { deleteAccount } from './accounts/accountApi';
  import AccountRow from './accounts/AccountRow.svelte';
  import Signup from './accounts/Signup.svelte';

  let { params: _params }: PageProps = $props();
  type Account = { email: string; password: string; first_name: string; last_name: string; birthday: string };
  type Status = { accounts: Account[]; total_created: number; domain: string; next_number: number };
  let status = $state<Status>();
  let accounts = $derived(status?.accounts.slice().reverse() ?? []);
  let selected = $state<string | null>(null);
  let fresh = $state('');
  let open = $state('');
  let loading = $state(true);
  let saving = $state(false);
  let failed = $state(false);
  let revision = $state(0);

  async function load() {
    if (saving) return;
    loading = true;
    try {
      status = await api.get<Status>('/coffeebean');
      failed = false;
      revision++;
      if (!status.accounts.some(a => a.email === selected)) selected = status.accounts.at(-1)?.email ?? null;
    } catch {
      failed = true;
    } finally { loading = false; }
  }

  async function signup(details: object) {
    saving = true;
    try {
      const { account, domain, next_number } = await api.post<{ account: Account; domain: string; next_number: number }>(
        '/coffeebean/signup', details, { timeoutMs: 300000 }
      );
      if (status) {
        status.accounts.push(account);
        status.total_created = (status.total_created ?? status.accounts.length - 1) + 1;
        status.domain = domain;
        status.next_number = next_number;
      }
      selected = fresh = account.email;
      open = '';
      toast.success('Account created. Check your inbox below.');
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not create an account');
      return false;
    } finally { saving = false; }
  }

  async function remove(email: string) {
    try {
      await deleteAccount('coffeebean', email);
      if (status) status.accounts = status.accounts.filter(a => a.email !== email);
      if (selected === email) selected = null;
      open = '';
      toast.success('Account moved to backup');
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not remove account'); }
  }
  onMount(() => { void load(); });
</script>

<Page title="Coffee Bean" onrefresh={load}>
  {#snippet actions()}<Button round icon="chart" label="View stats" to="stats" />{/snippet}
  <Signup coffee busy={saving} disabled={loading || !status} submit={signup} domain={status?.domain} next={status?.next_number} />
  {#if failed}
    <div class="line" role="status">Couldn’t load accounts. <Button size="sm" label="Retry" onclick={load} /></div>
  {:else if status}
    <div class="line">
      <h2>Accounts</h2>
      <Button size="sm" variant="plain" to="stats" label={`${status.total_created ?? accounts.length} created`} />
    </div>
    {#if accounts.length}
      <ListGroup>
        {#each accounts as account (account.email)}
          <AccountRow service="coffeebean" {account}
            selected={selected === account.email} open={open === account.email}
            onopenchange={v => open = v ? account.email : ''}
            onselect={() => selected = selected === account.email ? null : account.email}
            ondelete={() => remove(account.email)}
            waiting={fresh === account.email} {revision} />
        {/each}
      </ListGroup>
    {:else}
      <p>Your new inbox and verification link will appear here.</p>
    {/if}
  {/if}
</Page>

<style>
  .line { display:flex; justify-content:space-between; align-items:center; margin:4px 4px 6px; min-height:44px; }
  h2 { font-size:var(--fs-title3); letter-spacing:-.02em; }
  p { color:var(--label-2); margin:4px; line-height:1.45; font-size:var(--fs-subhead); }
</style>
