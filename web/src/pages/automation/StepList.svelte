<!--
  Action blocks for the builders (Shortcuts-app style): each step is a card with its own inline
  editors; drag the grip to reorder, × to remove, "Add Action" opens the searchable picker.
-->
<script lang="ts">
  import { flip } from 'svelte/animate';
  import { fade, scale } from 'svelte/transition';
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { haptic } from '$lib/core/haptics';
  import { GROUPS, defaultArgs, isDangerous, metaFor, stepTitle } from './catalog';
  import ActionPicker from './ActionPicker.svelte';
  import ArgInput from './ArgInput.svelte';
  import { Reorder } from './reorder.svelte';

  interface Props {
    steps: ActionStep[];
    specs: ActionSpec[];
    specsError?: boolean;
    exclude?: string[];
    /** dangerous steps are allowed (automations need allow_dangerous; shortcuts confirm on run) */
    dangerNote?: string;
    onretry?: () => void;
  }
  let { steps = $bindable(), specs, specsError = false, exclude = [], dangerNote, onretry }: Props = $props();

  let seq = 0;
  let keys = $state<string[]>([]);
  let expanded = $state<Record<string, boolean>>({});
  let picker = $state(false);

  // keep one stable key per step (steps may be replaced wholesale by the parent)
  $effect.pre(() => {
    const n = steps.length;
    if (keys.length !== n) keys = n > keys.length ? [...keys, ...Array.from({ length: n - keys.length }, () => `k${seq++}`)] : keys.slice(0, n);
  });

  const r = new Reorder({
    commit: (ids) => {
      const byKey = new Map(keys.map((k, i) => [k, steps[i]]));
      steps = ids.map((k) => byKey.get(k)!);
      keys = ids;
    },
  });

  const tintOf = (id: string) => GROUPS.find((g) => g.id === metaFor(id, specs).group)?.tint ?? 'neutral';

  function add(id: string) {
    const meta = metaFor(id, specs);
    const args = defaultArgs(meta);
    steps = [...steps, args ? { action: id, args } : { action: id }];
    keys = [...keys, `k${seq++}`];
    haptic('select');
  }

  function remove(i: number) {
    haptic('light');
    steps = steps.filter((_, j) => j !== i);
    keys = keys.filter((_, j) => j !== i);
  }

  function setArg(i: number, key: string, value: unknown) {
    const s = steps[i];
    const args = { ...(s.args ?? {}) };
    if (value === undefined) delete args[key];
    else args[key] = value;
    steps = steps.map((x, j) => (j === i ? { ...x, args } : x));
  }

  function setOpt(i: number, patch: Partial<ActionStep>) {
    steps = steps.map((x, j) => {
      if (j !== i) return x;
      const n = { ...x, ...patch };
      if (!n.delay_s) delete n.delay_s;
      if (!n.continue_on_error) delete n.continue_on_error;
      return n;
    });
  }

  const DELAYS = [
    { value: '0', label: 'None' },
    { value: '2', label: '2s' },
    { value: '5', label: '5s' },
    { value: '30', label: '30s' },
    { value: '60', label: '1m' },
  ];

  function optText(s: ActionStep) {
    const w = s.delay_s ? `Wait ${s.delay_s >= 60 ? `${Math.round(s.delay_s / 60)} min` : `${s.delay_s}s`}` : 'No wait';
    return `${w} · ${s.continue_on_error ? 'Continues if it fails' : 'Stops if it fails'}`;
  }

  const view = $derived(r.view(keys));
</script>

<div class="steps" class:dragging={!!r.drag} role="list" aria-label="Actions">
  {#each view as key, vi (key)}
    {@const i = keys.indexOf(key)}
    {@const s = steps[i] ?? { action: '' }}
      {@const meta = metaFor(s.action, specs)}
      {@const danger = isDangerous(s.action, specs)}
      {@const unknown = specs.length > 0 && !specs.some((x) => x.id === s.action)}
      <div class="block-wrap" role="listitem" bind:this={r.els[key]} style={r.style(key)} animate:flip={{ duration: r.drag?.id === key ? 0 : 280 }}>
        {#if vi > 0}<span class="connector" aria-hidden="true"></span>{/if}
        <div class="block surface" class:lifted={r.drag?.id === key} class:invalid={unknown} in:scale={{ start: 0.94, duration: 220 }}>
          <div class="bh">
            <span class="chip" data-tint={tintOf(s.action)}><Icon name={meta.icon} size={16} stroke={2.1} /></span>
            <span class="bt">
              <span class="title">{meta.title}</span>
              {#if unknown}
                <span class="sub bad">Not available on this PC</span>
              {:else if danger}
                <span class="sub warn"><Icon name="shield" size={12} stroke={2.2} /> Protected action</span>
              {:else if meta.fields?.length}
                <span class="sub">{stepTitle(s, specs)}</span>
              {/if}
            </span>
            <span
              class="grip"
              role="button"
              tabindex="0"
              aria-label="Reorder {meta.title}. Use arrow keys to move."
              onpointerdown={(e) => r.down(e, key, keys)}
              onpointermove={r.move}
              onpointerup={r.up}
              onpointercancel={r.up}
              onkeydown={(e) => {
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  r.nudge(keys, key, e.key === 'ArrowUp' ? -1 : 1);
                }
              }}
            >
              <Icon name="grip" size={18} />
            </span>
            <button class="rm" aria-label="Remove {meta.title}" onclick={() => remove(i)}><span><Icon name="close" size={11} stroke={3} /></span></button>
          </div>
          {#if meta.fields?.length}
            <div class="bf">
              {#each meta.fields as f (f.key)}
                <ArgInput field={f} args={s.args ?? {}} onchange={(k, v) => setArg(i, k, v)} />
              {/each}
            </div>
          {/if}
          <Pressable class="opts" feedback="highlight" haptic="tick" onclick={() => (expanded[key] = !expanded[key])} label="Options for {meta.title}">
            <Icon name="clock" size={13} stroke={2} />
            <span>{optText(s)}</span>
            <span class="chev" class:open={expanded[key]}><Icon name="chevron-down" size={13} stroke={2.4} /></span>
          </Pressable>
          {#if expanded[key]}
            <div class="bo" transition:fade={{ duration: 140 }}>
              <span class="bo-label">Wait before running</span>
              <Segmented size="sm" label="Wait before running" options={DELAYS} value={String(s.delay_s ?? 0)} onchange={(v) => setOpt(i, { delay_s: Number(v) })} />
              <div class="bo-row">
                <span>Continue if this fails</span>
                <Switch checked={!!s.continue_on_error} label="Continue if this fails" tint="accent" onchange={(v) => setOpt(i, { continue_on_error: v })} />
              </div>
            </div>
          {/if}
        </div>
      </div>
  {/each}

  <div class="add-wrap">
    {#if steps.length}<span class="connector dashed" aria-hidden="true"></span>{/if}
    <Pressable class="add surface" onclick={() => (picker = true)} haptic="light">
      <span class="plus"><Icon name="plus" size={16} stroke={2.6} /></span>
      <span>{steps.length ? 'Add Action' : 'Add an Action'}</span>
    </Pressable>
  </div>
  {#if dangerNote && steps.some((s) => isDangerous(s.action, specs))}
    <p class="note" transition:fade={{ duration: 150 }}><Icon name="shield" size={13} stroke={2.2} /> {dangerNote}</p>
  {/if}
</div>

<ActionPicker bind:open={picker} {specs} error={specsError} {exclude} onpick={add} {onretry} />

<style>
  .steps {
    display: flex;
    flex-direction: column;
  }
  .block-wrap {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
  .connector {
    align-self: center;
    width: 2px;
    height: 14px;
    background: var(--fill);
    border-radius: 1px;
  }
  .connector.dashed {
    background: none;
    border-left: 2px dashed var(--fill);
    width: 0;
  }
  .block {
    padding: var(--sp-3) var(--sp-2) var(--sp-1) var(--sp-4);
    transition:
      box-shadow 0.2s var(--ease-out),
      opacity 0.2s;
  }
  .block.lifted {
    box-shadow: var(--shadow-float);
  }
  .block.invalid {
    box-shadow: inset 0 0 0 1.5px var(--bad);
  }
  .dragging .block:not(.lifted) {
    opacity: 0.86;
  }
  .bh {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 40px;
  }
  .chip {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: #fff;
    background: var(--accent);
  }
  .chip[data-tint='good'] {
    background: var(--good);
  }
  .chip[data-tint='warn'] {
    background: var(--warn);
  }
  .chip[data-tint='bad'] {
    background: var(--bad);
  }
  .chip[data-tint='cool'] {
    background: var(--cool);
  }
  .chip[data-tint='neutral'] {
    background: oklch(0.55 0.01 260);
  }
  :global([data-theme='dark']) .chip {
    color: oklch(0.16 0.01 260);
  }
  :global([data-theme='dark']) .chip[data-tint='neutral'],
  :global([data-theme='dark']) .chip[data-tint='accent'] {
    color: #fff;
  }
  :global([data-theme='dark'][data-accent='graphite']) .chip[data-tint='accent'] {
    color: oklch(0.18 0.01 260);
  }
  .bt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .title {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub.warn {
    color: var(--warn);
  }
  .sub.bad {
    color: var(--bad);
  }
  .grip,
  .rm {
    width: 40px;
    height: 44px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: var(--label-3);
    background: none;
    border: 0;
    padding: 0;
    cursor: grab;
    touch-action: none;
    -webkit-tap-highlight-color: transparent;
  }
  .grip:focus-visible,
  .rm:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
    border-radius: 10px;
  }
  .rm {
    cursor: pointer;
    margin-left: -6px;
  }
  .rm span {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--label-2);
    transition: transform 0.15s var(--ease-out);
  }
  .rm:active span {
    transform: scale(0.88);
  }
  .bf {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-2) var(--sp-1) 0;
  }
  :global(.opts) {
    display: flex !important;
    align-items: center;
    gap: 6px;
    min-height: 40px;
    margin: var(--sp-1) 0 0 -6px;
    padding: 0 6px;
    border-radius: var(--r-sm);
    color: var(--label-3);
    font-size: var(--fs-footnote);
    width: fit-content;
  }
  .chev {
    display: inline-grid;
    transition: transform 0.2s var(--ease-out);
  }
  .chev.open {
    transform: rotate(180deg);
  }
  .bo {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-1) var(--sp-2) var(--sp-3) 0;
  }
  .bo-label {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .bo-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .add-wrap {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
  :global(.add.surface) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 0 var(--sp-4);
    color: var(--accent);
    font-size: var(--fs-body);
    font-weight: var(--w-medium, 500);
  }
  .plus {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
  }
  .note {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin: var(--sp-3) var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-wrap: pretty;
  }
  .note :global(svg) {
    flex-shrink: 0;
    margin-top: 2px;
    color: var(--warn);
  }
  :global([data-motion='reduce']) .chev,
  :global([data-motion='reduce']) .block {
    transition: none;
  }
</style>
