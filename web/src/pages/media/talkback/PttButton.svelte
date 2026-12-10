<!--
  Hold-to-talk button: a filled accent disc that turns red while your voice is going out, with a
  level ring that breathes with your own mic. Press scales to 0.94; PushToTalk does the haptics
  (heavy on start, light on release). Space / Enter also hold to talk.

  Slide up to lock (like iOS voice messages): while holding, a lock rail appears above the disc;
  drag up onto it and the talk latches on (medium haptic) — let go and keep talking, tap the
  stop disc to end. Someone else talking (`busyWith`) dims the button to 40 % and a press only
  gives an error haptic + a shake.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { haptic } from '$lib/core/haptics';
  import type { PushToTalk } from '../talk.svelte.js';

  interface Props {
    ptt: PushToTalk;
    /** why the button can't be used (no secure context…) */
    blocked?: string | null;
    /** someone else is already talking (from the `mic` topic) */
    busyWith?: string | null;
    /** where your voice plays, e.g. "Speakers" */
    output?: string | null;
    chime?: boolean;
    /** allow slide-up-to-lock (latched talk); default on */
    lockable?: boolean;
  }
  let { ptt, blocked = null, busyWith = null, output = null, chime = false, lockable = true }: Props = $props();

  const uid = $props.id();
  const capId = `${uid}-cap`;

  /** px of upward travel that locks */
  const LOCK = 76;
  let holding = false;
  let startY = 0;
  let dy = $state(0);
  let shake = $state(false);
  const busy = $derived(!!busyWith && !ptt.talking);
  const progress = $derived(Math.min(1, -dy / LOCK));

  function down(e: PointerEvent) {
    if (e.button !== 0 || blocked) return;
    if (busy) {
      haptic('error');
      shake = false;
      requestAnimationFrame(() => (shake = true));
      return;
    }
    if (ptt.locked) {
      // tap the stop disc to end a latched talk
      ptt.stop();
      return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    holding = true;
    startY = e.clientY;
    dy = 0;
    void ptt.start();
  }
  function move(e: PointerEvent) {
    if (!holding || !lockable || !ptt.talking || ptt.locked) return;
    const d = Math.min(0, e.clientY - startY);
    if (d <= -LOCK) {
      ptt.lock();
      dy = 0;
      return;
    }
    dy = d;
  }
  function up() {
    if (!holding) return;
    holding = false;
    dy = 0;
    if (!ptt.locked) ptt.stop();
  }

  const pending = $derived(ptt.talking && ptt.phase === 'connecting');
  const chiming = $derived(ptt.talking && ptt.phase === 'chime');
  const label = $derived(
    blocked
      ? 'Talk unavailable'
      : ptt.locked
        ? 'Tap to stop'
        : pending
          ? 'Keep holding'
          : chiming
            ? 'Chime playing…'
            : ptt.talking
              ? 'Speak now'
              : busy
                ? 'Line busy'
                : 'Hold to talk',
  );
  const where = $derived(output ?? 'your PC');
  const live = $derived(chiming ? `Start after the tick · on ${where}` : `Live on ${where}`);
  // while connecting, the status card's CONNECTING pill and the disc spinner already say so
  const sub = $derived(
    blocked ??
      (busy
        ? `${busyWith} is talking right now`
        : pending
          ? ''
          : ptt.locked
            ? `Locked · ${live}`
            : ptt.talking
              ? lockable && ptt.phase === 'live'
                ? `${live} · slide up to lock`
                : live
              : `Plays on ${output ?? 'your PC speakers'}${chime ? ' after a chime' : ''}`),
  );
  const aria = $derived(ptt.locked ? 'Stop talking' : busy ? `Talk unavailable, ${busyWith} is talking` : 'Hold to talk through your PC speakers');
</script>

<div class="talk" class:active={ptt.talking && !pending} class:pending class:locked={ptt.locked} class:busy>
  <div class="btnwrap">
    {#if lockable}
      <div class="rail material" class:show={ptt.talking && !ptt.locked && !pending} style="--p:{progress}" aria-hidden="true">
        <span class="lk"><Icon name={progress >= 0.98 ? 'lock' : 'unlock'} size={18} stroke={2.2} /></span>
        <span class="up"><Icon name="chevron-up" size={16} stroke={2.4} /></span>
      </div>
    {/if}
    <button
      class="ptt"
      class:shake
      disabled={!!blocked}
      aria-disabled={busy || undefined}
      aria-pressed={ptt.talking}
      aria-label={aria}
      aria-describedby={capId}
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      onlostpointercapture={() => ptt.talking && !ptt.locked && up()}
      onkeydown={(e) => {
        if (busy) {
          if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) haptic('error');
          return;
        }
        ptt.key(e, true);
      }}
      onkeyup={(e) => !busy && ptt.key(e, false)}
      oncontextmenu={(e) => e.preventDefault()}
      onanimationend={() => (shake = false)}
    >
      <span class="lvl" style="transform: scale({1 + Math.min(1, ptt.level * 1.4) * 0.28})" aria-hidden="true"></span>
      <span class="disc" style="--dy:{dy * 0.35}px" aria-hidden="true">
        {#if pending}
          <span class="spin"><Spinner size={30} /></span>
        {:else if ptt.locked}
          <Icon name="stop" size={40} stroke={2} />
        {:else}
          <Icon name="mic" size={44} stroke={2} />
        {/if}
      </span>
    </button>
  </div>
  <div class="cap" id={capId}>
    <span class="l">{#if ptt.locked}<Icon name="lock" size={15} stroke={2.4} />{/if}{label}</span>
    <span class="s" class:warn={busy} aria-hidden={!sub || undefined}>{sub || '\u00a0'}</span>
  </div>
</div>

<style>
  .talk {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: var(--sp-6) 0 var(--sp-5);
  }
  .btnwrap {
    position: relative;
    margin-bottom: var(--sp-3);
  }
  .ptt {
    --c: var(--accent);
    position: relative;
    display: block;
    width: 140px;
    height: 140px;
    border: 0;
    padding: 0;
    border-radius: 50%;
    background: none;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    -webkit-tap-highlight-color: transparent;
    cursor: pointer;
  }
  .active .ptt {
    --c: var(--bad);
  }
  .ptt:disabled {
    cursor: default;
  }
  .ptt:disabled .disc {
    background: var(--fill-2);
    color: var(--label-3);
    box-shadow: none;
  }
  .busy .ptt {
    cursor: not-allowed;
  }
  .busy .disc {
    opacity: 0.4;
    box-shadow: none;
  }
  .ptt.shake {
    animation: shake 380ms var(--ease-out);
  }
  @keyframes shake {
    20% {
      transform: translateX(-8px);
    }
    40% {
      transform: translateX(7px);
    }
    60% {
      transform: translateX(-5px);
    }
    80% {
      transform: translateX(3px);
    }
  }
  .ptt:focus-visible {
    outline: none;
  }
  .ptt:focus-visible .disc {
    outline: 2px solid var(--c);
    outline-offset: 10px;
  }
  .lvl {
    position: absolute;
    inset: -12px;
    border-radius: 50%;
    background: color-mix(in oklch, var(--c) 20%, transparent);
    opacity: 0;
    transition:
      opacity 200ms var(--ease-out),
      transform 90ms linear;
  }
  .active .lvl {
    opacity: 1;
  }
  .disc {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--c);
    color: var(--on-accent);
    box-shadow:
      0 0 0 6px color-mix(in oklch, var(--c) 18%, transparent),
      0 14px 36px color-mix(in oklch, var(--c) 42%, transparent),
      0 3px 8px oklch(0 0 0 / 0.22),
      inset 0 1px 0 oklch(1 0 0 / 0.22);
    transition:
      transform var(--dur-spring-press) var(--spring-press),
      background-color 160ms var(--ease-out),
      opacity 200ms var(--ease-out),
      box-shadow 200ms var(--ease-out);
  }
  .active .disc,
  .pending .disc {
    color: #fff;
    transform: translateY(var(--dy, 0px)) scale(0.94);
    transition:
      transform 120ms var(--ease-out),
      background-color 120ms var(--ease-out),
      box-shadow 200ms var(--ease-out);
  }
  .locked .disc {
    transform: none;
    transition:
      transform var(--dur-spring-press) var(--spring-press),
      background-color 120ms var(--ease-out);
  }

  /* lock rail: floats above the disc while holding */
  .rail {
    --p: 0;
    position: absolute;
    left: 50%;
    bottom: calc(100% + 14px);
    z-index: 3;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    width: 44px;
    padding: 12px 0 10px;
    border-radius: 22px;
    box-shadow: var(--shadow-float);
    color: var(--label-2);
    pointer-events: none;
    opacity: 0;
    transform: translate(-50%, 16px) scale(0.9);
    transition:
      opacity 160ms var(--ease-out),
      transform 260ms var(--spring-press, var(--ease-out));
  }
  .rail.show {
    opacity: 1;
    transform: translate(-50%, calc(var(--p) * -10px));
  }
  .lk {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: color-mix(in oklch, var(--bad) calc(var(--p) * 100%), var(--fill-2));
    color: color-mix(in oklch, #fff calc(var(--p) * 100%), var(--label));
    transform: scale(calc(1 + var(--p) * 0.12));
  }
  .up {
    display: grid;
    opacity: calc(1 - var(--p));
    animation: nudge 1.1s ease-in-out infinite;
  }
  @keyframes nudge {
    50% {
      transform: translateY(-4px);
    }
  }

  .spin {
    color: #fff;
    display: grid;
  }
  .spin :global(.spinner) {
    color: #fff;
  }
  .cap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .l {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .locked .l {
    color: var(--bad);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-align: center;
    max-width: 32ch;
  }
  .s.warn {
    color: var(--warn);
  }
  @media (prefers-reduced-motion: reduce) {
    .lvl,
    .disc,
    .rail {
      transition: none;
    }
    .up,
    .ptt.shake {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .lvl,
  :global([data-motion='reduce']) .disc,
  :global([data-motion='reduce']) .rail {
    transition: none;
  }
  :global([data-motion='reduce']) .up,
  :global([data-motion='reduce']) .ptt.shake {
    animation: none;
  }
</style>
