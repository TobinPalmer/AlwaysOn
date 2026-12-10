<!--
  "Translate To": pick the target language for Translate — recent picks, the languages this phone is
  set to (navigator.languages) and a short common list. Picking one saves it (and its place in the
  recents) and hands it back, so the caller can translate right away.
    <LangSheet bind:open {lang} onpick={(l) => …} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { COMMON_LANGS, deviceLangs, loadRecentLangs } from '../clip';

  let { open = $bindable(false), lang, onpick }: { open?: boolean; lang: string; onpick: (l: string) => void } = $props();

  // re-read every time the sheet opens (recents change as you pick)
  const groups = $derived.by(() => {
    void open;
    const recent = loadRecentLangs();
    const device = deviceLangs().filter((l) => !recent.includes(l));
    const rest = COMMON_LANGS.filter((l) => !recent.includes(l) && !device.includes(l));
    return { recent, device, rest };
  });

  function pick(l: string) {
    open = false;
    onpick(l);
  }
</script>

<Sheet bind:open title="Translate To" detents={['medium', 'large']}>
  <div class="langs">
    {#if groups.recent.length}
      <ListGroup header="Recent">
        {#each groups.recent as l (l)}
          <ListRow title={l} checked={l === lang} haptic="select" onclick={() => pick(l)} />
        {/each}
      </ListGroup>
    {/if}
    {#if groups.device.length}
      <ListGroup header="On This iPhone">
        {#each groups.device as l (l)}
          <ListRow title={l} checked={l === lang} haptic="select" onclick={() => pick(l)} />
        {/each}
      </ListGroup>
    {/if}
    <ListGroup header="Languages">
      {#each groups.rest as l (l)}
        <ListRow title={l} checked={l === lang} haptic="select" onclick={() => pick(l)} />
      {/each}
    </ListGroup>
  </div>
</Sheet>

<style>
  .langs {
    padding-bottom: calc(var(--sp-4) + env(safe-area-inset-bottom));
  }
</style>
