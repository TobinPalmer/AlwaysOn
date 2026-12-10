<!--
  Compact − value + stepper for settings rows (iOS UIStepper feel). Press-and-hold repeats.
    <NumStep value={85} min={60} max={94} unit="°" label="Ease off at" onchange={(v) => …} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';

  interface Props {
    value: number;
    min?: number;
    max?: number;
    step?: number;
    label: string;
    format?: (v: number) => string;
    disabled?: boolean;
    onchange: (v: number) => void;
  }
  let { value, min = 0, max = 100, step = 1, label, format = (v) => String(v), disabled = false, onchange }: Props = $props();

  const dec = $derived((String(step).split('.')[1] ?? '').length);
  const snap = (v: number) => Math.min(max, Math.max(min, +v.toFixed(dec)));

  let rep: ReturnType<typeof setTimeout> | undefined;
  let cur = 0;
  function bump(dir: 1 | -1) {
    const next = snap(cur + dir * step);
    if (next === cur) {
      haptic('warning');
      stop();
      return;
    }
    cur = next;
    haptic('tick');
    onchange(next);
  }
  function start(dir: 1 | -1, e: PointerEvent) {
    if (disabled || e.button > 0) return;
    cur = value;
    bump(dir);
    let delay = 380;
    const loop = () => {
      rep = setTimeout(() => {
        bump(dir);
        delay = Math.max(60, delay * 0.8);
        loop();
      }, delay);
    };
    loop();
  }
  function stop() {
    clearTimeout(rep);
    rep = undefined;
  }
  function key(dir: 1 | -1) {
    cur = value;
    bump(dir);
  }
</script>

<div class="ns" class:disabled role="group" aria-label={label}>
  <button
    class="b"
    aria-label="Decrease {label}"
    disabled={disabled || value <= min}
    onpointerdown={(e) => start(-1, e)}
    onpointerup={stop}
    onpointerleave={stop}
    onpointercancel={stop}
    onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), key(-1))}
  >
    <Icon name="minus" size={16} stroke={2.4} />
  </button>
  <output class="v num" aria-live="polite">{format(value)}</output>
  <button
    class="b"
    aria-label="Increase {label}"
    disabled={disabled || value >= max}
    onpointerdown={(e) => start(1, e)}
    onpointerup={stop}
    onpointerleave={stop}
    onpointercancel={stop}
    onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), key(1))}
  >
    <Icon name="plus" size={16} stroke={2.4} />
  </button>
</div>

<style>
  .ns {
    display: inline-flex;
    align-items: center;
    background: var(--fill-2);
    border-radius: var(--r-pill);
    height: 34px;
    flex: none;
  }
  .ns.disabled {
    opacity: 0.45;
  }
  .b {
    position: relative;
    width: 40px;
    height: 34px;
    display: grid;
    place-items: center;
    border: 0;
    background: none;
    color: var(--accent);
    border-radius: var(--r-pill);
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    cursor: pointer;
    transition: transform 120ms var(--ease-out);
  }
  .b:active:not(:disabled) {
    transform: scale(0.88);
  }
  /* 44 pt hit target without making the pill taller */
  .b::before {
    content: '';
    position: absolute;
    inset: -5px 0;
  }
  .b:disabled {
    color: var(--label-4);
    cursor: default;
  }
  .v {
    min-width: 54px;
    text-align: center;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    padding: 0 2px;
  }
</style>
