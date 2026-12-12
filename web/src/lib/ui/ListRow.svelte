<!--
  Row in a ListGroup. Tappable when `to` or `onclick` is set (highlight feedback + chevron).
  <ListRow icon="wifi" iconTint="cool" title="Network" value="Connected" to="network" />
  <ListRow title="Haptics">{#snippet accessory()}<Switch bind:checked />{/snippet}</ListRow>
  Chevron: shown by default for `to` rows; set `chevron` on `onclick` rows that open a page or sheet
  (`chevron={false}` hides it). `iconStyle="tinted"` gives a soft tinted chip with a coloured glyph
  (default "filled": solid chip, white glyph — iOS Settings).
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Pressable from './Pressable.svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';
  import type { HapticKind } from '$lib/core/haptics';

  interface Props {
    title: string;
    subtitle?: string;
    value?: string | number;
    icon?: IconName;
    /** filled icon chip colour (iOS Settings style) */
    iconTint?: 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral' | 'none';
    /** any CSS colour for the icon chip (overrides iconTint; glyph is white) — e.g. a per-page hue */
    iconColor?: string;
    /** 'filled' (default): solid chip + white glyph; 'tinted': soft tinted chip + coloured glyph */
    iconStyle?: 'filled' | 'tinted';
    to?: string;
    params?: Record<string, string | number | undefined>;
    onclick?: (e: MouseEvent | KeyboardEvent) => void;
    onlongpress?: (e: PointerEvent) => void;
    destructive?: boolean;
    /** checkmark selection rows */
    checked?: boolean;
    chevron?: boolean;
    haptic?: HapticKind | false;
    disabled?: boolean;
    mono?: boolean;
    accessory?: Snippet;
    leading?: Snippet;
    children?: Snippet;
  }

  let {
    title,
    subtitle,
    value,
    icon,
    iconTint = 'accent',
    iconColor,
    iconStyle = 'filled',
    to,
    params,
    onclick,
    onlongpress,
    destructive = false,
    checked,
    chevron,
    haptic = 'tick',
    disabled = false,
    mono = false,
    accessory,
    leading,
    children,
  }: Props = $props();

  const interactive = $derived(!!(to || onclick) && !disabled);
  const showChevron = $derived(chevron ?? (!!to && checked === undefined));
</script>

{#snippet body()}
  <span class="row" class:has-icon={!!icon || !!leading} class:destructive>
    {#if leading}
      <span class="lead">{@render leading()}</span>
    {:else if icon && iconColor}
      <span class="chip custom" class:tinted={iconStyle === 'tinted'} style="--chip:{iconColor}"><Icon name={icon} size={18} stroke={2} /></span>
    {:else if icon}
      <span class="chip tint-{iconTint}" class:tinted={iconStyle === 'tinted' && iconTint !== 'none'}><Icon name={icon} size={iconTint === 'none' ? 22 : 18} stroke={iconTint === 'none' ? 1.75 : 2} /></span>
    {/if}
    <span class="main">
      <span class="text">
        <span class="title">{title}</span>
        {#if subtitle}<span class="sub">{subtitle}</span>{/if}
      </span>
      {#if children}{@render children()}{/if}
      {#if value !== undefined && value !== ''}<span class="value num" class:mono class:selectable={mono}>{value}</span>{/if}
      {#if accessory}<span class="acc">{@render accessory()}</span>{/if}
      {#if checked}<span class="check"><Icon name="check" size={18} stroke={2.4} /></span>{/if}
      {#if showChevron && interactive}<span class="chev"><Icon name="chevron-right" size={15} stroke={2.25} /></span>{/if}
    </span>
  </span>
{/snippet}

{#if interactive || onlongpress}
  <Pressable class="lrow" {to} {params} {onclick} {onlongpress} {haptic} {disabled} feedback="highlight">
    {@render body()}
  </Pressable>
{:else}
  <div class="lrow static" class:disabled>{@render body()}</div>
{/if}

<style>
  :global(.lrow) {
    display: block;
    transition: background-color 300ms var(--ease-out);
  }
  :global(.lrow[data-pressed]) {
    transition: none;
  }
  .static.disabled {
    opacity: 0.4;
  }
  .row {
    display: flex;
    align-items: center;
    min-height: var(--row-h);
    padding-left: var(--sp-4);
  }
  .main {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: var(--row-h);
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 10px var(--sp-4) 10px 0;
  }
  .has-icon .main {
    margin-left: var(--sp-3);
  }
  /* inset hairline separator between rows, starting at the text */
  :global(.lrow + .lrow) .main::before,
  /* rows wrapped in a <ContextMenu> (each host holds one row) still get separators */
  :global(:is(.lrow, .cm-host) + .cm-host > .lrow) .main::before,
  :global(.cm-host + .lrow) .main::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .title {
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .destructive .title {
    color: var(--bad);
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* a long value wraps (right-aligned, up to two lines) instead of truncating next to a truncated
     title — two ellipses on one row read as a bug */
  .value {
    flex-shrink: 0;
    max-width: 55%;
    font-size: var(--fs-body);
    line-height: 1.25;
    color: var(--label-3);
    text-align: right;
    overflow: hidden;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .value.mono {
    font-family: var(--font-mono);
    font-size: var(--fs-subhead);
  }
  .acc {
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }
  .check {
    color: var(--accent);
  }
  .chev {
    color: var(--label-4);
    margin-right: -4px;
  }
  .lead {
    display: flex;
  }
  .chip {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #fff;
    flex-shrink: 0;
  }
  .tint-accent { background: var(--accent); color: var(--on-accent); }
  .tint-good { background: oklch(0.68 0.16 150); }
  .tint-warn { background: oklch(0.74 0.15 70); }
  .tint-bad { background: oklch(0.63 0.2 25); }
  .tint-cool { background: oklch(0.64 0.13 235); }
  .tint-neutral { background: oklch(0.56 0.012 var(--hue)); }
  .tint-none { background: none; color: var(--accent); width: 28px; }
  .custom { background: var(--chip); color: #fff; }
  .chip.tinted { background: color-mix(in oklab, var(--c) 15%, transparent); color: var(--c); }
  .tinted.tint-accent { --c: var(--accent); }
  .tinted.tint-good { --c: var(--good); }
  .tinted.tint-warn { --c: var(--warn); }
  .tinted.tint-bad { --c: var(--bad); }
  .tinted.tint-cool { --c: var(--cool); }
  .tinted.tint-neutral { --c: var(--label-2); }
  .custom.tinted { --c: var(--chip); }
</style>
