<!--
  "Ask Each Time" for the shortcut editor: per step, mark argument values (Volume, Mode, URL…) to be asked for
  when the shortcut runs instead of using the value set in the step. Stored on the step as `ask: string[]`
  (arg names); the value in the step stays as the default the prompt starts from.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { askableFields, metaFor, type ArgField, type AskStep } from './catalog';

  interface Props {
    steps: ActionStep[];
    specs: ActionSpec[];
  }
  let { steps = $bindable(), specs }: Props = $props();

  const rows = $derived(
    steps.flatMap((s, i) =>
      askableFields(s, specs).map((f) => ({ i, key: f.key, label: f.label, start: startText(f, s.args?.[f.key]), meta: metaFor(s.action, specs), on: !!(s as AskStep).ask?.includes(f.key) })),
    ),
  );

  /** "Starts at 40%" / "Starts at Silent": the value set in the step, which the run-time prompt starts from */
  function startText(f: ArgField, raw: unknown): string {
    const v = raw ?? f.def;
    switch (f.kind) {
      case 'percent':
        return `Starts at ${Math.round(Number(v) * 100)}%`;
      case 'choice':
        return `Starts at ${f.options.find((o) => o.value === v)?.label ?? String(v)}`;
      case 'number':
        return v === undefined || v === null || v === '' ? 'No starting value' : `Starts at ${v}${f.unit ? ` ${f.unit}` : ''}`;
      case 'text': {
        const t = String(v ?? '').trim();
        return t ? `Starts as “${t.replace(/^https?:\/\//, '')}”` : 'Starts empty';
      }
      default:
        return '';
    }
  }
  /** two askable rows from the same kind of step need the step number to tell them apart */
  const ambiguous = (r: { i: number }) => steps.filter((s) => s.action === steps[r.i].action).length > 1;
  const count = $derived(rows.filter((r) => r.on).length);

  function toggle(i: number, key: string, on: boolean) {
    steps = steps.map((s, j) => {
      if (j !== i) return s;
      const cur = new Set((s as AskStep).ask ?? []);
      if (on) cur.add(key);
      else cur.delete(key);
      const next: AskStep = { ...s, ask: [...cur] };
      if (!next.ask?.length) delete next.ask;
      return next;
    });
  }
</script>

{#if rows.length}
  <section class="ask">
    <div class="gh"><h3 class="t-eyebrow">Ask Each Time</h3>{#if count}<span class="n">{count} asked</span>{/if}</div>
    <div class="rows surface">
      {#each rows as r (`${r.i}:${r.key}`)}
        <div class="row">
          <span class="ic" aria-hidden="true"><Icon name={r.meta.icon} size={16} stroke={2.1} /></span>
          <span class="tx">
            <span class="t">{r.label}</span>
            <span class="s">{r.start}{ambiguous(r) ? ` · step ${r.i + 1}` : ''}</span>
          </span>
          <Switch checked={r.on} label="Ask for {r.label} each time ({r.meta.title})" tint="accent" onchange={(v) => toggle(r.i, r.key, v)} />
        </div>
      {/each}
    </div>
    <p class="gf t-footnote">When it runs, you choose these values. What’s set in the step is the starting value.</p>
  </section>
{/if}

<style>
  .ask {
    margin: 0 0 var(--sp-6);
  }
  .gh {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 0 var(--sp-4) 7px;
  }
  .gh h3 {
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .n {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .rows {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 6px var(--sp-4);
  }
  .row {
    position: relative;
  }
  .row + .row::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: calc(var(--sp-4) + 28px + var(--sp-3));
    height: 0.5px;
    background: var(--separator);
  }
  .ic {
    width: 28px;
    height: 28px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 7px;
    color: var(--label-2);
    background: var(--fill-3);
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 1px;
  }
  .t {
    font-size: var(--fs-body);
    color: var(--label);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .gf {
    padding: 7px var(--sp-4) 0;
    color: var(--label-3);
    text-wrap: pretty;
  }
</style>
