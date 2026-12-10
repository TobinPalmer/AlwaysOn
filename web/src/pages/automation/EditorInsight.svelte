<!--
  Live preview under the WHEN card:
    schedule → "Next runs  Tonight 11:00 PM · Tue 11:00 PM · Wed 11:00 PM"
    metric   → "Would have fired 3× in the last 7 days" + a 7-day strip of when, from the PC's history
               (honest about a shorter window when only the agent's 24 h buffer is available).
-->
<script lang="ts">
  import type { AutomationTrigger } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { canEstimate, estimateMetric, nextRuns, runsText, windowText, type Estimate } from './editor-insights';
  import { TRIGGER_KINDS, kindOf } from './triggers';

  interface Props {
    trigger: AutomationTrigger;
    cooldown: number;
    /** one-sentence summary of what's shown (for the Gemini context) */
    summary?: string;
  }
  let { trigger, cooldown, summary = $bindable('') }: Props = $props();

  // re-evaluate "Tonight" etc. once a minute while open
  let now = $state(new Date());
  $effect(() => {
    const t = setInterval(() => (now = new Date()), 60_000);
    return () => clearInterval(t);
  });

  const runs = $derived(trigger.type === 'schedule' ? runsText(nextRuns(trigger, 3, now), now) : []);
  const estimable = $derived(canEstimate(trigger));

  let est = $state<Estimate | null>(null);
  let loading = $state(false);
  let failed = $state(false);
  const key = $derived(estimable ? JSON.stringify([trigger, cooldown]) : '');

  $effect(() => {
    if (!key) {
      est = null;
      return;
    }
    const ctl = new AbortController();
    const t = $state.snapshot(trigger) as AutomationTrigger;
    const cd = cooldown;
    loading = true;
    failed = false;
    const timer = setTimeout(() => {
      estimateMetric(t, cd, ctl.signal)
        .then((r) => {
          if (ctl.signal.aborted) return;
          est = r;
          failed = !r;
        })
        .catch(() => !ctl.signal.aborted && (failed = true))
        .finally(() => !ctl.signal.aborted && (loading = false));
    }, 450);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  });

  const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const n = $derived(est?.fires.length ?? 0);
  const span = $derived(est ? windowText(est.windowMs) : '');
  const headline = $derived(!est ? '' : n ? `Would have fired ${n === 1 ? 'once' : `${n}×`} in ${span}` : `Wouldn’t have fired in ${span}`);
  const detail = $derived.by(() => {
    if (!est) return '';
    const parts: string[] = [];
    if (n) parts.push(`Last ${dayFmt.format(est.fires[n - 1])}`);
    if (est.peak != null) parts.push(`${trigger.type === 'metric' && trigger.op.startsWith('<') ? 'Lowest' : 'Peak'} ${Math.round(est.peak)}${est.unit}`);
    if (est.short) parts.push('Only recent history is available');
    return parts.join(' · ');
  });
  const ticks = $derived.by(() => {
    if (!est || !n || est.windowMs <= 0) return [];
    const end = Date.now();
    const start = end - est.windowMs;
    return est.fires.map((ts) => Math.max(0, Math.min(1, (ts - start) / est!.windowMs)));
  });
  const days = $derived(est && !est.short ? Math.round(est.windowMs / 86400e3) : 0);
  $effect(() => {
    summary = runs.length ? `Next runs: ${runs.join(', ')}.` : est ? `Backtest: ${headline.toLowerCase()}${detail ? ` (${detail})` : ''}.` : '';
  });
  /** ticks wear the trigger's own colour (the red thermometer chip → red ticks) */
  const tickColor = $derived.by(() => {
    const tint = TRIGGER_KINDS.find((k) => k.kind === kindOf(trigger))?.tint;
    return tint === 'good' || tint === 'warn' || tint === 'bad' || tint === 'cool' ? `var(--${tint})` : 'var(--accent)';
  });
</script>

{#if runs.length}
  <div class="insight" aria-live="polite">
    <Icon name="calendar" size={14} stroke={2.2} />
    <p><span class="k">Next runs</span> {runs.join(' · ')}</p>
  </div>
{:else if trigger.type === 'schedule'}
  <div class="insight warn">
    <Icon name="warning" size={14} stroke={2.2} />
    <p>This schedule never runs. Check the time and days.</p>
  </div>
{:else if estimable}
  <div class="insight col" aria-live="polite">
    {#if loading && !est}
      <div class="line"><Spinner size={14} /> <p>Checking how often this would have fired…</p></div>
    {:else if est}
      <div class="line">
        <Icon name="history" size={14} stroke={2.2} />
        <p><span class="k">{headline}</span>{#if detail}<br /><span class="d">{detail}</span>{/if}</p>
      </div>
      {#if ticks.length}
        <div class="strip" aria-hidden="true" style="--days: {days || 1}; --tick: {tickColor}" class:days={days > 1}>
          {#each ticks as x, i (i)}<span class="tick" style="left: {x * 100}%"></span>{/each}
        </div>
      {/if}
    {:else if failed}
      <div class="line"><Icon name="info" size={14} stroke={2.2} /> <p>No history yet to estimate how often this fires.</p></div>
    {/if}
  </div>
{/if}

<style>
  .insight {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: calc(-1 * var(--sp-6) + 7px) 0 var(--sp-6);
    padding: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-3);
  }
  .insight > :global(svg),
  .line > :global(svg),
  .line > :global(.spinner) {
    flex: none;
    margin-top: 2px;
  }
  .insight.col {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .line {
    display: flex;
    align-items: flex-start;
    gap: 6px;
  }
  p {
    margin: 0;
    text-wrap: pretty;
  }
  .k {
    color: var(--label-2);
  }
  .warn {
    color: var(--warn);
  }
  .strip {
    position: relative;
    height: 14px;
    margin: 0 0 0 20px;
    border-radius: 4px;
    background: var(--fill-3);
  }
  /* day separators */
  .strip.days {
    background-image: repeating-linear-gradient(to right, transparent 0 calc(100% / var(--days) - 1px), var(--separator) calc(100% / var(--days) - 1px) calc(100% / var(--days)));
  }
  .tick {
    position: absolute;
    top: 2px;
    bottom: 2px;
    width: 4px;
    margin-left: -2px;
    border-radius: 2px;
    background: var(--tick, var(--accent));
  }
</style>
