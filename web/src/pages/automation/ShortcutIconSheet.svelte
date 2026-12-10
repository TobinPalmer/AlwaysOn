<!--
  Icon picker for the shortcut editor: a search field over the de-duplicated tile icons, grouped
  (Media, Home & Time, System, Power, Mining, Network, …) in a 6-column grid of 44px+ cells with human
  names. Tapping an icon picks it and closes the sheet (Cancel keeps the old one).
    <ShortcutIconSheet bind:open icon={draft.icon} color={draft.color} onpick={(ic) => (draft.icon = ic)} />
-->
<script lang="ts">
  import type { IconName } from '$lib/ui/icons';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import { haptic } from '$lib/core/haptics';
  import FormSheet from './FormSheet.svelte';
  import { iconLabel, searchIcons, swatchFor } from './catalog';

  interface Props {
    open?: boolean;
    icon: IconName;
    color: string;
    onpick: (icon: IconName) => void;
  }
  let { open = $bindable(false), icon, color, onpick }: Props = $props();

  let query = $state('');
  const sw = $derived(swatchFor(color));
  const groups = $derived(searchIcons(query));

  $effect(() => {
    if (!open) query = '';
  });

  function pick(ic: IconName) {
    haptic('select');
    onpick(ic);
    open = false;
  }
</script>

<FormSheet bind:open title="Icon" noDone detents={['large']}>
  <div class="search">
    <SearchField bind:value={query} placeholder="Search icons" cancel={false} />
  </div>

  {#each groups as g (g.id)}
    <ListGroup header={g.title}>
      <div class="grid" role="radiogroup" aria-label="{g.title} icons">
        {#each g.icons as ic (ic)}
          {@const on = icon === ic}
          <button
            type="button"
            class="cell"
            class:on
            class:ink={on && sw.ink}
            style="--sw: {sw.hex}"
            role="radio"
            aria-checked={on}
            aria-label={iconLabel(ic)}
            title={iconLabel(ic)}
            onclick={() => pick(ic)}
          >
            <Icon name={ic} size={22} stroke={2} />
          </button>
        {/each}
      </div>
    </ListGroup>
  {:else}
    <p class="none">No icons match “{query.trim()}”.</p>
  {/each}
</FormSheet>

<style>
  .search {
    margin: 0 0 var(--sp-4);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(6, minmax(44px, 1fr));
    gap: 6px;
    padding: 10px;
  }
  .cell {
    display: grid;
    place-items: center;
    aspect-ratio: 1;
    min-height: 44px;
    border: 0;
    border-radius: 12px;
    padding: 0;
    font: inherit;
    color: var(--label-2);
    background: var(--fill-3);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform 0.15s var(--ease-out);
  }
  .cell:active {
    transform: scale(0.92);
  }
  .cell:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .cell.on {
    background: var(--sw);
    color: #fff;
  }
  .cell.on.ink {
    color: #1d1503;
  }
  .none {
    margin: var(--sp-6) var(--sp-4);
    text-align: center;
    color: var(--label-3);
    font-size: var(--fs-subhead);
  }
</style>
