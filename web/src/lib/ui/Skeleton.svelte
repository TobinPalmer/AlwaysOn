<!--
  Loading placeholder with a soft shimmer. Appears after a 200 ms delay so fast loads never flash.
    <Skeleton w="60%" h={14} />   <Skeleton h={120} r="var(--r-card)" />   <Skeleton lines={3} />
-->
<script lang="ts">
  interface Props {
    w?: string | number;
    h?: string | number;
    r?: string;
    lines?: number;
    delay?: number;
    class?: string;
  }
  let { w = '100%', h = 14, r = '6px', lines = 1, delay = 200, class: cls = '' }: Props = $props();
  const css = (v: string | number) => (typeof v === 'number' ? `${v}px` : v);
</script>

<span class="sk-wrap {cls}" style="animation-delay:{delay}ms" aria-hidden="true">
  {#each Array(lines) as _, i (i)}
    <span class="sk" style="width:{lines > 1 && i === lines - 1 ? '62%' : css(w)};height:{css(h)};border-radius:{r}"></span>
  {/each}
</span>

<style>
  .sk-wrap {
    display: flex;
    flex-direction: column;
    gap: 8px;
    opacity: 0;
    animation: ao-fade-in 300ms var(--ease-out) forwards;
  }
  .sk {
    position: relative;
    display: block;
    overflow: hidden;
    background: var(--skeleton);
  }
  .sk::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, transparent, var(--skeleton-hi), transparent);
    transform: translateX(-100%);
    animation: ao-shimmer 1.6s var(--ease-in-out) infinite;
  }
  :global([data-motion='reduce']) .sk::after {
    display: none;
  }
</style>
