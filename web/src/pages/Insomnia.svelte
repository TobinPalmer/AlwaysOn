<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import type { PageProps } from '$lib/router/routes';
  let { params: _params }: PageProps = $props();
</script>

<Page title="Insomnia Cookies" subtitle="Preview only. These controls aren’t connected yet.">
  <ListGroup header="Account">
    <div class="preview">
      <Button disabled full icon="plus" label="Create account" />
      <Button disabled full variant="gray" label="Open inbox" />
    </div>
  </ListGroup>
  <ListGroup header="Pickup">
    <div class="preview">
      <Button disabled full variant="gray" label="Choose a bakery" />
      <Button disabled full variant="gray" label="Select cookies" />
      <Button disabled full label="Review cart" />
      <Button disabled full variant="tinted" icon="devices" label="Open Android" />
    </div>
  </ListGroup>
  <ListGroup header="Saved accounts">
    <p>Accounts will appear here.</p>
  </ListGroup>
</Page>

<style>
  .preview { display:grid; gap:10px; padding:16px; }
  p { color:var(--label-2); font-size:var(--fs-subhead); padding:16px; }
</style>
