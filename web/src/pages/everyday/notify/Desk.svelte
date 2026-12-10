<!--
  A small, recognisable Windows 11 desktop used as the live preview on Send to PC: Bloom-style
  wallpaper, centred taskbar (Start, Search, Task View, Edge, Explorer, AlwaysOn) with the tray and
  clock, plus what the send will do there: a toast (with quick-reply buttons), dropped files landing
  on the desktop / the clipboard flyout, or the screen flashing for "Get attention".
  `arrival` / `landed` / `flashes` counters replay the matching entrance animation.
-->
<script lang="ts" module>
  export interface DeskToast {
    title: string;
    body: string;
    actions: string[];
  }
  export interface DeskFile {
    name: string;
    thumb?: string | null;
  }
</script>

<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Glyph from '../Glyph.svelte';

  interface Props {
    kind: 'toast' | 'drop' | 'attention';
    /** live preview of the toast being composed */
    toast?: DeskToast;
    /** the toast that was just delivered (shown instead of the live preview while set) */
    delivered?: DeskToast | null;
    /** reply that came back for `delivered` (highlights its button) */
    replied?: string | null;
    arrival?: number;
    files?: DeskFile[];
    dest?: 'desktop' | 'clipboard';
    landed?: number;
    message?: string;
    flashes?: number;
    pcName?: string;
    /** fly-away target (the toast card) */
    target?: HTMLElement | null;
  }
  let {
    kind,
    toast = { title: '', body: '', actions: [] },
    delivered = null,
    replied = null,
    arrival = 0,
    files = [],
    dest = 'desktop',
    landed = 0,
    message = '',
    flashes = 0,
    pcName = 'PC',
    target = $bindable(null),
  }: Props = $props();

  let now = $state(new Date());
  $effect(() => {
    const t = setInterval(() => (now = new Date()), 20000);
    return () => clearInterval(t);
  });
  const clock = $derived(now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  const date = $derived(now.toLocaleDateString([], { month: 'numeric', day: 'numeric', year: 'numeric' }));

  const shown = $derived(delivered ?? toast);
  const empty = $derived(!delivered && !toast.title.trim() && !toast.body.trim());
</script>

<div class="desk" class:flash={kind === 'attention' && flashes > 0} aria-label={`Preview of ${pcName}’s screen`} role="img">
  <div class="wall" aria-hidden="true">
    <span class="petal p1"></span><span class="petal p2"></span><span class="petal p3"></span><span class="petal p4"></span>
  </div>

  <!-- desktop icons -->
  <div class="icons" aria-hidden="true">
    <span class="dico">
      <span class="dgl bin"><Icon name="trash" size={15} stroke={1.8} /></span>
      <span class="dlb">Recycle Bin</span>
    </span>
    {#if kind === 'drop' && dest === 'desktop'}
      {#key landed}
        {#each files.slice(0, 3) as f, i (f.name + i)}
          <span class="dico land" style="--i:{i}">
            {#if f.thumb}
              <img class="dthumb" src={f.thumb} alt="" />
            {:else}
              <span class="dgl file"><Icon name="file" size={15} stroke={1.8} /></span>
            {/if}
            <span class="dlb">{f.name}</span>
          </span>
        {/each}
      {/key}
    {/if}
  </div>

  <!-- what arrives -->
  {#if kind === 'toast'}
    {#key arrival}
      <div class="toast" class:empty class:arrive={arrival > 0 && !!delivered} bind:this={target}>
        <div class="th">
          <span class="tapp"><Icon name="bell" size={8} stroke={2.6} /></span>
          <span>AlwaysOn</span>
          <span class="tdots"><Icon name="ellipsis" size={10} /></span>
          <span class="tx"><Icon name="close" size={8} stroke={2.4} /></span>
        </div>
        <strong class="tt">{shown.title.trim() || 'AlwaysOn'}</strong>
        <span class="tb">{shown.body.trim() || (shown.title.trim() ? '' : 'Your message appears here.')}</span>
        {#if shown.actions.length}
          <span class="tacts">
            {#each shown.actions as a (a)}
              <span class="tact" class:hit={replied === a}>
                {#if replied === a}<Icon name="check" size={8} stroke={3} />{/if}{a}
              </span>
            {/each}
          </span>
        {/if}
      </div>
    {/key}
  {:else if kind === 'drop' && dest === 'clipboard'}
    {#key landed}
      <div class="flyout" class:arrive={landed > 0}>
        <div class="fh"><span>Clipboard</span><span class="fclr">Clear all</span></div>
        <div class="fitem">
          {#if files[0]?.thumb}<img src={files[0].thumb} alt="" />{:else}<span class="fph"><Icon name="image" size={18} /></span>{/if}
        </div>
        <div class="fitem ghost"><span></span><span></span></div>
      </div>
    {/key}
  {:else if kind === 'attention'}
    {#key flashes}
      <div class="flashlayer" class:go={flashes > 0} aria-hidden="true"></div>
      <div class="bubble" class:go={flashes > 0}>
        <span class="bic"><Glyph name="speaker-wave" size={14} stroke={2.2} /></span>
        <span class="btx">“{message.trim() || 'Over here!'}”</span>
      </div>
    {/key}
  {/if}

  <!-- Windows 11 taskbar -->
  <div class="bar" aria-hidden="true">
    <span class="wx"><Icon name="sun" size={11} stroke={2} /><span>68°</span></span>
    <span class="apps">
      <span class="app start"><i></i><i></i><i></i><i></i></span>
      <span class="app"><Icon name="search" size={11} stroke={2.2} /></span>
      <span class="app tv"><i></i><i></i></span>
      <span class="app edge"></span>
      <span class="app folder"><span></span></span>
      <span class="app ao run"><Icon name="bolt" size={9} stroke={2.4} /></span>
    </span>
    <span class="tray">
      <Icon name="chevron-up" size={9} stroke={2.2} />
      <Icon name="wifi" size={10} stroke={2} />
      <Icon name="volume" size={10} stroke={2} />
      <span class="clk"><span>{clock}</span><span>{date}</span></span>
    </span>
  </div>
</div>

<style>
  .desk {
    position: relative;
    aspect-ratio: 16 / 10;
    max-height: 260px;
    width: 100%;
    margin-bottom: var(--sp-3);
    border-radius: var(--r-card);
    overflow: hidden;
    isolation: isolate;
    background: oklch(0.2 0.06 258);
    box-shadow: var(--shadow-card), 0 0 0 0.5px var(--hairline);
    color: #fff;
    font-family: 'Segoe UI Variable', 'Segoe UI', var(--font-ui);
  }
  :global([data-theme='light']) .desk {
    background: oklch(0.86 0.055 245);
  }

  /* ---------------------------------------------------------------- Bloom-ish wallpaper */
  .wall {
    position: absolute;
    inset: 0;
    z-index: -1;
    background:
      radial-gradient(60% 80% at 62% 72%, oklch(0.62 0.17 252 / 0.9), transparent 70%),
      radial-gradient(90% 90% at 20% 0%, oklch(0.32 0.09 255), transparent 70%),
      oklch(0.2 0.06 258);
  }
  :global([data-theme='light']) .wall {
    background:
      radial-gradient(60% 80% at 62% 72%, oklch(0.6 0.17 252 / 0.85), transparent 70%),
      radial-gradient(90% 90% at 15% 0%, oklch(0.95 0.025 235), transparent 70%),
      oklch(0.86 0.055 245);
  }
  .petal {
    position: absolute;
    left: 62%;
    top: 72%;
    width: 46%;
    height: 34%;
    border-radius: 50% 50% 50% 50% / 60% 60% 40% 40%;
    background: linear-gradient(180deg, oklch(0.78 0.12 240 / 0.75), oklch(0.5 0.19 258 / 0.2));
    transform-origin: 0 0;
    filter: blur(0.5px);
  }
  .p1 {
    transform: rotate(-150deg);
  }
  .p2 {
    transform: rotate(-110deg);
    opacity: 0.85;
  }
  .p3 {
    transform: rotate(-70deg);
    opacity: 0.7;
  }
  .p4 {
    transform: rotate(-30deg);
    opacity: 0.55;
  }

  /* ---------------------------------------------------------------- desktop icons */
  .icons {
    position: absolute;
    left: 6px;
    top: 6px;
    bottom: 34px;
    display: flex;
    flex-direction: column;
    flex-wrap: wrap;
    gap: 6px;
    align-content: flex-start;
  }
  .dico {
    width: 48px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
  }
  .dgl {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 5px;
    color: #fff;
  }
  .bin {
    background: oklch(1 0 0 / 0.16);
  }
  .file {
    background: oklch(0.62 0.15 250);
  }
  .dthumb {
    width: 30px;
    height: 26px;
    object-fit: cover;
    border-radius: 3px;
    box-shadow: 0 1px 3px oklch(0 0 0 / 0.4), 0 0 0 1.5px #fff;
  }
  .dlb {
    max-width: 48px;
    font-size: 7.5px;
    line-height: 1.15;
    text-align: center;
    color: #fff;
    text-shadow: 0 1px 2px oklch(0 0 0 / 0.7);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .land {
    animation: land var(--dur-spring-bouncy) var(--spring-bouncy) both;
    animation-delay: calc(var(--i) * 70ms);
  }
  @keyframes land {
    from {
      opacity: 0;
      transform: translate(120px, -40px) scale(0.4);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  /* ---------------------------------------------------------------- toast */
  .toast {
    position: absolute;
    right: 8px;
    bottom: 36px;
    width: min(68%, 250px);
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 8px 10px 10px;
    border-radius: 8px;
    background: oklch(0.25 0.01 260 / 0.94);
    border: 0.5px solid oklch(1 0 0 / 0.12);
    box-shadow: 0 8px 24px oklch(0 0 0 / 0.4);
    color: oklch(0.97 0 0);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  :global([data-theme='light']) .toast {
    background: oklch(0.975 0.003 250 / 0.96);
    border-color: oklch(0 0 0 / 0.08);
    box-shadow: 0 8px 24px oklch(0.2 0.05 255 / 0.25);
    color: oklch(0.2 0.01 260);
  }
  .toast.empty {
    opacity: 0.78;
  }
  .toast.arrive {
    animation: slidein var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  @keyframes slidein {
    from {
      transform: translateX(calc(100% + 16px));
    }
    to {
      transform: none;
    }
  }
  .th {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 9px;
    opacity: 0.8;
    margin-bottom: 3px;
  }
  .tapp {
    display: grid;
    place-items: center;
    width: 12px;
    height: 12px;
    border-radius: 3px;
    background: var(--accent);
    color: var(--on-accent);
  }
  .tdots {
    margin-left: auto;
    display: grid;
  }
  .tx {
    display: grid;
    margin-left: 4px;
  }
  .tt {
    font-size: 11px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tb {
    font-size: 10.5px;
    line-height: 1.3;
    opacity: 0.82;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .tb:empty {
    display: none;
  }
  .toast.empty .tb {
    opacity: 0.55;
  }
  .tacts {
    display: flex;
    gap: 4px;
    margin-top: 7px;
  }
  .tact {
    flex: 1;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    height: 20px;
    padding: 0 4px;
    border-radius: 4px;
    background: oklch(1 0 0 / 0.1);
    border: 0.5px solid oklch(1 0 0 / 0.08);
    font-size: 9px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  :global([data-theme='light']) .tact {
    background: oklch(0 0 0 / 0.05);
    border-color: oklch(0 0 0 / 0.08);
  }
  .tact.hit {
    background: var(--accent);
    color: var(--on-accent);
    border-color: transparent;
  }

  /* ---------------------------------------------------------------- clipboard flyout */
  .flyout {
    position: absolute;
    right: 8px;
    bottom: 36px;
    width: 46%;
    padding: 7px;
    border-radius: 8px;
    background: oklch(0.25 0.01 260 / 0.94);
    border: 0.5px solid oklch(1 0 0 / 0.12);
    box-shadow: 0 8px 24px oklch(0 0 0 / 0.4);
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  :global([data-theme='light']) .flyout {
    background: oklch(0.975 0.003 250 / 0.96);
    color: oklch(0.2 0.01 260);
    border-color: oklch(0 0 0 / 0.08);
  }
  .flyout.arrive {
    animation: rise var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(24px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }
  .fh {
    display: flex;
    justify-content: space-between;
    font-size: 9px;
    font-weight: 600;
  }
  .fclr {
    font-weight: 400;
    opacity: 0.6;
  }
  .fitem {
    height: 44px;
    border-radius: 5px;
    background: oklch(1 0 0 / 0.08);
    overflow: hidden;
    display: grid;
    place-items: center;
  }
  :global([data-theme='light']) .fitem {
    background: oklch(0 0 0 / 0.05);
  }
  .fitem img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .fph {
    opacity: 0.6;
    display: grid;
  }
  .fitem.ghost {
    height: 22px;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    gap: 4px;
    padding: 0 7px;
  }
  .fitem.ghost span {
    height: 3px;
    width: 70%;
    border-radius: 2px;
    background: currentColor;
    opacity: 0.2;
  }
  .fitem.ghost span + span {
    width: 45%;
  }

  /* ---------------------------------------------------------------- attention */
  .flashlayer {
    position: absolute;
    inset: 0;
    background: #fff;
    opacity: 0;
    pointer-events: none;
  }
  .flashlayer.go {
    animation: flash 1.8s var(--ease-out) both;
  }
  @keyframes flash {
    0%,
    34%,
    68% {
      opacity: 0;
    }
    8%,
    42%,
    76% {
      opacity: 0.85;
    }
    100% {
      opacity: 0;
    }
  }
  .bubble {
    position: absolute;
    left: 50%;
    top: 38%;
    translate: -50% -50%;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 8px 12px 8px 8px;
    border-radius: 999px;
    background: oklch(0.25 0.01 260 / 0.92);
    border: 0.5px solid oklch(1 0 0 / 0.14);
    box-shadow: 0 8px 24px oklch(0 0 0 / 0.35);
    max-width: 80%;
  }
  :global([data-theme='light']) .bubble {
    background: oklch(0.985 0.003 250 / 0.96);
    color: oklch(0.2 0.01 260);
    border-color: oklch(0 0 0 / 0.08);
  }
  .bubble.go {
    animation: pop var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.6);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }
  .bic {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    border-radius: 50%;
    background: color-mix(in oklch, var(--warn), var(--bad) 55%);
    color: #fff;
  }
  .btx {
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* ---------------------------------------------------------------- taskbar */
  .bar {
    position: absolute;
    inset: auto 0 0 0;
    height: 28px;
    display: flex;
    align-items: center;
    padding: 0 8px;
    background: oklch(0.2 0.02 260 / 0.82);
    border-top: 0.5px solid oklch(1 0 0 / 0.08);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    color: oklch(0.96 0 0);
  }
  :global([data-theme='light']) .bar {
    background: oklch(0.95 0.01 245 / 0.86);
    border-top-color: oklch(0 0 0 / 0.06);
    color: oklch(0.22 0.01 260);
  }
  .wx {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 8.5px;
    color: inherit;
  }
  .wx :global(svg) {
    color: oklch(0.82 0.15 80);
  }
  .apps {
    position: absolute;
    left: 50%;
    translate: -50% 0;
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .app {
    position: relative;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 4px;
  }
  .start {
    grid-template-columns: 6px 6px;
    grid-template-rows: 6px 6px;
    gap: 1px;
    place-content: center;
  }
  .start i {
    display: block;
    background: oklch(0.68 0.16 245);
    border-radius: 0.5px;
  }
  .tv {
    grid-template-columns: 5px 5px;
    gap: 1.5px;
    place-content: center;
  }
  .tv i {
    display: block;
    width: 5px;
    height: 9px;
    border-radius: 1px;
    border: 1.2px solid currentColor;
  }
  .edge::before {
    content: '';
    width: 13px;
    height: 13px;
    border-radius: 50%;
    background: conic-gradient(from 200deg, oklch(0.62 0.14 240), oklch(0.72 0.16 190), oklch(0.75 0.17 150), oklch(0.62 0.14 240));
  }
  .folder span {
    position: relative;
    width: 13px;
    height: 10px;
    border-radius: 1.5px;
    background: oklch(0.83 0.14 85);
  }
  .folder span::before {
    content: '';
    position: absolute;
    left: 0;
    top: -2px;
    width: 6px;
    height: 3px;
    border-radius: 1px 1px 0 0;
    background: oklch(0.75 0.14 75);
  }
  .ao {
    background: var(--accent);
    color: var(--on-accent);
    width: 15px;
    height: 15px;
    margin: 0 2.5px;
  }
  .run::after {
    content: '';
    position: absolute;
    bottom: -5px;
    left: 50%;
    translate: -50% 0;
    width: 6px;
    height: 2px;
    border-radius: 1px;
    background: currentColor;
    opacity: 0.7;
  }
  .ao.run::after {
    background: oklch(0.75 0.1 245);
    width: 9px;
  }
  .tray {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .clk {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    font-size: 7.5px;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
    margin-left: 2px;
  }

  :global([data-motion='reduce']) .desk * {
    animation-duration: 1ms !important;
  }
  :global([data-motion='reduce']) .flashlayer.go {
    animation: none !important;
    opacity: 0.25;
  }
</style>
