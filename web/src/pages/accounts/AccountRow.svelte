<script lang="ts">
  import Birthday from './Birthday.svelte';
  import type { Snippet } from 'svelte';
  import { copyAccountField, type AccountService } from './accountApi';
  import Button from '$lib/ui/Button.svelte';
  import SwipeDelete from '../media/camera/SwipeDelete.svelte';
  import AccountInbox from './AccountInbox.svelte';
  import Icon from '$lib/ui/Icon.svelte';

  type Account = { email: string; password?: string; first_name: string; last_name: string; birthday?: string; birthday_synced?: boolean; has_inbox?: boolean; location_id?: number };
  let { account, service, selected, open, onselect, ondelete, onopenchange, actions, location, subtitle, showInbox = true, onVerification, waiting = false, revision = 0 }: {
    account: Account;
    service: AccountService;
    selected: boolean;
    open: boolean;
    onselect: () => void;
    ondelete: () => void;
    onopenchange: (open: boolean) => void;
    actions?: Snippet;
    location?: string;
    subtitle?: string;
    waiting?: boolean;
    showInbox?: boolean;
    onVerification?: (email: string, id: string, manual: boolean) => void;
    revision?: number;
  } = $props();
</script>

<div class="row">
  <SwipeDelete label={account.email} {onselect} {ondelete} {open} {onopenchange}>
    <div class="details">
      <div>
        <strong>{account.email}</strong>
        <span>{account.first_name} {account.last_name}</span>
        <Birthday value={account.birthday} />
        {#if selected && account.birthday && account.birthday_synced === false}<span>Birthday saved locally · Sync unconfirmed</span>{/if}
        {#if selected && subtitle}<span>{subtitle}</span>{/if}
        {#if selected && location}<span>{location}</span>{/if}
      </div>
      <Icon name={selected ? 'chevron-down' : 'chevron-right'} size={17} />
    </div>
  </SwipeDelete>
  {#if selected}
    <div class="actions">
      {@render actions?.()}
      <div class="copies">
        <Button size="sm" variant="tinted" icon="copy" label="Copy email" onclick={() => copyAccountField('email', account.email)} />
        {#if account.password}
          <Button size="sm" variant="tinted" icon="copy" label="Copy password" onclick={() => copyAccountField('password', account.password)} />
        {/if}
      </div>
    </div>
    {#if showInbox && account.has_inbox !== false}
      {#key revision}
        <AccountInbox {service} email={account.email} {waiting} {onVerification} />
      {/key}
    {/if}
  {/if}
</div>

<style>
  .row:not(:first-child) { border-top:1px solid var(--separator); }
  .details { display:flex; justify-content:space-between; gap:8px; align-items:center; padding:14px 16px; color:var(--label-2); }
  .details div { min-width:0; display:grid; gap:4px; overflow-wrap:anywhere; }

  .details span { font-size:var(--fs-footnote); }
  .actions { display:flex; align-items:center; flex-wrap:wrap; gap:8px; padding:0 16px 14px; }
  .copies { display:flex; gap:8px; flex-wrap:wrap; }
  .details strong { color:var(--label); font-size:var(--fs-subhead); line-height:1.35; }
</style>
