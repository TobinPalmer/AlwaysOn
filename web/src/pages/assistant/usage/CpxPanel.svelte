<script lang="ts">
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import CpxSession from './CpxSession.svelte';
  import { commands, groups, type Action } from './cpx';

  let { refresh, disabled }: { refresh: () => void; disabled: boolean } = $props();
  let open = $state(false);
  let action = $state<Action>();
  let started = $state(false);
  let publicKey = $state('');
  let requested = $state('');

  export function show(next?: Action, account = '') {
    action = next;
    requested = account;
    publicKey = '';
    started = next === 'swap' || next === 'new' || next === 'accounts';
    open = true;
  }

  function close() {
    if (started) refresh();
    action = undefined;
    started = false;
    publicKey = requested = '';
  }
</script>

<div class="actions">
  <Button full size="sm" icon="refresh" variant="tinted" label="Sync vault" {disabled} onclick={() => show('sync_vault')} />
  <Button full size="sm" icon="plus" variant="tinted" label="Add account" {disabled} onclick={() => show('new')} />
  <Button full size="sm" variant="gray" label="Reconnect" {disabled} onclick={() => show('swap')} />
  <Button full size="sm" variant="gray" icon="terminal" label="CPX tools" {disabled} onclick={() => show()} />
</div>

<Sheet bind:open title={action ? commands[action][0] : 'CPX tools'} detents={['large']} onclose={close}>
  {#if action}
    <div class="flow">
      <p>{commands[action][1]}</p>
      {#if started}
        <CpxSession {action} {requested} {publicKey} />
      {:else}
        {#if action === 'pair'}
          <input aria-label="Public age key" placeholder="age1…" autocapitalize="off" spellcheck="false" bind:value={publicKey} />
        {/if}
        <Button full label={commands[action][0]} disabled={action === 'pair' && !/^age1[a-z0-9]{58}$/.test(publicKey)}
          onclick={() => started = true} />
        <Button full variant="plain" label="All CPX tools" onclick={() => show()} />
      {/if}
    </div>
  {:else}
    <p>CPX runs on the selected computer. Its screens show full account emails. Use a trusted connection.</p>
    {#each groups as [name, entries]}
      <h3>{name}</h3>
      <div class="items surface">
        {#each entries as entry}
          <button onclick={() => show(entry)}>{commands[entry][0]}<Icon name="chevron-right" size={14} /></button>
        {/each}
      </div>
    {/each}
  {/if}
</Sheet>

<style>
  .actions { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:8px; }
  .actions :global(.btn) { min-height:40px; padding-inline:4px; }
  .flow { display:grid; gap:14px; grid-template-columns:minmax(0,1fr); }
  p { color:var(--label-2); font-size:var(--fs-subhead); line-height:1.45; }
  h3 { margin:18px 0 6px 10px; color:var(--label-2); font-size:var(--fs-footnote); }
  .items { border-radius:16px; padding:0 14px; margin-bottom:14px; }
  button { display:flex; justify-content:space-between; width:100%; align-items:center; min-height:46px; }
  button + button { border-top:1px solid var(--separator); }
  input { background:var(--fill-2); padding:12px; border-radius:12px; font-size:16px; }
</style>
