<script lang="ts">
  import Badge from '$lib/ui/Badge.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { masked, type InsomniaState } from './state.svelte.js';

  let { model }: { model: InsomniaState } = $props();
  const busy = $derived(!!model.busy);
  let forgetting = $state('');
</script>

<ListGroup header="Saved accounts">
  {#each model.accounts as account (account.id)}
    {@const pending = account.status === 'pending'}
    {@const active = account.status === 'signed_in'}
    <ListRow title={account.email} subtitle={masked(account.phone)}>
      {#snippet accessory()}
        <Badge tone={pending ? 'warn' : active ? 'good' : 'neutral'}>
          {pending ? 'Pending' : active ? 'Signed in' : 'Verified'}
        </Badge>
      {/snippet}
    </ListRow>
    <div class="actions">
      {#if forgetting === account.id}
        <Button size="sm" variant="gray" label="Cancel" onclick={() => forgetting = ''} />
        <Button size="sm" variant="destructive" label="Forget account" disabled={busy}
          onclick={() => { forgetting = ''; void model.forget(account.id); }} />
      {:else}
        {#if pending}
          <Button size="sm" variant="tinted" label="Verify" disabled={busy} onclick={() => model.select(account.id)} />
        {:else}
          <Button size="sm" variant="tinted" label={active ? 'Sign out' : 'Sign in'}
            disabled={busy} loading={model.busy === account.id}
            onclick={() => active ? model.signOut(account.id) : model.signIn(account)} />
        {/if}
        <Button size="sm" variant="plain" label="Forget" disabled={busy} onclick={() => forgetting = account.id} />
      {/if}
    </div>
  {:else}
    <p>Accounts you create will appear here on this device.</p>
  {/each}
</ListGroup>

<style>
  .actions { display:flex; gap:8px; padding:4px 16px 12px; }
  p { padding:16px; color:var(--label-2); font-size:var(--fs-subhead); }
</style>
