<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import type { PageProps } from '$lib/router/routes';
  import SignupCard from './insomnia/SignupCard.svelte';
  import AccountList from './insomnia/AccountList.svelte';
  import { InsomniaState } from './insomnia/state.svelte.js';

  let { params: _params }: PageProps = $props();
  const model = new InsomniaState();
  onMount(() => { void model.load(); });
</script>

<Page title="Insomnia Cookies">
  <SignupCard {model} />
  <AccountList {model} />
</Page>
