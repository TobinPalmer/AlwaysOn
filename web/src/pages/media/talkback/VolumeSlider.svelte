<!--
  Listening volume (page-local): an iOS UISlider-style line with a round white knob and the
  current percentage, so it can't be mistaken for a finished progress bar. Touch anywhere on the
  44 pt row to jump and drag; vertical pans still scroll the page (touch-action: pan-y). 'select'
  haptic when a drag starts, a 'tick' at 0 % and 100 %. Keyboard: arrows / PageUp/Down / Home / End.

    <VolumeSlider label="Listening volume" value={vol} oninput={setVol} onchange={setVol} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';

  interface Props {
    /** 0..1 */
    value: number;
    label: string;
    /** while dragging */
    oninput?: (v: number) => void;
    /** on release / key */
    onchange?: (v: number) => void;
  }
  let { value, label, oninput, onchange }: Props = $props();

  let track = $state<HTMLDivElement>();
  let drag = $state<number | null>(null);
  let pid: number | null = null;
  const v = $derived(Math.min(1, Math.max(0, drag ?? value)));
  const pct = $derived(Math.round(v * 100));

  function at(x: number) {
    const r = track?.getBoundingClientRect();
    if (!r || !r.width) return v;
    return Math.min(1, Math.max(0, (x - r.left) / r.width));
  }
  function set(n: number) {
    n = Math.round(n * 100) / 100;
    if (n === v) return;
    if (n === 0 || n === 1) haptic('tick');
    drag = n;
    oninput?.(n);
  }
  function down(e: PointerEvent) {
    if (e.button !== 0) return;
    pid = e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture(pid);
    haptic('select');
    drag = v;
    set(at(e.clientX));
  }
  function move(e: PointerEvent) {
    if (e.pointerId === pid) set(at(e.clientX));
  }
  function up(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    pid = null;
    const n = drag ?? value;
    drag = null;
    onchange?.(n);
  }
  function key(e: KeyboardEvent) {
    const steps: Record<string, number> = { ArrowRight: 0.05, ArrowUp: 0.05, ArrowLeft: -0.05, ArrowDown: -0.05, PageUp: 0.2, PageDown: -0.2 };
    let n: number | null = null;
    if (e.key in steps) n = v + steps[e.key];
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = 1;
    if (n == null) return;
    e.preventDefault();
    n = Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;
    if (n === v) return;
    if (n === 0 || n === 1) haptic('tick');
    oninput?.(n);
    onchange?.(n);
  }
</script>

<div class="vs" class:active={drag != null}>
  <span class="ic" aria-hidden="true"><Icon name={pct === 0 ? 'volume-mute' : 'volume'} size={18} stroke={2} /></span>
  <div
    class="hit"
    role="slider"
    tabindex="0"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={pct}
    aria-valuetext="{pct} percent"
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onkeydown={key}
  >
    <div class="track" bind:this={track}>
      <span class="fill" style="transform: scaleX({v})"></span>
      <span class="knob" style="left: {v * 100}%"></span>
    </div>
  </div>
  <span class="pct">{pct}%</span>
</div>

<style>
  .vs {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: 44px;
  }
  .ic {
    display: grid;
    flex: none;
    color: var(--label-3);
  }
  .hit {
    position: relative;
    flex: 1;
    min-width: 0;
    height: 44px;
    /* keep the knob inside the row at both ends */
    padding: 0 13px;
    display: flex;
    align-items: center;
    touch-action: pan-y;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    outline: none;
  }
  .track {
    position: relative;
    flex: 1;
    height: 4px;
    border-radius: 2px;
    background: var(--fill-2);
  }
  .fill {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--label-2);
    transform-origin: left center;
  }
  .knob {
    position: absolute;
    top: 50%;
    width: 26px;
    height: 26px;
    margin: -13px 0 0 -13px;
    border-radius: 50%;
    background: #fff;
    box-shadow:
      0 0 0 0.5px oklch(0 0 0 / 0.06),
      0 3px 8px oklch(0 0 0 / 0.18),
      0 1px 1px oklch(0 0 0 / 0.12);
    transition: transform 160ms var(--ease-out);
  }
  .active .knob {
    transform: scale(1.12);
  }
  .hit:focus-visible .knob {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .pct {
    flex: none;
    min-width: 4ch;
    text-align: right;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    color: var(--label-2);
  }
  @media (prefers-reduced-motion: reduce) {
    .knob {
      transition: none;
    }
  }
  :global([data-motion='reduce']) .knob {
    transition: none;
  }
</style>
