<!--
  The Input page's connection pill + its tap popover: signal bars and the round-trip latency, with a
  plain-English quality rating (Good / Some lag / High latency), a sparkline of recent pings, how this
  phone reaches the PC (Wi-Fi / Tailscale direct / relayed / internet) and — when it's slow — the likely
  cause with a one-tap fix (try a direct Tailscale path, switch address in Connection settings, measure
  again).

  <ConnPill {link} />              <ConnPill {link} initialOpen />   (deep link `#/input?conn=1`)
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import SignalBars from './SignalBars.svelte';
  import { probeRoute, tryDirect, type PingResult, type RouteInfo } from './route';
  import type { IconName } from '$lib/ui/icons';
  import type { InputLink } from '../inputLink.svelte.js';

  interface Props {
    link: InputLink | null;
    /** open the popover on mount (deep link / screenshots) */
    initialOpen?: boolean;
  }
  let { link, initialOpen = false }: Props = $props();

  type Band = 'good' | 'fair' | 'poor';
  const bandOf = (ms: number): Band => (ms < 60 ? 'good' : ms < 150 ? 'fair' : 'poor');

  const status = $derived(link?.status ?? 'connecting');
  const rtt = $derived(status === 'live' ? (link?.rtt ?? null) : null);
  const band = $derived(rtt == null ? null : bandOf(rtt));
  const level = $derived(status !== 'live' ? 0 : band === 'good' ? 4 : band === 'fair' ? 3 : band === 'poor' ? 1 : 2);
  const tone = $derived(status === 'offline' ? 'bad' : band === 'good' ? 'good' : band === 'fair' ? 'warn' : band === 'poor' ? 'bad' : 'idle');
  const quality = $derived(
    status === 'connecting' ? 'Connecting…' : status === 'offline' ? 'Not connected' : band === 'good' ? 'Good' : band === 'fair' ? 'Some lag' : band === 'poor' ? 'High latency' : 'Measuring…',
  );

  const advice = $derived(
    status === 'connecting'
      ? 'Opening a low-latency link to your PC. Taps you make now are sent as soon as it’s up.'
      : status === 'offline'
        ? 'The live link to your PC dropped. Taps and keys still go through over HTTPS, just a little slower.'
        : band === 'good'
          ? 'The pointer and keys feel instant — nothing to do.'
          : band === 'fair'
            ? 'You may notice a slight delay when dragging. Moving closer to your Wi-Fi router or using a 5 GHz network helps.'
            : band === 'poor'
              ? 'The pointer will trail behind your finger. Make sure the phone and PC are on the same network, and pause big downloads or streams on either.'
              : 'Measuring the round trip to your PC…',
  );

  let open = $state(false);
  let root = $state<HTMLDivElement>();
  function toggle() {
    open = !open;
    haptic('light');
    if (open) onopen();
  }
  function outside(e: PointerEvent) {
    if (open && root && !root.contains(e.target as Node)) open = false;
  }

  // ---------------------------------------------------------------- route: why it's slow, and the fix
  let route = $state<RouteInfo | null>(null);
  let ping = $state<PingResult | null>(null);
  let pinging = $state(false);
  let measuring = $state(false);
  function onopen() {
    link?.probe();
    ping = null;
    probeRoute(!caps.known || caps.has('tailscale'))
      .then((r) => (route = r))
      .catch(() => {});
  }
  $effect(() => {
    if (initialOpen) {
      open = true;
      onopen();
    }
  });

  const slow = $derived(status === 'live' && (band === 'fair' || band === 'poor'));
  const relayed = $derived(route?.kind === 'tailscale' && !!route.relay && ping?.path !== 'direct');
  const path = $derived.by((): { icon: IconName; text: string } | null => {
    if (!route) return null;
    if (route.kind === 'lan') return { icon: 'wifi', text: 'Same network as the PC' };
    if (route.kind === 'remote') return { icon: 'globe', text: 'Over the internet' };
    if (ping?.path === 'direct') return { icon: 'tailscale', text: 'Tailscale · direct' };
    return { icon: 'tailscale', text: route.relay ? `Tailscale · relayed via ${route.relay.toUpperCase()}` : 'Tailscale · direct' };
  });
  /** the likely cause, when the link is slow */
  const cause = $derived.by(() => {
    if (!slow || !route) return null;
    if (route.kind === 'remote')
      return 'Your phone is reaching the PC over the internet, so every move makes a long round trip. On the same Wi-Fi, or over Tailscale, it’s a fraction of that.';
    if (relayed)
      return `Tailscale couldn’t connect your phone and PC directly, so taps detour through its ${route.relay!.toUpperCase()} relay server.`;
    if (route.kind === 'tailscale')
      return 'Tailscale has a direct path, so the delay is on one of the networks. If you’re near the PC, joining its Wi-Fi is fastest.';
    return null; // LAN: the generic Wi-Fi advice below covers it
  });

  async function direct() {
    if (!route?.peerId || pinging) return;
    pinging = true;
    haptic('light');
    try {
      ping = await tryDirect(route.peerId);
      haptic(ping.path === 'direct' ? 'success' : 'warning');
      link?.probe();
    } catch {
      ping = { latency_ms: null, path: 'timeout', relay: null };
      haptic('error');
    } finally {
      pinging = false;
    }
  }
  function measure() {
    haptic('light');
    measuring = true;
    link?.probe();
    setTimeout(() => (measuring = false), 900);
  }

  // sparkline of recent pings, scaled so 150 ms (the "high latency" line) sits at 75 % height
  const hist = $derived(link?.history ?? []);
  const scale = $derived(Math.max(200, ...hist));
</script>

<svelte:window onpointerdown={outside} onkeydown={(e) => e.key === 'Escape' && (open = false)} />

<div class="conn" bind:this={root}>
  <button
    type="button"
    class="pill {status}"
    class:alert={slow && band === 'poor'}
    aria-expanded={open}
    aria-haspopup="dialog"
    aria-label={`${rtt != null ? `Latency ${rtt} milliseconds, ${quality}.` : quality} ${slow ? 'See the cause and a fix' : 'Connection details'}`}
    onclick={toggle}
  >
    <SignalBars {level} {tone} busy={status === 'connecting' || (status === 'live' && rtt == null)} />
    {#if rtt != null}
      <span class="q">{quality}</span>
      <span class="ms metric {band}">{rtt} ms</span>
    {:else}
      <span class="q">{quality}</span>
    {/if}
    {#if slow || status === 'offline'}
      <!-- there's something to do about it: say so -->
      <span class="more" aria-hidden="true"><Icon name="chevron-down" size={12} stroke={2.6} /></span>
    {/if}
  </button>

  {#if open}
    <div class="pop" role="dialog" aria-label="Connection to your PC">
      <div class="head">
        <SignalBars {level} {tone} size={22} busy={status === 'connecting'} />
        <div class="ht">
          <strong>{quality}</strong>
          <span>{status === 'live' ? 'Latency · round trip to your PC' : status === 'offline' ? 'Using HTTPS fallback' : 'Live input link'}</span>
        </div>
        {#if rtt != null}<span class="big metric {band}">{rtt}<small> ms</small></span>{/if}
      </div>

      {#if status === 'live' && hist.length > 1}
        <div class="spark" aria-hidden="true">
          <i class="line" style:bottom="{(150 / scale) * 100}%"></i>
          <i class="line g" style:bottom="{(60 / scale) * 100}%"></i>
          {#each hist as h, i (i)}
            <span class="b {bandOf(h)}" style:height="{Math.max(6, (h / scale) * 100)}%"></span>
          {/each}
        </div>
        <div class="legend" aria-hidden="true">
          <span><i class="good"></i>Good &lt; 60 ms</span>
          <span><i class="fair"></i>Some lag</span>
          <span><i class="poor"></i>High &gt; 150 ms</span>
        </div>
      {/if}

      <p class="adv">{cause ?? advice}</p>

      {#if path && status !== 'connecting'}
        <div class="path" class:warn={slow && (route?.kind === 'remote' || relayed)}>
          <Icon name={path.icon} size={16} />
          <span>{path.text}</span>
          {#if route?.ip}<span class="ip metric">{route.ip}</span>{/if}
        </div>
      {/if}

      {#if ping && route?.kind === 'tailscale'}
        <p class="result {ping.path === 'direct' ? 'ok' : 'no'}" aria-live="polite">
          <Icon name={ping.path === 'direct' ? 'check-circle' : 'info'} size={15} />
          {#if ping.path === 'direct'}
            Direct path found{ping.latency_ms != null ? ` — ${Math.round(ping.latency_ms)} ms from the PC` : ''}.
          {:else if ping.path === 'timeout'}
            Couldn’t reach your phone over Tailscale just now.
          {:else}
            Still relayed — the two networks block direct UDP. Joining the PC’s Wi-Fi is the fix.
          {/if}
        </p>
      {/if}

      {#if status === 'offline'}
        <Button variant="tinted" full icon="refresh" label="Reconnect" onclick={() => (link?.reconnect(), haptic('light'))}>Reconnect</Button>
      {:else if slow}
        <div class="fixes">
          {#if relayed && route?.peerId}
            <Button variant="filled" full icon="tailscale" loading={pinging} onclick={direct}>Try a direct connection</Button>
          {/if}
          {#if route?.kind === 'remote' || (route?.kind === 'tailscale' && ping?.path !== 'direct')}
            <Button variant={route?.kind === 'remote' ? 'filled' : 'gray'} full icon="network" to="settings/connection" onclick={() => (open = false)}>
              Switch to LAN or Tailscale
            </Button>
          {/if}
          <Button variant={route?.kind === 'lan' || !route ? 'tinted' : 'plain'} full icon="refresh" loading={measuring} onclick={measure}>Measure again</Button>
        </div>
      {:else}
        <p class="fine"><Icon name="info" size={13} /> Measured every 8 s while this page is open.</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .conn {
    position: relative;
  }
  /* 32 pt visual pill (::before) inside a 44 pt hit target */
  .pill {
    appearance: none;
    border: 0;
    font: inherit;
    position: relative;
    isolation: isolate;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    margin: -6px 0;
    padding: 0 14px 0 12px;
    background: none;
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform var(--dur-press) var(--ease-out);
  }
  .pill::before {
    content: '';
    position: absolute;
    inset: 6px 0;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    z-index: -1;
  }
  .pill:active {
    transform: scale(0.97);
  }
  .pill:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
    border-radius: var(--r-pill);
  }
  .pill.offline .q {
    color: var(--bad);
  }
  .ms {
    color: var(--label-2);
    font-weight: var(--w-regular);
  }
  .ms.fair,
  .big.fair {
    color: var(--warn);
  }
  .ms.poor,
  .big.poor {
    color: var(--bad);
  }
  .ms.good,
  .big.good {
    color: var(--good);
  }

  .pop {
    position: absolute;
    z-index: 20;
    top: calc(100% + 10px);
    left: 0;
    width: min(320px, calc(100vw - 2 * var(--sp-4)));
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--material);
    -webkit-backdrop-filter: blur(24px) saturate(1.6);
    backdrop-filter: blur(24px) saturate(1.6);
    box-shadow: var(--shadow-pop);
    transform-origin: 24px 0;
    animation: pop var(--dur-spring-snappy) var(--spring-snappy);
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.85);
    }
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .ht {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  }
  .ht strong {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ht span {
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .big {
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    line-height: 1;
  }
  .big small {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .spark {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 3px;
    height: 44px;
    padding-top: 2px;
  }
  .spark .b {
    flex: 1;
    min-width: 0;
    border-radius: 2px;
    background: var(--good);
    opacity: 0.85;
  }
  .spark .b.fair {
    background: var(--warn);
  }
  .spark .b.poor {
    background: var(--bad);
  }
  .line {
    position: absolute;
    left: 0;
    right: 0;
    height: 0;
    border-top: 1px dashed var(--separator);
  }
  .legend {
    display: flex;
    gap: var(--sp-3);
    font-size: var(--fs-caption2);
    color: var(--label-2);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .legend i {
    width: 7px;
    height: 7px;
    border-radius: 2px;
    background: var(--good);
  }
  .legend i.fair {
    background: var(--warn);
  }
  .legend i.poor {
    background: var(--bad);
  }
  .adv {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label);
  }
  .fine {
    display: flex;
    align-items: center;
    gap: 5px;
    margin: 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .pill.alert::before {
    background: color-mix(in oklab, var(--bad) 14%, var(--fill-3));
  }
  .more {
    display: grid;
    place-items: center;
    margin-left: -2px;
    color: var(--label-2);
  }
  .path {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    padding: 0 var(--sp-3);
    border-radius: var(--r-control);
    background: var(--fill-3);
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium);
    color: var(--label);
  }
  .path :global(svg) {
    flex: none;
    color: var(--label-2);
  }
  .path.warn :global(svg) {
    color: var(--warn);
  }
  .path .ip {
    margin-left: auto;
    font-weight: var(--w-regular);
    color: var(--label-2);
  }
  .result {
    display: flex;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
  }
  .result :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .result.ok :global(svg) {
    color: var(--good);
  }
  .fixes {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  :global([data-motion='reduce']) .pop {
    animation: none;
  }
</style>
