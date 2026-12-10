<!--
  Renders an AiStream: thinking shimmer → typed markdown with a pulsing caret → proposals.
  Dangerous proposals need a hold; safe ones are a tap. Proposals run through the audit trail
  (/ai/actions/confirm) and fall back to the plain action if the proposal has expired (404).
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { md } from '$lib/core/md';
  import { runProposed } from '$lib/core/ai';
  import { runAction } from '$lib/core/actions';
  import { ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { Proposal } from '$lib/types/ai';
  import type { AiStream } from './stream.svelte.js';

  interface Props {
    stream: AiStream;
    onretry?: () => void;
    /** called after a proposal ran successfully */
    onexecuted?: (p: Proposal) => void;
    lines?: number;
  }
  let { stream, onretry, onexecuted, lines = 4 }: Props = $props();

  let state = $state<Record<string, 'running' | 'done' | 'failed'>>({});

  async function run(p: Proposal) {
    state[p.proposal_id] = 'running';
    try {
      try {
        await runProposed({ id: p.proposal_id, action: p.action, title: p.title, args: p.args, dangerous: p.dangerous, proposal_id: p.proposal_id });
      } catch (e) {
        // expired / unknown proposal: the user explicitly confirmed, so run the action directly
        if (e instanceof ApiError && e.status === 404) await runAction(p.action, p.args ?? {}, { silent: true });
        else throw e;
      }
      state[p.proposal_id] = 'done';
      haptic('success');
      toast.success(p.title.replace(/^End /, 'Ended '));
      onexecuted?.(p);
    } catch (e) {
      state[p.proposal_id] = 'failed';
      haptic('error');
      toast.error(e);
    }
  }

  const widths = [94, 82, 88, 70, 90, 56];
</script>

{#if stream.error}
  <div class="err" role="alert">
    <Icon name="warning" size={16} stroke={2} />
    <span>{stream.error}</span>
    {#if onretry}<Button variant="plain" size="sm" onclick={onretry}>Try again</Button>{/if}
  </div>
{:else if !stream.tw.shown}
  <div class="shimmer" aria-label="Thinking" aria-busy="true">
    {#each widths.slice(0, lines) as w, i (i)}<span style="width:{i === lines - 1 ? 46 : w}%"></span>{/each}
  </div>
{:else}
  <div class="answer" class:typing={!stream.tw.done} aria-live="polite">{@html md(stream.tw.shown)}</div>
  {#if stream.tw.done && stream.proposals.length}
    <div class="props">
      {#each stream.proposals as p (p.proposal_id)}
        <div class="prop">
          <div class="pt">
            <span class="pti">{p.title}</span>
            {#if p.reason}<span class="ptr">{p.reason}</span>{/if}
          </div>
          {#if state[p.proposal_id] === 'done'}
            <span class="ok"><Icon name="check-circle" size={18} stroke={2} /> Done</span>
          {:else if p.dangerous}
            <HoldButton label={p.title} holdingLabel="Keep holding…" icon="close" tone="bad" full busy={state[p.proposal_id] === 'running'} onconfirm={() => run(p)} />
          {:else}
            <Button variant="tinted" full loading={state[p.proposal_id] === 'running'} onclick={() => run(p)}>{p.title}</Button>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
{/if}

<style>
  .answer {
    font-size: var(--fs-body);
    line-height: 1.5;
    color: var(--label);
    text-wrap: pretty;
  }
  .answer :global(p + p),
  .answer :global(ul),
  .answer :global(ol),
  .answer :global(p + ul) {
    margin-top: 0.7em;
  }
  .answer :global(ul),
  .answer :global(ol) {
    padding-left: 1.2em;
  }
  .answer :global(li + li) {
    margin-top: 0.3em;
  }
  .answer :global(strong) {
    font-weight: var(--w-semibold);
  }
  .answer :global(code) {
    font-family: var(--font-mono);
    font-size: 0.86em;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--fill);
    overflow-wrap: anywhere;
  }
  .answer.typing > :global(:last-child)::after {
    content: '';
    display: inline-block;
    width: 0.5em;
    height: 0.5em;
    margin-left: 4px;
    border-radius: 50%;
    background: var(--accent);
    vertical-align: middle;
    animation: ao-pulse 1s infinite;
  }
  .shimmer {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 4px 0 2px;
  }
  .shimmer span {
    height: 13px;
    border-radius: 6px;
    background: linear-gradient(90deg, var(--skeleton) 0%, var(--accent-softer) 40%, var(--skeleton) 80%);
    background-size: 300% 100%;
    animation: think 1.6s linear infinite;
  }
  @keyframes think {
    from {
      background-position: 100% 0;
    }
    to {
      background-position: -200% 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .shimmer span {
      animation: none;
    }
  }
  .err {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--bad);
    font-size: var(--fs-subhead);
  }
  .err span {
    flex: 1;
  }
  .props {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    margin-top: var(--sp-4);
    padding-top: var(--sp-4);
    border-top: 0.5px solid var(--separator);
  }
  .prop {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .pt {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .pti {
    font-weight: var(--w-semibold);
    font-size: var(--fs-subhead);
  }
  .ptr {
    color: var(--label-2);
    font-size: var(--fs-footnote);
  }
  .ok {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--good);
    font-weight: var(--w-semibold);
    font-size: var(--fs-subhead);
  }
</style>
