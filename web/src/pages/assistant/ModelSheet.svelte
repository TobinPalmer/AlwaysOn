<!--
  Model picker. Auto (the agent's default chat model, switching to the vision model for photos) sits
  on top as the recommended choice; below, one row per model with what it's good at, whether a
  session is already warm ("Ready", first words in ~0.6 s) or will cold-start (~10 s), remaining
  quota as a small ring (tinted only when it's running low), and an inline Low / Med / High effort
  control for models that come in several efforts. Changing the effort of the selected model applies
  it in place; tapping a row picks that model and closes the sheet.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import type { AiModel, AiModelsResponse, AiStatus } from '$lib/types/ai';
  import { effortShort, familyLabel, firstWords, groupByModel, isWarm, shortName, strength, type ModelGroup } from './models';
  import { chat } from './store.svelte';

  interface Props {
    open?: boolean;
    data: AiModelsResponse | null;
    error?: string | null;
    selected: string;
    /** /ai/status (warm sessions + first-word latency); optional */
    status?: AiStatus | null;
    onselect: (id: string) => void;
    onretry: () => void;
  }
  let { open = $bindable(false), data, error = null, selected, status = null, onselect, onretry }: Props = $props();

  const groups = $derived(data ? groupByModel(data.models) : []);
  const families = $derived(
    ['gemini', 'claude', 'other']
      .map((f) => ({ family: f, label: familyLabel(f), items: groups.filter((g) => (f === 'other' ? g.family !== 'gemini' && g.family !== 'claude' : g.family === f)) }))
      .filter((f) => f.items.length),
  );
  const byId = (id: string) => data?.models.find((m) => m.id === id);
  const def = $derived(data ? byId(data.defaults.chat) : undefined);
  const vision = $derived(data ? byId(data.defaults.vision) : undefined);
  /** many rows: open tall so the list doesn't end mid-row */
  const detents = $derived<('medium' | 'large')[]>(groups.length + 1 > 5 ? ['large'] : ['medium', 'large']);

  // effort shown per model row: the one just picked, the selected variant, the agent default, Medium, the first
  let picked = $state<Record<string, string>>({});
  function variantOf(g: ModelGroup): AiModel {
    const v = g.variants;
    return (
      v.find((m) => m.id === picked[g.key]) ??
      v.find((m) => m.id === selected) ??
      v.find((m) => m.id === data?.defaults.chat) ??
      v.find((m) => m.effort === 'medium') ??
      v[0]
    );
  }
  const isSel = (g: ModelGroup) => g.variants.some((m) => m.id === selected);
  const out = (m: AiModel) => m.quota_remaining != null && m.quota_remaining <= 0.02;

  function setEffort(g: ModelGroup, id: string) {
    picked[g.key] = id;
    if (!isSel(g)) return;
    // the selected model: switch effort in place (keeps the sheet open) and warm it
    chat.model = id;
    chat.savePrefs();
    void api.post('/ai/warm', { model: id }).catch(() => {});
  }

  function pick(id: string) {
    haptic('select');
    onselect(id);
    setTimeout(() => (open = false), 160);
  }

  function resetFor(name: string): string | null {
    const q = status?.quota?.find((x) => x.model === name || shortName({ id: '', name: x.model }) === name);
    return q?.reset ?? null;
  }

  const quotaTone = (q: number) => (q < 0.12 ? 'var(--bad)' : q < 0.35 ? 'var(--warn)' : 'var(--label-3)');
  const autoWarm = $derived(!!def && isWarm(status, def.id));
</script>

{#snippet quota(m: AiModel)}
  {#if m.quota_remaining != null}
    {@const q = Math.max(0, m.quota_remaining)}
    <span class="quota" class:low={q < 0.35} style="--qc:{quotaTone(q)}" title="{Math.round(q * 100)}% of the quota left">
      <Ring value={Math.max(0.04, q)} size={18} stroke={2.5} color={quotaTone(q)} label="{Math.round(q * 100)}% quota left" />
      <span class="qn num">{Math.round(q * 100)}%</span>
    </span>
  {/if}
{/snippet}

{#snippet ready()}
  <span class="ready"><Icon name="bolt" size={11} stroke={2.4} />Ready</span>
{/snippet}

<Sheet bind:open title="Model" subtitle="Runs through Antigravity on your PC" {detents}>
  {#if error && !data}
    <EmptyState icon="warning" tone="warn" title="Couldn’t load models" body={error} compact>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={onretry}>Try again</Button>{/snippet}
    </EmptyState>
  {:else if !data}
    <div class="sk" aria-busy="true">
      <Skeleton h={76} r="12px" delay={0} />
      {#each [0, 1, 2, 3] as i (i)}<Skeleton h={64} r="12px" delay={0} />{/each}
    </div>
  {:else}
    <section class="group">
      <div class="rows surface">
        <Pressable class="mrow auto" onclick={() => pick('')} haptic={false} feedback="highlight" label="Auto, recommended" selected={selected === ''}>
          <span class="chip"><Icon name="sparkle" size={18} stroke={2} /></span>
          <span class="text">
            <span class="title">Auto <span class="rec">Recommended</span></span>
            <span class="str">
              {def ? shortName(def) : 'Your default model'} for chat{vision && vision.id !== def?.id ? `, ${shortName(vision)} for photos` : ''}
            </span>
            {#if def && status}
              <span class="meta">{#if autoWarm}{@render ready()}{/if}{firstWords(status, def.id)}</span>
            {/if}
          </span>
          <span class="check">{#if selected === ''}<Icon name="check" size={18} stroke={2.4} />{/if}</span>
        </Pressable>
      </div>
    </section>

    {#each families as f (f.family)}
      <section class="group">
        <h3 class="gh t-eyebrow">{f.label}</h3>
        <div class="rows surface">
          {#each f.items as g (g.key)}
            {@const m = variantOf(g)}
            {@const sel = isSel(g)}
            {@const reset = out(m) ? resetFor(m.name) : null}
            <div class="item" class:disabled={out(m)}>
              <Pressable class="mrow" onclick={() => pick(m.id)} haptic={false} feedback="highlight" disabled={out(m)} label="{g.name}{g.variants.length > 1 && m.effort ? `, ${m.effort} effort` : ''}" selected={sel}>
                <span class="text">
                  <span class="title"><span class="name">{g.name}</span>{#if isWarm(status, m.id)}{@render ready()}{/if}</span>
                  <span class="str">{out(m) ? `Quota used up${reset ? ` · resets ${reset}` : ''}` : strength(g.name, g.family)}</span>
                  {#if status && !out(m)}<span class="meta">{firstWords(status, m.id)}</span>{/if}
                </span>
                {@render quota(m)}
                <span class="check">{#if sel}<Icon name="check" size={18} stroke={2.4} />{/if}</span>
              </Pressable>
              {#if g.variants.length > 1}
                <div class="effort">
                  <span class="el">Effort</span>
                  <div class="seg">
                    <Segmented
                      size="sm"
                      label="{g.name} reasoning effort"
                      options={g.variants.map((v) => ({ value: v.id, label: effortShort(v.effort) }))}
                      value={m.id}
                      onchange={(id) => setEffort(g, id)}
                    />
                  </div>
                </div>
              {/if}
            </div>
          {/each}
        </div>
      </section>
    {/each}
    <p class="foot">
      Auto is right for most questions. Pick a bigger model for tricky troubleshooting or long scripts, and Carbon for photos and screenshots. Higher effort thinks longer and uses more quota. Models without a warm session take about 10 s to start.
    </p>
  {/if}
</Sheet>

<style>
  .sk {
    display: grid;
    gap: 8px;
  }
  .group {
    margin: 0 0 var(--sp-6);
  }
  .gh {
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .rows {
    overflow: hidden;
    border-radius: var(--r-card);
  }
  .item {
    position: relative;
  }
  .item + .item::before {
    content: '';
    position: absolute;
    z-index: 1;
    left: var(--sp-4);
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .rows :global(.mrow) {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 60px;
    padding: 10px var(--sp-4);
    text-align: left;
    transition: background-color 300ms var(--ease-out);
  }
  .rows :global(.mrow[data-pressed]) {
    transition: none;
  }
  .rows :global(.mrow.auto) {
    min-height: 72px;
  }
  .disabled :global(.mrow) {
    opacity: 0.45;
  }
  .chip {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 8px;
    background: var(--accent);
    color: var(--on-accent);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .title {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: var(--fs-body);
    color: var(--label);
    white-space: nowrap;
    min-width: 0;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rec {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--accent);
  }
  .str {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .ready {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 18px;
    padding: 0 7px 0 5px;
    border-radius: var(--r-pill);
    background: var(--good-bg);
    color: var(--good);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
    flex-shrink: 0;
  }
  .quota {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
  }
  .qn {
    min-width: 30px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: right;
  }
  .quota.low .qn {
    color: var(--qc);
    font-weight: var(--w-semibold);
  }
  .check {
    width: 18px;
    flex-shrink: 0;
    display: grid;
    color: var(--accent);
  }
  .effort {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 0 calc(var(--sp-4) + 30px) 12px var(--sp-4);
    margin-top: -4px;
  }
  .el {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .seg {
    flex: 1;
    max-width: 240px;
    margin-left: auto;
  }
  .foot {
    margin: -12px var(--sp-4) var(--sp-6);
    color: var(--label-3);
    font-size: var(--fs-footnote);
    text-wrap: pretty;
  }
</style>
