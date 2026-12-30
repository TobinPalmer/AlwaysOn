<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  type Account = { email: string; password: string; first_name: string; last_name: string; created_at: string };
  type Status = { account: Account | null; reward?: unknown; menu_url: string; location: { name: string; address: string } };
  let { params: _params }: PageProps = $props();
  let firstName = $state('Tobin'); let lastName = $state('P'); let email = $state(''); let password = $state('Use-a-unique-test-password-123!');
  let status = $state<Status | null>(null); let loading = $state(true); let signingUp = $state(false); let ordering = $state(false); let result = $state<{ checkout_url: string; card: string; message: string } | null>(null);
  async function load() { loading = true; try { status = await api.get<Status>('/saltstraw'); } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not load Salt & Straw status'); } finally { loading = false; } }
  async function signup() { signingUp = true; try { const r = await api.post<{ account: Account }>('/saltstraw/signup', { first_name: firstName.trim(), last_name: lastName.trim(), email: email.trim(), password }); status = { ...(status as Status), account: r.account }; toast.success('Salt & Straw account created'); } catch (e) { toast.error(e instanceof Error ? e.message : 'Salt & Straw signup failed'); } finally { signingUp = false; } }
  async function order() { ordering = true; try { result = await api.post<typeof result>('/saltstraw/order', { confirm: true }); toast.success('Scoop order prepared'); } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not prepare the order'); } finally { ordering = false; } }
  $effect(() => { void load(); });
</script>
<Page title="Salt & Straw" subtitle="Account, reward, and Abbot Kinney scoop order" onrefresh={load}>
  <p class="intro">Create a Thanx account, verify the complimentary single scoop reward, and prepare a full single scoop order for Abbot Kinney.</p>
  {#if status?.account}
    <ListGroup header="Active account"><div class="account"><strong>{status.account.email}</strong><span>{status.account.first_name} {status.account.last_name} · password {status.account.password}</span></div></ListGroup>
    <ListGroup header="Reward and location"><div class="account"><strong>A Complimentary Single Scoop</strong><span>{status.location.name} · {status.location.address}</span><a href={status.menu_url} target="_blank" rel="noreferrer">Open menu</a></div></ListGroup>
    <div class="actions"><Button full label="Prepare full single scoop order" loading={ordering} onclick={order} /></div>
  {:else}
    <ListGroup header="Sign up"><div class="field"><label for="first">First name</label><input id="first" bind:value={firstName} /></div><div class="field"><label for="last">Last name</label><input id="last" bind:value={lastName} /></div><div class="field"><label for="email">Email</label><input id="email" type="email" bind:value={email} placeholder="name@example.com" /></div><div class="field"><label for="password">Password reference</label><input id="password" type="password" bind:value={password} /></div></ListGroup>
    <div class="actions"><Button full label="Create Salt & Straw account" loading={signingUp || loading} disabled={loading} onclick={signup} /></div>
  {/if}
  {#if result}<ListGroup header="Order ready"><div class="account"><strong>{result.message}</strong><span>Payment method {result.card}</span><a href={result.checkout_url} target="_blank" rel="noreferrer">Continue to Thanx checkout</a></div></ListGroup>{/if}
</Page>
<style>
  .intro { color: var(--label-2); margin: 0 4px 16px; line-height: 1.45; }
  .field { display: flex; flex-direction: column; gap: 6px; padding: 14px 16px; border-bottom: 1px solid var(--separator); }
  .field:last-child { border-bottom: 0; } .field label { color: var(--label-2); font-size: var(--fs-footnote); }
  .field input { min-height: 40px; border: 1px solid var(--separator); border-radius: 10px; background: var(--fill-1); color: var(--label); padding: 0 10px; font: inherit; }
  .actions { display: grid; gap: 10px; margin: 4px; } .account { display: grid; gap: 5px; padding: 14px 16px; }
  .account span { color: var(--label-2); font-size: var(--fs-subhead); } .account a { color: var(--accent); font-weight: var(--w-semibold); }
</style>
