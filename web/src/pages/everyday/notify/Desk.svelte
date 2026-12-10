<!--
  A small, recognisable Windows 11 desktop used as the live preview on Send to PC: Bloom-style
  wallpaper, centred taskbar (Start, Search, Task View, Edge, Explorer, AlwaysOn) with the tray and
  clock, plus what the send will do there: a toast (with quick-reply buttons), dropped files landing
  on the desktop / the clipboard flyout, or the full-screen takeover for "Get attention" (the screen dims behind the message). The taskbar
  shows the PC's own weather (topic `weather`) and its time (in the weather location's timezone —
  the agent doesn't report its timezone yet). A reply flies up out of the toast when it lands.
  `arrival` / `landed` / `flashes` counters replay the matching entrance animation. Screen readers
  get a text description instead of the picture.
-->
<script lang="ts" module>
  export interface DeskToast {
    title: string;
    body: string;
    actions: string[];
    /** the toast has a "Type a reply" box */
    input?: boolean;
  }
  export interface DeskFile {
    name: string;
    thumb?: string | null;
  }
</script>

<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Glyph from '../Glyph.svelte';
  import WeatherGlyph from '../WeatherGlyph.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import type { WeatherTopic } from '$lib/types/extras';

  interface Props {
    kind: 'toast' | 'drop' | 'attention';
    /** live preview of the toast being composed */
    toast?: DeskToast;
    /** the toast that was just delivered (shown instead of the live preview while set) */
    delivered?: DeskToast | null;
    /** reply that came back for `delivered` (highlights its button, or a typed answer) */
    replied?: string | null;
    /** who replied (Windows user name) */
    repliedBy?: string | null;
    /** attention is ringing on the PC right now */
    ringing?: boolean;
    arrival?: number;
    files?: DeskFile[];
    dest?: 'desktop' | 'clipboard';
    landed?: number;
    message?: string;
    flashes?: number;
    pcName?: string;
    /** attention: who's calling ("Tobin’s iPhone"), shown on the takeover */
    from?: string;
    /** fly-away target (the toast card) */
    target?: HTMLElement | null;
  }
  let {
    kind,
    toast = { title: '', body: '', actions: [] },
    delivered = null,
    replied = null,
    repliedBy = null,
    ringing = false,
    arrival = 0,
    files = [],
    dest = 'desktop',
    landed = 0,
    message = '',
    flashes = 0,
    pcName = 'PC',
    from = '',
    target = $bindable(null),
  }: Props = $props();

  let now = $state(new Date());
  $effect(() => {
    const t = setInterval(() => (now = new Date()), 20000);
    return () => clearInterval(t);
  });
  const wxT = topic<WeatherTopic>('weather');
  const wx = $derived(wxT.value && !wxT.value.error && wxT.value.current ? wxT.value : null);
  /** the PC's timezone, as far as we know it (weather is configured for where the PC is) */
  const tz = $derived.by(() => {
    const z = wx?.timezone;
    if (!z) return undefined;
    try {
      new Intl.DateTimeFormat([], { timeZone: z });
      return z;
    } catch {
      return undefined;
    }
  });
  const clock = $derived(now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: tz }));
  const date = $derived(now.toLocaleDateString([], { month: 'numeric', day: 'numeric', year: 'numeric', timeZone: tz }));
  const temp = $derived(wx ? `${Math.round(wx.current.temp)}°` : '');

  const shown = $derived(delivered ?? toast);
  const empty = $derived(!delivered && !toast.title.trim() && !toast.body.trim());
  const typed = $derived(!!replied && !shown.actions.includes(replied));

  /** what the picture shows, for screen readers */
  const described = $derived.by(() => {
    const parts = [`Preview of ${pcName}’s screen.`];
    if (kind === 'toast') {
      if (empty) parts.push('A notification will appear in the corner.');
      else {
        parts.push(`${delivered ? 'Delivered notification' : 'Notification'}: ${[shown.title.trim(), shown.body.trim()].filter(Boolean).join(' — ')}.`);
        if (shown.actions.length) parts.push(`Reply buttons: ${shown.actions.join(', ')}.`);
        if (shown.input) parts.push('With a box to type a reply.');
      }
      if (replied) parts.push(`${repliedBy ?? pcName} replied: ${replied}.`);
    } else if (kind === 'drop') {
      parts.push(files.length ? `${files.length} ${files.length === 1 ? 'file' : 'files'} ${dest === 'clipboard' ? 'on the clipboard' : 'on the desktop'}.` : `Files land ${dest === 'clipboard' ? 'on the clipboard' : 'on the desktop'}.`);
    } else {
      parts.push(`The whole screen dims and shows “${message.trim() || 'Over here!'}” in large type with a Dismiss button, and the PC says it out loud${ringing ? ' — ringing now' : ''}.`);
    }
    parts.push(`Clock ${clock}${temp ? `, ${temp} ${wx?.current.condition ?? ''}` : ''}.`);
    return parts.join(' ');
  });
</script>

<p class="sr">{described}</p>
<div class="desk" class:flash={kind === 'attention' && flashes > 0} class:ring={ringing} aria-hidden="true">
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
        {#if shown.title.trim()}<strong class="tt">{shown.title.trim()}</strong>{/if}
        <span class="tb">{shown.body.trim() || (shown.title.trim() ? '' : 'Your message appears here.')}</span>
        {#if shown.input}
          <span class="tin" class:hit={typed}>{typed ? replied : 'Type a reply'}</span>
        {/if}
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
    {#if replied && delivered}
      {#key replied}
        <span class="reply"><Icon name="arrow-up-circle" size={10} stroke={2.4} /><span>{repliedBy ?? pcName}: {replied}</span></span>
      {/key}
    {/if}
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
    <!-- full-screen takeover: everything else dims behind the message until someone dismisses it -->
    {#key flashes}
      <div class="takeover" class:go={flashes > 0}>
        <span class="tk-ring" aria-hidden="true">
          <span class="tk-wave w1"></span><span class="tk-wave w2"></span>
          <span class="bic"><Glyph name="speaker-wave" size={16} stroke={2.2} /></span>
        </span>
        <span class="tk-msg">{message.trim() || 'Over here!'}</span>
        <span class="tk-from">{from ? `From ${from}` : 'Find My PC'} · AlwaysOn</span>
        <span class="tk-btn">Dismiss</span>
      </div>
      <div class="flashlayer" class:go={flashes > 0} aria-hidden="true"></div>
    {/key}
  {/if}

  <!-- Windows 11 taskbar -->
  <div class="bar" aria-hidden="true">
    {#if wx}
      <span class="wx"><WeatherGlyph code={wx.current.code} day={wx.current.is_day} size={12} /><span>{temp}</span></span>
    {/if}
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
    color: var(--tile-on-bg);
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
    color: var(--tile-on-bg);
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
    box-shadow: 0 1px 3px oklch(0 0 0 / 0.4), 0 0 0 1.5px var(--tile-on-bg);
  }
  .dlb {
    max-width: 48px;
    font-size: 7.5px;
    line-height: 1.15;
    text-align: center;
    color: var(--tile-on-bg);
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

  .tin {
    margin-top: 6px;
    height: 20px;
    padding: 0 6px;
    display: flex;
    align-items: center;
    border-radius: 4px;
    border: 0.5px solid oklch(1 0 0 / 0.16);
    font-size: 9px;
    opacity: 0.7;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  :global([data-theme='light']) .tin {
    border-color: oklch(0 0 0 / 0.14);
  }
  .tin.hit {
    opacity: 1;
    border-color: var(--accent);
  }
  .tact.hit,
  .tin.hit {
    animation: hit var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  @keyframes hit {
    from {
      transform: scale(0.85);
    }
    to {
      transform: none;
    }
  }
  /* the reply leaving the PC for the phone */
  .reply {
    position: absolute;
    right: 12px;
    top: 10px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 60%;
    padding: 4px 8px;
    border-radius: 999px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 9px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    box-shadow: 0 4px 12px oklch(0 0 0 / 0.3);
    animation: fly 700ms var(--spring-smooth) both;
  }
  .reply span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @keyframes fly {
    from {
      opacity: 0;
      transform: translateY(90px) scale(0.6);
    }
    60% {
      opacity: 1;
    }
    to {
      opacity: 1;
      transform: none;
    }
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
    background: var(--tile-on-bg);
    opacity: 0;
    pointer-events: none;
  }
  .flashlayer.go {
    animation: flash 1.8s var(--ease-out) both;
  }
  /* ringing: a slow warm glow at the edges while the PC keeps calling */
  .desk::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 3px color-mix(in oklch, var(--warn), var(--bad) 55%);
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .desk.ring::after {
    opacity: 1;
    animation: glow 1.6s var(--ease-in-out) infinite alternate;
  }
  @keyframes glow {
    to {
      opacity: 0.35;
    }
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
      opacity: 0.6;
    }
    100% {
      opacity: 0;
    }
  }
  /* full-screen takeover (covers the taskbar too) */
  .takeover {
    position: absolute;
    inset: 0;
    z-index: 3;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 0 12%;
    text-align: center;
    background: oklch(0.14 0.03 262 / 0.8);
    backdrop-filter: blur(10px) saturate(1.2);
    -webkit-backdrop-filter: blur(10px) saturate(1.2);
    color: oklch(0.98 0 0);
  }
  :global([data-theme='light']) .takeover {
    background: oklch(0.97 0.008 250 / 0.82);
    color: oklch(0.2 0.01 260);
  }
  .takeover.go {
    animation: takeover var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  @keyframes takeover {
    from {
      opacity: 0;
      transform: scale(1.06);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }
  .tk-ring {
    position: relative;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    margin-bottom: 4px;
  }
  .tk-wave {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 1.5px solid color-mix(in oklch, var(--warn), var(--bad) 55%);
    opacity: 0.35;
    transform: scale(1.15);
  }
  .w2 {
    opacity: 0.18;
    transform: scale(1.45);
  }
  .takeover.go .tk-wave {
    animation: wave 1.5s var(--ease-out) 3 both;
  }
  .takeover.go .w2 {
    animation-delay: 0.3s;
  }
  @keyframes wave {
    from {
      opacity: 0.6;
      transform: scale(0.9);
    }
    to {
      opacity: 0;
      transform: scale(1.8);
    }
  }
  .bic {
    position: relative;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    border-radius: 50%;
    background: color-mix(in oklch, var(--warn), var(--bad) 55%);
    color: var(--tile-on-bg);
    box-shadow: 0 4px 14px color-mix(in oklch, var(--warn), var(--bad) 55%, transparent 50%);
  }
  .tk-msg {
    max-width: 100%;
    font-size: 19px;
    font-weight: 700;
    line-height: 1.15;
    letter-spacing: -0.01em;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .tk-from {
    font-size: 9px;
    opacity: 0.7;
  }
  .tk-btn {
    margin-top: 6px;
    min-width: 78px;
    padding: 4px 14px;
    border-radius: 4px;
    background: oklch(1 0 0 / 0.14);
    border: 0.5px solid oklch(1 0 0 / 0.14);
    font-size: 9.5px;
    font-weight: 600;
  }
  :global([data-theme='light']) .tk-btn {
    background: oklch(0 0 0 / 0.06);
    border-color: oklch(0 0 0 / 0.1);
  }
  .flashlayer {
    z-index: 4;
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
  /* reduced motion: no flashing at all — the takeover and a steady edge glow say it instead */
  :global([data-motion='reduce']) .flashlayer.go {
    animation: none !important;
    opacity: 0;
  }
  :global([data-motion='reduce']) .desk.flash::after {
    opacity: 1;
  }
  :global([data-motion='reduce']) .desk.ring::after {
    animation: none !important;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
