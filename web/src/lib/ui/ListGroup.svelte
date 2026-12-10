<!--
  iOS inset-grouped list section.
  <ListGroup header="Appearance" footer="Applies to this phone only.">
    <ListRow title="Theme" value="System" to="settings/theme" />
  </ListGroup>
  `footer` takes text or a snippet (e.g. text plus a "Learn More" link — give links class="gf-link"):
    {#snippet foot()}Shared with your PC only. <a class="gf-link" href="#/settings/ai">Learn More…</a>{/snippet}
    <ListGroup footer={foot}>…</ListGroup>
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  interface Props {
    header?: string;
    /** grey caption under the group: text, or a snippet (links inside get the accent colour) */
    footer?: string | Snippet;
    /** header accessory (e.g. "Edit" button) */
    action?: Snippet;
    children: Snippet;
    class?: string;
  }
  let { header, footer, action, children, class: cls = '' }: Props = $props();
</script>

<section class="group {cls}">
  {#if header || action}
    <div class="gh">
      {#if header}<h3 class="t-eyebrow">{header}</h3>{/if}
      {#if action}<div class="ga">{@render action()}</div>{/if}
    </div>
  {/if}
  <div class="rows surface">
    {@render children()}
  </div>
  {#if typeof footer === 'function'}
    <div class="gf t-footnote">{@render footer()}</div>
  {:else if footer}
    <p class="gf t-footnote">{footer}</p>
  {/if}
</section>

<style>
  .group {
    margin: 0 0 var(--sp-6);
  }
  .gh {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    min-height: 20px;
    padding: 0 var(--sp-4) 7px;
  }
  .gh h3 {
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .ga {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex-shrink: 0;
    margin: -10px -8px -6px 0;
  }
  .gh h3 {
    min-width: 0;
  }
  .rows {
    overflow: hidden;
    border-radius: var(--r-card);
  }
  .gf {
    padding: 7px var(--sp-4) 0;
    color: var(--label-3);
    text-wrap: pretty;
  }
  .gf :global(a),
  .gf :global(.gf-link) {
    color: var(--accent);
    text-decoration: none;
  }
  .gf :global(:is(a, .gf-link):active) {
    opacity: 0.5;
  }
  /* inline Button/Pressable links keep the footnote metrics */
  .gf :global(.gf-link.pressable) {
    display: inline;
  }
</style>
