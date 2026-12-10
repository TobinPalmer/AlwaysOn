<!--
  "Describe it" composer: plain-English → POST /ai/automation → a draft shown inline as an
  editable card (name, trigger, steps, explanation, warnings). Nothing is created until the user
  taps Add (or Edit to refine it in the full builder). Also used by Shortcuts ("make a shortcut for…").
-->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { fade, slide } from 'svelte/transition';
  import type { ActionSpec } from '$lib/types/core';
  import type { AiAutomationResponse, AutomationDraft } from '$lib/types/ai';
  import type { AutomationInput } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { listActions } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { md } from '$lib/core/md';
  import { GROUPS, isDangerous, metaFor, stepTitle, swatchFor, tileIcon } from './catalog';
  import { TRIGGER_KINDS, fromDraft, kindOf, triggerText } from './triggers';
  import { guessLook } from './templates';
  import { draftShortcut } from './shortcutRun';

  type Look = { icon: string; color: string };
  interface Props {
    mode?: 'automation' | 'shortcut';
    /** prefill (and immediately draft) — deep links like ?ai=… */
    seedText?: string;
    /** names the user already has: examples that duplicate one are hidden */
    existing?: string[];
    /** contextual suggestions ("You often … Make a shortcut?"), shown above the examples */
    suggestions?: { text: string; prompt: string }[];
    onedit: (input: AutomationInput, look: Look) => void;
    oncreated?: () => void;
  }
  let { mode = 'automation', seedText, existing = [], suggestions = [], onedit, oncreated }: Props = $props();

  const STOP = new Set(['the', 'and', 'when', 'mode', 'after', 'below', 'runs', 'tell', 'start', 'with', 'for', 'night', 'day']);
  const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));
  /** an example duplicates an existing item when most of its meaningful words appear in that item's name */
  const dupe = (ex: string) =>
    existing.some((n) => {
      const a = words(ex);
      const b = words(n);
      if (!a.size || !b.size) return false;
      let hit = 0;
      for (const w of a) if ([...b].some((x) => x.startsWith(w.slice(0, 4)))) hit++;
      return hit / a.size >= 0.5 || n.trim().toLowerCase() === ex.toLowerCase();
    });
  const EXAMPLES = $derived(
    (mode === 'automation'
      ? ['Pause mining when I open Steam', 'Quiet the fans after 11 PM', 'Tell me when updates finish', 'Save battery below 20%', 'Cool down if the GPU runs hot', 'Lock the PC when I leave']
      : ['Movie night', 'Start my work day', 'Gaming mode', 'Leaving the desk', 'Focus time']
    ).filter((ex) => !dupe(ex)),
  );

  let text = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let draft = $state<AutomationInput | null>(null);
  let look = $state<Look>({ icon: 'zap', color: '#2f7cf6' });
  let explanation = $state('');
  let warnings = $state<string[]>([]);
  let adding = $state(false);
  let specs = $state<ActionSpec[]>([]);
  let ta = $state<HTMLTextAreaElement>();
  let ctrl: AbortController | null = null;

  onMount(() => {
    listActions()
      .then((s) => (specs = s))
      .catch(() => {});
    if (seedText) {
      text = seedText;
      void submit();
    }
  });
  onDestroy(() => ctrl?.abort());

  function grow() {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`;
  }

  async function submit(e?: Event) {
    e?.preventDefault();
    const q = text.trim();
    if (!q || busy) return;
    ctrl?.abort();
    ctrl = new AbortController();
    busy = true;
    error = null;
    draft = null;
    haptic('light');
    ta?.blur();
    try {
      if (mode === 'shortcut') {
        // POST /ai/shortcut: the agent picks the name, icon and colour too
        const res = await draftShortcut({ text: q }, ctrl.signal);
        const s = res.shortcut;
        if (!s?.actions?.length) throw new Error('The assistant couldn’t find actions for that. Try describing what the PC should do.');
        draft = { name: s.name, enabled: true, trigger: { type: 'manual' }, conditions: [], actions: s.actions, cooldown_s: 0, allow_dangerous: false, notify: false };
        const g = guessLook(s.name, s.actions);
        look = { icon: s.icon || g.icon, color: s.color || g.color };
        explanation = res.explanation ?? '';
        warnings = res.warnings ?? [];
      } else {
        const res = await api.post<AiAutomationResponse>('/ai/automation', { text: q }, { signal: ctrl.signal });
        const input = fromDraft(res.automation as AutomationDraft & Record<string, unknown>);
        if (!input.actions.length) throw new Error('The assistant couldn’t find actions for that. Try describing what the PC should do.');
        draft = input;
        look = guessLook(input.name, input.actions);
        explanation = res.explanation ?? '';
        warnings = res.warnings ?? [];
      }
      haptic('success');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'aborted') return;
      haptic('error');
      error = err instanceof ApiError && err.status === 503 ? 'AI isn’t set up on the PC yet. Add a model in the agent’s settings.' : err instanceof Error ? err.message : 'Couldn’t draft that. Try again.';
    } finally {
      busy = false;
    }
  }

  function discard() {
    haptic('light');
    ctrl?.abort();
    draft = null;
    error = null;
    explanation = '';
    warnings = [];
  }

  function example(s: string) {
    haptic('tick');
    text = s;
    void submit();
  }

  const danger = $derived(!!draft?.actions.some((s) => isDangerous(s.action, specs)));
  const tKind = $derived(draft ? TRIGGER_KINDS.find((k) => k.kind === kindOf(draft!.trigger)) : undefined);
  const sw = $derived(swatchFor(look.color));
  const tintOf = (id: string) => GROUPS.find((g) => g.id === metaFor(id, specs).group)?.tint ?? 'neutral';

  async function add() {
    if (!draft) return;
    if (!draft.name.trim()) {
      toast.warning('Give it a name first');
      return;
    }
    if (mode === 'automation' && danger) {
      // protected steps need an explicit hold in the builder
      onedit($state.snapshot(draft) as AutomationInput, look);
      return;
    }
    adding = true;
    try {
      if (mode === 'automation') {
        await api.post('/automations', { ...$state.snapshot(draft), name: draft.name.trim() });
        toast.success(`“${draft.name.trim()}” is on`, { icon: 'automation' });
      } else {
        await api.post('/shortcuts', { name: draft.name.trim(), actions: $state.snapshot(draft.actions), icon: look.icon, color: look.color });
        toast.success(`Added “${draft.name.trim()}”`, { icon: 'shortcut' });
      }
      haptic('success');
      draft = null;
      text = '';
      grow();
      oncreated?.();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      adding = false;
    }
  }

  function edit() {
    if (!draft) return;
    haptic('tick');
    onedit($state.snapshot(draft) as AutomationInput, look);
  }

  /** after the full editor saves, the composer can be cleared by the parent */
  export function clear() {
    draft = null;
    text = '';
    error = null;
  }
</script>

<section class="ai surface" aria-label={mode === 'automation' ? 'Describe an automation' : 'Describe a shortcut'}>
  <form class="row" onsubmit={submit}>
    <span class="spark" class:busy aria-hidden="true"><Icon name="sparkle" size={18} stroke={2} /></span>
    <textarea
      bind:this={ta}
      bind:value={text}
      oninput={grow}
      onkeydown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) submit(e);
      }}
      rows="1"
      enterkeyhint="send"
      placeholder={mode === 'automation' ? 'Describe an automation…' : 'Make a shortcut for…'}
      aria-label={mode === 'automation' ? 'Describe an automation' : 'Make a shortcut for'}
      disabled={busy}
    ></textarea>
    <button class="send" type="submit" disabled={!text.trim() || busy} aria-label="Draft it">
      <Icon name="arrow-up" size={18} stroke={2.6} />
    </button>
  </form>

  {#if !draft && !busy && !error && suggestions.length}
    <div class="suggest" out:fade={{ duration: 120 }}>
      {#each suggestions.slice(0, 2) as sg (sg.prompt)}
        <Pressable class="sg" haptic={false} onclick={() => example(sg.prompt)} label={sg.text}>
          <Icon name="sparkle" size={14} stroke={2.2} />
          <span>{sg.text}</span>
        </Pressable>
      {/each}
    </div>
  {/if}

  {#if !draft && !busy && !error && EXAMPLES.length}
    <div class="examples" out:fade={{ duration: 120 }}>
      {#each EXAMPLES as ex (ex)}
        <Pressable class="ex" haptic={false} onclick={() => example(ex)}>{ex}</Pressable>
      {/each}
    </div>
  {/if}

  {#if busy}
    <div class="loading" transition:slide={{ duration: 220 }} aria-live="polite">
      <span class="sr">Drafting…</span>
      <div class="sh" style="width:58%"></div>
      <div class="sh" style="width:82%"></div>
      <div class="sh" style="width:70%"></div>
    </div>
  {/if}

  {#if error}
    <div class="err" transition:slide={{ duration: 200 }} role="alert">
      <Icon name="warning" size={16} stroke={2.2} />
      <span>{error}</span>
      <button class="link" onclick={() => submit()}>Try Again</button>
    </div>
  {/if}

  {#if draft}
    <div class="draft" transition:slide={{ duration: 260 }}>
      <div class="dh">
        {#if mode === 'shortcut'}
          <span class="mini" style="--h:{sw.h};--c:{sw.c};--l:{sw.l}"><Icon name={tileIcon(look.icon)} size={18} stroke={2.1} /></span>
        {/if}
        <input class="dname" bind:value={draft.name} aria-label="Name" maxlength="60" />
        <button class="x" aria-label="Discard draft" onclick={discard}><Icon name="close" size={14} stroke={2.6} /></button>
      </div>
      {#if mode === 'automation' && tKind}
        <div class="when">
          <span class="wchip" data-tint={tKind.tint}><Icon name={tKind.icon} size={13} stroke={2.2} /></span>
          <span>{triggerText(draft.trigger)}</span>
        </div>
      {/if}
      <ol class="steps">
        {#each draft.actions as s, i (i)}
          {@const m = metaFor(s.action, specs)}
          <li>
            <span class="sc" data-tint={tintOf(s.action)}><Icon name={m.icon} size={12} stroke={2.3} /></span>
            <span class="st">{stepTitle(s, specs)}</span>
            {#if isDangerous(s.action, specs)}<span class="prot"><Icon name="shield" size={12} stroke={2.2} /></span>{/if}
          </li>
        {/each}
      </ol>
      {#if explanation}<div class="expl">{@html md(explanation)}</div>{/if}
      {#each warnings as w (w)}
        <p class="warn"><Icon name="warning" size={13} stroke={2.2} /> {w}</p>
      {/each}
      {#if mode === 'automation' && danger}
        <p class="warn"><Icon name="shield" size={13} stroke={2.2} /> Has protected steps — you’ll confirm them in the editor.</p>
      {/if}
      <div class="acts">
        <Button variant="gray" size="sm" icon="edit" onclick={edit}>Edit</Button>
        <Button variant="filled" size="sm" full icon={mode === 'automation' && danger ? 'shield' : 'plus'} loading={adding} onclick={add}>
          {mode === 'automation' ? (danger ? 'Review & Add' : 'Add Automation') : 'Add Shortcut'}
        </Button>
      </div>
      <p class="fine">Drafted by AI. Check it does what you expect.</p>
    </div>
  {/if}
</section>

<style>
  .ai {
    padding: var(--sp-2);
    margin: 0 0 var(--sp-6);
    overflow: hidden;
  }
  .row {
    display: flex;
    align-items: flex-end;
    gap: var(--sp-2);
    padding: 0 0 0 var(--sp-2);
  }
  .spark {
    width: 28px;
    height: 44px;
    display: grid;
    place-items: center;
    color: var(--accent);
    flex-shrink: 0;
  }
  .spark.busy {
    animation: ao-pulse 1.2s ease-in-out infinite;
  }
  textarea {
    flex: 1;
    min-width: 0;
    resize: none;
    border: 0;
    outline: none;
    background: none;
    font: inherit;
    font-size: 17px;
    line-height: 22px;
    padding: 11px 0;
    color: var(--label);
    max-height: 140px;
  }
  textarea::placeholder {
    color: var(--label-3);
  }
  .send {
    width: 36px;
    height: 36px;
    margin: 4px;
    border-radius: 50%;
    border: 0;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
    cursor: pointer;
    flex-shrink: 0;
    transition:
      opacity var(--dur-fast) var(--ease-out),
      transform var(--dur-press) var(--ease-out);
  }
  .send:active:not(:disabled) {
    transform: scale(0.9);
  }
  .send:disabled {
    opacity: 0.3;
    cursor: default;
  }
  .examples {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    padding: var(--sp-1) var(--sp-1) var(--sp-1);
    margin: 0 calc(var(--sp-2) * -1);
    padding-inline: var(--sp-3);
    mask-image: linear-gradient(90deg, transparent, #000 12px, #000 calc(100% - 24px), transparent);
  }
  .examples::-webkit-scrollbar {
    display: none;
  }
  .suggest {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--sp-1) var(--sp-1) var(--sp-2);
  }
  :global(.sg) {
    display: flex !important;
    align-items: flex-start;
    gap: var(--sp-2);
    min-height: 44px;
    padding: 10px var(--sp-3);
    border-radius: 12px;
    background: color-mix(in oklch, var(--accent) 9%, transparent);
    color: var(--label);
    font-size: var(--fs-subhead);
    line-height: 1.3;
    text-align: left;
  }
  :global(.sg) :global(svg) {
    color: var(--accent);
    flex-shrink: 0;
    margin-top: 2px;
  }
  :global(.ex) {
    flex-shrink: 0;
    min-height: 34px;
    display: inline-flex !important;
    align-items: center;
    padding: 0 var(--sp-3);
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-subhead);
    white-space: nowrap;
  }
  .loading {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: var(--sp-3) var(--sp-3) var(--sp-4);
  }
  .sh {
    height: 12px;
    border-radius: 6px;
    background: var(--skeleton);
    position: relative;
    overflow: hidden;
  }
  .sh::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, transparent, var(--skeleton-hi), transparent);
    animation: ao-shimmer 1.3s ease-in-out infinite;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .err {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-3) var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .err :global(svg) {
    color: var(--warn);
    flex-shrink: 0;
    margin-top: 2px;
  }
  .err span {
    flex: 1;
    text-wrap: pretty;
  }
  .link {
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    color: var(--accent);
    font-weight: var(--w-semibold);
    cursor: pointer;
    white-space: nowrap;
    min-height: 24px;
  }
  .draft {
    border-top: 0.5px solid var(--separator);
    margin: var(--sp-1) calc(var(--sp-2) * -1) calc(var(--sp-2) * -1);
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .dh {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .mini {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    background: oklch(var(--l) var(--c) var(--h));
    color: #fff;
  }
  .dname {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: none;
    background: none;
    font: inherit;
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.015em;
    color: var(--label);
    padding: 6px 0;
    border-bottom: 1px dashed transparent;
  }
  .dname:focus {
    border-bottom-color: var(--fill);
  }
  .x {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    border: 0;
    display: grid;
    place-items: center;
    background: var(--fill-3);
    color: var(--label-2);
    cursor: pointer;
    flex-shrink: 0;
    position: relative;
  }
  .x::after {
    content: '';
    position: absolute;
    inset: -7px;
  }
  .when {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .wchip,
  .sc {
    width: 22px;
    height: 22px;
    border-radius: 6px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: #fff;
    background: var(--accent);
  }
  [data-tint='good'] {
    background: var(--good);
  }
  [data-tint='warn'] {
    background: var(--warn);
  }
  [data-tint='bad'] {
    background: var(--bad);
  }
  [data-tint='cool'] {
    background: var(--cool);
  }
  [data-tint='neutral'] {
    background: oklch(0.55 0.01 260);
  }
  :global([data-theme='dark']) .wchip:not([data-tint='neutral']):not([data-tint='accent']),
  :global([data-theme='dark']) .sc:not([data-tint='neutral']):not([data-tint='accent']) {
    color: oklch(0.16 0.01 260);
  }
  .steps {
    list-style: none;
    margin: 0;
    padding: 0 0 0 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-left: 2px solid var(--fill-2);
    margin-left: 10px;
  }
  .steps li {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .st {
    flex: 1;
    min-width: 0;
  }
  .prot {
    color: var(--warn);
    display: inline-grid;
  }
  .expl {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.4;
  }
  .expl :global(p) {
    margin: 0;
  }
  .expl :global(strong) {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .warn {
    margin: 0;
    display: flex;
    gap: 6px;
    align-items: flex-start;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .warn :global(svg) {
    color: var(--warn);
    flex-shrink: 0;
    margin-top: 2px;
  }
  .acts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--sp-2);
    margin-top: var(--sp-1);
  }
  .fine {
    margin: -4px 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-align: center;
  }
  :global([data-motion='reduce']) .spark.busy,
  :global([data-motion='reduce']) .sh::after {
    animation: none;
  }
</style>
