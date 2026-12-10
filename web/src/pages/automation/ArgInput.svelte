<!-- One argument editor for an action step (percent slab, segmented choice, text, number, switch). -->
<script lang="ts">
  import Segmented from '$lib/ui/Segmented.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import type { ArgField } from './catalog';

  interface Props {
    field: ArgField;
    args: Record<string, unknown>;
    onchange: (key: string, value: unknown) => void;
  }
  let { field, args, onchange }: Props = $props();

  const id = `arg-${Math.random().toString(36).slice(2, 8)}`;
  const cur = $derived(args[field.key]);
</script>

{#if field.kind === 'percent'}
  <Slider
    label={field.label}
    icon={field.icon}
    tone="accent"
    value={typeof cur === 'number' ? cur : field.def}
    showValue
    step={0.05}
    onchange={(v) => onchange(field.key, Math.round(v * 100) / 100)}
  />
{:else if field.kind === 'choice'}
  {#if field.options.length <= 4}
    <Segmented label={field.label} options={field.options} value={String(cur ?? field.def)} onchange={(v) => onchange(field.key, v)} size="sm" />
  {:else}
    <label class="arg-line">
      <span class="arg-label">{field.label}</span>
      <select class="arg-input" value={String(cur ?? field.def)} onchange={(e) => onchange(field.key, e.currentTarget.value)}>
        {#each field.options as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
      </select>
    </label>
  {/if}
{:else if field.kind === 'bool'}
  <div class="arg-line">
    <span class="arg-label" {id}>{field.label}</span>
    <Switch checked={cur === undefined ? field.def : !!cur} label={field.label} onchange={(v) => onchange(field.key, v)} tint="accent" />
  </div>
{:else if field.kind === 'number'}
  <label class="arg-line">
    <span class="arg-label">{field.label}</span>
    <span class="num-wrap">
      <input
        class="arg-input num"
        type="number"
        inputmode="numeric"
        min={field.min}
        max={field.max}
        placeholder={field.optional ? 'Off' : String(field.def)}
        value={cur ?? (field.optional ? '' : field.def)}
        onchange={(e) => {
          const raw = e.currentTarget.value;
          if (raw === '' && field.optional) return onchange(field.key, undefined);
          let n = Number(raw);
          if (!Number.isFinite(n)) n = field.def;
          if (field.min != null) n = Math.max(field.min, n);
          if (field.max != null) n = Math.min(field.max, n);
          e.currentTarget.value = String(n);
          onchange(field.key, n);
        }}
      />
      {#if field.unit}<span class="unit">{field.unit}</span>{/if}
    </span>
  </label>
{:else}
  <label class="arg-text">
    <span class="sr-only">{field.label}</span>
    <input
      class="arg-input text"
      type={field.type === 'url' ? 'url' : 'text'}
      inputmode={field.type === 'url' ? 'url' : 'text'}
      autocapitalize={field.type === 'url' ? 'off' : 'sentences'}
      autocomplete="off"
      spellcheck={field.type !== 'url'}
      placeholder={field.placeholder ?? field.label}
      value={String(cur ?? '')}
      oninput={(e) => onchange(field.key, e.currentTarget.value || (field.optional ? undefined : ''))}
    />
  </label>
{/if}

<style>
  .arg-line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 44px;
  }
  .arg-label {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .arg-input {
    font: inherit;
    font-size: 16px;
    color: var(--label);
    background: var(--fill-3);
    border: 0;
    border-radius: var(--r-sm);
    min-height: 40px;
    padding: 0 var(--sp-3);
    outline: none;
    -webkit-appearance: none;
    appearance: none;
  }
  .arg-input:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .arg-input::placeholder {
    color: var(--label-3);
  }
  .arg-text {
    display: block;
  }
  .text {
    width: 100%;
  }
  .num-wrap {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .num {
    width: 84px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .unit {
    font-size: var(--fs-subhead);
    color: var(--label-3);
    min-width: 2ch;
  }
  select.arg-input {
    padding-right: var(--sp-6);
  }
</style>
