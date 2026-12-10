<!--
  The Top-consumers card's one-line verdict, judged against each app's own baseline
  (GET /processes/baselines), not against the other apps:
  - something unusual: "Chrome is using 4× its usual CPU (usually 3%). 3 tabs are busy." with
    inline "Ask why" (filled primary; opens the detail sheet's AI explanation, which ends in action
    chips) and a plain red "End…" (confirmation sheet)
  - nothing unusual: a calm "Everything looks normal" line
  - no baselines from the agent: nothing (a "busiest app" line would only restate the bar)
-->
<script lang="ts">
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { isBrowser, memShort, pctShort, times, type Anomaly, type Row } from './model';

  interface Props {
    /** unusual apps, most unusual first */
    unusual: { row: Row; anomaly: Anomaly }[];
    /** the agent serves baselines (otherwise there's nothing to compare against) */
    baselined: boolean;
    onwhy: (r: Row) => void;
    onend: (r: Row) => void;
    /** filter the list to this app */
    onpick: (r: Row) => void;
  }
  let { unusual, baselined, onwhy, onend, onpick }: Props = $props();

  const lead = $derived(unusual[0] ?? null);
  const more = $derived(unusual.slice(1));

  /** "3 tabs are busy" / "2 of its 6 processes are busy" / "It's at 11% now" */
  const detail = $derived.by(() => {
    if (!lead) return '';
    const { row, anomaly } = lead;
    if (anomaly.kind === 'mem') return `It's holding ${memShort(row.mem)} now.`;
    if (row.children) {
      const busy = row.children.filter((c) => c.cpu >= 2).length;
      if (busy && isBrowser(row.name)) return `${busy} ${busy === 1 ? 'tab is' : 'tabs are'} busy.`;
      if (busy) return `${busy} of its ${row.count} processes ${busy === 1 ? 'is' : 'are'} busy.`;
    }
    return `It's at ${pctShort(row.cpu)} now.`;
  });
  const usual = $derived.by(() => {
    if (!lead) return '';
    const a = lead.anomaly;
    if (a.kind === 'mem') return memShort(a.base);
    return a.base < 1 ? 'under 1%' : pctShort(a.base);
  });
</script>

{#if lead}
  <div class="hl warn" role="status">
    <span class="mark" aria-hidden="true"><span class="adot"></span></span>
    <div class="body">
      <p class="say">
        <button
          class="who"
          onclick={() => {
            haptic('select');
            onpick(lead.row);
          }}
          aria-label="Show only {lead.row.title}">{lead.row.title}</button
        >
        is using <strong class="num">{times(lead.anomaly.ratio)}</strong> its usual {lead.anomaly.kind === 'mem' ? 'memory' : 'CPU'}
        <span class="usual">(usually {usual}).</span>
        {detail}
      </p>
      {#if more.length}
        <p class="also">
          Also unusual: {#each more.slice(0, 2) as m, i (m.row.key)}{i ? ', ' : ''}<button class="alsobtn" onclick={() => { haptic('select'); onpick(m.row); }}>{m.row.title}</button>{/each}{more.length > 2 ? ` and ${more.length - 2} more` : ''}.
        </p>
      {/if}
      <div class="acts">
        <Button variant="filled" size="md" icon="sparkle" onclick={() => onwhy(lead.row)}>Ask why</Button>
        {#if !lead.row.prot}
          <Button variant="plain" size="md" class="endbtn" onclick={() => onend(lead.row)}>{lead.row.count > 1 ? `End ${lead.row.count}…` : 'End…'}</Button>
        {/if}
      </div>
    </div>
  </div>
{:else if baselined}
  <div class="hl calm" role="status">
    <span class="mark ok" aria-hidden="true"><Icon name="check-circle" size={18} stroke={2.2} /></span>
    <p class="say"><strong>Everything looks normal.</strong> <span class="usual">Every app is within its usual range.</span></p>
  </div>
{/if}

<style>
  .hl {
    display: flex;
    gap: 10px;
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .calm {
    align-items: center;
  }
  .mark {
    flex-shrink: 0;
    width: 18px;
    display: grid;
    place-items: center;
    height: 1.35em;
    font-size: var(--fs-subhead);
  }
  .mark.ok {
    color: var(--good);
    height: auto;
  }
  .adot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--warn);
    box-shadow: 0 0 0 3.5px color-mix(in oklch, var(--warn) 22%, transparent);
  }
  .body {
    flex: 1;
    min-width: 0;
  }
  .say {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.38;
    color: var(--label);
    text-wrap: pretty;
  }
  .calm .say {
    font-size: var(--fs-footnote);
  }
  .say strong {
    font-weight: var(--w-semibold);
  }
  .usual {
    color: var(--label-2);
  }
  .who,
  .alsobtn {
    display: inline;
    padding: 0;
    font: inherit;
    font-weight: var(--w-semibold);
    color: var(--label);
    text-decoration: underline;
    text-decoration-color: color-mix(in oklch, var(--label) 28%, transparent);
    text-underline-offset: 3px;
    -webkit-tap-highlight-color: transparent;
    position: relative;
  }
  /* inline text links still get a 44 px tall target */
  .who::after,
  .alsobtn::after {
    content: '';
    position: absolute;
    inset: -12px -4px;
  }
  .also {
    margin: 4px 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .alsobtn {
    font-weight: var(--w-medium);
    color: var(--label-2);
  }
  /* one clear primary (Ask why); ending is a quiet red text button that opens a confirmation */
  .acts {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .acts > :global(.btn.filled) {
    flex: 1;
  }
  .acts > :global(.btn.endbtn) {
    color: var(--bad);
    padding-inline: var(--sp-4);
  }
</style>
