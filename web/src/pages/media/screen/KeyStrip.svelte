<!--
  Key strip for remote control: Ctrl / Alt / Win modifiers pinned on the left, then a horizontally
  scrolling row of PC keys with edge fades, plus an "Fn" page (F1–F12, Home/End/PgUp/PgDn/Del/PrtSc).
    Modifiers  tap = latch for the next key (filled), double-tap = lock (filled + underline), tap again
               = release. Tapping a latched Win again with nothing pressed sends Win alone (Start),
               like a real Win key pressed and let go.
  Arrows and Backspace auto-repeat while held; Ctrl+Alt+Del must be held for a moment (fill shows
  progress) so it can't be sent by accident.
    <KeyStrip onkey={(key, mods) => send({ type: 'key', key, modifiers: mods })} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';

  interface Props {
    onkey: (key: string, modifiers: string[]) => void;
    /** glass styling for the full-screen viewer */
    dark?: boolean;
    /** run the row to the container's edges (pass the container's side padding, e.g. 'var(--sp-4)'),
     *  so keys scroll off the edge instead of stopping short of it */
    bleed?: string;
  }
  let { onkey, dark = false, bleed }: Props = $props();

  interface K {
    label: string;
    key: string;
    mods?: string[];
    icon?: IconName;
    /** auto-repeat while held */
    repeat?: boolean;
    /** must be held to send */
    hold?: boolean;
    wide?: boolean;
  }

  const MAIN: K[] = [
    { label: 'Fn', key: 'fn' },
    { label: 'Esc', key: 'esc' },
    { label: 'Tab', key: 'tab' },
    { label: 'Left', key: 'left', icon: 'chevron-left', repeat: true },
    { label: 'Up', key: 'up', icon: 'chevron-up', repeat: true },
    { label: 'Down', key: 'down', icon: 'chevron-down', repeat: true },
    { label: 'Right', key: 'right', icon: 'chevron-right', repeat: true },
    { label: 'Enter', key: 'enter' },
    { label: 'Backspace', key: 'backspace', icon: 'backspace', repeat: true },
    { label: 'Alt+Tab', key: 'tab', mods: ['alt'] },
    { label: 'Copy', key: 'c', mods: ['ctrl'] },
    { label: 'Paste', key: 'v', mods: ['ctrl'] },
    { label: 'Undo', key: 'z', mods: ['ctrl'] },
    { label: 'Ctrl+Alt+Del', key: 'delete', mods: ['ctrl', 'alt'], hold: true, wide: true },
  ];
  const FN: K[] = [
    { label: 'Fn', key: 'fn' },
    ...Array.from({ length: 12 }, (_, i) => ({ label: `F${i + 1}`, key: `f${i + 1}` })),
    { label: 'Home', key: 'home' },
    { label: 'End', key: 'end' },
    { label: 'PgUp', key: 'pageup', repeat: true },
    { label: 'PgDn', key: 'pagedown', repeat: true },
    { label: 'Del', key: 'delete', repeat: true },
    { label: 'PrtSc', key: 'printscreen' },
  ];

  let fn = $state(false);
  const keys = $derived(fn ? FN : MAIN);

  // ------------------------------------------------------------- modifiers (latch / lock)
  type Mod = 'ctrl' | 'alt' | 'win';
  const MODS: { id: Mod; label: string; name: string }[] = [
    { id: 'ctrl', label: 'Ctrl', name: 'Control' },
    { id: 'alt', label: 'Alt', name: 'Alt' },
    { id: 'win', label: 'Win', name: 'Windows' },
  ];
  const DOUBLE_MS = 320;
  /** latched for the next key ('once') or until released ('lock') */
  let mods = $state<Partial<Record<Mod, 'once' | 'lock'>>>({});
  const lastTap: Partial<Record<Mod, number>> = {};
  const latched = $derived(MODS.filter((m) => mods[m.id]));

  function tapMod(m: Mod) {
    const now = performance.now();
    const quick = now - (lastTap[m] ?? 0) < DOUBLE_MS;
    lastTap[m] = now;
    const st = mods[m];
    if (!st) {
      mods = { ...mods, [m]: 'once' };
      haptic('select');
    } else if (st === 'once' && quick) {
      mods = { ...mods, [m]: 'lock' };
      haptic('medium');
    } else {
      const { [m]: _, ...rest } = mods;
      mods = rest;
      // a Win key pressed and let go on its own opens Start
      if (m === 'win' && st === 'once' && !Object.keys(rest).length) {
        haptic('tick');
        onkey('win', []);
        toast.show('Sent Win', { icon: 'command', duration: 1400 });
      } else haptic('light');
    }
  }
  /** modifiers a key press goes out with; one-shot latches are used up */
  function withMods(own: string[] = []): string[] {
    const on = MODS.filter((m) => mods[m.id]).map((m) => m.id as string);
    if (on.length) {
      const keep = Object.fromEntries(Object.entries(mods).filter(([, v]) => v === 'lock'));
      if (Object.keys(keep).length !== Object.keys(mods).length) mods = keep;
    }
    return [...new Set([...on, ...own])].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  }
  const ORDER = ['ctrl', 'alt', 'shift', 'win'];
  const comboHint = $derived(
    latched.length
      ? `${latched.map((m) => m.label).join('+')} + next key` +
          (latched.some((m) => mods[m.id] === 'lock') ? ' · locked, tap to release' : ' · double-tap to lock') +
          (latched.length === 1 && latched[0].id === 'win' && mods.win === 'once' ? ' · tap Win again for Start' : '')
      : '',
  );

  // ------------------------------------------------------------- edge fades
  let row = $state<HTMLDivElement>();
  let fadeL = $state(false);
  let fadeR = $state(true);
  function edges() {
    if (!row) return;
    fadeL = row.scrollLeft > 4;
    fadeR = row.scrollLeft + row.clientWidth < row.scrollWidth - 4;
  }
  $effect(() => {
    void keys;
    if (!row) return;
    row.scrollLeft = 0;
    requestAnimationFrame(edges);
    const ro = new ResizeObserver(edges);
    ro.observe(row);
    return () => ro.disconnect();
  });

  // ------------------------------------------------------------- press / repeat / hold
  const HOLD_MS = 900;
  let holding = $state<string | null>(null);
  let rep: ReturnType<typeof setTimeout> | undefined;
  let holdT: ReturnType<typeof setTimeout> | undefined;
  let sent = false;
  let start = { x: 0, y: 0 };

  /** modifiers captured at press time, so an auto-repeat keeps using them after the latch is spent */
  let pressMods: string[] = [];
  function send(k: K, repeatOf = false) {
    onkey(k.key, repeatOf ? pressMods : (pressMods = withMods(k.mods)));
  }
  function toggleFn() {
    haptic('select');
    fn = !fn;
  }
  function down(e: PointerEvent, k: K) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    sent = false;
    start = { x: e.clientX, y: e.clientY };
    if (k.key === 'fn') return;
    clearTimeout(rep);
    clearTimeout(holdT);
    if (k.hold) {
      holding = k.label;
      haptic('light');
      holdT = setTimeout(() => {
        holding = null;
        sent = true;
        haptic('heavy');
        send(k);
        toast.show('Sent Ctrl+Alt+Del', { icon: 'lock', duration: 1800 });
      }, HOLD_MS);
    } else if (k.repeat) {
      let first = true;
      rep = setTimeout(function again() {
        sent = true;
        haptic('tick');
        send(k, !first);
        first = false;
        rep = setTimeout(again, 90);
      }, 420);
    }
  }
  function move(e: PointerEvent) {
    // a swipe along the strip scrolls it — cancel pending repeat / hold
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel();
  }
  function cancel() {
    clearTimeout(rep);
    clearTimeout(holdT);
    if (holding) holding = null;
    sent = true;
  }
  function up(k: K) {
    clearTimeout(rep);
    clearTimeout(holdT);
    if (k.key === 'fn') {
      if (!sent) toggleFn();
      return;
    }
    if (k.hold) {
      if (holding) {
        holding = null;
        haptic('warning');
        toast.show('Hold Ctrl+Alt+Del to send it', { icon: 'hand', duration: 1800 });
      }
      return;
    }
    if (sent) return;
    haptic('tick');
    send(k);
  }
  function keydown(e: KeyboardEvent, k: K) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    if (k.key === 'fn') return toggleFn();
    if (k.hold) {
      toast.show('Hold Ctrl+Alt+Del to send it', { icon: 'hand', duration: 1800 });
      return;
    }
    haptic('tick');
    send(k);
  }
</script>

<div class="wrap" class:dark>
<div class="strip" class:dark class:bleed={!!bleed} style:--bleed={bleed} role="toolbar" aria-label="PC keys">
  <div class="mods" role="group" aria-label="Modifier keys">
    {#each MODS as m (m.id)}
      <button
        class="key mod"
        class:on={!!mods[m.id]}
        class:lock={mods[m.id] === 'lock'}
        aria-pressed={!!mods[m.id]}
        aria-label={`${m.name}${mods[m.id] === 'lock' ? ', locked' : mods[m.id] ? ', on for the next key' : ''}`}
        onclick={() => tapMod(m.id)}
        oncontextmenu={(e) => e.preventDefault()}><span class="lbl">{m.label}</span></button
      >
    {/each}
  </div>
  <div class="row" class:fl={fadeL} class:fr={fadeR} bind:this={row} onscroll={edges}>
    {#each keys as k (k.label + (k.mods ?? []).join())}
      {@const isFn = k.key === 'fn'}
      <button
        class="key"
        class:fn={isFn}
        class:on={isFn && fn}
        class:wide={k.wide}
        class:ic={!!k.icon}
        class:holding={holding === k.label}
        class:danger={k.hold}
        style="--hold:{HOLD_MS}ms"
        aria-pressed={isFn ? fn : undefined}
        aria-label={isFn ? (fn ? 'Show main keys' : 'Show function keys') : k.hold ? `${k.label} (hold to send)` : k.label}
        onpointerdown={(e) => down(e, k)}
        onpointermove={move}
        onpointerup={() => up(k)}
        onpointercancel={cancel}
        onpointerleave={() => holding === k.label && cancel()}
        onkeydown={(e) => keydown(e, k)}
        oncontextmenu={(e) => e.preventDefault()}
      >
        {#if k.hold}<span class="fill" aria-hidden="true"></span>{/if}
        {#if k.icon}<Icon name={k.icon} size={18} stroke={2.2} />{:else}<span class="lbl">{k.label}</span>{/if}
      </button>
    {/each}
  </div>
</div>
{#if comboHint}
  <p class="combo" aria-live="polite">{comboHint}</p>
{/if}
</div>

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .combo {
    margin: 2px 0 0;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--accent);
    text-align: center;
    animation: ao-fade-in 160ms var(--ease-out) both;
  }
  .dark .combo {
    color: #fff;
  }
  .mods {
    flex: none;
    display: flex;
    gap: 6px;
    padding: 2px 0 4px;
  }
  .key.mod {
    min-width: 44px;
    padding: 0 9px;
    color: var(--label-2);
    font-size: var(--fs-footnote);
    transition:
      transform var(--dur-spring-press) var(--spring-press),
      background-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }
  .key.mod.on {
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: none;
  }
  /* locked: a bar under the label, like caps lock */
  .key.mod.lock .lbl::after {
    content: '';
    position: absolute;
    left: 15%;
    right: 15%;
    bottom: -5px;
    height: 2px;
    border-radius: 1px;
    background: currentColor;
  }
  .strip {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .row {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 2px 2px 4px;
    scroll-snap-type: x proximity;
    --fl: 0px;
    --fr: 0px;
    -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
    mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
  }
  .row.fl {
    --fl: 28px;
  }
  .row.fr {
    --fr: 28px;
  }
  .strip.bleed {
    margin-inline: calc(-1 * var(--bleed));
    padding-left: var(--bleed);
  }
  .strip.bleed .row {
    padding-right: var(--bleed);
    scroll-padding-inline: 0 var(--bleed);
  }
  .row::-webkit-scrollbar {
    display: none;
  }
  .key {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    min-width: 44px;
    height: 44px;
    padding: 0 12px;
    border: 0;
    border-radius: 12px;
    background: var(--surface);
    color: var(--label);
    box-shadow: var(--shadow-card);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    cursor: pointer;
    scroll-snap-align: start;
    touch-action: pan-x;
    -webkit-user-select: none;
    user-select: none;
    -webkit-touch-callout: none;
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .key:active {
    transform: scale(0.94);
  }
  .key.ic {
    padding: 0;
    color: var(--accent);
  }
  .key.fn {
    color: var(--label-2);
  }
  .key.fn.on {
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: none;
  }
  .key.danger {
    color: var(--bad);
  }
  .lbl {
    position: relative;
  }
  .fill {
    position: absolute;
    inset: 0;
    background: color-mix(in srgb, var(--bad) 22%, transparent);
    transform: scaleX(0);
    transform-origin: left center;
  }
  .key.holding .fill {
    transform: scaleX(1);
    transition: transform var(--hold) linear;
  }
  .key:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .dark .key {
    background: rgb(255 255 255 / 0.12);
    color: #fff;
    box-shadow: none;
  }
  .dark .key.ic {
    color: #fff;
  }
  .dark .key.fn,
  .dark .key.mod {
    color: rgb(255 255 255 / 0.75);
  }
  .dark .key.fn.on,
  .dark .key.mod.on {
    background: #fff;
    color: #000;
  }
  .dark .key.danger {
    color: #ff8a80;
  }

  @media (prefers-reduced-motion: reduce) {
    .key {
      transition: none;
    }
    .key.holding .fill {
      transition: none;
      transform: scaleX(0.5);
    }
  }
</style>
