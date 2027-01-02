<script lang="ts">
  import { onMount } from 'svelte';
  let { value }: { value?: string } = $props();
  let today = $state(new Date());
  onMount(() => {
    const timer = setInterval(() => today = new Date(), 60000);
    return () => clearInterval(timer);
  });
  const days = $derived.by(() => {
    if (!value || !/^\d{4}-\d\d-\d\d$/.test(value)) return;
    const [, month, day] = value.split('-').map(Number);
    const year = today.getFullYear();
    const start = Date.UTC(year, today.getMonth(), today.getDate());
    for (let y = year; y <= year + 8; y++) {
      const next = new Date(Date.UTC(y, month - 1, day));
      if (next.getTime() >= start && next.getUTCMonth() === month - 1 && next.getUTCDate() === day)
        return (next.getTime() - start) / 86400000;
    }
  });
</script>

{#if days !== undefined}
  <small class:today={days === 0} class:soon={days > 0 && days <= 7}>
    Birthday {days === 0 ? 'today' : days === 1 ? 'tomorrow' : 'in ' + days + ' days'}
  </small>
{/if}

<style>
  small { display:inline-flex; align-items:center; gap:6px; width:fit-content; font-size:var(--fs-footnote); font-weight:600; color:var(--label-2); font-variant-numeric:tabular-nums; }
  small::before { content:''; width:7px; height:7px; border-radius:50%; background:currentColor; }
  .today { color:light-dark(#087549,#55dc98); }
  .soon { color:var(--accent); }
</style>
