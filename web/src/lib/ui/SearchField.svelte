<!--
  iOS search field with clear button and an optional Cancel that appears while focused.
    <SearchField bind:value placeholder="Search processes" />
-->
<script lang="ts">
  import Icon from './Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  interface Props {
    value?: string;
    placeholder?: string;
    cancel?: boolean;
    autofocus?: boolean;
    onsubmit?: (v: string) => void;
    oncancel?: () => void;
    input?: HTMLInputElement;
  }
  let {
    value = $bindable(''),
    placeholder = 'Search',
    cancel = true,
    autofocus = false,
    onsubmit,
    oncancel,
    input = $bindable(),
  }: Props = $props();
  let focused = $state(false);

  $effect(() => {
    if (autofocus) input?.focus();
  });
</script>

<form
  class="search"
  class:focused
  role="search"
  onsubmit={(e) => {
    e.preventDefault();
    onsubmit?.(value);
    input?.blur();
  }}
>
  <label class="field">
    <span class="mag"><Icon name="search" size={17} stroke={2.1} /></span>
    <input
      bind:this={input}
      bind:value
      type="search"
      enterkeyhint="search"
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      {placeholder}
      onfocus={() => (focused = true)}
      onblur={() => (focused = false)}
    />
    {#if value}
      <button
        type="button"
        class="clear"
        aria-label="Clear"
        onpointerdown={(e) => e.preventDefault()}
        onclick={() => {
          value = '';
          input?.focus();
        }}><Icon name="close" size={11} stroke={3} /></button
      >
    {/if}
  </label>
  {#if cancel && (focused || value)}
    <button
      type="button"
      class="cancel"
      onclick={() => {
        haptic('tick');
        value = '';
        input?.blur();
        oncancel?.();
      }}>Cancel</button
    >
  {/if}
</form>

<style>
  .search {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .field {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 38px;
    padding: 0 8px;
    border-radius: var(--r-sm);
    background: var(--fill);
    min-width: 0;
  }
  .mag {
    color: var(--label-3);
    display: grid;
  }
  input {
    flex: 1;
    min-width: 0;
    height: 100%;
    background: none;
    border: 0;
    outline: 0;
    color: var(--label);
    font-size: 17px; /* ≥16px: no iOS zoom */
  }
  input::placeholder {
    color: var(--label-3);
  }
  input::-webkit-search-cancel-button {
    display: none;
  }
  .clear {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--label-3);
    color: var(--bg);
    flex-shrink: 0;
  }
  .cancel {
    color: var(--accent);
    font-size: var(--fs-body);
    animation: cancel-in var(--dur-ui) var(--ease-out);
  }
  @keyframes cancel-in {
    from {
      opacity: 0;
      transform: translateX(calc(12px * var(--dur-move)));
    }
  }
</style>
