<!--
  Instant local checks under the steps: semantic hints ("Silent mode lowers fan speed…"), conflicts with
  other automations, and duplicates, each with one-tap fixes. Draft fixes go through `onapply`; turning
  the *other* automation off PUTs it directly (with Undo).
-->
<script lang="ts">
  import type { Automation } from '$lib/types/extras';
  import { slide } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { conflictFixes, findConflicts, findDuplicates, semanticHints, type Draft, type DraftFix } from './editor-checks';
  import { dur } from './editor-motion';

  interface Props {
    draft: Draft;
    others: Automation[];
    selfId?: string | null;
    onapply: (fix: DraftFix) => void;
    /** another automation changed (turned off) */
    onother?: (a: Automation) => void;
  }
  let { draft, others, selfId = null, onapply, onother }: Props = $props();

  let dismissed = $state<string[]>([]);
  const hints = $derived(semanticHints(draft).filter((h) => !dismissed.includes(h.id)));
  const conflicts = $derived(findConflicts(draft, others, selfId).filter((c) => !dismissed.includes(c.id)));
  const dupes = $derived(findDuplicates(draft, others, selfId).filter((o) => !dismissed.includes(`dup:${o.id}`)));

  type Card = { id: string; tone: 'warn' | 'info'; icon: 'warning' | 'info' | 'copy'; title?: string; text: string; fixes: DraftFix[]; other?: Automation };
  const cards = $derived<Card[]>([
    ...dupes.map((o) => ({ id: `dup:${o.id}`, tone: 'warn' as const, icon: 'copy' as const, title: `Same as “${o.name}”`, text: `It already ${o.enabled ? 'runs' : 'has'} the same steps on the same trigger${o.enabled ? ', so this would do everything twice' : ' (turned off)'}.`, fixes: [], other: o.enabled ? o : undefined })),
    ...conflicts.map((c) => ({ id: c.id, tone: 'warn' as const, icon: 'warning' as const, title: `Fights “${c.other.name}”`, text: `That one sets ${c.theirs}. ${c.why}`, fixes: conflictFixes(draft, c), other: c.other })),
    ...hints.map((h) => ({ id: h.id, tone: 'info' as const, icon: 'info' as const, text: h.text, fixes: h.fixes })),
  ]);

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
</script>

{#if cards.length}
  <div class="checks" transition:slide={{ duration: dur(200) }}>
    {#each cards as c (c.id)}
      <div class="card" class:warn={c.tone === 'warn'} transition:slide={{ duration: dur(200) }}>
        <div class="top">
          <span class="ic"><Icon name={c.icon} size={16} stroke={2.2} /></span>
          <p class="txt">
            {#if c.title}<strong>{c.title}.</strong>{' '}{/if}{c.text}
          </p>
          <button class="x" aria-label="Dismiss" onclick={() => dismiss(c)}><Icon name="close" size={14} stroke={2.4} /></button>
        </div>
        {#if c.fixes.length || c.other}
          <div class="fixes">
            {#each c.fixes as f (f.id)}
              <button class="fix" title={f.reason} onclick={() => fix(c, f)}><Icon name={f.icon} size={15} stroke={2.2} /> {f.label}</button>
            {/each}
            {#if c.other}
              <button class="fix" onclick={() => turnOff(c)} aria-label="Turn off “{c.other.name}”"><Icon name="pause" size={15} stroke={2.2} /> Turn That One Off</button>
            {/if}
          </div>
        {/if}
      </div>
    {/each}
  </div>
{/if}

<style>
  .checks {
    display: grid;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-6);
  }
  .card {
    padding: var(--sp-3) var(--sp-3) var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .top {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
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
    margin: -12px -10px -12px 0;
    border: 0;
    background: none;
    color: var(--label-3);
    cursor: pointer;
  }
  .fixes {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin: var(--sp-2) 0 0 calc(16px + var(--sp-3));
  }
  .fix {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 var(--sp-3);
    border: 0;
    border-radius: 999px;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    background: var(--accent-soft);
    cursor: pointer;
    position: relative;
    max-width: 100%;
  }
  .fix::after {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .fix:active {
    transform: scale(0.97);
  }
</style>
