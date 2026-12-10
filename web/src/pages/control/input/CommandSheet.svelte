<!--
  Gemini command mode for the Input page: "press win+shift+s", "type my email address", "select all and copy"
  → a key plan (POST /ai/ask, topic input.command) previewed as key caps and quoted text. Nothing reaches
  the PC until "Send" — then the steps run in order with the current one highlighted.

  <CommandSheet bind:open request={q} {link} canAi={has('ai')} />
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import Chord from './Chord.svelte';
  import { describe, localPlan, planKeys, runSteps, type Plan } from './plan';
  import type { InputLink } from '../inputLink.svelte';

  interface Props {
    open: boolean;
    request: string;
    link: InputLink | null;
    canAi?: boolean;
    /** "Edit" — hand the request back to the text field */
    onedit?: (request: string) => void;
  }
  let { open = $bindable(), request, link, canAi = true, onedit }: Props = $props();

  type Phase = 'thinking' | 'ready' | 'error' | 'sending';
  let phase = $state<Phase>('thinking');
  let thought = $state('');
  let plan = $state<Plan | null>(null);
  let error = $state('');
  let local = $state(false);
  let current = $state(-1);
  let ctl: AbortController | null = null;

  async function run(q: string) {
    ctl?.abort();
    const c = (ctl = new AbortController());
    phase = 'thinking';
    thought = '';
    plan = null;
    error = '';
    current = -1;
    local = false;
    try {
      let p: Plan | null;
      if (!canAi) {
        p = localPlan(q);
        local = true;
        if (!p) throw new Error('Gemini isn’t set up on this PC, so only plain commands work — like “press ctrl+shift+t” or “type hello”.');
      } else {
        p = await planKeys(q, c.signal, (t) => (thought = t));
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
    toast.success(plan.steps.length === 1 ? 'Sent to PC' : `Sent ${plan.steps.length} steps to PC`, { duration: 1800 });
    open = false;
  }

  const count = $derived(plan?.steps.filter((s) => s.kind !== 'wait').length ?? 0);
</script>

<Sheet bind:open title="Send to PC" subtitle={request ? `“${request}”` : undefined}>
  {#snippet leading()}
    <span class="badge" aria-hidden="true"><Icon name="sparkle" size={16} /></span>
  {/snippet}

  <div class="body">
    {#if phase === 'thinking'}
      <div class="thinking" role="status">
        <Spinner size={18} />
        <p>{thought || 'Working out the keys…'}</p>
      </div>
    {:else if phase === 'error'}
      <div class="err" role="alert">
        <Icon name="warning" size={22} />
        <p>{error}</p>
      </div>
    {:else if plan}
      {#if plan.summary}<p class="summary">{plan.summary}</p>{/if}
      <ol class="steps" aria-label="Steps to send">
        {#each plan.steps as s, i (i)}
          <li class:now={phase === 'sending' && current === i} class:done={phase === 'sending' && current > i} class:wait={s.kind === 'wait'}>
            <span class="n" aria-hidden="true">
              {#if phase === 'sending' && current > i}<Icon name="check" size={12} />{:else}{i + 1}{/if}
            </span>
            <span class="what">
              {#if s.kind === 'key'}
                <Chord key={s.key} modifiers={s.modifiers} />
              {:else if s.kind === 'text'}
                <span class="verb">Type</span>
                <q class="text">{s.text}</q>
              {:else}
                <span class="verb">{describe(s)}</span>
              {/if}
            </span>
          </li>
        {/each}
      </ol>
      <p class="foot">
        {#if local}Planned on this phone — Gemini isn’t set up on the PC.{:else}Sent to whatever window has focus on the PC. Check before sending.{/if}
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
        <Button variant="filled" full icon="send" label="Send" loading={phase === 'sending'} disabled={phase !== 'ready' || !link} onclick={send}>
          {count > 1 ? `Send ${count} steps` : 'Send'}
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
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
    min-height: 120px;
  }
  .thinking,
  .err {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
    color: var(--label-2);
  }
  .thinking p,
  .err p {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.45;
  }
  .err {
    color: var(--label);
  }
  .err :global(svg) {
    color: var(--warn);
    flex: none;
  }
  .summary {
    margin: 0 var(--sp-1);
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.45;
  }
  .steps {
    list-style: none;
    margin: 0;
    padding: 0;
    border-radius: var(--r-card);
    background: var(--surface);
    overflow: hidden;
  }
  .steps li {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: var(--sp-2) var(--sp-4);
    transition: background var(--dur-ui) var(--ease-out);
  }
  .steps li + li {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .steps li.now {
    background: var(--accent-soft);
  }
  .steps li.wait {
    min-height: 36px;
  }
  .n {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    flex: none;
  }
  .steps li.done .n,
  .steps li.now .n {
    background: var(--accent);
    color: var(--on-accent);
  }
  .what {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
    flex-wrap: wrap;
  }
  .verb {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .wait .verb {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .text {
    font-size: var(--fs-body);
    color: var(--label);
    font-family: var(--font-mono, ui-monospace, monospace);
    overflow-wrap: anywhere;
  }
  .foot {
    margin: 0 var(--sp-1);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-2);
  }
</style>
