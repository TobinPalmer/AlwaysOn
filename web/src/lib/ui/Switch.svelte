<script lang="ts">
  // iOS-style switch backed by a real <input type="checkbox" switch> (native haptic on iOS 17.4+).
  import { haptic } from '$lib/core/haptics';

  interface Props {
    checked?: boolean;
    disabled?: boolean;
    label?: string;
    onchange?: (checked: boolean) => void;
    tint?: 'good' | 'accent';
  }
  let { checked = $bindable(false), disabled = false, label, onchange, tint = 'good' }: Props = $props();

  const asSwitch = (n: HTMLInputElement) => n.setAttribute('switch', '');

  function change(e: Event) {
    checked = (e.currentTarget as HTMLInputElement).checked;
    haptic('select', true);
    onchange?.(checked);
  }
</script>

<label class="switch" class:on={checked} class:disabled data-tint={tint}>
  <input type="checkbox" role="switch" use:asSwitch {checked} {disabled} aria-label={label} onchange={change} />
  <span class="track" aria-hidden="true"><span class="thumb"></span></span>
</label>

<style>
  .switch {
    position: relative;
    display: inline-flex;
    flex-shrink: 0;
    width: 51px;
    height: 31px;
    cursor: pointer;
    touch-action: manipulation;
  }
  .switch::before {
    /* extend hit area to 44px */
    content: '';
    position: absolute;
    inset: -7px -4px;
  }
  .switch.disabled {
    opacity: 0.5;
    cursor: default;
  }
  input {
    position: absolute;
    inset: 0;
    margin: 0;
    opacity: 0;
    cursor: inherit;
  }
  .track {
    position: relative;
    width: 100%;
    height: 100%;
    border-radius: 99px;
    background: var(--fill);
    transition: background-color var(--dur-ui) var(--ease-out);
    pointer-events: none;
  }
  .on .track {
    background: var(--good);
  }
  /* keep an unchecked disabled track visible on light backgrounds */
  .switch.disabled:not(.on) .track {
    box-shadow: inset 0 0 0 1px var(--separator);
  }
  .on[data-tint='accent'] .track {
    background: var(--accent);
  }
  .thumb {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 27px;
    height: 27px;
    border-radius: 50%;
    background: #fff;
    box-shadow:
      0 3px 8px oklch(0 0 0 / 0.15),
      0 3px 1px oklch(0 0 0 / 0.06);
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  .on .thumb {
    transform: translateX(20px);
  }
  input:focus-visible + .track {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  input:active + .track .thumb {
    transform: scaleX(1.12);
    transform-origin: left;
  }
  .on input:active + .track .thumb {
    transform: translateX(20px) scaleX(1.12);
    transform-origin: right;
  }
</style>
