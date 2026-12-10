<!--
  App icon squircle: the PC's icon when it loads, else a tinted monogram (stable colour per name).
    <AppTile name="eldenring.exe" src={url} size={30} />
-->
<script lang="ts">
  interface Props {
    name: string;
    src?: string | null;
    size?: number;
  }
  let { name, src = null, size = 30 }: Props = $props();
  let broken = $state(false);
  $effect(() => {
    void src;
    broken = false;
  });
  const HUES = [25, 55, 140, 175, 200, 235, 345];
  const clean = $derived(name.replace(/\.exe$/i, '').replace(/[^a-z0-9]/gi, ''));
  const hue = $derived(HUES[[...clean.toLowerCase()].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length]);
  const glyph = $derived((clean[0] ?? '?').toUpperCase());
</script>

{#if src && !broken}
  <img class="tile" {src} alt="" width={size} height={size} style="--s:{size}px" loading="lazy" onerror={() => (broken = true)} />
{:else}
  <span class="tile mono" style="--s:{size}px;--h:{hue}" aria-hidden="true">{glyph}</span>
{/if}

<style>
  .tile {
    width: var(--s);
    height: var(--s);
    flex: none;
    border-radius: calc(var(--s) * 0.24);
    object-fit: cover;
  }
  .mono {
    display: grid;
    place-items: center;
    background: oklch(0.62 0.13 var(--h));
    color: #fff;
    font-weight: var(--w-bold, 700);
    font-size: calc(var(--s) * 0.46);
    line-height: 1;
  }
  :global([data-theme='light']) .mono {
    background: oklch(0.6 0.14 var(--h));
  }
</style>
