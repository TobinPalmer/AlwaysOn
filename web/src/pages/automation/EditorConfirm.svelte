<!--
  Hold-to-confirm sheet before running (Run Now / Test Run) an automation that has protected steps.
  Lists exactly which steps shut down, restart or remove things, as Shortcuts does.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep } from '$lib/types/extras';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { isDangerous, metaFor, stepTitle } from './catalog';

  interface Props {
    open?: boolean;
    name: string;
    steps: ActionStep[];
    specs?: ActionSpec[];
    /** "Run Now" / "Test Run" */
    verb?: string;
    /** title fallback when the draft has no name yet */
    noun?: string;
    onconfirm: () => void;
  }
  let { open = $bindable(false), name, steps, specs = [], verb = 'Run', noun = 'Automation', onconfirm }: Props = $props();

  const list = $derived(steps.map((s, i) => ({ s, i })).filter(({ s }) => isDangerous(s.action, specs)));
</script>

<Sheet bind:open title="{verb} “{name || noun}”?">
  <p class="lead">{list.length === 1 ? 'This step' : `These ${list.length} steps`} can’t be undone once {list.length === 1 ? 'it runs' : 'they run'}:</p>
  <div class="list">
    {#each list as { s, i } (i)}
      {@const m = metaFor(s.action, specs)}
      <div class="ps">
        <span class="pi"><Icon name={m.icon} size={16} stroke={2.1} /></span>
        <span class="pt">{stepTitle(s, specs)}</span>
        <span class="pn">Step {i + 1}</span>
      </div>
    {/each}
  </div>
  <div class="hold">
    <HoldButton label="Hold to {verb}" holdingLabel="Keep holding…" icon="shield" tone="warn" full onconfirm={() => ((open = false), onconfirm())} />
  </div>
</Sheet>

<style>
  .lead {
    margin: 0 var(--sp-4) var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .list {
    border-radius: var(--r-card);
    background: var(--surface);
    overflow: hidden;
  }
  .ps {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 48px;
    padding: 0 var(--sp-4);
  }
  .ps + .ps {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .pi {
    display: inline-grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 7px;
    color: #fff;
    background: var(--warn);
  }
  .pt {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-body);
  }
  .pn {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .hold {
    padding: var(--sp-5, 20px) 0 var(--sp-2);
  }
</style>
