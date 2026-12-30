<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import SwipeDelete from './media/camera/SwipeDelete.svelte';
  type Account = { email: string; password: string; first_name: string; last_name: string; birthday: string; created_at: string };
  type Latest = { account_email?: string; subject: string; from?: { name?: string; address?: string } | string; received_at?: string; verification_link?: string; text?: string };
  let { params: _params }: PageProps = $props();
  let firstName = $state('Tobin'); let lastName = $state('P'); let email = $state(''); let password = $state('Lmao123!'); let birthday = $state('2002-01-04');
  let accounts = $state<Account[]>([]); let selected = $state<Account | null>(null); let latest = $state<Latest | null>(null); let openAccount = $state<string | null>(null); let loading = $state(true); let signingUp = $state(false); let fetching = $state(false);
  async function load() { loading = true; try { const r = await api.get<{ accounts: Account[] }>('/coffeebean'); accounts = r.accounts ?? []; if (selected) selected = accounts.find((a) => a.email === selected?.email) ?? null; } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not load Coffee Bean accounts'); } finally { loading = false; } }
  async function signup() { signingUp = true; latest = null; try { const r = await api.post<{ account: Account }>('/coffeebean/signup', { first_name: firstName.trim(), last_name: lastName.trim(), email: email.trim() || undefined, password, birthday }); await load(); selected = r.account; email = ''; toast.success('Coffee Bean account created'); } catch (e) { toast.error(e instanceof Error ? e.message : 'Coffee Bean signup failed'); } finally { signingUp = false; } }
  async function showInbox(a: Account) { selected = a; fetching = true; latest = null; try { latest = await api.get<Latest>('/coffeebean/latest-email', { query: { email: a.email } }); toast.success('Inbox loaded'); } catch (e) { toast.error(e instanceof Error ? e.message : 'No email has arrived yet'); } finally { fetching = false; } }
  async function remove(a: Account) { try { await api.del(`/coffeebean/accounts/${encodeURIComponent(a.email)}`); accounts = accounts.filter((x) => x.email !== a.email); openAccount = null; if (selected?.email === a.email) { selected = null; latest = null; } toast.success('Coffee Bean account deleted and backed up'); } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not delete account'); } }
  function sender() { return typeof latest?.from === 'string' ? latest.from : latest?.from?.address || latest?.from?.name || 'Coffee Bean'; }
  $effect(() => { void load(); });
</script>
<Page title="Coffee Bean" subtitle="Create accounts and open each inbox" onrefresh={load}>
  <p class="intro">Accounts use cb3@domain and continue upward. DuckMail keeps the selected domain and automatically moves to another available domain when needed.</p>
  {#if accounts.length}
    <ListGroup header="Accounts">
      {#each accounts as a}
        <SwipeDelete label={a.email} onselect={() => showInbox(a)} ondelete={() => remove(a)} open={openAccount === a.email} onopenchange={(o) => (openAccount = o ? a.email : null)}><button class="account-row" class:selected={selected?.email === a.email}><strong>{a.email}</strong><span>{a.first_name} {a.last_name} · password {a.password}</span><em>Open account and inbox</em></button></SwipeDelete>
      {/each}
    </ListGroup>
  {/if}
  {#if selected}
    <ListGroup header="Account details"><div class="account"><strong>{selected.email}</strong><span>Email {selected.email}</span><span>Password {selected.password}</span><span>Birthday {selected.birthday}</span></div></ListGroup>
    {#if latest}<ListGroup header="Inbox"><div class="email"><strong>{latest.subject}</strong><span>From {sender()}{latest.received_at ? ` · ${new Date(latest.received_at).toLocaleString()}` : ''}</span>{#if latest.verification_link}<a class="verify" href={latest.verification_link} target="_blank" rel="noreferrer">Open verification link</a>{:else}<p>No verification link was found in this message.</p>{/if}</div></ListGroup>{/if}
    <div class="actions"><Button full icon="link" label="Refresh selected inbox" loading={fetching} onclick={() => showInbox(selected!)} /></div>
  {/if}
  <ListGroup header="Create account"><div class="field"><label for="first">First name</label><input id="first" bind:value={firstName} /></div><div class="field"><label for="last">Last name</label><input id="last" bind:value={lastName} /></div><div class="field"><label for="email">Email (optional)</label><input id="email" type="email" bind:value={email} placeholder="cb3@niceground.shop" /></div><div class="field"><label for="password">Password</label><input id="password" type="text" bind:value={password} /></div><div class="field"><label for="birthday">Birthday</label><input id="birthday" type="date" bind:value={birthday} /></div></ListGroup>
  <div class="actions"><Button full label="Create Coffee Bean account" loading={signingUp || loading} disabled={loading} onclick={signup} /></div>
</Page>
<style>
  .intro { color: var(--label-2); margin: 0 4px 16px; line-height: 1.45; }.field { display: flex; flex-direction: column; gap: 6px; padding: 14px 16px; border-bottom: 1px solid var(--separator); }.field:last-child { border-bottom: 0; }.field label { color: var(--label-2); font-size: var(--fs-footnote); }.field input { min-height: 40px; border: 1px solid var(--separator); border-radius: 10px; background: var(--fill-1); color: var(--label); padding: 0 10px; font: inherit; }.actions { display: grid; gap: 10px; margin: 4px; }.account, .email { display: grid; gap: 5px; padding: 14px 16px; }.account span, .email span, .email p { color: var(--label-2); font-size: var(--fs-subhead); margin: 0; }.verify, .account-row em { color: var(--accent); font-weight: var(--w-semibold); }.account-row { display: grid; width: 100%; gap: 5px; padding: 14px 16px; text-align: left; border: 0; border-bottom: 1px solid var(--separator); background: transparent; color: var(--label); font: inherit; }.account-row:last-child { border-bottom: 0; }.account-row span { color: var(--label-2); font-size: var(--fs-subhead); }.account-row em { font-size: var(--fs-footnote); font-style: normal; }.account-row.selected { background: var(--fill-1); }
</style>
