<script lang="ts">
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';

  const bakeries = ['Campus', 'Downtown', 'West End'];
  const cookies = ['Chocolate Chunk', 'Snickerdoodle', 'Double Chocolate Mint', 'Oatmeal Raisin'];
  let bakery = $state('');
  let choices = $state<string[]>([]);
  let open = $state(false);
  let panel = $state('');
  function show(title: string) {
    panel = title;
    open = true;
  }
</script>

{#snippet summary()}
  <ListRow icon="moon" iconTint="warn" iconStyle="tinted" title={bakery || 'No bakery selected'}
    subtitle={choices.length ? choices.join(' · ') : 'No cookies selected'} value={choices.length ? String(choices.length) : ''} />
{/snippet}

<ListGroup header="Pickup">
  {@render summary()}
  <div class="buttons">
    <Button full variant="gray" label="Choose a bakery" onclick={() => show('Choose a bakery')} />
    <Button full variant="gray" label="Select cookies" onclick={() => show('Select cookies')} />
    <Button full label="Review cart" onclick={() => show('Review cart')} />
    <Button full variant="tinted" icon="devices" label="Open Android" onclick={() => show('Android preview')} />
  </div>
</ListGroup>

<Sheet bind:open title={panel} detents={['auto']}>
  <div class="buttons">
    {#if panel === 'Choose a bakery'}
      <ListGroup>
        {#each bakeries as name}
          <ListRow title={name} checked={bakery === name} onclick={() => { bakery = name; open = false; }} />
        {/each}
      </ListGroup>
    {:else if panel === 'Select cookies'}
      <ListGroup>
        {#each cookies as name}
          {@const picked = choices.includes(name)}
          <ListRow title={name} checked={picked}
            onclick={() => choices = picked ? choices.filter(c => c !== name) : [...choices, name]} />
        {/each}
      </ListGroup>
      <Button full label="Done" onclick={() => open = false} />
    {:else}
      <ListGroup footer={panel === 'Android preview' ? 'Preview only. No Android device is connected.' : 'Preview only. No order will be placed.'}>
        {@render summary()}
        {#each choices as cookie}
          <ListRow title={cookie} value="× 1" />
        {/each}
      </ListGroup>
      <Button full label="Back to pickup" onclick={() => open = false} />
    {/if}
  </div>
</Sheet>

<style>
  .buttons { display:grid; gap:10px; padding:16px; }
</style>
