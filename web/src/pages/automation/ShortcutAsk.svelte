<!--
  Ask-at-run: before a shortcut runs, ask for the values its steps leave open (`step.ask`, marked in the
  editor, e.g. Deep focus → "Keep awake for … min"). Prefilled with the saved values; Run (or Hold to Run for
  protected shortcuts) hands the answers back as RunInputs keyed by step index.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { Shortcut } from '$lib/types/extras';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ArgInput from './ArgInput.svelte';
  import { metaFor, swatchFor, tileIcon } from './catalog';
  import { askFields, type AskStep, type RunInputs } from './shortcut-activity.svelte.js';

  interface Props {
    open?: boolean;
    shortcut: Shortcut | null;
    specs?: ActionSpec[];
    onrun: (inputs: RunInputs) => void;
  }
  let { open = $bindable(false), shortcut, specs, onrun }: Props = $props();

  const groups = $derived(shortcut ? askFields(shortcut.actions as AskStep[], specs) : []);
  const sw = $derived(swatchFor(shortcut?.color));
  let values = $state<RunInputs>({});

  // fresh answers (prefilled with the saved values) each time it opens
  $effect(() => {
    if (!open || !shortcut) return;
    const next: RunInputs = {};
    for (const g of groups) next[g.index] = Object.fromEntries(g.fields.map((f) => [f.key, g.step.args?.[f.key]]).filter(([, v]) => v !== undefined));
    values = next;
  });

  function set(i: number, k: string, v: unknown) {
    values[i] = { ...(values[i] ?? {}), [k]: v };
  }
  function go() {
    const answers = $state.snapshot(values) as RunInputs;
    open = false;
    onrun(answers);
  }
</script>

<Sheet bind:open title="Run “{shortcut?.name ?? ''}”" detents={['medium', 'large']} closeButton class="ao-form-sheet">
  {#if shortcut}
    <div class="wrap">
      <div class="head">
        <span class="sw" class:ink={sw.ink} style="--sw: {sw.hex}"><Icon name={tileIcon(shortcut.icon)} size={20} stroke={2} /></span>
        <p>This shortcut asks a few things each time it runs.</p>
      </div>
      {#each groups as g (g.index)}
        {@const meta = metaFor(g.step.action, specs)}
        <section class="grp" aria-label={g.title}>
          <h3 class="t-eyebrow gh"><Icon name={meta.icon} size={14} stroke={2.2} /> {g.title}</h3>
          <div class="fields surface">
            {#each g.fields as f (f.key)}
              <div class="field"><ArgInput field={f} args={values[g.index] ?? {}} onchange={(k, v) => set(g.index, k, v)} /></div>
            {/each}
          </div>
        </section>
      {/each}
      <div class="go">
        {#if shortcut.dangerous}
          <HoldButton label="Hold to Run" holdingLabel="Keep holding…" icon="play" tone="bad" full onconfirm={go} />
        {:else}
          <Button full icon="play" onclick={go}>Run</Button>
        {/if}
      </div>
    </div>
  {/if}
</Sheet>

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 2px 0 10px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 0 4px;
  }
  .head p {
    margin: 0;
    font-size: 15px;
    line-height: 1.35;
    color: var(--label-2);
  }
  .sw {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 11px;
    background: var(--sw);
    color: #fff;
  }
  .sw.ink {
    color: #1d1503;
  }
  .gh {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 16px 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .fields {
    padding: 4px 16px;
  }
  .field {
    padding: 6px 0;
  }
  .field + .field {
    border-top: 0.5px solid var(--separator);
  }
  .go {
    margin-top: 4px;
  }
</style>
