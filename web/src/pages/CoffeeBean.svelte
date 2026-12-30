<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PageProps } from '$lib/router/routes';

  type Account = { email: string; first_name: string; last_name: string; birthday: string; created_at: string };
  type Latest = { subject: string; from?: { name?: string; address?: string } | string; received_at?: string; verification_link?: string; text?: string };
  let { params: _params }: PageProps = $props();
  let firstName = $state('Tobin');
  let lastName = $state('P');
  let email = $state('');
  let password = $state('Use-a-unique-test-password-123!');
  let birthday = $state('2002-01-04');
  let account = $state<Account | null>(null);
  let latest = $state<Latest | null>(null);
  let loading = $state(true);
  let signingUp = $state(false);
  let fetching = $state(false);

  async function load() {
    loading = true;
    try { account = (await api.get<{ account: Account | null }>('/coffeebean')).account; }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Could not load Coffee Bean status'); }
    finally { loading = false; }
  }
  async function signup() {
    signingUp = true; latest = null;
    try {
      const r = await api.post<{ account: Account }>('/coffeebean/signup', { first_name: firstName.trim(), last_name: lastName.trim(), email: email.trim() || undefined, password, birthday });
      account = r.account;
      email = r.account.email;
      toast.success('Coffee Bean account created');
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Coffee Bean signup failed'); }
    finally { signingUp = false; }
  }
  async function latestEmail() {
    fetching = true;
    try { latest = await api.get<Latest>('/coffeebean/latest-email'); toast.success('Latest email loaded'); }
    catch (e) { toast.error(e instanceof Error ? e.message : 'No email has arrived yet'); }
    finally { fetching = false; }
  }
  function sender() { return typeof latest?.from === 'string' ? latest.from : latest?.from?.address || latest?.from?.name || 'Coffee Bean'; }
  $effect(() => { void load(); });
</script>

<Page title="Coffee Bean" subtitle="Create an account and retrieve its verification email" onrefresh={load}>
  <p class="intro">AlwaysOn creates the temporary inbox, completes signup, and keeps the mailbox token on this PC. Use Get latest email whenever you want to check for the verification message.</p>
  {#if account}
    <ListGroup header="Active account">
      <div class="account"><strong>{account.email}</strong><span>{account.first_name} {account.last_name} · birthday {account.birthday}</span></div>
    </ListGroup>
    <div class="actions"><Button full icon="link" label="Get latest email" loading={fetching} onclick={latestEmail} /></div>
  {:else}
    <ListGroup header="Sign up">
      <div class="field"><label for="first">First name</label><input id="first" bind:value={firstName} autocomplete="given-name" /></div>
      <div class="field"><label for="last">Last name</label><input id="last" bind:value={lastName} autocomplete="family-name" /></div>
      <div class="field"><label for="email">Email (optional)</label><input id="email" type="email" bind:value={email} placeholder="Generate a temporary inbox" autocomplete="email" /></div>
      <div class="field"><label for="password">Password</label><input id="password" type="password" bind:value={password} autocomplete="new-password" /></div>
      <div class="field"><label for="birthday">Birthday</label><input id="birthday" type="date" bind:value={birthday} /></div>
    </ListGroup>
    <div class="actions"><Button full label="Create Coffee Bean account" loading={signingUp || loading} disabled={loading} onclick={signup} /></div>
  {/if}
  {#if latest}
    <ListGroup header="Latest email">
      <div class="email"><strong>{latest.subject}</strong><span>From {sender()}{latest.received_at ? ` · ${new Date(latest.received_at).toLocaleString()}` : ''}</span>{#if latest.verification_link}<a class="verify" href={latest.verification_link} target="_blank" rel="noreferrer">Open verification link</a>{:else}<p>No verification link was found in this message.</p>{/if}</div>
    </ListGroup>
  {/if}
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
  .verify { color: var(--accent); font-weight: var(--w-semibold); margin-top: 5px; }
</style>
