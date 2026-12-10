<!-- Stub: replace with the real page. -->
<script lang="ts">
  import Placeholder from '$lib/ui/Placeholder.svelte';
  import { findRoute, type PageProps } from '$lib/router/routes';
  let { params: _params }: PageProps = $props();
</script>

<Placeholder route={findRoute('automations')!} />
