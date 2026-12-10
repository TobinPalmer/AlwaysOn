<!--
  Model picker: Auto (the agent's default chat model) or any model `agy` exposes, Gemini first, with
  reasoning effort and remaining quota. Picking one warms a session so the next reply starts fast.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Button from '$lib/ui/Button.svelte';
  import type { AiModel, AiModelsResponse } from '$lib/types/ai';
  import { effortLabel, groupModels, shortName } from './models';

  interface Props {
    open?: boolean;
    data: AiModelsResponse | null;
    error?: string | null;
    selected: string;
    onselect: (id: string) => void;
    onretry: () => void;
  }
  let { open = $bindable(false), data, error = null, selected, onselect, onretry }: Props = $props();

  const groups = $derived(data ? groupModels(data.models) : []);
  const byId = (id: string) => data?.models.find((m) => m.id === id);
  const def = $derived(data ? byId(data.defaults.chat) : undefined);
  const vision = $derived(data ? byId(data.defaults.vision) : undefined);

  const sub = (m: AiModel) => {
    const parts: string[] = [];
    if (m.effort) parts.push(`${effortLabel(m.effort)} effort`);
    if (m.quota_remaining != null) parts.push(m.quota_remaining <= 0.02 ? 'Quota used up' : `${Math.round(m.quota_remaining * 100)}% quota left`);
    if (data?.defaults.fast === m.id) parts.push('fastest');
    return parts.join(' · ');
  };

  function pick(id: string) {
    onselect(id);
    setTimeout(() => (open = false), 160);
  }
</script>

<Sheet bind:open title="Model" subtitle="Runs through Antigravity on your PC" detents={['medium', 'large']}>
  {#if error && !data}
    <EmptyState icon="warning" tone="warn" title="Couldn’t load models" body={error} compact>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={onretry}>Try again</Button>{/snippet}
    </EmptyState>
  {:else if !data}
    <div class="sk">{#each [0, 1, 2, 3, 4] as i (i)}<Skeleton h={50} r="12px" delay={0} />{/each}</div>
  {:else}
    <ListGroup footer="Auto uses your default chat model and switches to {vision ? shortName(vision) : 'a vision model'} for photos and screenshots.">
      <ListRow
        title="Auto"
        subtitle={def ? `${shortName(def)}${def.effort ? ` · ${effortLabel(def.effort)}` : ''}` : 'Agent default'}
        icon="sparkle"
        iconTint="accent"
        checked={selected === '' ? true : undefined}
        onclick={() => pick('')}
        haptic="select"
      />
    </ListGroup>
    {#each groups as g (g.family)}
      <ListGroup header={g.label}>
        {#each g.models as m (m.id)}
          <ListRow
            title={shortName(m)}
            subtitle={sub(m)}
            checked={selected === m.id ? true : undefined}
            disabled={m.quota_remaining != null && m.quota_remaining <= 0.02}
            onclick={() => pick(m.id)}
            haptic="select"
          >
            {#snippet accessory()}
              {#if m.quota_remaining != null}
                <span class="q" style="--v:{Math.max(0.03, m.quota_remaining)}" class:low={m.quota_remaining < 0.2} aria-hidden="true"><span></span></span>
              {/if}
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/each}
  {/if}
</Sheet>

<style>
  .sk {
    display: grid;
    gap: 8px;
  }
  .q {
    display: block;
    width: 36px;
    height: 5px;
    border-radius: var(--r-pill);
    background: var(--fill-2);
    overflow: hidden;
  }
  .q span {
    display: block;
    height: 100%;
    width: 100%;
    border-radius: inherit;
    background: var(--good);
    transform-origin: left;
    transform: scaleX(var(--v));
  }
  .q.low span {
    background: var(--warn);
  }
</style>
