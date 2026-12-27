<!--
  Model picker. Auto (the agent's default chat model, switching to its vision model for photos) is the
  big recommended choice on top. Everything else sits under "Choose a model" (collapsed while Auto is
  selected): one row per model with a distinct line on what it's good at (derived from the agent's
  defaults and effort range), whether a session is warm ("Ready") or cold-starts (measured: models.ts coldStartOf), and the
  quota left ("27% left", tinted like the Usage rings). Only the selected model shows its thinking
  effort, behind a "Thinking: Medium ›" disclosure. Picking a row confirms with a haptic and lets the
  checkmark land before the sheet closes. `#/assistant?sheet=model&models=all` opens the list expanded.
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
  import { session } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { AiModel, AiModelsResponse, AiStatus } from '$lib/types/ai';
  import { coldSecs, coldStartOf, deepestOf, effortLabel, effortShort, familyLabel, firstWords, groupByModel, isWarm, nickname, rememberModelLabel, shortName, strengths, type ModelGroup } from './models';
  import { leftTone } from './usage';
  import { chat } from './store.svelte.js';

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

  const reduced = $derived(settings.reducedMotion);
  const pc = $derived(session.info?.name || 'your PC');

  const groups = $derived(data ? groupByModel(data.models) : []);
  const families = $derived(
    ['gemini', 'purdue', 'openai', 'claude', 'other']
      .map((f) => ({ family: f, label: f === 'purdue' ? 'Purdue GenAI Studio' : f === 'openai' ? 'OpenAI' : familyLabel(f), items: groups.filter((g) => (g.variants[0].provider ?? g.family) === f) }))
      .filter((f) => f.items.length),
  );
  const lines = $derived(strengths(groups, data?.defaults));
  const byId = (id: string) => data?.models.find((m) => m.id === id);
  const def = $derived(data ? byId(data.defaults.chat) : undefined);
  const vision = $derived(data ? byId(data.defaults.vision) : undefined);
  const groupOf = (id: string | undefined) => (id ? groups.find((g) => g.variants.some((m) => m.id === id)) : undefined);
  // same single classification as the row lines (models.ts), so the footer can't contradict a row
  const deepest = $derived(deepestOf(groups, data?.defaults));

  // ------------------------------------------------------------ copy derived from the models
  const autoLine = $derived.by(() => {
    if (!def) return 'Your default model for chat';
    const parts = [`${nickname(shortName(def))} for chat`];
    if (vision && groupOf(vision.id) !== groupOf(def.id)) parts.push(`${nickname(shortName(vision))} for photos`);
    return parts.join(' · ');
  });
  const cold = $derived(coldStartOf(status?.runner?.recent));
  const foot = $derived.by(() => {
    const s: string[] = ['Auto is right for most questions.'];
    if (vision && groupOf(vision.id) !== groupOf(def?.id)) s.push(`It already switches to ${groupOf(vision.id)?.name ?? shortName(vision)} when you attach a photo or screenshot.`);
    if (deepest) s.push(`Pick ${deepest.name} for tricky troubleshooting or long scripts.`);
    // the same measured value as each row's "Starts in ~…" and Usage's keep-warm card (models.ts coldStartOf)
    if (cold) s.push(`Without a warm session, first words take ~${coldSecs(cold.coldMs)} (average of your last ${cold.n} cold starts).`);
    else s.push('Models without a warm session take a few seconds longer to start.');
    return s.join(' ');
  });

  // ------------------------------------------------------------ list state
  let expanded = $state(false);
  let wasOpen = false;
  $effect(() => {
    // each time the sheet opens: show the list when a specific model is chosen (or asked for by URL)
    if (open && !wasOpen) expanded = selected !== '' || (typeof location !== 'undefined' && /[?&]models=all\b/.test(location.hash));
    wasOpen = open;
  });
  function toggleList() {
    haptic('select');
    expanded = !expanded;
  }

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

  // the label the top bar shows; remembered so a cold start paints it straight away
  $effect(() => {
    if (!data) return;
    const id = selected || data.defaults.chat;
    rememberModelLabel(shortName(byId(id), id));
  });

  let thinkingOpen = $state(false);
  function toggleThinking() {
    haptic('select');
    thinkingOpen = !thinkingOpen;
  }

  function setEffort(g: ModelGroup, id: string) {
    // Segmented already plays the selection haptic on press; this applies the change
    picked[g.key] = id;
    if (!isSel(g)) return;
    // the selected model: switch effort in place (keeps the sheet open) and warm it
    chat.model = id;
    chat.savePrefs();
    rememberModelLabel(shortName(byId(id), id));
    void api.post('/ai/warm', { model: id }).catch(() => {});
  }

  let closing: ReturnType<typeof setTimeout> | 0 = 0;
  function pick(id: string) {
    if (closing) clearTimeout(closing);
    if (id === selected) {
      haptic('tick');
      open = false;
      return;
    }
    haptic('success');
    thinkingOpen = false;
    onselect(id);
    rememberModelLabel(id ? shortName(byId(id), id) : def ? shortName(def) : null);
    // let the checkmark land before the sheet goes
    closing = setTimeout(() => ((closing = 0), (open = false)), reduced ? 220 : 480);
  }

  function resetFor(name: string): string | null {
    const q = status?.quota?.find((x) => x.model === name || shortName({ id: '', name: x.model }) === name);
    return q?.reset ?? null;
  }

  const autoWarm = $derived(!!def && isWarm(status, def.id));
  const preview = $derived.by(() => {
    const names = groups.map((g) => nickname(g.name));
    return names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ');
  });
  const chosen = $derived(groupOf(selected));
</script>

{#snippet quota(m: AiModel)}
  {#if m.quota_remaining != null}
    {@const pct = Math.round(Math.max(0, m.quota_remaining) * 100)}
    <span class="quota" style="--qc:{leftTone(pct)}" title="{pct}% of this model’s quota left">
      <Ring value={Math.max(0.04, pct / 100)} size={16} stroke={2.5} color={leftTone(pct)} />
      <span class="qn num">{pct}% left</span>
    </span>
  {/if}
{/snippet}

{#snippet ready()}
  <span class="ready"><Icon name="bolt" size={11} stroke={2.4} />Ready</span>
{/snippet}

{#snippet check(on: boolean)}
  <span class="check" class:on aria-hidden="true">{#if on}<Icon name="check" size={19} stroke={2.6} />{/if}</span>
{/snippet}

<Sheet bind:open title="Model" subtitle="Providers configured on {pc}" detents={['auto']}>
  {#if error && !data}
    <EmptyState icon="warning" tone="warn" title="Couldn’t load models" body={error} compact>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={onretry}>Try again</Button>{/snippet}
    </EmptyState>
  {:else if !data}
    <div class="sk" aria-busy="true">
      <Skeleton h={84} r="12px" delay={0} />
      <Skeleton h={52} r="12px" delay={0} />
    </div>
  {:else}
    <div class="m" class:reduced>
      <section class="group">
        <div class="rows surface">
          <Pressable class="mrow auto" onclick={() => pick('')} haptic={false} feedback="highlight" label="Auto, recommended. {autoLine}" selected={selected === ''}>
            <span class="chip" aria-hidden="true"><Icon name="sparkle" size={20} stroke={2} /></span>
            <span class="text">
              <span class="title strong">Auto <span class="rec">Recommended</span></span>
              <span class="str wrap">{autoLine}</span>
              {#if def && status}
                <span class="meta">{#if autoWarm}{@render ready()}{/if}{firstWords(status, def.id)}</span>
              {/if}
            </span>
            {@render check(selected === '')}
          </Pressable>
        </div>
      </section>

      <section class="group">
        <div class="rows surface">
          <Pressable class="mrow disclose" onclick={toggleList} haptic={false} feedback="highlight" label="Choose a model" pressed={expanded}>
            <span class="text">
              <span class="title">Choose a model</span>
              {#if !expanded}
                <span class="sub">{chosen ? `Using ${chosen.name}` : preview}</span>
              {/if}
            </span>
            <span class="count num">{groups.length}</span>
            <span class="chev" class:open={expanded} aria-hidden="true"><Icon name="chevron-right" size={15} stroke={2.6} /></span>
          </Pressable>
        </div>
      </section>

      {#if expanded}
        <div class="list">
          {#each families as f (f.family)}
            <section class="group">
              <h3 class="gh t-eyebrow">{f.label}</h3>
              <div class="rows surface">
                {#each f.items as g (g.key)}
                  {@const m = variantOf(g)}
                  {@const sel = isSel(g)}
                  {@const reset = out(m) ? resetFor(m.name) : null}
                  <div class="item" class:disabled={out(m)}>
                    <Pressable class="mrow" onclick={() => pick(m.id)} haptic={false} feedback="highlight" disabled={out(m)} label="{g.name}. {lines.get(g.key) ?? ''}" selected={sel}>
                      <span class="text">
                        <span class="title"><span class="name">{g.name}</span>{#if isWarm(status, m.id)}{@render ready()}{/if}</span>
                        <span class="str wrap">{out(m) ? `Quota used up${reset ? ` · resets ${reset}` : ''}` : lines.get(g.key)}</span>
                        {#if status && !m.provider && !out(m)}<span class="meta">{firstWords(status, m.id)}</span>{/if}
                      </span>
                      {@render quota(m)}
                      {@render check(sel)}
                    </Pressable>
                    {#if sel && g.variants.length > 1}
                      <Pressable class="think" onclick={toggleThinking} haptic={false} feedback="highlight" label="Thinking effort: {effortLabel(m.effort)}" pressed={thinkingOpen}>
                        <Icon name="gauge" size={15} stroke={2.2} />
                        <span class="tl">Thinking</span>
                        <span class="tv">{effortLabel(m.effort)}</span>
                        <span class="chev sm" class:open={thinkingOpen} aria-hidden="true"><Icon name="chevron-right" size={13} stroke={2.6} /></span>
                      </Pressable>
                      {#if thinkingOpen}
                        <div class="effort">
                          <Segmented
                            size="sm"
                            label="{g.name} thinking effort"
                            options={g.variants.map((v) => ({ value: v.id, label: effortShort(v.effort) }))}
                            value={m.id}
                            onchange={(id) => setEffort(g, id)}
                          />
                          <p class="why">Higher thinks longer before answering: better on tricky problems, but slower and uses more quota.</p>
                        </div>
                      {/if}
                    {/if}
                  </div>
                {/each}
              </div>
            </section>
          {/each}
        </div>
      {/if}
      <p class="foot">{foot}</p>
    </div>
  {/if}
</Sheet>

<style>
  .sk {
    display: grid;
    gap: 12px;
  }
  .group {
    margin: 0 0 var(--sp-5);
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
    padding: 11px var(--sp-4);
    text-align: left;
    transition: background-color 300ms var(--ease-out);
  }
  .rows :global(.mrow[data-pressed]) {
    transition: none;
  }
  .rows :global(.mrow.auto) {
    min-height: 84px;
    padding-block: 14px;
  }
  .rows :global(.mrow.disclose) {
    min-height: 52px;
  }
  .disabled :global(.mrow) {
    opacity: 0.45;
  }
  .chip {
    width: 40px;
    height: 40px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 11px;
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
  .title.strong {
    font-weight: var(--w-semibold);
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* same capsule as "Ready", in the accent tint */
  .rec {
    display: inline-flex;
    align-items: center;
    height: 18px;
    padding: 0 7px;
    border-radius: var(--r-pill);
    background: color-mix(in oklch, var(--accent) 15%, transparent);
    color: var(--accent);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
    flex-shrink: 0;
  }
  .str {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.3;
  }
  .str.wrap {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    text-wrap: pretty;
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .count {
    font-size: var(--fs-body);
    color: var(--label-3);
  }
  .chev {
    display: grid;
    color: var(--label-3);
    transition: transform var(--dur-spring-press, 300ms) var(--spring-press, var(--ease-out));
  }
  .chev.open {
    transform: rotate(90deg);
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
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium, 500);
    color: var(--qc);
    white-space: nowrap;
  }
  .check {
    width: 20px;
    flex-shrink: 0;
    display: grid;
    color: var(--accent);
  }
  .check.on :global(svg) {
    animation: pop 150ms var(--ease-out) both;
  }
  /* iOS checkmarks just appear: a quick fade with the faintest settle, no bounce */
  @keyframes pop {
    from {
      transform: scale(0.9);
      opacity: 0;
    }
    to {
      transform: scale(1);
      opacity: 1;
    }
  }
  .reduced .check.on :global(svg) {
    animation: none;
  }

  /* "Thinking: Medium ›" disclosure under the selected model */
  .rows :global(.think) {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    min-height: 44px;
    margin-top: -6px;
    padding: 0 var(--sp-4) 4px;
    color: var(--label-2);
    font-size: var(--fs-subhead);
    text-align: left;
  }
  .tl {
    color: var(--label-2);
  }
  .tv {
    margin-left: auto;
    color: var(--label-3);
  }
  .chev.sm {
    margin-right: 3px;
  }
  .effort {
    padding: 2px var(--sp-4) 14px;
    animation: fade-in 220ms var(--ease-out) both;
  }
  .reduced .effort {
    animation: none;
  }
  @keyframes fade-in {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
  }
  .why {
    margin: 8px 2px 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.35;
    text-wrap: pretty;
  }
  .list {
    animation: fade-in 240ms var(--ease-out) both;
  }
  .reduced .list {
    animation: none;
  }
  .foot {
    margin: -6px var(--sp-4) var(--sp-6);
    color: var(--label-3);
    font-size: var(--fs-footnote);
    line-height: 1.4;
    text-wrap: pretty;
  }
</style>
