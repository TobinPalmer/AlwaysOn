<!--
  One coin in the home "Coins" list: tap for the coin sheet, swipe left for trailing actions
  (Mine/Stop + Settings), long-press or the trailing ••• button for the same context menu (the •••
  is a real button, so VoiceOver/keyboard reach every action). Only one row is open at a time — the
  parent owns `open`. Subtitle: "GPU · $3.43/day" while hashing, "CPU · Could earn ~$0.21/day" when
  idle (algorithm only when it differs from the coin).
-->
<script lang="ts">
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';
  import { money } from '$lib/core/format';
  import type { MinerCoin } from '$lib/types/miner';
  import { STATE_LABEL, stateTone, dailyOf, deviceAlgo, hashFmt, hashNum, autoHashUnit, unitScale } from './shared';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import CoinBadge from './CoinBadge.svelte';

  interface Props {
    c: MinerCoin;
    open: boolean;
    busy?: boolean;
    menu: MenuItem[];
    onopenchange: (open: boolean) => void;
    onselect: () => void;
    /** trailing primary action: start (true) / stop (false) this coin */
    ontoggle: (mine: boolean) => void;
    onsettings: () => void;
  }
  let { c, open, busy = false, menu, onopenchange, onselect, ontoggle, onsettings }: Props = $props();

  const ACT = 152;
  let x = $state(0);
  let dragging = $state(false);
  $effect(() => {
    if (!dragging) x = open ? -ACT : 0;
  });

  let sx = 0;
  let sy = 0;
  let base = 0;
  let axis: 'x' | 'y' | null = null;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  let suppress = false;

  function down(e: PointerEvent) {
    if (e.button !== 0) return;
    sx = lastX = e.clientX;
    sy = e.clientY;
    lastT = performance.now();
    vx = 0;
    base = x;
    axis = null;
  }
  function move(e: PointerEvent) {
    if (!(e.buttons & 1) && e.pointerType === 'mouse') return;
    if (sx === 0 && sy === 0) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (axis === 'x') {
        dragging = true;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }
    }
    if (axis !== 'x') return;
    e.preventDefault();
    const t = performance.now();
    vx = (e.clientX - lastX) / Math.max(1, t - lastT);
    lastX = e.clientX;
    lastT = t;
    let nx = base + dx;
    if (nx > 0) nx = rubber(nx, 120);
    else if (nx < -ACT) nx = -ACT - rubber(-ACT - nx, 160);
    x = nx;
  }
  function up() {
    sx = sy = 0;
    if (!dragging) return;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    const shouldOpen = vx < -0.35 || (vx < 0.35 && x < -ACT / 2);
    dragging = false;
    x = shouldOpen ? -ACT : 0;
    if (shouldOpen !== open) {
      haptic(shouldOpen ? 'tick' : 'light');
      onopenchange(shouldOpen);
    }
  }
  function click() {
    if (suppress) return;
    if (open) onopenchange(false);
    else {
      haptic('tick');
      onselect();
    }
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onselect();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      onopenchange(e.key === 'ArrowLeft');
    }
  }

  const ready = $derived(c.enabled && c.wallet_configured);
  const active = $derived(c.running || c.desired || c.state === 'starting');
  const daily = $derived(dailyOf(c));
  // only a coin that's actually hashing "earns" — an idle one shows what it could make, dimmer
  const hUnit = $derived(autoHashUnit(c.hashrate, c.display_unit ?? (c.device === 'gpu' ? 'TH/s' : 'kH/s')));
  const earning = $derived(c.state === 'mining' || (c.running && (c.hashrate ?? 0) > 0));
  const sub = $derived(
    !c.enabled
      ? `${deviceAlgo(c)} · Off in settings`
      : !c.wallet_configured
        ? `${deviceAlgo(c)} · No wallet`
        : earning || daily == null
          ? `${deviceAlgo(c)}${daily != null ? ` · ${money(daily)}/day` : ''}`
          : // idle: the device alone, so the whole "could earn" estimate fits on one line
            `${c.device.toUpperCase()} · Could earn ~${money(daily)}/day`,
  );
  let cm = $state<ReturnType<typeof ContextMenu>>();
  function more(e: MouseEvent) {
    e.stopPropagation();
    if (open) onopenchange(false);
    haptic('tick');
    cm?.show();
  }
</script>

<ContextMenu bind:this={cm} items={menu} title="{c.name} · {c.symbol}">
  <div class="swipe" class:busy>
    <div class="act" style="width:{ACT}px" aria-hidden={!open}>
      {#if ready}
        <button
          class="a {active ? 'stop' : 'mine'}"
          tabindex={open ? 0 : -1}
          onclick={() => {
            onopenchange(false);
            ontoggle(!active);
          }}
        >
          <Icon name={active ? 'stop' : 'play'} size={19} stroke={2.2} />
          <span>{active ? 'Stop' : 'Mine'}</span>
        </button>
      {/if}
      <button
        class="a set"
        tabindex={open ? 0 : -1}
        onclick={() => {
          onopenchange(false);
          onsettings();
        }}
      >
        <Icon name="settings" size={19} stroke={2.2} />
        <span>{ready ? 'Settings' : c.enabled ? 'Add Wallet' : 'Enable'}</span>
      </button>
    </div>
    <div class="slide" class:dragging style="transform:translate3d({x}px,0,0)">
      <div
        class="front"
        role="button"
        tabindex="0"
        aria-label="{c.name}, {sub}{c.hashrate ? `, ${hashNum(c.hashrate, hUnit)} ${hUnit}` : ''}. Swipe left or press arrow left for actions."
        onpointerdown={down}
        onpointermove={move}
        onpointerup={up}
        onpointercancel={up}
        onclick={click}
        onkeydown={key}
      >
        <CoinBadge id={c.id} symbol={c.symbol} off={!ready} />
        <span class="main">
          <span class="text">
            <span class="name">{c.name}</span>
            <span class="sub num" class:earn={earning && daily != null}>{sub}</span>
          </span>
          <span class="val">
            {#if c.hashrate != null && c.hashrate > 0}
              <!-- formatted from the number (not the agent's hashrate_text) exactly like the hero orb and
                   the GPU tile, so the same stat never shows three values -->
              <span class="hr num"><NumberRoll value={c.hashrate / unitScale(hUnit)} format={hashFmt} label="Hashrate" /> {hUnit}</span>
              {#if c.state === 'mining'}<span class="live-dot" aria-hidden="true"></span>{/if}
            {:else if c.state !== 'stopped'}
              <Badge tone={stateTone(c.state)} live={c.state === 'starting'}>{STATE_LABEL[c.state]}</Badge>
            {/if}
          </span>
        </span>
      </div>
      <button class="more" aria-label="{c.name} actions" aria-haspopup="menu" onclick={more}>
        <span class="more-ic"><Icon name="ellipsis" size={20} /></span>
      </button>
    </div>
  </div>
</ContextMenu>

<style>
  .swipe {
    position: relative;
    overflow: hidden;
    transition: opacity 200ms;
  }
  .swipe.busy {
    opacity: 0.5;
  }
  .act {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    display: flex;
  }
  .a {
    all: unset;
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--on-accent, #fff);
    cursor: pointer;
  }
  .a:focus-visible {
    outline: 2px solid var(--label);
    outline-offset: -3px;
  }
  .a.mine {
    background: var(--good);
  }
  .a.stop {
    background: var(--bad);
  }
  .a.set {
    background: var(--label-3);
  }
  .slide {
    position: relative;
    display: flex;
    align-items: stretch;
    background: var(--surface);
    transition: transform 420ms var(--spring-snappy);
  }
  .slide.dragging {
    transition: none;
  }
  /* hairline between rows, inset to the text like a ListRow (spans the ••• too) */
  :global(.coin-item + .coin-item) .slide::before {
    content: '';
    position: absolute;
    z-index: 1;
    left: calc(var(--sp-4) + 34px + var(--sp-3));
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .front {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding-left: var(--sp-4);
    min-height: 60px;
    background: var(--surface);
    touch-action: pan-y;
    cursor: pointer;
    transition: background-color 250ms;
    -webkit-tap-highlight-color: transparent;
  }
  .slide:not(.dragging) .front:active {
    background: var(--surface-2);
    transition: background-color 0ms;
  }
  .front:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .more {
    all: unset;
    flex: none;
    width: 44px;
    margin-right: 6px;
    display: grid;
    place-items: center;
    cursor: pointer;
    color: var(--label-3);
    -webkit-tap-highlight-color: transparent;
  }
  /* a borderless glyph (no filled circle): light enough to sit on every row, still a 44pt target */
  .more-ic {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    transition:
      transform 150ms var(--ease-out),
      opacity 150ms;
  }
  .more:active .more-ic {
    transform: scale(0.9);
    opacity: 0.55;
  }
  .more:focus-visible .more-ic {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .main {
    position: relative;
    flex: 1;
    min-width: 0;
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 10px 2px 10px 0;
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    font-size: var(--fs-body);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .sub.earn {
    color: var(--label-2);
  }
  .val {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--label-3);
  }
  .hr {
    font-size: var(--fs-body);
    color: var(--label-2);
  }
  .live-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--good);
    box-shadow: 0 0 0 3px var(--good-bg);
  }
</style>
