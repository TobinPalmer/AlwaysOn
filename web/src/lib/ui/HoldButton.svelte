<!--
  Hold-to-confirm for dangerous actions (shut down, kill, stop miner...). Fills while held
  (default 1.2 s), drains quickly on release, fires `onconfirm` with a success haptic.
    <HoldButton label="Hold to Shut Down" icon="power" tone="bad" onconfirm={shutdown} />
    <HoldButton variant="ring" icon="power" label="Shut down" onconfirm={...} />
  iOS: the hidden switch only toggles (→ native haptic) when the hold completed.
-->
<script lang="ts">
  import Icon from './Icon.svelte';
  import Spinner from './Spinner.svelte';
  import type { IconName } from './icons';
  import { haptic, hapticId, hapticSwitch } from '$lib/core/haptics';
  import { onFrame } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    label: string;
    /** text shown while holding (default: label) */
    holdingLabel?: string;
    icon?: IconName;
    variant?: 'pill' | 'ring';
    tone?: 'bad' | 'warn' | 'accent';
    duration?: number;
    disabled?: boolean;
    busy?: boolean;
    full?: boolean;
    onconfirm: () => void | Promise<unknown>;
  }

  let {
    label,
    holdingLabel,
    icon,
    variant = 'pill',
    tone = 'bad',
    duration = 1200,
    disabled = false,
    busy = false,
    full = true,
    onconfirm,
  }: Props = $props();

  const id = hapticId();
  let progress = $state(0);
  let holding = $state(false);
  let confirmed = $state(false);
  let running = $state(false);
  let stop: (() => void) | null = null;

  const dur = $derived(settings.reducedMotion ? Math.min(duration, 800) : duration);

  function loop() {
    stop?.();
    stop = onFrame((_t, dt) => {
      if (holding && !confirmed) {
        progress = Math.min(1, progress + dt / dur);
        if (progress >= 1) {
          confirmed = true;
          haptic('success', false);
          fire();
        }
      } else if (!holding && !confirmed) {
        progress = Math.max(0, progress - dt / 220);
      }
      if ((progress <= 0 && !holding) || confirmed) {
        stop = null;
        return false;
      }
    });
  }

  async function fire() {
    running = true;
    try {
      await onconfirm();
    } finally {
      running = false;
      setTimeout(() => {
        confirmed = false;
        progress = 0;
      }, 900);
    }
  }

  function down(e: PointerEvent) {
    if (disabled || busy || running || e.button > 0) return;
    holding = true;
    haptic('light');
    loop();
  }
  function up() {
    if (!holding) return;
    holding = false;
    if (!confirmed) loop();
  }
  function click(e: MouseEvent) {
    if (e.target instanceof HTMLInputElement) return;
    // only let the switch toggle (iOS haptic) when the hold actually completed
    if (!confirmed) e.preventDefault();
  }
  function key(e: KeyboardEvent) {
    if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
      e.preventDefault();
      if (!holding) down(new PointerEvent('pointerdown'));
    }
  }
  function keyup(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') up();
  }

  const R = 26;
  const C = 2 * Math.PI * R;
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role -->
<label
  for={id}
  class="hold {variant} tone-{tone}"
  class:full
  class:holding
  class:confirmed
  class:disabled={disabled || busy}
  role="button"
  tabindex={disabled ? -1 : 0}
  aria-label={variant === 'ring' ? label : undefined}
  aria-disabled={disabled || busy || undefined}
  aria-roledescription="press and hold button"
  style="--p:{progress}"
  onpointerdown={down}
  onpointerup={up}
  onpointercancel={up}
  onpointerleave={up}
  onclick={click}
  onkeydown={key}
  onkeyup={keyup}
  oncontextmenu={(e) => e.preventDefault()}
>
  <input {id} class="hx" use:hapticSwitch />
  {#if variant === 'pill'}
    <span class="fill" aria-hidden="true"></span>
    <span class="content">
      {#if busy || running}
        <Spinner size={18} />
      {:else if confirmed}
        <Icon name="check" size={20} stroke={2.5} />
      {:else if icon}
        <Icon name={icon} size={19} stroke={2.1} />
      {/if}
      <span>{holding && holdingLabel ? holdingLabel : label}</span>
    </span>
  {:else}
    <span class="disc">
      <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r={R} fill="none" stroke="var(--track)" stroke-width="4" />
        <circle
          cx="32"
          cy="32"
          r={R}
          fill="none"
          stroke="currentColor"
          stroke-width="4"
          stroke-linecap="round"
          stroke-dasharray={C}
          stroke-dashoffset={C * (1 - progress)}
          transform="rotate(-90 32 32)"
          opacity={progress > 0 ? 1 : 0}
        />
      </svg>
      <span class="glyph">
        {#if busy || running}<Spinner size={20} />{:else if confirmed}<Icon name="check" size={24} stroke={2.5} />{:else if icon}<Icon
            name={icon}
            size={24}
            stroke={2}
          />{/if}
      </span>
    </span>
  {/if}
</label>

<style>
  .hold {
    --tone: var(--bad);
    --tone-bg: var(--bad-bg);
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    touch-action: manipulation;
    outline-offset: 3px;
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .tone-warn { --tone: var(--warn); --tone-bg: var(--warn-bg); }
  .tone-accent { --tone: var(--accent); --tone-bg: var(--accent-soft); }
  .hold.holding {
    transform: scale(0.97);
    transition: transform 900ms var(--ease-out);
  }
  .hold.disabled {
    opacity: 0.45;
    pointer-events: none;
  }
  .hx {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
    clip-path: inset(50%);
  }

  /* pill */
  .pill {
    height: 52px;
    padding: 0 22px;
    border-radius: var(--r-control);
    background: var(--tone-bg);
    color: var(--tone);
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    overflow: hidden;
    isolation: isolate;
  }
  .pill.full {
    display: flex;
    width: 100%;
  }
  .fill {
    position: absolute;
    inset: 0;
    background: var(--tone);
    transform-origin: left;
    transform: scaleX(var(--p));
    z-index: -1;
  }
  .content {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    /* text flips to white as the fill passes; simple threshold keeps it legible */
    color: color-mix(in oklab, var(--tone) calc((1 - var(--p)) * 100%), white);
  }
  .confirmed .content {
    color: white;
  }

  /* ring */
  .ring {
    width: 64px;
    height: 64px;
    border-radius: 50%;
    color: var(--tone);
  }
  .disc {
    position: relative;
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: 50%;
    background: var(--tone-bg);
  }
  .disc svg {
    position: absolute;
    inset: 0;
  }
  .glyph {
    display: grid;
    place-items: center;
  }
</style>
