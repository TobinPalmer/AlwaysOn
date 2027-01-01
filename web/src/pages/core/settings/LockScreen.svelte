<!--
  App lock overlay. Mounted once on <body> by armLock() (see lock.svelte.ts) and shown while
  `lock.locked`; the app root is made inert underneath so nothing is focusable or readable.
  Tries Face ID after a brief foreground check. Tapping the button starts verification immediately.
  `preview` renders it inline for Settings › Face ID & Security (?preview=lock) without locking.
-->
<script lang="ts">
  import { fade, scale } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { haptic } from '$lib/core/haptics';
  import { session } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { biometricName, lock, unlock, disarmLock } from './lock.svelte.js';

  interface Props {
    preview?: boolean;
    onclose?: () => void;
  }
  let { preview = false, onclose }: Props = $props();

  const shown = $derived(preview || lock.locked);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let confirmUnpair = $state(false);
  const dur = $derived(settings.reducedMotion ? 0 : 220);

  async function tryUnlock(signal?: AbortSignal) {
    if (busy) return;
    if (preview) {
      busy = true;
      await new Promise((r) => setTimeout(r, 700));
      busy = false;
      haptic('success');
      onclose?.();
      return;
    }
    busy = true;
    error = null;
    const err = await unlock(signal);
    busy = false;
    if (err === undefined) return;
    if (err) {
      // a refused auto-prompt (no user gesture yet) isn't an error: the button is right there
      if (signal && err.includes('cancelled')) return;
      error = err;
      haptic('error');
    } else {
      haptic('success');
    }
  }

  // A notification can briefly foreground the PWA on its way to another screen.
  const FOREGROUND_DELAY_MS = 10;
  $effect(() => {
    if (!shown) {
      error = null;
      confirmUnpair = false;
    }
    if (!shown || preview) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    let prompted = false;
    let pageHidden = false;
    let disposed = false;

    function schedule() {
      if (disposed || pageHidden || document.visibilityState !== 'visible' || prompted || request || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (pageHidden || document.visibilityState !== 'visible' || busy) return;
        prompted = true;
        const controller = new AbortController();
        request = controller;
        void tryUnlock(controller.signal).finally(() => {
          request = undefined;
          if (controller.signal.aborted) schedule();
        });
      }, FOREGROUND_DELAY_MS);
    }

    function cancel() {
      clearTimeout(timer);
      timer = undefined;
      prompted = false;
      request?.abort();
    }

    function onVisibility() {
      if (document.visibilityState === 'visible') schedule();
      else cancel();
    }
    function onPageHide() {
      pageHidden = true;
      cancel();
    }
    function onPageShow() {
      pageHidden = false;
      schedule();
    }

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    schedule();
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      cancel();
    };
  });

  async function unpair() {
    disarmLock();
    settings.patch('security', { lock: false, credentialId: undefined, credentialHost: undefined });
    await session.logout();
  }
</script>

{#if shown}
  <div class="lock" class:preview role="dialog" aria-modal="true" aria-labelledby="lock-title" transition:fade={{ duration: dur }}>
    <div class="body" in:scale={{ start: 0.96, duration: dur }}>
      <span class="glyph" aria-hidden="true"><Icon name="lock" size={30} stroke={1.8} /></span>
      <h1 id="lock-title">AlwaysOn is Locked</h1>
      <p class="sub">{session.info?.name ?? 'Your PC'} stays hidden until you unlock.</p>
    </div>

    <div class="cta">
      <Pressable class="fid" label={`Unlock with ${biometricName}`} haptic="light" onclick={() => tryUnlock()} disabled={busy}>
        {#if busy}<Spinner size={28} />{:else}<Icon name="face-id" size={44} stroke={1.5} />{/if}
      </Pressable>
      <span class="hint">{busy ? `Looking for ${biometricName}…` : `Unlock with ${biometricName}`}</span>
      <p class="err" role="alert">{error ?? ''}</p>
    </div>

    <div class="foot">
      {#if preview}
        <Pressable class="link" haptic="tick" onclick={() => onclose?.()}>Close Preview</Pressable>
      {:else if confirmUnpair}
        <p class="warn">Unpairing removes this phone from {session.info?.name ?? 'your PC'}. You’ll need a new pairing code.</p>
        <div class="row">
          <Pressable class="link" onclick={() => (confirmUnpair = false)}>Cancel</Pressable>
          <Pressable class="link bad" haptic="warning" onclick={unpair}>Unpair</Pressable>
        </div>
      {:else}
        <Pressable class="link" onclick={() => (confirmUnpair = true)}>Can’t use {biometricName}?</Pressable>
      {/if}
    </div>
  </div>
{/if}

<style>
  .lock {
    position: fixed;
    inset: 0;
    z-index: 1000;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    padding: max(var(--safe-top), calc(var(--inset-top) + 18vh)) var(--sp-6) calc(env(safe-area-inset-bottom) + var(--sp-6));
    background: var(--bg);
    color: var(--label);
    text-align: center;
  }
  .lock.preview {
    z-index: var(--z-command);
  }
  .body {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
  }
  .glyph {
    width: 64px;
    height: 64px;
    border-radius: 20px;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    margin-bottom: var(--sp-3);
  }
  h1 {
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
  }
  .sub {
    color: var(--label-2);
    font-size: var(--fs-subhead);
    max-width: 30ch;
  }
  .cta {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
  }
  .cta :global(.fid) {
    width: 88px;
    height: 88px;
    border-radius: 50%;
    display: grid !important;
    place-items: center;
    color: var(--accent);
    background: var(--surface);
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 0.5px var(--separator);
  }
  .hint {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .err {
    min-height: 2.6em;
    max-width: 30ch;
    font-size: var(--fs-footnote);
    color: var(--bad);
  }
  .foot {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
    min-height: 44px;
  }
  .foot :global(.link) {
    min-height: 44px;
    padding: 0 var(--sp-4);
    display: inline-flex !important;
    align-items: center;
    color: var(--accent);
    font-size: var(--fs-body);
  }
  .foot :global(.link.bad) {
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .warn {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    max-width: 32ch;
  }
  .row {
    display: flex;
    gap: var(--sp-4);
  }
</style>
