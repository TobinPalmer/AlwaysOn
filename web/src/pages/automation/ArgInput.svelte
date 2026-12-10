<!-- One argument editor for an action step (percent slab, segmented choice, text, number, switch, shortcut). -->
<script lang="ts">
  import Segmented from '$lib/ui/Segmented.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { swatchFor, tileIcon, type ArgField, type ShortcutOption } from './catalog';

  interface Props {
    field: ArgField;
    args: Record<string, unknown>;
    onchange: (key: string, value: unknown) => void;
    /** for `shortcut` fields: the shortcuts it can run (null while loading) */
    shortcuts?: ShortcutOption[] | null;
  }
  let { field, args, onchange, shortcuts = null }: Props = $props();

  const id = `arg-${Math.random().toString(36).slice(2, 8)}`;
  const cur = $derived(args[field.key]);
  const picked = $derived(field.kind === 'shortcut' ? (shortcuts?.find((s) => s.id === cur) ?? null) : null);
  const pickedSw = $derived(swatchFor(picked?.color));

  /** native picker → checked again here, so a looping choice never lands even if the option wasn't disabled */
  function pickShortcut(sel: HTMLSelectElement) {
    const o = shortcuts?.find((s) => s.id === sel.value);
    if (!o) return;
    if (o.blocked) {
      haptic('warning');
      toast.warning(`Can’t run “${o.name}” here`, { detail: o.blocked, icon: 'warning' });
      sel.value = String(cur ?? '');
      return;
    }
    haptic('select');
    onchange(field.key, o.id);
  }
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
{:else if field.kind === 'shortcut'}
  <!-- a tile-glyph row over the native picker (the iOS wheel); shortcuts that would loop are listed but disabled -->
  <label class="sc" class:empty={!picked}>
    {#if picked}
      <span class="sc-glyph" class:ink={pickedSw.ink} style="--sw: {pickedSw.hex}" aria-hidden="true"><Icon name={tileIcon(picked.icon)} size={15} stroke={2.1} /></span>
    {:else}
      <span class="sc-glyph none" aria-hidden="true"><Icon name="shortcut" size={15} stroke={2.1} /></span>
    {/if}
    <span class="sc-name">{picked?.name ?? (shortcuts && !shortcuts.length ? 'No other shortcuts yet' : 'Choose Shortcut')}</span>
    <span class="sc-chev" aria-hidden="true"><Icon name="chevron-down" size={14} stroke={2.4} /></span>
    <select class="sc-native" aria-label="{field.label} to run" value={String(cur ?? '')} disabled={!shortcuts?.length} onchange={(e) => pickShortcut(e.currentTarget)}>
      <option value="" disabled>Choose a shortcut</option>
      {#each shortcuts ?? [] as o (o.id)}
        <option value={o.id} disabled={!!o.blocked}>{o.name}{o.blocked ? ' (would loop)' : ''}</option>
      {/each}
    </select>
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

  .sc {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 44px;
    padding: 0 var(--sp-3) 0 7px;
    border-radius: var(--r-sm);
    background: var(--fill-3);
    color: var(--label);
    -webkit-tap-highlight-color: transparent;
  }
  .sc:has(.sc-native:focus-visible) {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .sc-glyph {
    width: 30px;
    height: 30px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 8px;
    background: var(--sw);
    color: #fff;
  }
  .sc-glyph.ink {
    color: #1d1503;
  }
  .sc-glyph.none {
    background: var(--fill);
    color: var(--label-3);
  }
  .sc-name {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-body);
    font-weight: var(--w-medium, 500);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sc.empty .sc-name {
    color: var(--accent);
    font-weight: var(--w-regular, 400);
  }
  .sc-chev {
    display: inline-grid;
    color: var(--label-3);
  }
  /* the real control: invisible, covering the row, so a tap opens the native picker */
  .sc-native {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    font-size: 16px;
    cursor: pointer;
    -webkit-appearance: none;
    appearance: none;
  }
  .sc-native:disabled {
    cursor: default;
  }
</style>
