<!--
  A multi-step plan: the reply proposed two or more actions. One card lists every step with a switch
  (skip the ones you don't want) and its expected effect, and a single confirm runs the enabled steps
  in order ("Run 2 steps"; a hold when any enabled step is dangerous). Afterwards each step shows its
  own result: Done (+10 s Undo when reversible), Failed (+Retry), Undone, Skipped; "Undo all" when
  several can be undone.

    <PlanCard {m} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { haptic } from '$lib/core/haptics';
  import { chat, type Msg, type Prop } from './store.svelte.js';
  import { iconFor, undoLeft, undoClock, doneAt } from './ProposalCard.svelte';
  import UndoPill from './UndoPill.svelte';

  let { m, onimage }: { m: Msg; onimage?: (src: string, name?: string) => void } = $props();

  const steps = $derived(m.props ?? []);
  const pending = $derived(steps.filter((p) => p.status === 'proposed'));
  const started = $derived(steps.some((p) => p.status === 'executed' || p.status === 'failed' || p.status === 'running'));
  const reviewing = $derived(!started && pending.length > 0);
  const enabled = $derived(pending.filter((p) => p.on !== false));
  const risky = $derived(enabled.some((p) => p.dangerous));
  let running = $state(false);

  const reversible = (p: Prop) => p.status === 'executed' && !!p.undo && !p.undone;
  const clock = undoClock(() => steps.map((p) => (reversible(p) ? p.done_ms : undefined)));
  const leftOf = (p: Prop) => (reversible(p) ? undoLeft(p.done_ms, clock.now) : 0);
  const undoable = $derived(steps.filter((p) => leftOf(p) > 0));
  const allLeft = $derived(Math.min(...undoable.map(leftOf)));
  let undoing = $state<Set<string>>(new Set());

  const done = $derived(steps.filter((p) => p.status === 'executed' && !p.undone).length);
  const failed = $derived(steps.filter((p) => p.status === 'failed').length);
  const lastDone = $derived(Math.max(0, ...steps.map((p) => p.done_ms ?? 0)));
  const runLabel = $derived(enabled.length ? `${enabled.length === steps.length && steps.length > 2 ? 'Run all ' : 'Run '}${enabled.length} step${enabled.length === 1 ? '' : 's'}` : 'Run');

  function toggle(p: Prop, v: boolean) {
    p.on = v;
    chat.save();
  }

  async function run() {
    if (running || !enabled.length) return;
    running = true;
    try {
      await chat.runPlan(m, [...enabled]);
    } finally {
      running = false;
    }
  }

  function dismiss() {
    for (const p of pending) chat.dismissProp(p);
  }

  async function undo(ps: Prop[]) {
    haptic('medium');
    undoing = new Set([...undoing, ...ps.map((p) => p.id)]);
    try {
      // reverse order: the last change is undone first
      for (const p of [...ps].reverse()) await chat.undoProp(m, p);
    } finally {
      const next = new Set(undoing);
      for (const p of ps) next.delete(p.id);
      undoing = next;
    }
  }
</script>

<section class="plan" class:risky={reviewing && risky} aria-label="Plan with {steps.length} steps">
  <header class="head">
    <span class="ico" aria-hidden="true"><Icon name="automation" size={19} stroke={2} /></span>
    <div class="txt">
      <h3 class="title">{reviewing ? `Plan · ${steps.length} steps` : 'Plan'}</h3>
      <p class="sub" aria-live="polite">
        {#if reviewing}
          Runs in order. Turn off anything you don’t want.
        {:else if running || steps.some((p) => p.status === 'running')}
          Running…
        {:else}
          <span class:good={done && !failed} class:bad={failed}>{done} of {steps.length} done{failed ? ` · ${failed} failed` : ''}</span>{#if lastDone}<span class="when"> · {doneAt(lastDone)}</span>{/if}
        {/if}
      </p>
    </div>
  </header>

  <ol class="steps">
    {#each steps as p, i (p.id)}
      {@const off = p.status === 'proposed' && p.on === false}
      {@const left = leftOf(p)}
      <li class="step" class:off class:closed={!reviewing} data-status={p.status}>
        <span class="num" class:danger={p.dangerous && p.status === 'proposed'} aria-hidden="true">
          {#if p.status === 'executed' && !p.undone}
            <Icon name="check" size={14} stroke={3} />
          {:else if p.status === 'failed'}
            <Icon name="close" size={13} stroke={3} />
          {:else}
            <Icon name={p.undone ? 'history' : iconFor(p.action)} size={15} stroke={2.1} />
          {/if}
        </span>
        <div class="stxt">
          <div class="stitle">{p.title}</div>
          <div class="seff">
            {#if p.status === 'failed'}
              <span class="bad">{p.error ?? 'Didn’t work'}</span>
            {:else if p.undone}
              Undone
            {:else if p.status === 'rejected' || (started && p.status === 'proposed')}
              Skipped
            {:else if p.status === 'executed'}
              <span class="good">Done</span>{#if p.delta}<span class="pdelta"> · {p.delta.label} {p.delta.from} → <b>{p.delta.to}{p.delta.unit && p.delta.unit !== '%' && p.delta.unit !== '°C' ? ' ' : ''}{p.delta.unit ?? ''}</b></span>{:else if p.job}<span class="when"> · {p.job.done ? 'Finished on your PC' : 'Continues on your PC'}</span>{:else if p.done_ms}<span class="when"> · {doneAt(p.done_ms)}</span>{/if}
            {:else}
              {#if p.dangerous}<span class="warn"><Icon name="shield" size={11} stroke={2.4} />Needs a hold · </span>{/if}{p.effect ?? p.reason}
            {/if}
          </div>
          {#if p.status === 'executed' && (p.image ?? p.thumb) && !p.undone}
            {@const shot = p.image ?? p.thumb!}
            <button
              type="button"
              class="pshot tap"
              aria-label="Open captured image: {p.title}"
              onclick={() => {
                haptic('light');
                onimage?.(shot, p.title);
              }}
            >
              <img src={shot} alt={p.title} />
            </button>
          {/if}
        </div>
        <span class="trail">
          {#if reviewing}
            <Switch checked={p.on !== false} disabled={running} label="Include {p.title}" onchange={(v) => toggle(p, v)} />
          {:else if p.status === 'running'}
            <Spinner size={18} />
          {:else if left > 0 || undoing.has(p.id)}
            <UndoPill left={left} busy={undoing.has(p.id)} onclick={() => undo([p])} />
          {:else if p.status === 'failed'}
            {#if p.dangerous}
              <span class="retry-hold"><HoldButton variant="ring" label="Hold to retry {p.title.toLowerCase()}" icon="refresh" tone="bad" full={false} onconfirm={() => chat.runProp(m, p)} /></span>
            {:else}
              <Button variant="tinted" size="sm" icon="refresh" haptic="medium" onclick={() => chat.runProp(m, p)}>Retry</Button>
            {/if}
          {/if}
        </span>
      </li>
    {/each}
  </ol>

  {#if reviewing}
    <div class="foot">
      {#if risky}
        <div class="hold"><HoldButton label="Hold to {runLabel.toLowerCase()}" holdingLabel="Keep holding…" icon="shield" tone="bad" busy={running} onconfirm={run} /></div>
        <Button variant="plain" size="sm" onclick={dismiss}>Not now</Button>
      {:else}
        <Button variant="gray" size="sm" onclick={dismiss}>Not now</Button>
        <Button variant="filled" size="sm" icon="check" haptic="medium" loading={running} disabled={!enabled.length} onclick={run}>{runLabel}</Button>
      {/if}
    </div>
  {:else if undoable.length > 1}
    <div class="foot">
      <UndoPill left={allLeft} busy={undoable.some((p) => undoing.has(p.id))} label="Undo all" onclick={() => undo(undoable)} />
    </div>
  {/if}
</section>

<style>
  .plan {
    margin-top: 10px;
    padding: 14px 14px 12px;
    border-radius: 18px;
    background: var(--surface);
    border: 0.5px solid var(--hairline);
    animation: ao-rise-in var(--dur-spring-smooth) var(--spring-smooth) both;
  }
  .plan.risky {
    border-color: color-mix(in oklch, var(--bad) 30%, transparent);
  }
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .ico {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 11px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .txt {
    min-width: 0;
  }
  .title {
    margin: 0;
    font-size: var(--fs-callout);
    font-weight: var(--w-semibold);
    line-height: 1.25;
  }
  .sub {
    margin: 2px 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
    font-variant-numeric: tabular-nums;
  }
  .good {
    color: var(--good);
    font-weight: var(--w-semibold);
  }
  .bad {
    color: var(--bad);
  }
  .when {
    color: var(--label-3);
  }
  .pdelta {
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .pdelta b {
    color: var(--good);
    font-weight: var(--w-semibold);
  }
  .steps {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    border-radius: 14px;
    background: var(--fill-3);
    overflow: hidden;
  }
  .step {
    display: flex;
    align-items: center;
    gap: 11px;
    min-height: 58px;
    padding: 8px 10px 8px 12px;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .step + .step {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .step.off .num,
  .step.off .stxt {
    opacity: 0.45;
  }
  .num {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    background: var(--accent-soft);
    color: var(--accent);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .num.danger {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .step[data-status='executed'] .num {
    background: var(--good);
    color: #fff;
    border-radius: 50%;
    animation: ao-rise-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .step[data-status='failed'] .num {
    background: var(--bad);
    color: #fff;
    border-radius: 50%;
  }
  .step.closed[data-status='rejected'] .num,
  .step.closed[data-status='proposed'] .num {
    background: var(--fill-2);
    color: var(--label-3);
  }
  .stxt {
    flex: 1;
    min-width: 0;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .stitle {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    line-height: 1.3;
  }
  .seff {
    margin-top: 1px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.3;
    font-variant-numeric: tabular-nums;
  }
  .warn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .trail {
    flex: none;
    display: inline-flex;
    align-items: center;
    min-height: 44px;
  }
  .retry-hold {
    display: inline-flex;
  }
  .foot {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 12px;
  }
  .hold {
    flex: 1;
    min-width: 0;
  }
  :global([data-motion='reduce']) .plan,
  :global([data-motion='reduce']) .step[data-status='executed'] .num {
    animation: none;
  }
  .pshot {
    display: block;
    width: 100%;
    margin-top: 8px;
    padding: 0;
    border: 0;
    background: none;
  }
  .pshot img {
    display: block;
    width: 100%;
    max-height: 220px;
    object-fit: cover;
    border-radius: 10px;
    border: 0.5px solid var(--hairline);
    background: var(--fill-2);
  }
</style>
