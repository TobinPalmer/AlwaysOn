<!-- A keyboard key cap: fires on press (not release) for low latency, auto-repeats while held when `repeat`. -->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';

  interface Props {
    label: string;
    glyph?: string;
    icon?: IconName;
    repeat?: boolean;
    /** show the label under the glyph */
    caption?: boolean;
    disabled?: boolean;
    onpress: () => void;
  }
  let { label, glyph, icon, repeat = false, caption = true, disabled = false, onpress }: Props = $props();

  let down = $state(false);
  let delay: ReturnType<typeof setTimeout> | undefined;
  let every: ReturnType<typeof setInterval> | undefined;

  function start(e: PointerEvent) {
    if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    down = true;
    haptic('light');
    onpress();
    if (repeat) {
      delay = setTimeout(() => {
        every = setInterval(() => {
          onpress();
          haptic('tick');
        }, 75);
      }, 420);
    }
  }
  function stop() {
    down = false;
    clearTimeout(delay);
    clearInterval(every);
  }
  $effect(() => stop);
</script>

<button
  type="button"
  class="cap"
  class:down
  class:bare={!caption}
  aria-label={label}
  {disabled}
  onpointerdown={start}
  onpointerup={stop}
  onpointerleave={stop}
  onpointercancel={stop}
  oncontextmenu={(e) => e.preventDefault()}
  onclick={(e) => {
    if (e.detail === 0) onpress(); // keyboard activation
  }}
>
  <span class="g" aria-hidden="true">
    {#if icon}<Icon name={icon} size={20} />{:else}{glyph}{/if}
  </span>
  {#if caption}<span class="l">{label}</span>{/if}
</button>

<style>
  .cap {
    appearance: none;
    border: 0;
    font: inherit;
    color: var(--label);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    border-radius: var(--r-control);
    min-height: 64px;
    padding: 8px 4px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 0;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    -webkit-tap-highlight-color: transparent;
    transition:
      transform var(--dur-press) var(--ease-out),
      background var(--dur-press) var(--ease-out);
  }
  .cap.bare {
    min-height: 48px;
  }
  .cap.down {
    transform: scale(0.94);
    background: var(--fill-2);
  }
  .cap:disabled {
    opacity: 0.4;
  }
  .cap:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .g {
    display: grid;
    place-items: center;
    height: 22px;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    line-height: 1;
  }
  .l {
    font-size: var(--fs-caption2);
    color: var(--label-2);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  :global([data-motion='reduce']) .cap {
    transition: none;
  }
</style>
