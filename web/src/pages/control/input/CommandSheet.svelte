<!--
  Gemini command mode for the Input page: "press win+shift+s", "select all and copy", "open task manager"
  → a key plan previewed as a plain-English sentence plus the resolved key chords (Ctrl + A → Ctrl + C).
  Nothing reaches the PC until "Send" — then the chords light up in order as they're pressed.

  Plain "press …" / "type …" requests are resolved on the phone without asking Gemini. A planned request can
  be saved as a one-tap shortcut chip (stored locally; replaying it never calls Gemini) — pass its steps back
  in as `preset` to skip planning.

  <CommandSheet bind:open request={q} {link} canAi={has('ai')} preset={saved?.steps} />
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import Chord from './Chord.svelte';
  import Target from './Target.svelte';
  import { describe, keyLabel, localPlan, planKeys, runSteps, type Plan, type Step } from './plan';
  import { savedShortcuts } from './saved.svelte.js';
  import type { InputLink } from '../inputLink.svelte.js';

  interface Props {
    open: boolean;
    request: string;
    link: InputLink | null;
    canAi?: boolean;
    /** steps of a saved shortcut: shown straight away, no planning */
    preset?: Step[] | null;
    /** "Edit" — hand the request back to the text field */
    onedit?: (request: string) => void;
  }
  let { open = $bindable(), request, link, canAi = true, preset = null, onedit }: Props = $props();

  type Phase = 'thinking' | 'ready' | 'error' | 'sending';
  let phase = $state<Phase>('thinking');
  let thought = $state('');
  let plan = $state<Plan | null>(null);
  let error = $state('');
  /** where the plan came from: Gemini, the on-phone parser, or a saved shortcut */
  let source = $state<'ai' | 'local' | 'saved'>('ai');
  let current = $state(-1);
  let ctl: AbortController | null = null;

  /** "Presses Ctrl + A, then Ctrl + C." for plans that came without a summary */
  function sentence(steps: Step[]): string {
    const parts = steps.filter((s) => s.kind !== 'wait').map((s) => describe(s));
    if (!parts.length) return '';
    const txt = parts.map((p, i) => (i ? p.charAt(0).toLowerCase() + p.slice(1) : p)).join(', then ');
    return txt.replace(/^Press /, 'Presses ').replace(/^Type /, 'Types ') + '.';
  }

  async function run(q: string) {
    ctl?.abort();
    const c = (ctl = new AbortController());
    phase = 'thinking';
    thought = '';
    plan = null;
    error = '';
    current = -1;
    try {
      let p: Plan | null;
      const lp = localPlan(q);
      if (preset?.length) {
        p = { summary: sentence(preset), steps: preset };
        source = 'saved';
      } else if (lp) {
        // obvious "press …" / "type …" — no need to send it anywhere
        p = { summary: sentence(lp.steps), steps: lp.steps };
        source = 'local';
      } else if (!canAi) {
        throw new Error('Gemini isn’t set up on this PC, so only plain commands work — like “press ctrl+shift+t” or “type hello”.');
      } else {
        source = 'ai';
        p = await planKeys(q, c.signal, (t) => (thought = t));
        if (!p.summary) p = { ...p, summary: sentence(p.steps) };
      }
      if (c.signal.aborted) return;
      plan = p;
      phase = p.steps.length ? 'ready' : 'error';
      if (!p.steps.length) error = p.summary || 'Nothing to send.';
      else haptic('light');
    } catch (e) {
      if (c.signal.aborted) return;
      error = (e as Error).message || 'Couldn’t plan that.';
      phase = 'error';
      haptic('warning');
    }
  }

  $effect(() => {
    if (open && request) untrack(() => run(request));
    if (!open) untrack(() => ctl?.abort());
  });

  async function send() {
    if (!plan || !link) return;
    phase = 'sending';
    haptic('medium');
    const c = (ctl = new AbortController());
    await runSteps(link, plan.steps, (i) => (current = i), c.signal);
    if (c.signal.aborted) return;
    current = plan.steps.length;
    haptic('success');
    toast.success(count === 1 ? 'Sent to PC' : `Sent ${count} steps to PC`, { duration: 1800 });
    open = false;
  }

  const count = $derived(plan?.steps.filter((s) => s.kind !== 'wait').length ?? 0);
  /** “Will press Ctrl + A, Ctrl + C in” — <Target> names the PC's focused window after it */
  const lead = $derived.by(() => {
    const st = phase === 'thinking' ? [] : (plan?.steps ?? []).filter((s) => s.kind !== 'wait');
    if (!st.length) return 'Goes to';
    if (st.every((s) => s.kind === 'key')) {
      const keys = st.map((s) => (s.kind === 'key' ? [...(s.modifiers ?? []), s.key].map(keyLabel).join(' + ') : ''));
      return `Will press ${keys.length > 3 ? `${keys.length} shortcuts` : keys.join(', ')} in`;
    }
    if (st.length === 1 && st[0].kind === 'text') return 'Will type it in';
    return `Will send ${st.length} steps to`;
  });
  /** the steps shown as chips (waits are implied by the arrows) */
  const shown = $derived((plan?.steps ?? []).map((s, i) => ({ s, i })).filter(({ s }) => s.kind !== 'wait'));

  // ------------------------------------------------------------------ save as a shortcut chip
  const saved = $derived(savedShortcuts.find(request));
  function toggleSave() {
    if (saved) {
      savedShortcuts.remove(saved.id);
      haptic('light');
      toast.show('Removed from your shortcuts', { icon: 'star', duration: 1600 });
    } else if (plan) {
      savedShortcuts.add(request, plan.steps);
      haptic('success');
      toast.success('Saved — it’s now a chip under the text field', { duration: 2200 });
    }
  }
</script>

<Sheet bind:open title="Send to PC" subtitle={request ? `“${request}”` : undefined} detents={['auto']}>
  {#snippet leading()}
    <span class="badge" aria-hidden="true"><Icon name={source === 'saved' ? 'star' : 'sparkle'} size={16} /></span>
  {/snippet}

  <div class="body">
    {#if phase === 'error'}
      <div class="card err" role="alert">
        <Icon name="warning" size={22} />
        <p>{error}</p>
      </div>
    {:else}
      <div class="card preview" aria-busy={phase === 'thinking'}>
        <p class="summary" class:pending={phase === 'thinking'} role={phase === 'thinking' ? 'status' : undefined}>
          {#if phase === 'thinking'}
            {thought || 'Reading your request…'}
          {:else}
            {plan?.summary}
          {/if}
        </p>

        <div class="keys" aria-label="Keys to send">
          {#if phase === 'thinking' || !plan}
            <!-- placeholder caps keep the sheet the same size while Gemini works -->
            <span class="ph" aria-hidden="true"><i></i><b>+</b><i class="w"></i></span>
            <span class="then" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
            <span class="ph" aria-hidden="true"><i></i><b>+</b><i class="w"></i></span>
          {:else}
            {#each shown as { s, i }, n (i)}
              {#if n > 0}<span class="then" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{/if}
              <span class="step" class:now={phase === 'sending' && current === i} class:done={phase === 'sending' && current > i}>
                {#if s.kind === 'key'}
                  <Chord key={s.key} modifiers={s.modifiers} />
                {:else if s.kind === 'text'}
                  <span class="typed"><Icon name="keyboard" size={14} /><q>{s.text}</q></span>
                {:else}
                  <span class="typed">{describe(s)}</span>
                {/if}
                {#if phase === 'sending' && current > i}<span class="tick" aria-label="sent"><Icon name="check" size={11} /></span>{/if}
              </span>
            {/each}
          {/if}
        </div>
      </div>

      <div class="meta">
        <Target {lead} class="where" />
        {#if phase === 'ready' && plan}
          <Button variant={saved ? 'tinted' : 'gray'} size="sm" icon={saved ? 'check' : 'star'} label={saved ? 'Saved as shortcut. Remove' : 'Save as shortcut'} onclick={toggleSave}>
            {saved ? 'Saved' : 'Save'}
          </Button>
        {/if}
      </div>
      <p class="foot">
        {#if source === 'saved'}
          Saved shortcut — replayed from this phone, Gemini isn’t asked.
        {:else if source === 'local'}
          Recognised on this phone — nothing was sent to Gemini.
        {:else}
          Planned by Gemini. Nothing reaches the PC until you tap Send.
        {/if}
      </p>
    {/if}
  </div>

  {#snippet footer()}
    <div class="actions">
      {#if phase === 'error'}
        <Button variant="gray" full label="Edit" onclick={() => ((open = false), onedit?.(request))}>Edit</Button>
        <Button variant="filled" full icon="refresh" label="Try again" onclick={() => run(request)}>Try again</Button>
      {:else}
        <Button variant="gray" full label="Cancel" onclick={() => (open = false)}>Cancel</Button>
        <Button
          variant="filled"
          full
          icon="send"
          label={phase === 'thinking' ? 'Working out keys' : 'Send'}
          loading={phase === 'thinking' || phase === 'sending'}
          disabled={phase !== 'ready' || !link}
          onclick={send}
        >
          {phase === 'thinking' ? 'Working out keys…' : phase === 'sending' ? 'Sending…' : count > 1 ? `Send ${count} steps` : 'Send'}
        </Button>
      {/if}
    </div>
  {/snippet}
</Sheet>

<style>
  .badge {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding-bottom: var(--sp-2);
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .err {
    flex-direction: row;
    align-items: flex-start;
    color: var(--label);
  }
  .err p {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.45;
  }
  .err :global(svg) {
    color: var(--warn);
    flex: none;
  }
  .summary {
    margin: 0;
    font-size: var(--fs-body);
    line-height: 1.4;
    color: var(--label);
    text-wrap: pretty;
  }
  .summary.pending {
    color: var(--label-2);
  }
  .keys {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    min-height: 34px;
  }
  .step {
    position: relative;
    display: inline-flex;
    border-radius: 10px;
    padding: 2px;
    transition:
      background var(--dur-ui) var(--ease-out),
      opacity var(--dur-ui) var(--ease-out);
  }
  /* key caps sit on the card, so give them the grouped background to stand out */
  .step :global(kbd) {
    background: var(--bg-grouped);
  }
  .step.now {
    background: var(--accent-soft);
  }
  .step.done {
    opacity: 0.55;
  }
  .tick {
    position: absolute;
    top: -5px;
    right: -5px;
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
  }
  .typed {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
    padding: 0 10px;
    border-radius: 8px;
    background: var(--bg-grouped);
    color: var(--label);
    font-size: var(--fs-subhead);
    overflow-wrap: anywhere;
  }
  .typed q {
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: var(--fs-footnote);
  }
  .then {
    display: inline-grid;
    color: var(--label-3);
  }
  .ph {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .ph i {
    width: 40px;
    height: 30px;
    border-radius: 8px;
    background: var(--fill-3);
    animation: breathe 1.2s var(--ease-in-out) infinite alternate;
  }
  .ph i.w {
    width: 30px;
    animation-delay: 0.2s;
  }
  .ph b {
    color: var(--label-4);
    font-size: var(--fs-footnote);
  }
  @keyframes breathe {
    to {
      opacity: 0.45;
    }
  }
  .meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 44px;
    padding-left: var(--sp-1);
  }
  .meta :global(.where) {
    flex: 1;
  }
  .foot {
    margin: 0;
    padding: 0 var(--sp-1);
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-3);
  }
  .meta :global(.btn) {
    flex: none;
  }
  .actions {
    display: grid;
    grid-template-columns: 1fr 1.4fr;
    gap: var(--sp-2);
  }
  :global([data-motion='reduce']) .ph i {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .ph i {
      animation: none;
    }
  }
</style>
