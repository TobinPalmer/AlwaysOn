<!--
  Hold-to-talk button: a filled accent disc that turns red while your voice is going out, with a
  level ring that breathes with your own mic. Press scales to 0.94; PushToTalk does the haptics
  (heavy on start, light on release). Space / Enter also hold to talk.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import type { PushToTalk } from '../talk.svelte';

  interface Props {
    ptt: PushToTalk;
    /** why the button can't be used (no secure context…) */
    blocked?: string | null;
    /** someone else is already talking (from the `mic` topic) */
    busyWith?: string | null;
    /** where your voice plays, e.g. "Speakers" */
    output?: string | null;
    chime?: boolean;
  }
  let { ptt, blocked = null, busyWith = null, output = null, chime = false }: Props = $props();

  const label = $derived(blocked ? 'Talk unavailable' : ptt.talking ? (ptt.starting ? 'Starting…' : 'Release to stop') : 'Hold to talk');
  const sub = $derived(
    blocked ??
      (busyWith
        ? `${busyWith} is talking right now`
        : ptt.talking
          ? ptt.status === 'live'
            ? `Live on ${output ?? 'your PC'}`
            : 'Connecting to your PC…'
          : `Plays on ${output ?? 'your PC speakers'}${chime ? ' after a chime' : ''}`),
  );
</script>

<div class="talk" class:active={ptt.talking}>
  <button
    class="ptt"
    disabled={!!blocked}
    aria-pressed={ptt.talking}
    aria-label="Hold to talk through your PC speakers"
    aria-describedby="ptt-sub"
    onpointerdown={(e) => {
      if (e.button !== 0) return;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      void ptt.start();
    }}
    onpointerup={() => ptt.stop()}
    onpointercancel={() => ptt.stop()}
    onlostpointercapture={() => ptt.talking && ptt.stop()}
    onkeydown={(e) => ptt.key(e, true)}
    onkeyup={(e) => ptt.key(e, false)}
    oncontextmenu={(e) => e.preventDefault()}
  >
    <span class="lvl" style="transform: scale({1 + Math.min(1, ptt.level * 1.4) * 0.28})" aria-hidden="true"></span>
    <span class="disc" aria-hidden="true">
      {#if ptt.starting}<span class="spin"><Spinner size={30} /></span>{:else}<Icon name="mic" size={44} stroke={2} />{/if}
    </span>
  </button>
  <span class="l">{label}</span>
  <span class="s" class:warn={!!busyWith && !ptt.talking} id="ptt-sub">{sub}</span>
</div>

<style>
  .talk {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: var(--sp-6) 0 var(--sp-5);
  }
  .ptt {
    --c: var(--accent);
    position: relative;
    width: 140px;
    height: 140px;
    margin-bottom: var(--sp-3);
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
      box-shadow 200ms var(--ease-out);
  }
  .active .disc {
    color: #fff;
    transform: scale(0.94);
    transition:
      transform 120ms var(--ease-out),
      background-color 120ms var(--ease-out),
      box-shadow 200ms var(--ease-out);
  }
  .spin {
    color: #fff;
    display: grid;
  }
  .spin :global(.spinner) {
    color: #fff;
  }
  .l {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-align: center;
    max-width: 30ch;
  }
  .s.warn {
    color: var(--warn);
  }
  @media (prefers-reduced-motion: reduce) {
    .lvl,
    .disc {
      transition: none;
    }
  }
  :global([data-motion='reduce']) .lvl,
  :global([data-motion='reduce']) .disc {
    transition: none;
  }
</style>
