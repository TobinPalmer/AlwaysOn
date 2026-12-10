<!-- File-type icon: a folder, or a document page with a coloured type mark (iOS Files style, theme-aware). -->
<script lang="ts" module>
  import type { FileKind } from './files';
  const TONE: Record<FileKind, string> = {
    folder: 'var(--accent)', image: 'var(--cool)', video: 'var(--warn)', audio: 'var(--bad)', pdf: 'var(--bad)',
    archive: 'var(--label-2)', app: 'var(--accent)', disk: 'var(--label-2)', text: 'var(--label-2)', code: 'var(--good)',
    doc: 'var(--accent)', sheet: 'var(--good)', slide: 'var(--warn)', link: 'var(--accent)', other: 'var(--label-3)',
  };
  export const toneOf = (k: FileKind) => TONE[k];
</script>

<script lang="ts">
  import type { IconName } from '$lib/ui/icons';
  import Icon from '$lib/ui/Icon.svelte';

  interface Props {
    kind: FileKind;
    ext?: string | null;
    size?: number;
    /** glyph drawn on a folder (Downloads, Desktop…) */
    glyph?: IconName;
  }
  let { kind, ext = null, size = 40, glyph }: Props = $props();

  const label = $derived.by(() => {
    if (kind === 'pdf') return 'PDF';
    if (kind === 'doc') return 'W';
    if (kind === 'sheet') return 'X';
    if (kind === 'slide') return 'P';
    const e = (ext ?? '').toUpperCase();
    return e.length <= 4 ? e : e.slice(0, 3);
  });
</script>

<span class="fi" style="--t:{TONE[kind]}; width:{size}px; height:{size}px" aria-hidden="true">
  {#if kind === 'folder'}
    <svg viewBox="0 0 40 40" width={size} height={size}>
      <path class="back" d="M4 10.5A3.5 3.5 0 0 1 7.5 7h8.1c1 0 1.9.4 2.6 1.1l1.6 1.7c.6.7 1.5 1 2.4 1h10.3A3.5 3.5 0 0 1 36 14.3V30a3.5 3.5 0 0 1-3.5 3.5h-25A3.5 3.5 0 0 1 4 30Z" />
      <path class="front" d="M4 15.8a2.8 2.8 0 0 1 2.8-2.8h26.4a2.8 2.8 0 0 1 2.8 2.8V30a3.5 3.5 0 0 1-3.5 3.5h-25A3.5 3.5 0 0 1 4 30Z" />
    </svg>
    {#if glyph && size >= 28}
      <span class="fg" style="top:{size * 0.37}px"><Icon name={glyph} size={Math.round(size * 0.36)} stroke={2.2} /></span>
    {/if}
  {:else}
    <svg viewBox="0 0 40 40" width={size} height={size}>
      <path class="page" d="M10 3.5h13.6c.8 0 1.6.3 2.1.9l6.9 6.9c.6.6.9 1.3.9 2.1v21.1a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2v-29a2 2 0 0 1 2-2Z" />
      <path class="fold" d="M23.5 3.6v6.9a2 2 0 0 0 2 2h7" />
      {#if kind === 'image'}
        <circle class="mk" cx="16" cy="19" r="2.4" />
        <path class="mk" d="m11.5 31 6.2-6.8 3.6 3.6 3.4-3.9 4.8 7.1Z" />
      {:else if kind === 'video'}
        <path class="mk" d="M17 19.3v9.4a.8.8 0 0 0 1.2.7l7.3-4.7a.8.8 0 0 0 0-1.4l-7.3-4.7a.8.8 0 0 0-1.2.7Z" />
      {:else if kind === 'audio'}
        <path class="mk-s" d="M18.5 29.5V19.3l7-1.8v9.6" />
        <circle class="mk" cx="16.6" cy="29.5" r="2.2" /><circle class="mk" cx="23.6" cy="27.2" r="2.2" />
      {:else if kind === 'archive'}
        <path class="mk-s" d="M20.5 4v2.5M20.5 8.5v2.5M20.5 13v2.5M20.5 17.5V20" />
        <rect class="mk" x="18.3" y="21" width="4.4" height="6" rx="1.2" />
      {:else if kind === 'app'}
        <rect class="mk-s" x="13" y="18" width="15" height="11.5" rx="2" /><path class="mk-s" d="M13 21.5h15" />
      {:else if kind === 'link'}
        <path class="mk-s" d="M16 28.5 25 19.5M18.5 19.5H25V26" />
      {:else if kind === 'text' || kind === 'code' || kind === 'disk' || kind === 'other'}
        {#if label && kind !== 'other'}
          <text class="lbl" x="20.5" y="29" text-anchor="middle" font-size={label.length > 3 ? 6.4 : 7.4}>{label}</text>
        {/if}
        {#if kind === 'text'}<path class="mk-s ln" d="M13 15.5h10M13 19h15" />{/if}
        {#if kind === 'code'}<path class="mk-s" d="m17 15.5-3.2 3 3.2 3M24 15.5l3.2 3-3.2 3" />{/if}
        {#if kind === 'disk'}<circle class="mk-s" cx="20.5" cy="18" r="4.6" /><circle class="mk" cx="20.5" cy="18" r="1.2" />{/if}
        {#if kind === 'other' && label}<text class="lbl" x="20.5" y="25.5" text-anchor="middle" font-size={label.length > 3 ? 6.4 : 7.4}>{label}</text>{/if}
      {:else}
        <rect class="band" x="8" y="22" width="25.5" height="9" />
        <text class="lbl inv" x="20.75" y="29" text-anchor="middle" font-size={label.length > 1 ? 6.6 : 7.6}>{label}</text>
      {/if}
    </svg>
  {/if}
</span>

<style>
  .fi {
    position: relative;
    display: inline-grid;
    place-items: center;
    flex: none;
  }
  svg {
    display: block;
    overflow: visible;
  }
  .back {
    fill: color-mix(in srgb, var(--t) 72%, #000);
  }
  .front {
    fill: var(--t);
  }
  :global([data-theme='light']) .back {
    fill: color-mix(in srgb, var(--t) 70%, #fff);
  }
  .fg {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    display: grid;
    place-items: center;
    color: color-mix(in srgb, #000 42%, var(--t));
  }
  :global([data-theme='light']) .fg {
    color: rgb(255 255 255 / 0.92);
  }
  .page {
    fill: color-mix(in srgb, var(--t) 10%, var(--surface-3, var(--fill)));
    stroke: color-mix(in srgb, var(--t) 22%, var(--separator));
    stroke-width: 0.8;
  }
  :global([data-theme='light']) .page {
    fill: #fff;
    stroke: color-mix(in srgb, var(--t) 25%, rgb(0 0 0 / 0.14));
  }
  .fold {
    fill: none;
    stroke: color-mix(in srgb, var(--t) 22%, var(--separator));
    stroke-width: 0.8;
    stroke-linejoin: round;
  }
  .mk {
    fill: var(--t);
  }
  .mk-s {
    fill: none;
    stroke: var(--t);
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .mk-s.ln {
    stroke-width: 1.6;
    opacity: 0.55;
  }
  .band {
    fill: var(--t);
  }
  .lbl {
    font-family: var(--font-ui);
    font-weight: 800;
    fill: var(--t);
    letter-spacing: 0.02em;
  }
  .lbl.inv {
    fill: #fff;
  }
</style>
