<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { api, getTarget } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { callingCodes, defaults, insomniaBirthday, type AccountDefaults } from '$lib/core/accountDefaults';

  import type { PageProps } from '$lib/router/routes';
  let { params: _params }: PageProps = $props();

  const opts = { target: getTarget() ?? undefined, retries: 0 };
  const path = '/account-defaults';
  let saved = $state<AccountDefaults>();
  let draft = $state({ ...defaults });
  let busy = $state(false);
  let error = $state('');
  const automatic = $derived((draft.first_name + draft.last_name).replace(/[^a-z0-9]/gi, '').slice(0, 48));
  const dirty = $derived(JSON.stringify(saved) !== JSON.stringify(draft));

  async function update(save = false) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const result = save
        ? await api.put<AccountDefaults>(path, $state.snapshot(draft), opts)
        : await api.get<AccountDefaults>(path, opts);
      if (typeof result.first_name !== 'string') throw new Error('Update the agent on this computer to use account defaults.');
      saved = result;
      draft = { ...result };
      if (save) toast.success('Account defaults saved');
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not access account defaults.';
    } finally { busy = false; }
  }
  onMount(() => { void update(); });
</script>

<Page title="Account defaults" large={false}>
  {#if saved}
    <form onsubmit={(event) => { event.preventDefault(); if (dirty) void update(true); }}>
      <fieldset disabled={busy}>
        <ListGroup header="Profile" footer="For new Coffee Bean, Salt & Straw and Insomnia Cookies accounts on this computer. Existing accounts stay unchanged.">
          <label>First name<input required pattern=".*\S.*" maxlength="80" autocomplete="given-name" bind:value={draft.first_name} /></label>
          <label>Last name<input required pattern=".*\S.*" maxlength="80" autocomplete="family-name" bind:value={draft.last_name} /></label>
          <label>Birthday<input required type="date" min="1900-01-01" autocomplete="bday" bind:value={draft.birthday} /></label>
        </ListGroup>
        <ListGroup header="Insomnia Cookies" footer="Leave the username blank to use your name. DuckMail adds five digits to {draft.username || automatic || 'your username'} for new inboxes.">
          <label>Username<input placeholder={automatic} required={!automatic} pattern="[a-zA-Z0-9_\-]+" maxlength="48" autocapitalize="none" autocomplete="off" spellcheck="false" bind:value={draft.username} /></label>
          <div>Use profile birthday<Switch label="Use profile birthday" bind:checked={draft.use_birthday} /></div>
          {#if !draft.use_birthday}
            <label>Days from today<input type="number" required min="0" max="365" bind:value={draft.birthday_days} /></label>
            <div>Signup birthday<span>{Number.isInteger(draft.birthday_days) ? insomniaBirthday(draft) : '—'}</span></div>
          {/if}
          <div>Email newsletter<Switch label="Email newsletter" bind:checked={draft.newsletter} /></div>
        </ListGroup>
        <ListGroup header="Phone verification" footer="SMSCode charges for each US number rented at signup. Saving these settings is free.">
          <div>Rent a US number<Switch label="Rent a US number" bind:checked={draft.rent} /></div>
          {#if !draft.rent}
            <label>Calling code<select bind:value={draft.country_code}>
              {#each callingCodes as code}<option>{code}</option>{/each}
            </select></label>
          {/if}
        </ListGroup>
        {#if error}<p role="alert">{error}</p>{/if}
        <button type="submit" disabled={!dirty || busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        <Button full variant="plain" disabled={busy} onclick={() => { draft = { ...defaults }; error = ''; }}>Restore defaults</Button>
      </fieldset>
    </form>
  {:else if error}
    <p role="alert">{error}</p>
    <Button onclick={() => update()}>Try again</Button>
  {:else}
    <p role="status">Loading account defaults…</p>
  {/if}
</Page>

<style>
  form { max-width: 640px; margin: 12px auto; }
  fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
  label, div { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 50px; padding: 6px 16px; }
  :is(label, div) + :is(label, div) { border-top: 1px solid var(--separator); }
  input, select { color: var(--accent); background: transparent; text-align: right; min-width: 0; width: 52%; font: inherit; font-size: 16px; border: none; min-height: 38px; }
  input:focus-visible, select:focus-visible { outline: 2px solid var(--accent); border-radius: 6px; }
  form :global(.gf) { overflow-wrap: anywhere; }
  span, p { color: var(--label-2); }
  p { margin: 12px 0; overflow-wrap: anywhere; }
  button { width: 100%; border-radius: 24px; min-height: 46px; background: var(--accent); color: var(--on-accent, white); font-weight: 600; margin-bottom: 6px; }
  button:disabled { opacity: .5; }
</style>
