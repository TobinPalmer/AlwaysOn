<!--
  Renders a QR code for `value` as crisp SVG (dark modules on white, quiet zone included — scanners
  need the light border even in dark mode). Encoded on the client by ./qr.ts.
    <QrCode value={invite.url} size={196} label="Pairing link" />
-->
<script lang="ts">
  import { encodeQr, qrPath, type Ecc } from './qr';

  interface Props {
    value: string;
    size?: number;
    ecc?: Ecc;
    label?: string;
  }
  let { value, size = 200, ecc = 'M', label = 'QR code' }: Props = $props();

  const QUIET = 3;
  const qr = $derived.by(() => {
    try {
      return encodeQr(value, ecc);
    } catch {
      return null;
    }
  });
  const d = $derived(qr ? qrPath(qr) : '');
  const box = $derived((qr?.size ?? 21) + QUIET * 2);
</script>

<svg
  class="qr"
  width={size}
  height={size}
  viewBox="{-QUIET} {-QUIET} {box} {box}"
  role="img"
  aria-label={label}
  shape-rendering="crispEdges"
>
  <rect x={-QUIET} y={-QUIET} width={box} height={box} rx="2.4" fill="#fff" />
  {#key d}<path class="mods" {d} fill="#0b0c0e" />{/key}
</svg>

<style>
  .qr {
    display: block;
  }
  .mods {
    animation: qr-in var(--dur-ui, 280ms) var(--ease-out, ease-out) both;
  }
  @keyframes qr-in {
    from {
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .mods {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .mods {
      animation: none;
    }
  }
</style>
