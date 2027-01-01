<script lang="ts">
  import { copyAccountField } from '../accounts/accountApi';
  import AccountRow from '../accounts/AccountRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import type { InsomniaState } from './state.svelte.js';

  let { model }: { model: InsomniaState } = $props();
  const busy = $derived(!!model.busy);
  let watching = $state('');
  let revision = $state(0);

  function signIn(email: string) {
    watching = email;
    revision++;
    void copyAccountField('email', email);
    window.open('https://insomniacookies.com/login', '_blank', 'noopener,noreferrer');
  }

  let open = $state('');
  let selected = $state<string>();
  let editing = $state('');
  let date = $state('');
  const expanded = $derived(selected ?? (model.current || model.accounts[0]?.id));
</script>

<ListGroup header="Saved accounts">
  {#each model.accounts as account (account.id)}
    {@const pending = account.status === 'pending'}
    {@const active = account.status === 'signed_in'}
    <AccountRow service="insomnia" {account} waiting={watching === account.email} {revision} selected={expanded === account.id}
      subtitle="{account.phone} · {pending ? 'Pending' : active ? 'Signed in' : 'Verified'}"
      open={open === account.id} onopenchange={value => open = value ? account.id : ''}
      onselect={() => selected = expanded === account.id ? '' : account.id}
      ondelete={() => model.remove(account.id)}>
      {#snippet actions()}
        <div class="actions">
          {#if pending && model.current !== account.id}
            <Button size="sm" variant="tinted" label="Verify" disabled={busy} onclick={() => model.select(account.id)} />
          {:else if !pending}
            <Button size="sm" variant="tinted" label="Sign in with email" onclick={() => signIn(account.email)} />
            <span>Choose “Continue with Email” at Insomnia, then paste your email. {account.has_inbox ? 'Copy the code below.' : 'Check your own inbox for the code.'}</span>
          {/if}
          {#if editing === account.id}
            <input aria-label="Saved birthday" type="date" bind:value={date} disabled={busy} />
            <Button size="sm" label="Save" disabled={busy || !date} onclick={async () => {
              if (await model.birthday(account.id, date)) editing = '';
            }} />
            <Button size="sm" variant="plain" label="Cancel" disabled={busy} onclick={() => editing = ''} />
          {:else if pending || active}
            <Button size="sm" variant="tinted" label="Birthday" disabled={busy}
              onclick={() => { editing = account.id; date = account.birthday; }} />
            {#if account.birthday && !account.birthday_synced}
              <span>{pending ? 'Saves after verification' : 'Not synced. Edit birthday to retry.'}</span>
            {/if}
          {/if}
        </div>
      {/snippet}
    </AccountRow>
  {:else}
    <p>Accounts you create will appear here on this device.</p>
  {/each}
</ListGroup>

<style>
  .actions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:0 16px 8px; }
  span, p { color:var(--label-2); font-size:var(--fs-footnote); }
  p { padding:16px; }
</style>
