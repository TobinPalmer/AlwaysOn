<!--
  Power-source glyph for the battery ring centre (icons.ts has no plug yet — see the report).
    <PlugGlyph kind="charging" />  bolt            (charging)
    <PlugGlyph kind="plug" />      plug            (on AC, full)
    <PlugGlyph kind="hold" />      plug + pause    (on AC, held at the charge limit)
  Same 24-unit grid and round caps as Icon.svelte.
-->
<script lang="ts">
  interface Props {
    kind: 'charging' | 'plug' | 'hold';
    size?: number;
    stroke?: number;
    label?: string;
  }
  let { kind, size = 16, stroke = 2.2, label }: Props = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={stroke}
  stroke-linecap="round"
  stroke-linejoin="round"
  role={label ? 'img' : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : 'true'}
>
  {#if kind === 'charging'}
    <path d="M13.5 2.5 4.5 13.5H12l-1.5 8 9-11H12l1.5-8Z" fill="currentColor" stroke-width={stroke * 0.6} />
  {:else if kind === 'plug'}
    <path d="M9 2.5v5M15 2.5v5" />
    <path d="M6 7.5h12v4a6 6 0 0 1-6 6 6 6 0 0 1-6-6v-4Z" />
    <path d="M12 17.5v4" />
  {:else}
    <path d="M6.5 2.5v4.5M12.5 2.5v4.5" />
    <path d="M3.5 7h12v3.5a6 6 0 0 1-6 6 6 6 0 0 1-6-6V7Z" />
    <path d="M9.5 16.5v5" />
    <path d="M18.5 14.5v7M22 14.5v7" stroke-width={stroke * 1.05} />
  {/if}
</svg>

<style>
  svg {
    display: block;
    flex-shrink: 0;
    overflow: visible;
  }
</style>
