<!--
  Compact − value + stepper (iOS UIStepper feel) for list-row accessories and forms.
  Press-and-hold repeats and accelerates; haptic tick per step, warning bump at the limits;
  ArrowUp/ArrowDown/PageUp/PageDown/Home/End when focused.
    <Stepper label="Idle minutes" bind:value={mins} min={1} max={120} format={(v) => `${v} min`} />
    <Stepper label="Threshold" value={t} step={5} unit="%" onchange={(v) => save(v)} />
  `value` is bindable; `onchange` fires for every step (debounce network writes yourself).
-->
<script lang="ts">
  import Icon from './Icon.svelte';
  import { haptic } from '$lib/core/haptics';

  interface Props {
    value?: number;
    min?: number;
    max?: number;
    step?: number;
    /** accessible name ("Decrease <label>" / "Increase <label>") */
    label: string;
    /** appended to the default format (ignored when `format` is given) */
    unit?: string;
    format?: (v: number) => string;
    disabled?: boolean;
    size?: 'sm' | 'md';
    onchange?: (v: number) => void;
    class?: string;
  }
  let {
    value = $bindable(0),
    min = 0,
    max = 100,
    step = 1,
    label,
    unit = '',
    format,
    disabled = false,
    size = 'sm',
    onchange,
    class: cls = '',
  }: Props = $props();

  const fmt = $derived(format ?? ((v: number) => `${v}${unit}`));
  const dec = $derived((String(step).split('.')[1] ?? '').length);
  const snap = (v: number) => Math.min(max, Math.max(min, +v.toFixed(dec)));

  let rep: ReturnType<typeof setTimeout> | undefined;
  let dirShown = $state<0 | 1 | -1>(0);
  let bumpKey = $state(0);

  function bump(dir: 1 | -1): boolean {
    const next = snap((value ?? 0) + dir * step);
    if (next === value) {
      haptic('warning');
      stop();
      return false;
    }
    value = next;
    dirShown = dir;
    bumpKey++;
    haptic('tick');
    onchange?.(next);
    return true;
  }
  function start(dir: 1 | -1, e: PointerEvent) {
    if (disabled || e.button > 0) return;
    stop();
    if (!bump(dir)) return;
    let delay = 380;
    const loop = () => {
      rep = setTimeout(() => {
        if (!bump(dir)) return;
        delay = Math.max(50, delay * 0.8);
        loop();
      }, delay);
    };
    loop();
    // released outside the button (finger slid off): still stop
    window.addEventListener('pointerup', stop, { once: true });
    window.addEventListener('pointercancel', stop, { once: true });
  }
  function stop() {
    clearTimeout(rep);
    rep = undefined;
  }
  function key(e: KeyboardEvent) {
    if (disabled) return;
    const k = e.key;
    let handled = true;
    if (k === 'ArrowUp' || k === 'ArrowRight') bump(1);
    else if (k === 'ArrowDown' || k === 'ArrowLeft') bump(-1);
    else if (k === 'PageUp') value = snap((value ?? 0) + step * 10);
    else if (k === 'PageDown') value = snap((value ?? 0) - step * 10);
    else if (k === 'Home') value = min;
    else if (k === 'End') value = max;
    else handled = false;
    if (handled) {
      e.preventDefault();
      if (k.startsWith('Page') || k === 'Home' || k === 'End') {
        haptic('tick');
        onchange?.(value);
      }
    }
  }
  function btnKey(dir: 1 | -1, e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (!disabled) bump(dir);
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="stepper {size} {cls}" class:disabled role="group" aria-label={label} onkeydown={key}>
  <button
    type="button"
    class="b"
    aria-label="Decrease {label}"
    disabled={disabled || value <= min}
    onpointerdown={(e) => start(-1, e)}
    onpointerup={stop}
    onpointercancel={stop}
    onkeydown={(e) => btnKey(-1, e)}
  >
    <Icon name="minus" size={size === 'md' ? 18 : 16} stroke={2.4} />
  </button>
  <span class="sep" aria-hidden="true"></span>
  <output class="v num" aria-live="polite">
    {#key bumpKey}<span class="vi" class:up={dirShown === 1} class:down={dirShown === -1}>{fmt(value)}</span>{/key}
  </output>
  <span class="sep" aria-hidden="true"></span>
  <button
    type="button"
    class="b"
    aria-label="Increase {label}"
    disabled={disabled || value >= max}
    onpointerdown={(e) => start(1, e)}
    onpointerup={stop}
    onpointercancel={stop}
    onkeydown={(e) => btnKey(1, e)}
  >
    <Icon name="plus" size={size === 'md' ? 18 : 16} stroke={2.4} />
  </button>
</div>

<style>
  .stepper {
    --h: 34px;
    display: inline-flex;
    align-items: center;
    flex: none;
    height: var(--h);
    background: var(--fill-2);
    border-radius: var(--r-pill);
  }
  .stepper.md {
    --h: 44px;
  }
  .stepper.disabled {
    opacity: 0.45;
  }
  .b {
    width: 40px;
    height: var(--h);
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
  .md .b {
    width: 48px;
  }
  .b:active:not(:disabled) {
    transform: scale(0.86);
  }
  .b:disabled {
    color: var(--label-4);
    cursor: default;
  }
  .sep {
    width: 0.5px;
    height: 40%;
    background: var(--separator);
  }
  .v {
    min-width: 54px;
    padding: 0 6px;
    overflow: hidden;
    text-align: center;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .md .v {
    font-size: var(--fs-body);
    min-width: 64px;
  }
  .vi {
    display: inline-block;
  }
  .vi.up {
    animation: roll-up 220ms var(--ease-out);
  }
  .vi.down {
    animation: roll-down 220ms var(--ease-out);
  }
  @keyframes roll-up {
    from {
      opacity: 0.2;
      transform: translateY(calc(40% * var(--dur-move, 1)));
    }
  }
  @keyframes roll-down {
    from {
      opacity: 0.2;
      transform: translateY(calc(-40% * var(--dur-move, 1)));
    }
  }
</style>
