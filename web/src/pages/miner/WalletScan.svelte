<!--
  Camera sheet for scanning a wallet-address QR (exchange deposit page, wallet app "Receive" screen).
  Reuses the pairing scanner engine (BarcodeDetector, jsQR fallback). Accepts plain addresses and
  payment URIs (monero:4…?tx_amount=…), validates them for the coin, and hands the address back.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { haptic } from '$lib/core/haptics';
  import type { IconName } from '$lib/ui/icons';
  import { startScan, ScanError, type ScanErrorKind } from '../core/pair/scanner';
  import { walletError, walletFromQr } from './wallet';

  interface Props {
    open: boolean;
    coin: string;
    coinName: string;
    onscan: (address: string) => void;
  }
  let { open = $bindable(false), coin, coinName, onscan }: Props = $props();

  let video = $state<HTMLVideoElement>();
  let phase = $state<'starting' | 'scanning' | 'found' | 'error'>('starting');
  let err = $state<ScanErrorKind | null>(null);
  let wrong = $state<string | null>(null);
  let attempt = $state(0);

  $effect(() => {
    if (!open || !video) return;
    const el = video;
    let stop: (() => void) | null = null;
    let cancelled = false;
    let wrongTimer: ReturnType<typeof setTimeout> | undefined;
    phase = 'starting';
    err = null;
    wrong = null;
    const take = (raw: string) => {
      if (phase === 'found') return;
      const addr = walletFromQr(raw);
      const bad = walletError(coin, addr);
      if (bad) {
        wrong = bad;
        haptic('warning');
        clearTimeout(wrongTimer);
        wrongTimer = setTimeout(() => (wrong = null), 2800);
        return;
      }
      phase = 'found';
      haptic('success');
      stop?.();
      setTimeout(() => {
        open = false;
        onscan(addr);
      }, 420);
    };
    startScan(el, { onCode: (_p, raw) => take(raw), onOther: take })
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
      clearTimeout(wrongTimer);
      stop?.();
    };
  });

  const HELP: Record<ScanErrorKind, { icon: IconName; title: string; body: string }> = {
    insecure: { icon: 'lock', title: 'Camera Needs HTTPS', body: 'Browsers only allow the camera on secure pages. Copy the address in your wallet app and paste it instead.' },
    denied: { icon: 'camera-off', title: 'Camera Access Is Off', body: 'Allow camera access for this site in Settings → Apps → Safari → Camera, then try again.' },
    nocamera: { icon: 'camera-off', title: 'No Camera Found', body: 'This device has no camera available. Paste the address instead.' },
    unsupported: { icon: 'qr', title: 'Scanning Isn’t Supported Here', body: 'This browser can’t scan QR codes. Copy the address in your wallet app and paste it.' },
    failed: { icon: 'warning', title: 'Couldn’t Start the Camera', body: 'Another app may be using it. Close it and try again, or paste the address.' },
  };
  const help = $derived(err ? HELP[err] : null);
</script>

<Sheet bind:open title="Scan Wallet Address" subtitle={coinName} detents={['large']} surface="plain">
  <div class="scan">
    {#key attempt}
      <div class="finder" class:found={phase === 'found'} class:hidden={phase === 'error'}>
        <!-- svelte-ignore a11y_media_has_caption -->
        <video bind:this={video} playsinline muted autoplay aria-label="Camera preview"></video>
        <div class="frame" aria-hidden="true">
          <span class="c tl"></span><span class="c tr"></span><span class="c bl"></span><span class="c br"></span>
          {#if phase === 'found'}<span class="ok"><Icon name="check" size={38} stroke={2.6} /></span>{/if}
        </div>
        {#if phase === 'starting'}<div class="starting"><Spinner size={22} /></div>{/if}
      </div>
    {/key}

    {#if phase === 'error' && help}
      <div class="help">
        <span class="hglyph"><Icon name={help.icon} size={30} /></span>
        <h3>{help.title}</h3>
        <p>{help.body}</p>
        <div class="hbtns">
          {#if err === 'denied' || err === 'failed'}
            <Button variant="tinted" icon="refresh" onclick={() => attempt++}>Try Again</Button>
          {/if}
          <Button variant="gray" icon="edit" onclick={() => (open = false)}>Paste Instead</Button>
        </div>
      </div>
    {:else}
      <div class="caption" role="status" aria-live="polite">
        {#if phase === 'found'}
          <strong>Address Found</strong>
          <span>Checking it fits {coinName}…</span>
        {:else if wrong}
          <strong class="warn">Not a {coinName} Address</strong>
          <span>{wrong}</span>
        {:else}
          <strong>Point at the Wallet QR Code</strong>
          <span>Open Receive in your wallet app or exchange and hold the code inside the frame.</span>
        {/if}
      </div>
      <p class="fine"><Icon name="shield" size={13} stroke={2} /> Scanned on this phone — the image never leaves it.</p>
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
  .frame {
    position: absolute;
    inset: 15%;
  }
  .c {
    position: absolute;
    width: 34px;
    height: 34px;
    border: 4px solid #fff;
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
    max-width: 34ch;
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
  :global([data-motion='reduce']) .ok {
    animation: none;
  }
</style>
