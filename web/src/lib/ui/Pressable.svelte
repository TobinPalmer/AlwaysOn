<!--
  The tappable primitive. Every custom tappable surface (tiles, rows, cards, chips, icon buttons)
  should be a <Pressable> so that:
   - it gets press feedback (scale 0.97 + dim, springy release),
   - on iOS the user's own tap toggles a hidden <input type=checkbox switch> → native haptic tick,
   - on Android it vibrates (gated by the Haptics setting),
   - it's keyboard accessible (role=button, Enter/Space) with a focus ring.
  Navigate with `to="settings"` (+ `params`), or handle `onclick`.
  Don't nest interactive content (buttons, inputs, other Pressables) inside it.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { haptic as buzz, hapticId, hapticSwitch, type HapticKind } from '$lib/core/haptics';
  import { pressable, longpress } from '$lib/core/motion';
  import { nav } from '$lib/router/router.svelte.js';
  import { preload } from '$lib/router/pages';

  interface Props {
    onclick?: (e: MouseEvent | KeyboardEvent) => void;
    onlongpress?: (e: PointerEvent) => void;
    to?: string;
    params?: Record<string, string | number | undefined>;
    haptic?: HapticKind | false;
    disabled?: boolean;
    label?: string;
    /** aria-pressed for toggle-like buttons */
    pressed?: boolean;
    /** 'radio' / 'checkbox' map `pressed` (or `selected`) to aria-checked */
    role?: 'button' | 'tab' | 'link' | 'menuitem' | 'switch' | 'option' | 'radio' | 'checkbox';
    selected?: boolean;
    /** disable the scale/dim feedback (e.g. full-width list rows use a highlight instead) */
    feedback?: 'scale' | 'highlight' | 'none';
    class?: string;
    style?: string;
    id?: string;
    /** raw pointer callbacks (hold-to-talk etc.); fire even when the press is cancelled by movement */
    onpointerdown?: (e: PointerEvent) => void;
    onpointerup?: (e: PointerEvent) => void;
    onpointercancel?: (e: PointerEvent) => void;
    children: Snippet;
  }

  let {
    onclick,
    onlongpress,
    to,
    params,
    haptic = 'tick',
    disabled = false,
    label,
    pressed,
    role = 'button',
    selected,
    feedback = 'scale',
    class: cls = '',
    style = '',
    id,
    onpointerdown,
    onpointerup,
    onpointercancel,
    children,
  }: Props = $props();

  function onDown(e: PointerEvent) {
    if (to) preload(to);
    if (!disabled) onpointerdown?.(e);
  }

  const inputId = hapticId();

  function activate(e: MouseEvent | KeyboardEvent, native: boolean) {
    if (disabled) return;
    if (haptic) buzz(haptic, native);
    if (to) nav.push(to, params);
    onclick?.(e);
  }

  function onClick(e: MouseEvent) {
    // the synthetic click forwarded to the hidden switch bubbles back up: ignore it
    if (e.target instanceof HTMLInputElement) return;
    activate(e, true);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activate(e, false);
    }
  }

</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<label
  {id}
  class="pressable {cls}"
  class:fb-scale={feedback === 'scale'}
  class:fb-highlight={feedback === 'highlight'}
  class:disabled
  for={inputId}
  {role}
  tabindex={disabled ? -1 : 0}
  aria-disabled={disabled || undefined}
  aria-label={label}
  aria-pressed={role === 'radio' || role === 'checkbox' ? undefined : pressed}
  aria-checked={role === 'radio' || role === 'checkbox' ? !!(pressed ?? selected) : undefined}
  aria-selected={role === 'tab' || role === 'option' ? selected : undefined}
  {style}
  onclick={onClick}
  onkeydown={onKey}
  onpointerdown={to || onpointerdown ? onDown : undefined}
  {onpointerup}
  {onpointercancel}
  use:pressable={{ disabled: disabled || feedback === 'none' }}
  use:longpress={onlongpress}
>
  <input id={inputId} class="hx" use:hapticSwitch {disabled} />
  {@render children()}
</label>

<style>
  /* defaults at zero specificity, so a consumer's class (even a plain `:global(.x)`) always wins */
  :global(:where(.pressable)) {
    position: relative;
    display: block;
  }
  .pressable {
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    outline-offset: 2px;
  }
  .pressable.disabled {
    cursor: default;
    opacity: 0.4;
  }
  .hx {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    padding: 0;
    opacity: 0;
    pointer-events: none;
    clip-path: inset(50%);
  }
  /* feedback variants (the `press` class from the action provides scale) */
  .pressable:not(.fb-scale) {
    transform: none !important;
  }
  .pressable.fb-highlight:global([data-pressed]) {
    opacity: 1 !important;
    background-color: var(--fill-2);
  }
  .pressable:not(.fb-scale):not(.fb-highlight):global([data-pressed]) {
    opacity: 1 !important;
  }
</style>
