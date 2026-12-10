<!--
  Attach: a screenshot of the PC, a snapshot from the PC's camera, or photos from this phone.
  Images go to a vision model automatically.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    open?: boolean;
    canScreen: boolean;
    canCamera: boolean;
    /** images still allowed in this message (max 4) */
    left: number;
    onscreen: () => void;
    oncamera: () => void;
    onfiles: (files: File[]) => void;
  }
  let { open = $bindable(false), canScreen, canCamera, left, onscreen, oncamera, onfiles }: Props = $props();

  let library = $state<HTMLInputElement>();
  let camera = $state<HTMLInputElement>();

  function picked(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const files = [...(el.files ?? [])];
    el.value = '';
    open = false;
    if (files.length) onfiles(files);
  }

  const tiles = $derived<{ id: string; icon: IconName; title: string; sub: string; disabled: boolean; run: () => void }[]>([
    { id: 'screen', icon: 'screen', title: 'Screen', sub: canScreen ? 'Screenshot of the PC' : 'Not available', disabled: !canScreen, run: () => ((open = false), onscreen()) },
    { id: 'pccam', icon: 'camera', title: 'PC camera', sub: canCamera ? 'Snapshot from the webcam' : 'No camera', disabled: !canCamera, run: () => ((open = false), oncamera()) },
    { id: 'photos', icon: 'image', title: 'Photos', sub: 'From this phone', disabled: false, run: () => library?.click() },
    { id: 'take', icon: 'phone', title: 'Take photo', sub: 'Use this phone’s camera', disabled: false, run: () => camera?.click() },
  ]);
</script>

<Sheet bind:open title="Add to message" subtitle={left < 4 ? `${left} more image${left === 1 ? '' : 's'} allowed` : 'Up to 4 images'}>
  <div class="grid">
    {#each tiles as t (t.id)}
      <Pressable class="tile" disabled={t.disabled || left <= 0} onclick={t.run} haptic="select" label="{t.title}: {t.sub}">
        <span class="ico" aria-hidden="true"><Icon name={t.icon} size={24} stroke={1.9} /></span>
        <span class="t">{t.title}</span>
        <span class="s">{t.sub}</span>
      </Pressable>
    {/each}
  </div>
  <p class="note"><Icon name="shield" size={14} stroke={2.2} />Images are sent to your PC and on to the model for this reply only. Chats keep a small preview on this phone.</p>
  <input bind:this={library} type="file" accept="image/*" multiple hidden onchange={picked} />
  <input bind:this={camera} type="file" accept="image/*" capture="environment" hidden onchange={picked} />
</Sheet>

<style>
  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .grid :global(.tile) {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 14px;
    min-height: 112px;
    border-radius: 18px;
    background: var(--surface-2);
    text-align: left;
  }
  .grid :global(.tile[aria-disabled='true']),
  .grid :global(.tile:disabled) {
    opacity: 0.4;
  }
  .ico {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .t {
    margin-top: 12px;
    font-size: var(--fs-callout);
    font-weight: var(--w-semibold);
  }
  .s {
    color: var(--label-2);
    font-size: var(--fs-footnote);
  }
  .note {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin: 16px 2px 4px;
    color: var(--label-3);
    font-size: var(--fs-footnote);
    line-height: 1.4;
  }
  .note :global(svg) {
    flex: none;
    margin-top: 2px;
  }
</style>
