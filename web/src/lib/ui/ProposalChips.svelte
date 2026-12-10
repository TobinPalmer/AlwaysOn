<!--
  Confirmable chips for actions the AI proposed (ask() onActions, command(), chat).
  Safe ones run on tap; dangerous ones reveal a hold-to-confirm button first (red, or accent when
  the action has tone: 'confirm' — consequential but not destructive). Runs through
  runProposed(), i.e. POST /ai/actions/confirm when the action has a proposal_id.

    <ProposalChips actions={proposed} />
    <ProposalChips actions={list} bind:status onran={(a) => toast(a.title)} />

  `status` maps action id → 'run' | 'ok' | 'err' (pass ids the server already executed as 'ok').
-->
<script lang="ts">
  import { runProposed, type ProposedAction } from '$lib/core/ai';
  import { haptic } from '$lib/core/haptics';
  import Icon from './Icon.svelte';
  import Spinner from './Spinner.svelte';
  import HoldButton from './HoldButton.svelte';

  type St = 'run' | 'ok' | 'err';
  interface Props {
    actions: ProposedAction[];
    status?: Record<string, St>;
    onran?: (a: ProposedAction, result: unknown) => void;
    onerror?: (a: ProposedAction, message: string) => void;
    /** custom executor (client-built chips that need more than one call); defaults to runProposed */
    runner?: (a: ProposedAction) => Promise<unknown>;
    class?: string;
  }
  let { actions, status = $bindable({}), onran, onerror, runner, class: cls = '' }: Props = $props();

  let confirming = $state<ProposedAction | null>(null);
  /** red only for actions that destroy data / interrupt the user; 'confirm' keeps the hold but uses accent */
  const destructive = (a: ProposedAction) => (a.tone ? a.tone === 'destructive' : !!a.dangerous);
  /** needs hold-to-confirm */
  const held = (a: ProposedAction) => !!a.dangerous || !!a.tone;
  let error = $state<string | null>(null);

  async function run(a: ProposedAction, confirmed = false) {
    if (held(a) && !confirmed) {
      confirming = confirming?.id === a.id ? null : a;
      haptic(confirming ? (destructive(a) ? 'warning' : 'select') : 'tick');
      return;
    }
    status[a.id] = 'run';
    error = null;
    try {
      const r = await (runner ?? runProposed)(a);
      status[a.id] = 'ok';
      haptic('success');
      if (confirming?.id === a.id) confirming = null;
      onran?.(a, r);
    } catch (e) {
      status[a.id] = 'err';
      haptic('error');
      const msg = (e as Error).message || `${a.title} failed`;
      error = msg;
      onerror?.(a, msg);
    }
  }
</script>

{#if actions.length}
  <div class="pc {cls}">
    <div class="chips">
      {#each actions as a, i (a.id + i)}
        {@const st = status[a.id]}
        <button
          class="chip"
          class:danger={destructive(a)}
          class:ok={st === 'ok'}
          class:sel={confirming?.id === a.id}
          disabled={st === 'run' || st === 'ok'}
          title={a.reason || undefined}
          style="animation-delay:{i * 50}ms"
          onclick={() => run(a)}
        >
          {#if st === 'run'}<Spinner size={14} />{:else if st === 'ok'}<Icon name="check" size={15} stroke={2.6} />{:else if st === 'err'}<Icon
              name="refresh"
              size={15}
              stroke={2.2}
            />{:else if destructive(a)}<Icon name="warning" size={15} stroke={2.2} />{:else}<Icon name="bolt" size={15} stroke={2.2} />{/if}
          <span>{a.title}</span>
        </button>
      {/each}
    </div>
    {#if confirming}
      {@const c = confirming}
      <div class="confirm">
        {#if c.reason}<p class="why">{c.reason}</p>{/if}
        <HoldButton
          label="Hold to {c.title}"
          icon={destructive(c) ? 'warning' : 'bolt'}
          tone={destructive(c) ? 'bad' : 'accent'}
          busy={status[c.id] === 'run'} onconfirm={() => run(c, true)} />
      </div>
    {/if}
    {#if error}<p class="err"><Icon name="warning" size={15} stroke={2.2} />{error}</p>{/if}
  </div>
{/if}

<style>
  .pc {
    margin-top: 12px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    text-align: left;
    animation: ao-rise-in 320ms var(--ease-out) both;
    transition:
      transform var(--dur-spring-press) var(--spring-press),
      background-color var(--dur-ui) var(--ease-out),
      box-shadow var(--dur-ui) var(--ease-out);
  }
  /* 36px pill, 44px hit area */
  .chip {
    position: relative;
  }
  .chip::after {
    content: '';
    position: absolute;
    inset: -4px -2px;
  }
  .chip:active {
    transform: scale(0.95);
  }
  .chip.danger {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .chip.sel {
    box-shadow: inset 0 0 0 1.5px currentColor;
  }
  .chip.ok {
    background: var(--good-bg);
    color: var(--good);
  }
  .chip:disabled {
    cursor: default;
  }
  .confirm {
    margin-top: 12px;
    animation: ao-rise-in 300ms var(--ease-out) both;
  }
  .why {
    margin-bottom: 8px;
    color: var(--label-2);
    font-size: var(--fs-footnote);
  }
  .err {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 8px;
    color: var(--warn);
    font-size: var(--fs-subhead);
  }
</style>
