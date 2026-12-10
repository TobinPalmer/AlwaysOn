<!--
  "Describe it" composer: plain English → a streamed AI draft (POST /ai/automation or /ai/shortcut with
  ?stream=1). The When / Only If / Do clauses appear as they're parsed; words the AI guessed are tappable
  tokens with quick answers; existing automations/shortcuts go along as context so it can flag duplicates
  and offer "Change X instead". Nothing is created until Review & Add (hold-to-confirm when the draft has
  protected actions).

  variant="card"    the list page composer (Automations, Shortcuts).
  variant="inline"  a compact "Describe it" row at the top of an editor sheet: it streams a draft and calls
                    onedit(input, look) to prefill the host form. It never creates anything itself.
-->
<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { fade, fly } from 'svelte/transition';
  import type { ActionSpec } from '$lib/types/core';
  import type { AutomationInput } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { listActions } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { md } from '$lib/core/md';
  import { settings } from '$lib/core/settings.svelte.js';
  import { swatchFor, tileIcon } from './catalog';
  import ComposerClauses from './ComposerClauses.svelte';
  import ComposerReview from './ComposerReview.svelte';
  import ComposerConflict from './ComposerConflict.svelte';
  import { applyAnswer, clauseOf, isPicked, pickChips, protectedSteps } from './composer-slots';
  import { selfConflicts } from './editor-checks';
  import { conditionText } from './triggers';
  import { loadContext, streamDraft } from './composer-stream';
  import { complete, loadCompletionData, type Completion, type CompletionData } from './composer-complete';
  import type { ComposerContextItem, ComposerResult, DraftConflict, DraftRequest, DraftStage, Look, SlotOption, UncertainSlot } from './composer-stream';

  interface Props {
    mode?: 'automation' | 'shortcut';
    /** prefill (and immediately draft): deep links like ?ai=… */
    seedText?: string;
    /** names the user already has: example chips that duplicate one are skipped */
    existing?: string[];
    /** pattern suggestions ("You often …"), preferred for the example chips */
    suggestions?: { text: string; prompt: string }[];
    onedit: (input: AutomationInput, look: Look) => void;
    oncreated?: () => void;
    /** 'card' (list page) or 'inline' (compact "Describe it" row at the top of an editor sheet; never creates) */
    variant?: 'card' | 'inline';
    /** existing items sent to the AI for conflict / duplicate warnings and "change X instead" proposals.
     *  When empty the composer loads them itself. */
    context?: ComposerContextItem[];
    /** the user accepted "Change X instead" (without it the composer saves the change itself) */
    onupdate?: (id: string, input: AutomationInput) => void;
    /** inline: the host form's current values, so a description refines them instead of starting over */
    base?: AutomationInput | null;
  }
  let { mode = 'automation', seedText, existing = [], suggestions = [], onedit, oncreated, variant = 'card', context = [], onupdate, base = null }: Props = $props();

  type Phase = 'idle' | 'streaming' | 'draft' | 'review' | 'error';
  const NONE: Record<DraftStage, boolean> = { name: false, trigger: false, conditions: false, steps: false };
  const ALL: Record<DraftStage, boolean> = { name: true, trigger: true, conditions: true, steps: true };
  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
  const inline = $derived(variant === 'inline');

  let text = $state('');
  let phase = $state<Phase>('idle');
  let open = $state(false); // inline: the row is expanded into a field
  let error = $state<string | null>(null);
  let draft = $state<AutomationInput | null>(null);
  let look = $state<Look>({ icon: 'zap', color: '#1c66d9' });
  let shown = $state<Record<DraftStage, boolean>>({ ...NONE });
  let explanation = $state('');
  let warnings = $state<string[]>([]);
  let slots = $state<UncertainSlot[]>([]);
  let conflicts = $state<DraftConflict[]>([]);
  let dismissed = $state<string[]>([]);
  let openSlot = $state<string | null>(null);
  let adding = $state(false);
  let changing = $state<string | null>(null);
  let filled = $state(false); // inline: the host form has been prefilled
  let specs = $state<ActionSpec[]>([]);
  let fetched = $state<ComposerContextItem[]>([]);
  let ta = $state<HTMLTextAreaElement>();
  /** card: example chips only show while the field has focus (one scrolling row) */
  let focused = $state(false);
  let blurT: ReturnType<typeof setTimeout> | undefined;
  let lastPrompt = $state('');
  let ctrl: AbortController | null = null;

  const ctxItems = $derived(context.length ? context : fetched);
  const chips = $derived(pickChips(mode, suggestions, [...existing, ...ctxItems.map((c) => c.name)]));
  const streaming = $derived(phase === 'streaming');
  const busy = $derived(streaming);
  const danger = $derived(protectedSteps(draft, specs).length > 0);
  const liveConflicts = $derived(conflicts.filter((c) => !dismissed.includes(c.id)));
  const unanswered = $derived(slots.filter((s) => !s.answer));
  const sw = $derived(swatchFor(look.color));
  const noun = $derived(mode === 'automation' ? 'automation' : 'shortcut');
  /** conditions the draft's own trigger rules out (shared with the editor's checks) */
  const clashes = $derived(mode === 'automation' && draft && !streaming ? selfConflicts(draft) : []);

  onMount(() => {
    listActions()
      .then((s) => (specs = s))
      .catch(() => {});
    if (!context.length)
      loadContext(mode)
        .then((c) => (fetched = c))
        .catch(() => {});
    if (seedText) {
      text = seedText;
      tick().then(grow);
      open = true;
      void submit();
    }
  });
  onDestroy(() => (ctrl?.abort(), clearTimeout(blurT)));

  /** the draft name wraps instead of clipping: size the textarea to its content */
  function fit(el: HTMLTextAreaElement, _v?: string) {
    const f = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    f();
    return { update: f };
  }

  function grow() {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`;
  }

  /** a pause in the client-side staged reveal (only used when the agent answers without streaming) */
  const wait = (ms: number, signal: AbortSignal) =>
    new Promise<void>((res, rej) => {
      if (signal.aborted) return rej(new ApiError(0, 'aborted', 'aborted'));
      if (!dur(ms)) return res();
      const t = setTimeout(res, ms);
      signal.addEventListener('abort', () => (clearTimeout(t), rej(new ApiError(0, 'aborted', 'aborted'))), { once: true });
    });

  function reset(keepText = false) {
    ctrl?.abort();
    phase = 'idle';
    error = null;
    draft = null;
    shown = { ...NONE };
    explanation = '';
    warnings = [];
    slots = [];
    conflicts = [];
    dismissed = [];
    openSlot = null;
    filled = false;
    if (!keepText) {
      text = '';
      tick().then(grow);
    }
  }

  async function submit(e?: Event, extra: Pick<DraftRequest, 'base' | 'answers'> = {}) {
    e?.preventDefault();
    const q = (extra.answers ? lastPrompt : text).trim();
    if (!q || (busy && !extra.answers)) return;
    ctrl?.abort();
    const c = (ctrl = new AbortController());
    const refining = !!extra.base;
    lastPrompt = q;
    phase = 'streaming';
    error = null;
    openSlot = null;
    if (!refining) {
      draft = null;
      shown = { ...NONE };
      slots = [];
      conflicts = [];
      dismissed = [];
      filled = false;
    }
    explanation = '';
    warnings = [];
    haptic('light');
    ta?.blur();
    let streamed = false;
    try {
      const ctx = ctxItems.length ? ctxItems : await loadContext(mode, c.signal);
      const hostBase = inline && base?.actions?.length ? base : undefined;
      const res = await streamDraft(
        mode,
        { text: q, context: ctx, base: extra.base ?? hostBase, answers: extra.answers },
        (ev) => {
          if (c.signal.aborted) return;
          if (ev.type === 'stage') {
            streamed = true;
            draft = ev.draft;
            if (ev.look) look = ev.look;
            shown = { ...shown, name: shown.name || !!ev.draft.name, trigger: shown.trigger || ev.stage !== 'name', conditions: shown.conditions || ev.stage === 'conditions' || ev.stage === 'steps', steps: shown.steps || ev.stage === 'steps' };
          } else if (ev.type === 'delta') {
            streamed = true;
            explanation += ev.text;
          }
        },
        c.signal,
      );
      if (!res.draft.actions.length) throw new Error(`The assistant couldn’t find actions for that. Try describing what the PC should do.`);
      if (!streamed && !refining) await stagger(res, c.signal);
      finish(res);
    } catch (err) {
      if (c.signal.aborted || (err instanceof ApiError && err.code === 'aborted')) return;
      haptic('error');
      phase = 'error';
      error =
        err instanceof ApiError && (err.status === 503 || err.status === 501 || err.status === 409)
          ? 'AI isn’t set up on the PC yet. Turn it on in Settings › AI.'
          : err instanceof Error
            ? err.message
            : 'Couldn’t draft that. Try again.';
    }
  }

  /** The agent answered in one go: reveal the clauses one after another anyway, so it reads the same. */
  async function stagger(res: ComposerResult, signal: AbortSignal) {
    const steps = res.draft.actions;
    look = res.look;
    draft = { ...res.draft, actions: [] };
    shown = { ...NONE, name: true };
    await wait(140, signal);
    shown = { ...shown, trigger: true };
    await wait(200, signal);
    shown = { ...shown, conditions: true };
    await wait(160, signal);
    shown = { ...shown, steps: true };
    for (let i = 1; i <= steps.length; i++) {
      draft = { ...res.draft, actions: steps.slice(0, i) };
      await wait(150, signal);
    }
  }

  function finish(res: ComposerResult) {
    draft = res.draft;
    look = res.look;
    shown = { ...ALL };
    explanation = res.explanation || explanation;
    warnings = res.warnings;
    // keep answers the user already gave when this was a re-draft
    const prev = new Map(slots.filter((s) => s.answer).map((s) => [s.path, s]));
    slots = res.uncertain.map((s) => prev.get(s.path) ?? s);
    conflicts = res.conflicts;
    phase = 'draft';
    haptic('success');
    if (inline) prefill();
  }

  function prefill() {
    if (!draft) return;
    filled = true;
    onedit($state.snapshot(draft) as AutomationInput, { ...look });
  }

  // typing completions grounded in this PC (apps with a window, live sensors, the user's shortcuts)
  let cdata = $state<CompletionData | null>(null);
  function warmCompletions() {
    if (!cdata) void loadCompletionData().then((d) => (cdata = d));
  }
  const completions = $derived<Completion[]>(
    cdata && focused && phase === 'idle' && !draft && text.trim().length >= 2 ? complete(text, cdata, mode, 3) : [],
  );
  function acceptCompletion(c: Completion) {
    haptic('tick');
    text = c.next.endsWith(' ') ? c.next : `${c.next} `;
    tick().then(() => {
      grow();
      ta?.focus();
      ta?.setSelectionRange(text.length, text.length);
    });
  }

  function example(prompt: string) {
    haptic('tick');
    text = prompt;
    tick().then(grow);
    void submit();
  }

  function toggleSlot(path: string) {
    haptic('tick');
    openSlot = openSlot === path ? null : path;
  }

  function answer(slot: UncertainSlot, opt: SlotOption) {
    if (!draft) return;
    // snapshot everything: slots live in $state, and structuredClone can't copy proxies
    const r = applyAnswer($state.snapshot(draft) as AutomationInput, { ...look }, $state.snapshot(slot) as UncertainSlot, $state.snapshot(opt) as SlotOption);
    slots = slots.map((s) => (s.path === slot.path ? { ...s, answer: opt.label, token: opt.token ?? opt.label } : s));
    openSlot = null;
    if (r) {
      draft = r.draft;
      look = r.look;
      if (opt.explanation) explanation = opt.explanation;
      if (opt.conflicts) conflicts = $state.snapshot(opt.conflicts) as DraftConflict[];
      if (inline) prefill();
      return;
    }
    // only the AI can apply this one: re-draft with the answer
    void submit(undefined, { base: $state.snapshot(draft) as AutomationInput, answers: [{ path: slot.path, question: slot.question, answer: opt.label }] });
  }

  function discard() {
    haptic('light');
    reset(true);
    if (inline) open = !!text;
  }

  function edit() {
    if (!draft) return;
    haptic('tick');
    onedit($state.snapshot(draft) as AutomationInput, { ...look });
  }

  function review() {
    if (!draft) return;
    if (!draft.name.trim()) {
      haptic('warning');
      toast.warning('Give it a name first');
      return;
    }
    haptic('medium');
    openSlot = null;
    phase = 'review';
  }

  async function add(allowProtected: boolean) {
    if (!draft) return;
    const name = draft.name.trim();
    adding = true;
    try {
      if (mode === 'automation') {
        await api.post('/automations', { ...$state.snapshot(draft), name, allow_dangerous: allowProtected || draft.allow_dangerous });
        toast.success(`“${name}” is on`, { icon: 'automation' });
      } else {
        await api.post('/shortcuts', { name, actions: $state.snapshot(draft.actions), icon: look.icon, color: look.color });
        toast.success(`Added “${name}”`, { icon: 'shortcut' });
      }
      haptic('success');
      reset();
      oncreated?.();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      adding = false;
    }
  }

  async function changeInstead(c: DraftConflict) {
    if (!c.update) return;
    haptic('medium');
    const upd = structuredClone($state.snapshot(c.update)) as AutomationInput;
    if (onupdate) {
      onupdate(c.id, upd);
      return;
    }
    changing = c.id;
    try {
      if (mode === 'automation') await api.put(`/automations/${encodeURIComponent(c.id)}`, upd);
      else await api.put(`/shortcuts/${encodeURIComponent(c.id)}`, { name: upd.name, actions: upd.actions });
      haptic('success');
      toast.success(`Updated “${c.name}”`, { icon: mode === 'automation' ? 'automation' : 'shortcut' });
      reset();
      oncreated?.();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      changing = null;
    }
  }

  function dismiss(c: DraftConflict) {
    haptic('light');
    dismissed = [...dismissed, c.id];
  }

  /** one-tap fix for a condition the trigger contradicts: drop it (guesses about later conditions shift up) */
  function dropCondition(i: number) {
    const removed = draft?.conditions?.[i];
    if (!draft || !removed) return;
    haptic('light');
    const before = $state.snapshot(draft) as AutomationInput;
    const beforeSlots = $state.snapshot(slots) as UncertainSlot[];
    draft = { ...draft, conditions: (draft.conditions ?? []).filter((_, k) => k !== i) };
    slots = slots.flatMap((s) => {
      const c = clauseOf(s.path);
      if (c.part !== 'if' || c.index < i) return [s];
      if (c.index === i) return [];
      return [{ ...s, path: s.path.replace(/^conditions\.\d+/, `conditions.${c.index - 1}`) }];
    });
    if (openSlot && !slots.some((s) => s.path === openSlot)) openSlot = null;
    if (inline) prefill();
    toast.undo(`Removed “${conditionText(removed)}”`, () => {
      if (phase !== 'draft' && phase !== 'review') return;
      draft = before;
      slots = beforeSlots;
      if (inline) prefill();
    }, { icon: 'minus' });
  }

  async function expand() {
    haptic('light');
    open = true;
    await tick();
    ta?.focus();
  }

  /** Stop while the draft streams: abort the request and go back to the field (text kept). */
  function stop() {
    haptic('light');
    reset(true);
    tick().then(() => ta?.focus());
  }

  /** after the full editor saves, the parent clears the composer */
  export function clear() {
    reset();
    if (inline) open = false;
  }

  const placeholder = $derived(
    inline ? 'Say what it should do…' : mode === 'automation' ? 'Describe an automation…' : 'Make a shortcut for…',
  );
</script>

{#snippet field()}
  <form class="row" onsubmit={submit}>
    <span class="spark" class:busy aria-hidden="true"><Icon name="sparkle" size={18} stroke={2} /></span>
    <textarea
      bind:this={ta}
      bind:value={text}
      oninput={grow}
      onfocus={() => (clearTimeout(blurT), (focused = true), warmCompletions())}
      onblur={() => (blurT = setTimeout(() => (focused = false), 320))}
      onkeydown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) submit(e);
        if (e.key === 'Escape' && inline && !text) open = false;
      }}
      rows="1"
      enterkeyhint="send"
      {placeholder}
      aria-label={mode === 'automation' ? 'Describe an automation' : 'Describe a shortcut'}
      disabled={busy}
    ></textarea>
    {#if busy}
      <button class="send stop" type="button" onclick={stop} aria-label="Stop drafting">
        <Icon name="stop" size={14} stroke={2.6} />
      </button>
    {:else}
      <button class="send" type="submit" disabled={!text.trim()} aria-label="Draft it">
        <Icon name="arrow-up" size={18} stroke={2.6} />
      </button>
    {/if}
  </form>
{/snippet}

{#snippet chipRow()}
  <div class="chips" class:scroll={!inline} transition:fade={{ duration: dur(140) }}>
    {#each chips as c (c.prompt)}
      <Pressable class="ex {c.suggested ? 'sug' : ''}" haptic={false} label={c.detail ? `${c.label}. ${c.detail}` : c.label} onclick={() => example(c.prompt)}>
        {#if c.suggested}<Icon name="sparkle" size={13} stroke={2.2} />{/if}
        <span>{c.label}</span>
      </Pressable>
    {/each}
  </div>
{/snippet}

{#snippet completeRow()}
  {#if completions.length}
    <div class="chips comp" role="group" aria-label="Suggested endings" transition:fade={{ duration: dur(120) }}>
      {#each completions as c (c.next)}
        <Pressable class="ex cmp" haptic={false} label="Add {c.label.replace(/^…/, '')}" onclick={() => acceptCompletion(c)}>
          <span>{c.label}</span>
        </Pressable>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet problems()}
  {#if error}
    <div class="err" in:fly={{ y: -4, duration: dur(200) }} role="alert">
      <Icon name="warning" size={16} stroke={2.2} />
      <span>{error}</span>
      <button class="link" onclick={() => submit()}>Try Again</button>
    </div>
  {/if}
{/snippet}

{#snippet notes()}
  {#each warnings as w (w)}
    <p class="warn" in:fade={{ duration: dur(160) }}><Icon name="warning" size={13} stroke={2.2} /> {w}</p>
  {/each}
  {#each liveConflicts as c (c.id)}
    <ComposerConflict conflict={c} busy={changing === c.id} onchange={() => changeInstead(c)} ondismiss={() => dismiss(c)} />
  {/each}
{/snippet}

{#if inline}
  <!-- ======================================================= inline: top of an editor sheet -->
  <section class="ai inline surface" aria-label={mode === 'automation' ? 'Describe this automation' : 'Describe this shortcut'}>
    {#if !open && phase === 'idle'}
      <Pressable class="describe" haptic={false} feedback="highlight" onclick={expand}>
        <span class="dtile" aria-hidden="true"><Icon name="sparkle" size={17} stroke={2.2} /></span>
        <span class="dtext">
          <span class="dt">Describe It</span>
          <span class="ds">{mode === 'automation' ? 'Fill in When, Only If and Do from a sentence' : 'Fill in the name, icon and actions from a sentence'}</span>
        </span>
        <Icon name="chevron-right" size={15} stroke={2.4} />
      </Pressable>
    {:else}
      <div in:fade={{ duration: dur(160) }}>
        {#if !filled || streaming}
          {@render field()}
          {#if phase === 'idle' && !text.trim()}{@render chipRow()}{:else}{@render completeRow()}{/if}
        {/if}
        {@render problems()}
        {#if streaming && draft !== undefined}
          <div class="inl-draft" in:fade={{ duration: dur(160) }}>
            <ComposerClauses {mode} {draft} {shown} {streaming} {specs} compact />
          </div>
        {/if}
        {#if filled && !streaming && draft}
          <div class="filled" in:fly={{ y: -6, duration: dur(240) }}>
            <div class="fh">
              <span class="ok"><Icon name="check-circle" size={17} stroke={2.2} /></span>
              <span class="ft">Filled in from “{lastPrompt}”</span>
              <button class="link" onclick={() => (reset(true), (open = true), tick().then(() => ta?.focus()))}>Change</button>
            </div>
            {#each unanswered as s (s.path)}
              <div class="ask" role="group" aria-label={s.question}>
                <p class="q">{s.question}</p>
                <div class="opts">
                  {#each s.options as o (o.label)}
                    <Pressable class="opt" haptic="select" pressed={isPicked(s, o)} onclick={() => answer(s, o)}>{o.label}</Pressable>
                  {/each}
                </div>
              </div>
            {/each}
            {@render notes()}
          </div>
        {/if}
      </div>
    {/if}
  </section>
{:else}
  <!-- ======================================================= card: list page -->
  <section class="ai surface" aria-label={mode === 'automation' ? 'Describe an automation' : 'Describe a shortcut'}>
    {@render field()}
    {#if phase === 'idle' && !draft && !text.trim() && focused}{@render chipRow()}{:else}{@render completeRow()}{/if}
    {@render problems()}

    {#if draft || streaming}
      <div class="draft" in:fade={{ duration: dur(180) }}>
        {#if phase === 'review' && draft}
          <ComposerReview {mode} {draft} {look} {specs} open={unanswered} {adding} {clashes} onremovecondition={dropCondition} onback={() => (haptic('light'), (phase = 'draft'))} onadd={add} />
        {:else}
          <div class="dh">
            {#if draft && shown.name}
              <span class="mini" class:ink={sw.ink} style="--h:{sw.h};--c:{sw.c};--l:{sw.l}" in:fade={{ duration: dur(200) }}><Icon name={tileIcon(look.icon)} size={18} stroke={2.1} /></span>
              <textarea
                class="dname"
                rows="1"
                bind:value={draft.name}
                use:fit={draft.name}
                aria-label="Name"
                maxlength="60"
                onkeydown={(e) => e.key === 'Enter' && (e.preventDefault(), e.currentTarget.blur())}
                oninput={(e) => draft && (draft.name = e.currentTarget.value.replace(/\n/g, ' '))}
                in:fade={{ duration: dur(200) }}
              ></textarea>
            {:else}
              <span class="mini ghost"></span>
              <span class="bar" style="width:46%"></span>
              <span class="sr" aria-live="polite">Drafting…</span>
            {/if}
            <button class="x" aria-label="Discard draft" onclick={discard}><Icon name="close" size={14} stroke={2.6} /></button>
          </div>

          {#if unanswered.length && !streaming}
            <p class="hint" in:fade={{ duration: dur(200) }}><Icon name="sparkle" size={12} stroke={2.2} />Tap a highlighted word to change my guess.</p>
          {/if}

          <ComposerClauses {mode} {draft} {shown} {streaming} {specs} {slots} open={openSlot} ontoken={toggleSlot} onanswer={answer} onremovecondition={dropCondition} />

          {#if explanation}<div class="expl">{@html md(explanation)}</div>{/if}
          {@render notes()}

          <div class="acts">
            <Button variant="gray" size="sm" icon="edit" disabled={streaming} onclick={edit}>Edit</Button>
            <Button variant="filled" size="sm" full icon={danger ? 'shield' : 'check'} disabled={streaming} onclick={review}>Review &amp; Add</Button>
          </div>
          <p class="fine">Drafted by AI. Check it does what you expect.</p>
        {/if}
      </div>
    {/if}
  </section>
{/if}

<style>
  .ai {
    padding: 4px;
    margin: 0 0 var(--sp-6);
    overflow: hidden;
  }
  .ai.inline {
    margin: 0 0 var(--sp-5);
    padding: 0;
  }
  .ai.inline > div {
    padding: var(--sp-2);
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
    align-self: flex-start;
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
    position: relative;
    transition:
      opacity var(--dur-fast) var(--ease-out),
      transform var(--dur-press) var(--ease-out);
  }
  .send::after {
    content: '';
    position: absolute;
    inset: -4px;
  }
  .send:active:not(:disabled) {
    transform: scale(0.9);
  }
  .send:disabled {
    opacity: 0.3;
    cursor: default;
  }

  /* ---- example chips: always three, wrapping */
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: var(--sp-1) var(--sp-2) var(--sp-2);
  }
  /* filled tinted capsules (never outlined) */
  .chips :global(.ex) {
    position: relative;
    max-width: 100%;
    min-height: 44px;
    display: inline-flex !important;
    align-items: center;
    gap: 5px;
    padding: 0 14px;
    border: 0;
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent);
    font-size: var(--fs-subhead);
  }
  .chips :global(.ex span) {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chips :global(.ex.sug) {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
  }
  .chips :global(.ex.sug svg) {
    color: var(--accent);
    flex-shrink: 0;
  }
  /* typing completions: quieter than the starter chips (neutral fill, label text), one scrolling row */
  .chips.comp {
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 2px var(--sp-2) var(--sp-2);
  }
  .chips.comp::-webkit-scrollbar {
    display: none;
  }
  .chips :global(.ex.cmp) {
    flex: none;
    max-width: none;
    background: var(--fill-3);
    color: var(--label);
  }
  /* card (list page): one horizontally scrolling row, revealed on focus */
  .chips.scroll {
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 2px var(--sp-2) var(--sp-2);
  }
  .chips.scroll::-webkit-scrollbar {
    display: none;
  }
  .chips.scroll :global(.ex) {
    flex: none;
    max-width: none;
  }
  .send.stop {
    background: var(--fill-2);
    color: var(--label);
  }

  /* ---- states */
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
    position: relative;
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    cursor: pointer;
    white-space: nowrap;
    min-height: 24px;
  }
  .link::after {
    content: '';
    position: absolute;
    inset: -10px -8px;
  }

  /* ---- draft card */
  .draft {
    border-top: 0.5px solid var(--separator);
    margin: var(--sp-1) -4px -4px;
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .dh {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 40px;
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
  .mini.ink {
    color: oklch(0.22 0.03 70);
  }
  .mini.ghost {
    background: var(--skeleton);
  }
  .bar {
    height: 14px;
    border-radius: 7px;
    background: var(--skeleton);
    position: relative;
    overflow: hidden;
  }
  .bar::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, transparent, var(--skeleton-hi), transparent);
    animation: ao-shimmer 1.3s ease-in-out infinite;
  }
  .dh .bar {
    flex: 0 0 auto;
    margin-right: auto;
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
    resize: none;
    overflow: hidden;
    line-height: 1.2;
    display: block;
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
  .hint {
    margin: -4px 0 0;
    display: flex;
    gap: 6px;
    align-items: flex-start;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .hint :global(svg) {
    color: var(--accent);
    flex-shrink: 0;
    margin-top: 0.2em;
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
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }

  /* ---- inline */
  .ai.inline :global(.describe) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 60px;
    padding: var(--sp-2) var(--sp-4) var(--sp-2) var(--sp-3);
    color: var(--label-3);
    text-align: left;
  }
  .dtile {
    width: 32px;
    height: 32px;
    border-radius: 9px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: var(--accent);
    background: color-mix(in oklch, var(--accent) 14%, transparent);
  }
  .dtext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .dt {
    font-size: var(--fs-body);
    color: var(--accent);
  }
  .ds {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .inl-draft {
    padding: var(--sp-2) var(--sp-2) var(--sp-2);
  }
  .filled {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-1) var(--sp-2) var(--sp-2);
  }
  .fh {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 32px;
  }
  .ok {
    color: var(--good);
    display: inline-grid;
  }
  .ft {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-subhead);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ask {
    padding: var(--sp-3);
    border-radius: 14px;
    background: color-mix(in oklch, var(--accent) 8%, transparent);
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .q {
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .opts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .opts :global(.opt) {
    position: relative;
    min-height: 36px;
    display: inline-flex !important;
    align-items: center;
    padding: 0 var(--sp-3);
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow: inset 0 0 0 0.5px var(--separator);
    color: var(--label);
    font-size: var(--fs-subhead);
  }
  .opts :global(.opt)::before {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .opts :global(.opt[aria-pressed='true']) {
    background: color-mix(in oklch, var(--accent) 16%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--accent) 60%, transparent);
    color: var(--accent);
  }

  :global([data-motion='reduce']) .spark.busy,
  :global([data-motion='reduce']) .bar::after {
    animation: none;
  }
</style>
