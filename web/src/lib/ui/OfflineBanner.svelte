<!--
  OfflineBanner: self-contained "your PC is offline" strip. Drop it at the top of any page:

    <OfflineBanner />                 shows itself when hub.status is offline/reconnecting for > 4 s
    <OfflineBanner force />           always visible (demo/screenshots: home?offline=1)
    <OfflineBanner bind:offline />    also tells the page so it can dim its last-known stats
                                      (e.g. <div class:dim={offline}> … with opacity .55)

    <OfflineBanner lastSeen={ms} />   "Last seen" from the page's own source (Home: the last successful poll)

  Reads the PC name from session.info and "last seen" from hub.lastFrame (the last frame from the PC,
  frozen once the connection drops). The relative time is recomputed when the banner appears and every
  15 s, so it never reads "now" for a PC that has been gone for minutes. Actions:
    Wake PC → POST /relay/wake {}  (Wake-on-LAN through a relay on the LAN — BACKEND GAP, mocked)
    Retry   → hub.connect(true)
  Topics keep their cached values while offline, so whatever the page shows stays visible.
-->
<script lang="ts">
  import { slide } from 'svelte/transition';
  import Icon from './Icon.svelte';
  import Spinner from './Spinner.svelte';
  import { hub } from '$lib/core/live.svelte.js';
  import { session } from '$lib/core/session.svelte.js';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    /** show regardless of connection state (demos) */
    force?: boolean;
    /** grace period before showing, ms */
    grace?: number;
    /** bindable: true while the banner is showing */
    offline?: boolean;
    /** epoch ms the PC was last heard from (defaults to hub.lastFrame) */
    lastSeen?: number;
  }
  let { force = false, grace = 4000, offline = $bindable(false), lastSeen }: Props = $props();
  // forced demo while the hub is actually live: a stable "a few minutes ago" instead of the live frame clock
  const demoSeen = Date.now() - 3 * 60_000;

  const down = $derived(hub.status === 'offline' || hub.status === 'reconnecting');
  let pastGrace = $state(false);
  let now = $state(Date.now());

  $effect(() => {
    if (!down) {
      pastGrace = false;
      return;
    }
    const t = setTimeout(() => (pastGrace = true), grace);
    return () => clearTimeout(t);
  });
  const show = $derived(force || (down && pastGrace));
  $effect(() => {
    if (!show) return;
    now = Date.now();
    const t = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(t);
  });
  $effect(() => {
    offline = show;
  });

  const name = $derived(session.info?.name ?? 'Your PC');
  const seenAt = $derived(lastSeen || (force && hub.status === 'live' ? demoSeen : hub.lastFrame));
  // measured against a clock that's never behind the frame (a frame can land between ticks)
  const seen = $derived(seenAt ? ago(seenAt, Math.max(now, seenAt)) : null);

  let waking = $state<'idle' | 'busy' | 'sent'>('idle');
  let retrying = $state(false);

  async function wake() {
    if (waking === 'busy') return;
    haptic('medium');
    waking = 'busy';
    try {
      const r = await api.post<{ ok: boolean; eta_s?: number }>('/relay/wake', {});
      waking = 'sent';
      haptic('success');
      toast.success(`Wake signal sent${r?.eta_s ? ` · ready in ~${r.eta_s}s` : ''}`);
      setTimeout(() => hub.connect(true), 4000);
      setTimeout(() => (waking = 'idle'), 30_000);
    } catch (e) {
      waking = 'idle';
      haptic('error');
      toast.error(e);
    }
  }

  function retry() {
    haptic('light');
    retrying = true;
    hub.connect(true);
    setTimeout(() => (retrying = false), 1500);
  }
</script>

{#if show}
  <div class="ob" role="status" aria-live="polite" transition:slide={{ duration: settings.reducedMotion ? 0 : 260 }}>
    <span class="ico"><Icon name="wifi-off" size={18} /></span>
    <div class="txt">
      <strong>{name} is offline</strong>
      <span>{seen ? `Last seen ${seen}` : 'Not reachable'} · showing last known stats</span>
    </div>
    <div class="acts">
      <button class="btn primary" onclick={wake} disabled={waking === 'busy'} aria-label="Wake {name}">
        {#if waking === 'busy'}<Spinner size={14} />{:else}<Icon name={waking === 'sent' ? 'check' : 'power'} size={14} stroke={2.25} />{/if}
        <span>{waking === 'sent' ? 'Sent' : 'Wake PC'}</span>
      </button>
      <button class="btn" onclick={retry} aria-label="Retry connection">
        {#if retrying}<Spinner size={14} />{:else}<Icon name="refresh" size={14} stroke={2.25} />{/if}
        <span>Retry</span>
      </button>
    </div>
  </div>
{/if}

<style>
  .ob {
    display: grid;
    grid-template-columns: auto 1fr;
    grid-template-areas: 'ico txt' 'acts acts';
    align-items: center;
    gap: 10px 12px;
    padding: 12px 14px;
    margin-bottom: var(--gap, 12px);
    border-radius: var(--r-card, 20px);
    background: color-mix(in oklch, var(--warn) 13%, var(--surface));
    box-shadow: inset 0 0 0 0.5px color-mix(in oklch, var(--warn) 35%, transparent);
  }
  .ico {
    grid-area: ico;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    display: grid;
    place-items: center;
    color: var(--warn);
    background: color-mix(in oklch, var(--warn) 18%, transparent);
  }
  .txt {
    grid-area: txt;
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 1px;
  }
  .txt strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .txt span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .acts {
    grid-area: acts;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    border: 0;
    border-radius: 12px;
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    background: var(--fill);
    cursor: pointer;
    transition: transform var(--dur-press, 120ms) var(--ease-out);
  }
  .btn:active {
    transform: scale(0.97);
  }
  .btn.primary {
    color: oklch(0.22 0.04 70);
    background: var(--warn);
  }
  .btn:disabled {
    opacity: 0.6;
  }
  .btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .btn {
      transition: none;
    }
  }
  :global([data-motion='reduce']) .btn {
    transition: none;
  }
</style>
