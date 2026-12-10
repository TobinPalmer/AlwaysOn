<!--
  InviteSheet: pair a new device from this (already trusted) phone — no trip to the PC.
  POST /pair/invite → {code, expires_in, url} (backend gap; mocked). Shows the link as a QR code for
  the new device's camera, plus the 6-digit code to type on its pairing screen, with a live expiry.
  While open it polls GET /devices and celebrates when a new device appears.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import QrCode from './QrCode.svelte';
  import type { Invite, PairedDevice } from './devices';

  interface Props {
    open: boolean;
    pc?: string;
    known: string[];
    onjoined: (d: PairedDevice) => void;
  }
  let { open = $bindable(false), pc = 'your PC', known, onjoined }: Props = $props();

  let invite = $state<Invite | null>(null);
  let phase = $state<'loading' | 'ready' | 'expired' | 'unsupported' | 'error'>('loading');
  let errMsg = $state('');
  let expiresAt = $state(0);
  let ttl = $state(300);
  let now = $state(Date.now());
  let copied = $state(false);

  async function create() {
    phase = 'loading';
    copied = false;
    try {
      const r = await api.post<Invite>('/pair/invite', {});
      invite = r;
      ttl = r.expires_in || 300;
      now = Date.now();
      expiresAt = now + ttl * 1000;
      phase = 'ready';
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501)) phase = 'unsupported';
      else {
        phase = 'error';
        errMsg = e instanceof Error ? e.message : 'Something went wrong.';
      }
    }
  }

  $effect(() => {
    const o = open;
    untrack(() => (o ? create() : reset()));
  });
  function reset() {
    // closing without anyone using it: cancel the unused invite on the PC (DELETE /pair/invite)
    if (invite && phase === 'ready') api.del('/pair/invite').catch(() => {});
    invite = null;
    phase = 'loading';
  }

  // countdown
  $effect(() => {
    if (!open || phase !== 'ready') return;
    const t = setInterval(() => {
      now = Date.now();
      if (now >= expiresAt) {
        phase = 'expired';
        haptic('warning');
      }
    }, 250);
    return () => clearInterval(t);
  });

  // watch for the new device arriving
  $effect(() => {
    if (!open || phase !== 'ready') return;
    const seen = new Set(known);
    let alive = true;
    const t = setInterval(async () => {
      try {
        const r = await api.get<{ devices: PairedDevice[] }>('/devices', { retries: 0 });
        const fresh = alive ? r.devices.find((d) => !seen.has(d.id)) : undefined;
        if (fresh) {
          alive = false;
          haptic('success');
          toast.success(`${fresh.name} is paired`);
          invite = null;
          onjoined(fresh);
          open = false;
        }
      } catch {
        /* keep waiting */
      }
    }, 2500);
    return () => {
      alive = false;
      clearInterval(t);
    };
  });

  const left = $derived(Math.max(0, Math.ceil((expiresAt - now) / 1000)));
  const frac = $derived(phase === 'ready' ? Math.max(0, Math.min(1, (expiresAt - now) / (ttl * 1000))) : 0);
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const pretty = $derived(invite ? `${invite.code.slice(0, 3)} ${invite.code.slice(3)}` : '');

  async function share() {
    if (!invite) return;
    haptic('tick');
    const text = `Pair with ${pc} on AlwaysOn — code ${invite.code}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Pair with AlwaysOn', text, url: invite.url });
        return;
      }
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(invite.url);
      copied = true;
      toast.success('Pairing link copied');
      setTimeout(() => (copied = false), 2000);
    } catch {
      toast.error('Couldn’t copy the link');
    }
  }
</script>

<Sheet bind:open title="Add Device" subtitle="Pair without going to your PC" detents={['large']}>
  <div class="inv">
    <div class="qrbox" class:dim={phase !== 'ready'}>
      {#if invite && phase !== 'loading'}
        <QrCode value={invite.url} size={208} label="Pairing link for a new device" />
      {:else}
        <div class="qrph"><Spinner size={22} /></div>
      {/if}
      {#if phase === 'expired'}
        <div class="veil">
          <Icon name="clock" size={26} stroke={2} />
          <span>Code expired</span>
        </div>
      {/if}
    </div>

    {#if phase === 'unsupported'}
      <div class="msg">
        <strong>Your PC can’t make invites yet</strong>
        <span>Update AlwaysOn on {pc}, or run <code>alwayson pair</code> there to show a code.</span>
      </div>
    {:else if phase === 'error'}
      <div class="msg">
        <strong>Couldn’t create a code</strong>
        <span>{errMsg}</span>
      </div>
      <Button variant="tinted" icon="refresh" onclick={create}>Try Again</Button>
    {:else}
      <div class="codewrap">
        <span class="clabel">Or type this code</span>
        <span class="code num" class:muted={phase !== 'ready'} aria-label="Pairing code {invite?.code.split('').join(' ') ?? ''}">{pretty || '––– –––'}</span>
        <div class="timer" aria-live="polite">
          {#if phase === 'ready'}
            <span class="bar" aria-hidden="true"><span style="transform:scaleX({frac})"></span></span>
            <span class="tleft num">Expires in {fmt(left)}</span>
          {:else if phase === 'expired'}
            <span class="tleft">This code no longer works.</span>
          {:else}
            <span class="tleft">Creating a one-time code…</span>
          {/if}
        </div>
      </div>

      <div class="btns">
        {#if phase === 'expired'}
          <Button variant="filled" size="lg" full icon="refresh" onclick={create}>New Code</Button>
        {:else}
          <Button variant="gray" size="lg" icon={copied ? 'check' : 'share'} disabled={phase !== 'ready'} onclick={share}>Share Link</Button>
          <Button variant="gray" size="lg" icon="refresh" disabled={phase !== 'ready'} onclick={create}>New Code</Button>
        {/if}
      </div>

      {#if phase === 'ready'}
        <p class="wait"><Spinner size={13} /> Waiting for the new device…</p>
      {/if}
    {/if}

    <ol class="steps">
      <li><span class="n">1</span><span>On the new phone or tablet, point the <strong>Camera</strong> at this code — or open AlwaysOn and tap <strong>Scan QR Code</strong>.</span></li>
      <li><span class="n">2</span><span>It must be able to reach {pc}: same Wi‑Fi, or Tailscale.</span></li>
      <li><span class="n">3</span><span>The code works once and expires in {Math.round(ttl / 60)} minutes. Only share it with people you trust.</span></li>
    </ol>
  </div>
</Sheet>

<style>
  .inv {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-4);
    padding: var(--sp-2) 0 var(--sp-6);
  }
  .qrbox {
    position: relative;
    width: 232px;
    height: 232px;
    display: grid;
    place-items: center;
    border-radius: 24px;
    background: #fff;
    box-shadow:
      var(--shadow-card),
      0 0 0 0.5px var(--hairline);
    animation: rise 420ms var(--spring-snappy) both;
  }
  .qrbox > :global(svg) {
    transition: opacity 200ms var(--ease-out), filter 200ms var(--ease-out);
  }
  .qrbox.dim > :global(svg) {
    opacity: 0.18;
    filter: blur(2px);
  }
  .qrph {
    color: #666;
  }
  .veil {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: #3a3a3c;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .codewrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .clabel {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .code {
    font-family: var(--font-rounded);
    font-size: 40px;
    font-weight: var(--w-bold);
    letter-spacing: 0.06em;
    color: var(--label);
    user-select: all;
  }
  .code.muted {
    color: var(--label-4);
  }
  .timer {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    min-height: 32px;
  }
  .bar {
    width: 140px;
    height: 4px;
    border-radius: 2px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .bar > span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left center;
    transition: transform 250ms linear;
  }
  .tleft {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .btns {
    display: flex;
    gap: var(--sp-3);
    width: 100%;
    max-width: 360px;
  }
  .btns > :global(*) {
    flex: 1;
  }
  .wait {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .msg {
    display: flex;
    flex-direction: column;
    gap: 4px;
    text-align: center;
    max-width: 32ch;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .msg strong {
    font-size: var(--fs-headline);
    color: var(--label);
  }
  code {
    font-family: var(--font-mono);
    font-size: 0.92em;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--fill-3);
  }
  .steps {
    list-style: none;
    margin: var(--sp-2) 0 0;
    padding: var(--sp-4);
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    border-radius: var(--r-card);
    background: var(--fill-3);
  }
  .steps li {
    display: flex;
    gap: var(--sp-3);
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
  }
  .steps strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .n {
    flex: none;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-bold);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: scale(0.92);
    }
  }
  :global([data-motion='reduce']) .qrbox {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .qrbox {
      animation: none;
    }
  }
</style>
