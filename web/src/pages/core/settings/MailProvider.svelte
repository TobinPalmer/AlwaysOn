<script lang="ts">
  import { onMount } from 'svelte';
  import { api, getTarget } from '$lib/core/api';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';

  import options from '$lib/core/mail-providers.json';

  type Provider = keyof typeof options;
  type Settings = { provider: Provider };
  let open = $state(false);
  let selected = $state<Provider>();
  let busy = $state(false);
  let error = $state('');
  const target = getTarget() ?? undefined;
  const path = '/mail/settings';

  async function update(provider?: Provider) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const opts = { target, retries: 0, timeoutMs: 30000 };
      const result = provider
        ? await api.put<Settings>(path, { provider }, opts)
        : await api.get<Settings>(path, opts);
      if (!Object.hasOwn(options, result.provider)) throw new Error('Update this computer’s agent to choose a mail provider.');
      selected = result.provider;
      if (provider) open = false;
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not load mail settings.';
    } finally { busy = false; }
  }
  onMount(() => { void update(); });
</script>

<ListGroup header="Accounts">
  <ListRow title="Account defaults" to="settings/accounts" chevron />
  <ListRow title="Mail provider" value={selected ? options[selected].name : busy ? 'Loading…' : 'Unavailable'}
    chevron onclick={() => { open = true; void update(); }} />
</ListGroup>
<Sheet bind:open title="Mail provider" dismissible={!busy}>
  <ListGroup header="New inboxes on this computer" footer="Applies to Salt & Straw, Coffee Bean and Insomnia Cookies. Saved inboxes keep their original provider.">
    {#each Object.entries(options) as [id, option]}
      <ListRow title={option.name} subtitle={option.note} checked={selected === id}
        disabled={busy || !selected} onclick={() => update(id as Provider)} />
    {/each}
  </ListGroup>
  {#if busy}<p role="status">Checking availability…</p>{/if}
  {#if error}
    <p role="alert">{error}</p>
    {#if !selected}<button onclick={() => update()}>Try again</button>{/if}
  {/if}
</Sheet>
<style>
  p, button { margin: 0 16px 16px; color: var(--label-2); font-size: var(--fs-footnote); }
  button { color: var(--accent); min-height: 44px; }
</style>
