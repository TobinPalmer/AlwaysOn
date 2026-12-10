<!--
  Camera sheet for scanning the pairing QR shown by the PC (`alwayson pair` on the PC, or another
  paired phone's "Add Device"). Native BarcodeDetector where available,
  jsQR otherwise (lazy). When the camera can't run (plain-HTTP LAN page, permission off, no camera)
  it explains why and how to pair anyway — the system Camera app opens the same link.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { haptic } from '$lib/core/haptics';
  import { transport } from '$lib/core/transport';
  import type { IconName } from '$lib/ui/icons';
  import { startScan, ScanError, type PairPayload, type ScanErrorKind } from './scanner';

  interface Props {
    open: boolean;
    onscan: (p: PairPayload) => void;
  }
  let { open = $bindable(false), onscan }: Props = $props();

  let video = $state<HTMLVideoElement>();
  let phase = $state<'starting' | 'scanning' | 'found' | 'error'>('starting');
  let err = $state<ScanErrorKind | null>(null);
  let other = $state(false);

  $effect(() => {
    if (!open || !video) return;
    const el = video;
    let stop: (() => void) | null = null;
    let cancelled = false;
    let otherTimer: ReturnType<typeof setTimeout> | undefined;
    phase = 'starting';
    err = null;
    other = false;
    startScan(el, {
      demo: transport().kind === 'mock',
      onCode: (p) => {
        phase = 'found';
        haptic('success');
        setTimeout(() => {
          open = false;
          onscan(p);
        }, 420);
      },
      onOther: () => {
        other = true;
        haptic('warning');
        clearTimeout(otherTimer);
        otherTimer = setTimeout(() => (other = false), 2400);
      },
    })
      .then((s) => {
        if (cancelled) return s();
        stop = s;
        if (phase === 'starting') phase = 'scanning';
      })
      .catch((e) => {
        if (cancelled) return;
        err = e instanceof ScanError ? e.kind : 'failed';
        phase = 'error';
        haptic('error');
      });
    return () => {
      cancelled = true;
      clearTimeout(otherTimer);
      stop?.();
    };
  });

  const HELP: Record<ScanErrorKind, { icon: IconName; title: string; body: string }> = {
    insecure: {
      icon: 'lock',
      title: 'Use the Camera app instead',
      body: 'Browsers only allow camera scanning on secure (HTTPS) pages. Point your iPhone’s Camera app at the QR code on your PC — it opens AlwaysOn with the code filled in.',
    },
    denied: {
      icon: 'camera-off',
      title: 'Camera access is off',
      body: 'Allow camera access for this site in Settings → Apps → Safari → Camera, then try again. Or point the Camera app at the QR code on your PC.',
    },
    nocamera: {
      icon: 'camera-off',
      title: 'No camera found',
      body: 'This device has no camera available. Type the 6‑digit code shown on your PC instead.',
    },
    unsupported: {
      icon: 'qr',
      title: 'Scanning isn’t supported here',
      body: 'This browser can’t scan QR codes. Point your Camera app at the code on your PC, or type the 6‑digit code.',
    },
    failed: {
      icon: 'warning',
      title: 'Couldn’t start the camera',
      body: 'Another app may be using it. Close it and try again, or type the 6‑digit code.',
    },
  };
  const help = $derived(err ? HELP[err] : null);

  function retry() {
    // re-run the effect by toggling the sheet's content key
    phase = 'starting';
    err = null;
    attempt++;
  }
  let attempt = $state(0);
</script>

<Sheet bind:open title="Scan Pairing Code" detents={['large']} surface="plain">
  <div class="scan">
    {#key attempt}
      <div class="finder" class:found={phase === 'found'} class:hidden={phase === 'error'}>
        <!-- svelte-ignore a11y_media_has_caption -->
        <video bind:this={video} playsinline muted autoplay aria-label="Camera preview"></video>
        <div class="veil" aria-hidden="true"></div>
        <div class="frame" aria-hidden="true">
          <span class="c tl"></span><span class="c tr"></span><span class="c bl"></span><span class="c br"></span>
          {#if phase === 'scanning'}<span class="line"></span>{/if}
          {#if phase === 'found'}
            <span class="ok"><Icon name="check" size={38} stroke={2.6} /></span>
          {/if}
        </div>
        {#if phase === 'starting'}
          <div class="starting"><Spinner size={22} /></div>
        {/if}
      </div>
    {/key}

    {#if phase === 'error' && help}
      <div class="help">
        <span class="hglyph"><Icon name={help.icon} size={30} /></span>
        <h3>{help.title}</h3>
        <p>{help.body}</p>
        <div class="hbtns">
          {#if err === 'denied' || err === 'failed'}
            <Button variant="tinted" icon="refresh" onclick={retry}>Try Again</Button>
          {/if}
          <Button variant="gray" icon="keyboard" onclick={() => (open = false)}>Type the Code</Button>
        </div>
      </div>
    {:else}
      <div class="caption" role="status" aria-live="polite">
        {#if phase === 'found'}
          <strong>Code found</strong>
          <span>Pairing…</span>
        {:else if other}
          <strong class="warn">That’s not an AlwaysOn code</strong>
          <span>Use the QR from <code>alwayson pair</code> on your PC, or Add Device on another paired phone.</span>
        {:else}
          <strong>Point at the pairing QR code</strong>
          <span>Run <code>alwayson pair</code> on your PC, or tap Add Device on a phone that’s already paired.</span>
        {/if}
      </div>
      <p class="fine">
        <Icon name="shield" size={13} stroke={2} />
        Scanned on this phone — the camera image never leaves it.
      </p>
    {/if}
  </div>
</Sheet>

<style>
  .scan {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-5);
    padding: var(--sp-2) 0 var(--sp-6);
  }
  .finder {
    position: relative;
    width: min(100%, 340px);
    aspect-ratio: 1;
    border-radius: 28px;
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: 0 0 0 0.5px var(--separator);
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  .finder.hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }
  .finder.found {
    transform: scale(0.97);
  }
  video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .veil {
    position: absolute;
    inset: 0;
    /* darken outside the target square */
    background: radial-gradient(closest-side, transparent 72%, oklch(0 0 0 / 0.45) 100%);
    pointer-events: none;
  }
  .frame {
    position: absolute;
    inset: 15%;
  }
  .c {
    position: absolute;
    width: 34px;
    height: 34px;
    border: 4px solid #fff;
    filter: drop-shadow(0 1px 3px oklch(0 0 0 / 0.4));
    transition: border-color var(--dur-ui) var(--ease-out);
  }
  .found .c {
    border-color: var(--good);
  }
  .tl {
    top: 0;
    left: 0;
    border-right: 0;
    border-bottom: 0;
    border-top-left-radius: 14px;
  }
  .tr {
    top: 0;
    right: 0;
    border-left: 0;
    border-bottom: 0;
    border-top-right-radius: 14px;
  }
  .bl {
    bottom: 0;
    left: 0;
    border-right: 0;
    border-top: 0;
    border-bottom-left-radius: 14px;
  }
  .br {
    bottom: 0;
    right: 0;
    border-left: 0;
    border-top: 0;
    border-bottom-right-radius: 14px;
  }
  .line {
    position: absolute;
    left: 8%;
    right: 8%;
    top: 0;
    height: 2px;
    border-radius: 1px;
    background: var(--accent);
    box-shadow: 0 0 14px 2px var(--accent);
    animation: sweep 2.2s var(--ease-in-out) infinite alternate;
  }
  @keyframes sweep {
    from {
      transform: translateY(6px);
    }
    to {
      transform: translateY(calc(min(340px, 100vw - 32px) * 0.7 - 8px));
    }
  }
  .ok {
    position: absolute;
    inset: 0;
    margin: auto;
    width: 76px;
    height: 76px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--good);
    color: #fff;
    animation: pop var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  @keyframes pop {
    from {
      transform: scale(0.4);
      opacity: 0;
    }
  }
  .starting {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: #fff;
  }
  .caption {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    text-align: center;
    max-width: 32ch;
    min-height: 64px;
  }
  .caption strong {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .caption strong.warn {
    color: var(--warn);
  }
  .caption span {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.35;
    text-wrap: balance;
  }
  .caption code {
    font-family: var(--font-mono);
    font-size: 0.9em;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--fill-3);
    color: var(--label);
  }
  .fine {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .help {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--sp-2);
    padding: var(--sp-8) var(--sp-4) 0;
    max-width: 36ch;
  }
  .hglyph {
    width: 68px;
    height: 68px;
    border-radius: 20px;
    display: grid;
    place-items: center;
    background: var(--fill-3);
    color: var(--label-2);
    margin-bottom: var(--sp-2);
  }
  .help h3 {
    margin: 0;
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .help p {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label-2);
    text-wrap: pretty;
  }
  .hbtns {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--sp-2);
    margin-top: var(--sp-4);
  }
  :global([data-motion='reduce']) .line,
  :global([data-motion='reduce']) .ok {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .line,
    .ok {
      animation: none;
    }
  }
</style>
