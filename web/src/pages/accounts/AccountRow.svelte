<script lang="ts">
  import Button from '$lib/ui/Button.svelte';
  import { toast } from '$lib/core/toast.svelte.js';
  import { copyText } from '../monitor/util';
  import SwipeDelete from '../media/camera/SwipeDelete.svelte';
  import AccountInbox from './AccountInbox.svelte';
  import CoffeeBeanOrder from './CoffeeBeanOrder.svelte';

  type Account = { email: string; password: string; first_name: string; last_name: string; birthday?: string; location_id?: number };
  let { account, service, selected, open, onselect, ondelete, onopenchange, location, store }: {
    account: Account;
    service: 'coffeebean' | 'saltstraw';
    selected: boolean;
    open: boolean;
    onselect: () => void;
    ondelete: () => void;
    onopenchange: (open: boolean) => void;
    location?: string;
    store?: { street: string; zip: string };
  } = $props();

  async function copy(field: 'email' | 'password') {
    if (await copyText(account[field])) toast.success(field === 'email' ? 'Email copied' : 'Password copied');
    else toast.error('Could not copy ' + field);
  }
</script>

<div class="row" class:selected>
  <SwipeDelete label={account.email} {onselect} {ondelete} {open} {onopenchange}>
    <div class="details">
      <strong>{account.email}</strong>
      <span>{account.first_name} {account.last_name} · Password {account.password}</span>
      {#if selected && account.birthday}<span>Birthday {account.birthday}</span>{/if}
      {#if selected && location}<span>{location}</span>{/if}
      <b>{selected ? 'Close' : service === 'coffeebean' ? 'Order & inbox' : 'Open inbox'}</b>
    </div>
  </SwipeDelete>
  <div class="copies">
    <Button size="sm" variant="tinted" icon="copy" label="Copy email" onclick={() => copy('email')} />
    <Button size="sm" variant="tinted" icon="copy" label="Copy password" onclick={() => copy('password')} />
  </div>
  {#if selected}
    {#if service === 'coffeebean'}
      {#key store?.street + '/' + store?.zip}
        <CoffeeBeanOrder email={account.email} {store} />
      {/key}
    {/if}
    <AccountInbox {service} email={account.email} />
  {/if}
</div>

<style>
  .row:not(:first-child) { border-top: 1px solid var(--separator); }
  .details { display: grid; gap: 5px; padding: 14px 16px 8px; overflow-wrap: anywhere; }
  .selected .details { background: var(--fill-1); }
  .details span { color: var(--label-2); font-size: var(--fs-subhead); }
  .details b { color: var(--accent); font-size: var(--fs-subhead); }
  .copies { display: flex; gap: 8px; padding: 6px 16px 14px; flex-wrap: wrap; }
</style>
