<!--
  "Save changes?" for a window whose title carries an unsaved marker ("● file — Code", "*todo.txt").
  Save and Close → POST /windows/{id}/close {save:true}; Don't Save is hold-to-confirm
  ({discard:true}); Cancel leaves it open.
-->
<script lang="ts">
  import type { WindowInfo } from '$lib/types/desktop';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Thumb from './Thumb.svelte';
  import { cleanTitle } from './WindowRow.svelte';
  import { iconSrc } from './util';

  interface Props {
    w: WindowInfo | null;
    onclose: () => void;
    onsave: (w: WindowInfo) => Promise<unknown> | void;
    ondiscard: (w: WindowInfo) => Promise<unknown> | void;
  }
  let { w, onclose, onsave, ondiscard }: Props = $props();

  let last = $state<WindowInfo | null>(null);
  let saving = $state(false);
  $effect(() => {
    if (w) last = w;
  });
  const cur = $derived(w ?? last);
  /** "control.ts — alwayson — Visual Studio Code" → "control.ts" */
  const doc = $derived(cur ? cleanTitle(cur.title).split(/\s+[—-]\s+/)[0] || cur.app : '');

  async function save() {
    if (!cur || saving) return;
    saving = true;
    try {
      await onsave(cur);
    } finally {
      saving = false;
    }
  }
</script>

<Sheet open={!!w} {onclose} closeButton={false}>
  {#if cur}
    <div class="ss">
      <div class="pic">
        <Thumb id={cur.id} icon={iconSrc(cur.icon_url, 96)} w={360} r="10px" />
        <img class="badge" src={iconSrc(cur.icon_url, 64)} alt="" />
      </div>
      <h2 class="t-title3">Save changes to “{doc}”?</h2>
      <p class="body t-subhead">{cur.app} has unsaved changes. If you don’t save, they’ll be lost.</p>
      <div class="btns">
        <Button variant="filled" size="lg" full loading={saving} onclick={save}>Save and Close</Button>
        <HoldButton label="Hold for Don’t Save" holdingLabel="Discarding changes…" icon="trash" onconfirm={() => ondiscard(cur)} />
        <Button variant="plain" size="lg" full onclick={onclose}>Cancel</Button>
      </div>
    </div>
  {/if}
</Sheet>

<style>
  .ss {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: var(--sp-2) 0 var(--sp-3);
  }
  .pic {
    position: relative;
    width: 168px;
    margin-bottom: var(--sp-4);
  }
  .badge {
    position: absolute;
    right: -10px;
    bottom: -8px;
    width: 34px;
    height: 34px;
    border-radius: 8px;
    box-shadow:
      0 0 0 2px var(--bg-sheet, var(--surface)),
      0 2px 6px rgb(0 0 0 / 0.25);
  }
  h2 {
    margin: 0 var(--sp-4);
    color: var(--label);
    text-wrap: balance;
  }
  .body {
    margin: var(--sp-2) var(--sp-4) var(--sp-5);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .btns {
    align-self: stretch;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
</style>
