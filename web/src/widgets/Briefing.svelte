<!--
  AI briefing: the first thing on Home. Live topic `ai.briefing`, falls back to GET /ai/briefing.
  Refresh regenerates (POST /ai/briefing/refresh); the sparkle opens a follow-up conversation.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { briefing as getBriefing, refreshBriefing } from '$lib/core/ai';
  import { ago } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte';
  import type { AiBriefing } from '$lib/types/ai';

  type Payload = AiBriefing | { briefing: AiBriefing | null } | null;
  const t = topic<Payload>('ai.briefing');

  let fetched = $state<AiBriefing | null>(null);
  let failed = $state(false);
  let busy = $state(false);
  let now = $state(Date.now());

  const live = $derived.by(() => {
    const v = t.value;
    if (!v) return null;
    return 'briefing' in v ? v.briefing : v;
  });
  const b = $derived(live ?? fetched);

  $effect(() => {
    const timer = setTimeout(() => {
      if (!live && !fetched)
        getBriefing()
          .then((r) => (fetched = r))
          .catch(() => (failed = true));
    }, 600);
    const tick = setInterval(() => (now = Date.now()), 30_000);
    return () => {
      clearTimeout(timer);
      clearInterval(tick);
    };
  });

  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const r = await refreshBriefing();
      if (r) fetched = r;
      if (r) t.patch(() => r);
    } catch (e) {
      toast.error(e);
    } finally {
      busy = false;
    }
  }
</script>

<Card
  title="Briefing"
  icon="sparkle"
  meta={b ? ago(b.generated_ms, now) : undefined}
  stale={t.stale && !!live}
  ai={{ topic: 'briefing', title: 'Briefing', data: b }}
>
  {#snippet accessory()}
    <Button round variant="plain" size="sm" icon="refresh" label="Refresh briefing" loading={busy} onclick={refresh} />
  {/snippet}
  {#if b}
    <p class="lead" class:dim={busy}>{b.text}</p>
    {#if b.bullets.length}
      <ul class:dim={busy}>
        {#each b.bullets as line, i (i)}
          <li>{line}</li>
        {/each}
      </ul>
    {/if}
  {:else if failed}
    <p class="empty">No briefing yet. Tap refresh and your assistant will write one.</p>
  {:else}
    <Skeleton lines={3} />
  {/if}
</Card>

<style>
  .lead {
    font-size: var(--fs-body);
    line-height: 1.38;
    letter-spacing: -0.012em;
    color: var(--label);
    text-wrap: pretty;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  ul {
    list-style: none;
    margin-top: var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: 6px;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  li {
    position: relative;
    padding-left: 16px;
    font-size: var(--fs-subhead);
    line-height: 1.38;
    color: var(--label-2);
    text-wrap: pretty;
  }
  li::before {
    content: '';
    position: absolute;
    left: 3px;
    top: 0.62em;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--accent);
    opacity: 0.8;
  }
  .dim {
    opacity: 0.45;
  }
  .empty {
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
</style>
