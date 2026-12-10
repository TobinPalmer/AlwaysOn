<!--
  One "N Suggestions" group under the steps: conditions its own trigger rules out ("runs at 11 PM, outside
  9 AM–5 PM"), duplicates, conflicts with other automations, semantic hints ("Silent mode lowers fan
  speed…") and concrete optimizations shown as before → after. The first check is open, the rest sit behind
  "Show N More". Each check's fixes are one iOS notification-style action row (hairline on top, plain
  accent buttons sharing the width; three or more stack like an alert). The group ends with
  "Ask Gemini About This…" (`onask`). Draft fixes go through `onapply`; turning the *other* automation off
  PUTs it directly (with Undo).
-->
<script lang="ts">
  import type { Automation } from '$lib/types/extras';
  import { fly, slide } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { conflictFixes, findConflicts, findDuplicates, fixDiff, optimizeFixes, removeConditionFix, selfConflicts, semanticHints, type Draft, type DraftFix, type FixDiff } from './editor-checks';
  import { dur } from './editor-motion';

  interface Props {
    draft: Draft;
    others: Automation[];
    selfId?: string | null;
    onapply: (fix: DraftFix) => void;
    /** another automation changed (turned off) */
    onother?: (a: Automation) => void;
    /** "Ask Gemini About This…" row at the end of the group (hidden without it) */
    onask?: () => void;
  }
  let { draft, others, selfId = null, onapply, onother, onask }: Props = $props();

  /** tweaks the When card already offers inline (temperature hold / cooldown), and the Notify toggle right below */
  const INLINE = ['opt-hold', 'opt-cool', 'opt-notify'];

  let dismissed = $state<string[]>([]);
  let expanded = $state(false);
  const hints = $derived(semanticHints(draft).filter((h) => !dismissed.includes(h.id)));
  const conflicts = $derived(findConflicts(draft, others, selfId).filter((c) => !dismissed.includes(c.id)));
  const dupes = $derived(findDuplicates(draft, others, selfId).filter((o) => !dismissed.includes(`dup:${o.id}`)));
  const clashes = $derived(selfConflicts(draft).filter((s) => !dismissed.includes(s.id)));
  const optimize = $derived(
    draft.actions.length
      ? optimizeFixes(draft)
          .filter((f) => !INLINE.includes(f.id) && !dismissed.includes(f.id))
          .map((f) => ({ f, diff: fixDiff(draft, f) }))
          .filter((x) => x.diff.length)
      : [],
  );

  type Card = { id: string; tone: 'warn' | 'info' | 'opt'; icon: 'warning' | 'info' | 'copy' | 'wand'; title?: string; text: string; fixes: DraftFix[]; other?: Automation; diff?: FixDiff[] };
  const cards = $derived<Card[]>([
    ...clashes.map((s) => ({ id: s.id, tone: 'warn' as const, icon: 'warning' as const, title: 'It would never run', text: s.why.replace('this condition', `“${s.what}”`).replace(/, so it would never run\.$/, '.'), fixes: [removeConditionFix(s)] })),
    ...dupes.map((o) => ({ id: `dup:${o.id}`, tone: 'warn' as const, icon: 'copy' as const, title: `Same as “${o.name}”`, text: `It already ${o.enabled ? 'runs' : 'has'} the same steps on the same trigger${o.enabled ? ', so this would do everything twice' : ' (turned off)'}.`, fixes: [], other: o.enabled ? o : undefined })),
    ...conflicts.map((c) => ({ id: c.id, tone: 'warn' as const, icon: 'warning' as const, title: `Fights “${c.other.name}”`, text: `That one sets ${c.theirs}. ${c.why}`, fixes: conflictFixes(draft, c), other: c.other })),
    ...hints.map((h) => ({ id: h.id, tone: 'info' as const, icon: 'info' as const, text: h.text, fixes: h.fixes })),
    ...optimize.map(({ f, diff }) => ({ id: f.id, tone: 'opt' as const, icon: 'wand' as const, title: f.label, text: f.reason ?? '', fixes: [{ ...f, label: 'Apply' }], diff })),
  ]);
  const visible = $derived(expanded ? cards : cards.slice(0, 1));
  const hidden = $derived(cards.length - visible.length);

  type Act = { key: string; label: string; aria?: string; title?: string; run: () => void };
  function acts(c: Card): Act[] {
    const out: Act[] = c.fixes.map((f) => ({ key: f.id, label: f.label, title: f.reason, run: () => fix(c, f) }));
    if (c.other) out.push({ key: 'off', label: 'Turn That One Off', aria: `Turn off “${c.other.name}”`, run: () => turnOff(c) });
    return out;
  }

  function fix(c: Card, f: DraftFix) {
    haptic('success');
    onapply(f);
    dismissed = [...dismissed, c.id];
  }

  async function turnOff(c: Card) {
    const o = c.other!;
    haptic('medium');
    try {
      const next = await api.put<Automation>(`/automations/${encodeURIComponent(o.id)}`, { enabled: false });
      dismissed = [...dismissed, c.id];
      onother?.(next ?? { ...o, enabled: false });
      toast.undo(`Turned off “${o.name}”`, async () => {
        try {
          const back = await api.put<Automation>(`/automations/${encodeURIComponent(o.id)}`, { enabled: true });
          onother?.(back ?? { ...o, enabled: true });
          dismissed = dismissed.filter((x) => x !== c.id);
        } catch (e) {
          toast.error(e);
        }
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  function dismiss(c: Card) {
    haptic('tick');
    dismissed = [...dismissed, c.id];
  }

  function toggleMore() {
    haptic('light');
    expanded = !expanded;
  }
</script>

{#if cards.length || onask}
  <ListGroup header={cards.length ? `${cards.length} Suggestion${cards.length === 1 ? '' : 's'}` : undefined}>
    {#each visible as c, i (c.id)}
      {@const a = acts(c)}
      <div class="check" class:warn={c.tone === 'warn'} class:first={i === 0} in:slide={{ duration: dur(220) }} out:slide={{ duration: dur(160) }}>
        <div class="top">
          <span class="ic"><Icon name={c.icon} size={16} stroke={2.2} /></span>
          <p class="txt">
            {#if c.title}<strong>{c.title}.</strong>{' '}{/if}{c.text}
          </p>
          <button type="button" class="x" aria-label="Dismiss" onclick={() => dismiss(c)}><Icon name="close" size={14} stroke={2.4} /></button>
        </div>
        {#if c.diff?.length}
          <dl class="diff">
            {#each c.diff as d (d.what)}
              <div class="dr">
                <dt>{d.what}</dt>
                <dd><s>{d.before}</s><span class="arr" aria-label="becomes">→</span><b>{d.after}</b></dd>
              </div>
            {/each}
          </dl>
        {/if}
        {#if a.length}
          <div class="acts" class:stack={a.length > 2} role="group" aria-label="Fixes">
            {#each a as x (x.key)}
              <button type="button" class="act" title={x.title} aria-label={x.aria} onclick={x.run}>{x.label}</button>
            {/each}
          </div>
        {/if}
      </div>
    {/each}
    {#if cards.length > 1}
      <button type="button" class="more" aria-expanded={expanded} onclick={toggleMore} in:fly={{ y: -4, duration: dur(180) }}>
        <span>{hidden ? `Show ${hidden} More` : 'Show Less'}</span>
        <span class="chev" class:up={!hidden}><Icon name="chevron-down" size={14} stroke={2.4} /></span>
      </button>
    {/if}
    {#if onask}
      <ListRow icon="sparkle" iconTint="accent" title="Ask Gemini About This…" chevron onclick={onask} haptic="light" />
    {/if}
  </ListGroup>
{/if}

<style>
  .check {
    border-bottom: 0.5px solid var(--separator);
  }
  .check:last-child,
  .more:last-child {
    border-bottom: 0;
  }
  .top {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-2) var(--sp-3) var(--sp-4);
  }
  .ic {
    display: inline-grid;
    flex: none;
    margin-top: 2px;
    color: var(--accent);
  }
  .warn .ic {
    color: var(--warn);
  }
  .txt {
    flex: 1;
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .txt strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .x {
    display: grid;
    place-items: center;
    flex: none;
    width: 44px;
    height: 44px;
    margin: -12px 0 -12px 0;
    border: 0;
    background: none;
    color: var(--label-3);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .x:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
    border-radius: 50%;
  }
  /* before → after */
  .diff {
    margin: calc(var(--sp-1) * -1) var(--sp-4) var(--sp-3) calc(var(--sp-4) + 16px + var(--sp-3));
    padding: var(--sp-2) var(--sp-3);
    border-radius: var(--r-sm, 10px);
    background: var(--fill-3);
    display: grid;
    gap: 4px;
  }
  .dr {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-3);
    font-size: var(--fs-footnote);
  }
  .dr dt {
    color: var(--label-2);
  }
  .dr dd {
    margin: 0;
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    font-variant-numeric: tabular-nums;
  }
  .dr s {
    color: var(--label-3);
  }
  .arr {
    color: var(--label-3);
  }
  .dr b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  /* iOS notification action row: hairline on top, buttons share the width, hairlines between */
  .acts {
    display: flex;
    border-top: 0.5px solid var(--separator);
  }
  .act {
    flex: 1 1 0;
    min-width: 0;
    min-height: 44px;
    padding: 4px var(--sp-2);
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium, 500);
    line-height: 1.2;
    color: var(--accent);
    text-align: center;
    text-wrap: balance;
    cursor: pointer;
    position: relative;
    -webkit-tap-highlight-color: transparent;
    transition: background-color var(--dur-press) var(--ease-out);
  }
  .act + .act {
    box-shadow: inset 0.5px 0 0 var(--separator);
  }
  .act:active {
    background: var(--fill-3);
  }
  .act:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  /* three or more: stack like an iOS alert */
  .acts.stack {
    flex-direction: column;
  }
  .acts.stack .act + .act {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .more {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    width: 100%;
    min-height: 44px;
    border: 0;
    border-bottom: 0.5px solid var(--separator);
    background: none;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .more:active {
    background: var(--fill-3);
  }
  .more:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .chev {
    display: inline-grid;
    transition: transform var(--dur-ui, 0.25s) var(--ease-out);
  }
  .chev.up {
    transform: rotate(180deg);
  }
  :global([data-motion='reduce']) .chev,
  :global([data-motion='reduce']) .act {
    transition: none;
  }
</style>
