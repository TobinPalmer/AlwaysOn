<!--
  Pair: first-run screen (public route, rendered outside the tab shell).
  - Shows which PC you're pairing with in a one-line pill ("ZEPHYRUS-G16 · 192.168.1.42", from public
    GET /health + the address in use) with the route as a caption beneath ("On your local network").
    No name from /health → "Enter the code shown on your PC" and no host line; a loopback address
    (dev, or the page opened on the PC itself) is never shown. "Enter address" covers Tailscale /
    remote setups (saved to settings.connection.remoteUrl).
  - "Ask My PC for a Code" is the filled primary action until digits are typed, then tinted.
  - Six digit cells over one real <input> (one-time-code autofill, paste, backspace all native);
    auto-submits at 6 digits. `#/pair?code=123456` (QR opened by the system Camera) confirms at once,
    and "Scan QR Code" scans in-app (BarcodeDetector → jsQR fallback).
  - The device name is editable before pairing; "Ask my PC for a code" → POST /pair/request → toast.
  - Success: the glyph flies to centre and morphs into a check, the PC's identity rises in, then the
    screen dissolves into Home.
  Params (design review): ?scan=1  ?address=1  ?help=1  ?preview=success
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { session, deviceName } from '$lib/core/session.svelte.js';
  import { computers } from '$lib/core/computers.svelte.js';
  import { api, ApiError, setToken } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import type { Info, PairConfirmResponse } from '$lib/types/core';
  import type { PageProps } from '$lib/router/routes';
  import { classify, NETWORK_LABEL, type Health } from './core/pair/devices';
  import ScanSheet from './core/pair/ScanSheet.svelte';
  import AddressSheet from './core/pair/AddressSheet.svelte';
  import PairSuccess from './core/pair/PairSuccess.svelte';
  import ToastIllustration from './core/pair/ToastIllustration.svelte';
  import type { PairPayload } from './core/pair/scanner';

  let { params }: PageProps = $props();

  const LEN = 6;
  const NAME_KEY = 'ao.pair.device';
  let code = $state('');
  let input = $state<HTMLInputElement>();
  let glyphEl = $state<HTMLElement>();
  let focused = $state(false);
  let busy = $state(false);
  let done = $state(false);
  let fromRect = $state<DOMRect | null>(null);
  let error = $state<string | null>(null);
  let shake = $state(0);

  let requestId = $state<string | undefined>(undefined);
  let requesting = $state(false);
  let expiresAt = $state(0);
  let now = $state(Date.now());

  let scanOpen = $state(false);
  let addrOpen = $state(false);
  let helpOpen = $state(false);

  // ------------------------------------------------------------------ device name
  const fallbackName = deviceName();
  let name = $state(loadName());
  function loadName() {
    try {
      return localStorage.getItem(NAME_KEY) || fallbackName;
    } catch {
      return fallbackName;
    }
  }
  const device = $derived(name.trim().slice(0, 40) || fallbackName);
  function saveName() {
    name = device;
    try {
      if (device === fallbackName) localStorage.removeItem(NAME_KEY);
      else localStorage.setItem(NAME_KEY, device);
    } catch {
      /* private mode */
    }
  }

  // ------------------------------------------------------------------ host discovery
  let health = $state<Health | null>(null);
  let hostState = $state<'loading' | 'ok' | 'error'>('loading');
  const remoteUrl = $derived.by(() => {
    const value = settings.current.connection?.remoteUrl ?? '';
    return value && value !== location.origin ? value : '';
  });

  // A shared hosted app is not an agent. Clear an old self-origin value from an earlier setup.
  $effect(() => {
    const value = settings.current.connection?.remoteUrl;
    if (value && value === location.origin) {
      const { remoteUrl: _drop, ...rest } = settings.current.connection ?? {};
      settings.set('connection', rest);
    }
  });

  async function probe() {
    hostState = 'loading';
    try {
      const h = await api.get<Health>(remoteUrl ? `${remoteUrl}/api/v1/health` : '/health', {
        target: remoteUrl ? { id: 'pair-probe', origin: remoteUrl, token: null } : undefined,
        retries: 1,
        timeoutMs: 5000,
      });
      health = h;
      hostState = h?.ok ? 'ok' : 'error';
    } catch {
      hostState = 'error';
    }
  }

  const isLoopback = (h: string) => !h || h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  const addr = $derived.by(() => {
    if (remoteUrl) {
      try {
        return new URL(remoteUrl).hostname;
      } catch {
        /* fall through */
      }
    }
    const h = location.hostname;
    if (!isLoopback(h) && health?.ok) return h;
    // served from localhost (dev / on the PC itself): only the agent's own LAN address is meaningful
    return health?.addr && !isLoopback(health.addr) ? health.addr : null;
  });
  const via = $derived.by(() => {
    const n = classify(addr);
    return n ? NETWORK_LABEL[n] : null;
  });
  const pcName = $derived(health?.hostname ?? health?.name ?? null);
  const viaCaption = $derived(
    !addr ? null : classify(addr) === 'lan' ? 'On your local network' : classify(addr) === 'tailscale' ? 'Over Tailscale, encrypted' : 'Over the internet',
  );

  onMount(() => {
    probe();
    if (params.scan) scanOpen = true;
    if (params.address) addrOpen = true;
    if (params.help) helpOpen = true;
    if (params.preview === 'success') {
      requestAnimationFrame(() => {
        fromRect = glyphEl?.getBoundingClientRect() ?? null;
        done = true;
      });
    }
  });

  // ------------------------------------------------------------------ code expiry
  const remaining = $derived(Math.max(0, Math.ceil((expiresAt - now) / 1000)));
  $effect(() => {
    if (!expiresAt) return;
    const t = setInterval(() => {
      now = Date.now();
      if (now >= expiresAt) {
        clearInterval(t);
        requestId = undefined;
      }
    }, 500);
    return () => clearInterval(t);
  });

  // QR / deep link: #/pair?code=123456
  $effect(() => {
    const c = (params.code ?? '').replace(/\D/g, '').slice(0, LEN);
    if (c.length === LEN) {
      code = c;
      submit();
    }
  });

  function onInput(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const v = el.value.replace(/\D/g, '').slice(0, LEN);
    el.value = v;
    if (v.length > code.length) haptic('tick');
    code = v;
    if (error) error = null;
    if (v.length === LEN) submit();
  }

  function message(e: unknown): string {
    if (e instanceof ApiError) {
      if (e.status === 401 || e.status === 403 || e.status === 400) return "That code didn't work. Check your PC and try again.";
      if (e.status === 429 || e.status === 409) return 'Too many tries. Wait a minute, then try again.';
      if (e.code === 'network' || e.code === 'timeout') return "Can't reach your PC. Make sure AlwaysOn is running.";
      return e.message;
    }
    return e instanceof Error ? e.message : 'Something went wrong.';
  }

  async function submit() {
    if (busy || done || code.length !== LEN) return;
    busy = true;
    error = null;
    input?.blur();
    try {
      // Same contract as session.confirm(), but we hold the pairing screen for the success moment
      // and only hand over to the app (session.boot) once it has played.
      if (remoteUrl) {
        const added = await computers.confirmPair(remoteUrl, code, requestId);
        computers.switchTo(added.id);
        saveName();
        fromRect = glyphEl?.getBoundingClientRect() ?? null;
        done = true;
        session.refresh().catch(() => {});
        return;
      }
      const res = await api.post<PairConfirmResponse>('/pair/confirm', { code, device, request_id: requestId });
      setToken(res.token);
      saveName();
      fromRect = glyphEl?.getBoundingClientRect() ?? null;
      done = true;
      session.refresh().catch(() => {});
    } catch (e) {
      error = message(e);
      haptic('error');
      shake++;
      code = '';
      if (input) input.value = '';
      requestAnimationFrame(() => input?.focus());
    } finally {
      busy = false;
    }
  }

  async function request() {
    if (requesting) return;
    requesting = true;
    error = null;
    saveName();
    try {
      const r = remoteUrl ? await computers.requestPair(remoteUrl) : await session.requestCode(device);
      requestId = r.request_id;
      now = Date.now();
      expiresAt = now + (r.expires_in || 120) * 1000;
      haptic('success');
      input?.focus();
    } catch (e) {
      error = message(e);
      haptic('error');
    } finally {
      requesting = false;
    }
  }

  function onScan(p: PairPayload) {
    code = p.code;
    if (input) input.value = p.code;
    submit();
  }

  function onAddress() {
    health = null;
    probe();
  }

  /** what the hero shows before /info answers: what /health told us */
  const heroInfo = $derived<Info | null>(
    session.info ??
      (health
        ? ({ name: health.name ?? health.hostname ?? 'your PC', hostname: health.hostname ?? health.name ?? '', os: 'windows', version: health.version ?? '', started: 0, caps: {} } as unknown as Info)
        : null),
  );

  const cells = $derived(Array.from({ length: LEN }, (_, i) => code[i] ?? ''));
  const caret = $derived(focused && !busy ? Math.min(code.length, LEN - 1) : -1);
  const fmtLeft = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
</script>

<div class="pair" class:done>
  <div class="top">
    <button class="host" class:err={hostState === 'error'} onclick={() => (addrOpen = true)} aria-label={hostState === 'ok' && pcName ? `Pairing with ${pcName}${addr ? ` at ${addr}` : ''}. Change PC address` : 'Change PC address'}>
      {#if hostState === 'loading'}
        <Spinner size={14} />
        <span class="ht">Looking for your PC…</span>
      {:else if hostState === 'error'}
        <span class="dot bad"></span>
        <span class="ht">{#if addr}Can’t reach <strong>{addr}</strong>{:else}Can’t reach your PC{/if}</span>
        <span class="hchange">Change</span>
      {:else if pcName}
        <span class="dot good"></span>
        <span class="ht"><strong>{pcName}</strong>{#if addr}<span class="hip">{` · ${addr}`}</span>{/if}</span>
        <Icon name="chevron-right" size={13} stroke={2.4} />
      {:else}
        <span class="dot good"></span>
        <span class="ht">Enter the code shown on your PC</span>
        <Icon name="chevron-right" size={13} stroke={2.4} />
      {/if}
    </button>
    {#if hostState === 'ok' && pcName && viaCaption}<p class="hcap">{viaCaption}</p>{/if}
  </div>

  <div class="content">
    <div class="glyph" aria-hidden="true" bind:this={glyphEl}>
      <span class="halo"></span>
      <span class="chip"><Icon name="laptop" size={34} /></span>
    </div>

    <h1>Pair with your PC</h1>
    <p class="lede">
      {#if requestId && remaining > 0}
        Your PC is showing a code now. Enter it below.
      {:else}
        Enter the 6‑digit code from your PC, or scan its QR code.
      {/if}
    </p>

    {#key shake}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="code" class:shake={shake > 0} class:busy onclick={() => input?.focus()}>
        <input
          bind:this={input}
          class="real"
          type="text"
          inputmode="numeric"
          pattern="[0-9]*"
          autocomplete="one-time-code"
          maxlength={LEN}
          aria-label="Pairing code"
          aria-invalid={error ? 'true' : undefined}
          disabled={busy || done}
          value={code}
          oninput={onInput}
          onfocus={() => (focused = true)}
          onblur={() => (focused = false)}
          onkeydown={(e) => e.key === 'Enter' && submit()}
        />
        {#each cells as c, i (i)}
          {#if i === 3}<span class="dash" aria-hidden="true"></span>{/if}
          <span class="cell" class:filled={c} class:caret={caret === i} class:err={!!error} aria-hidden="true">
            {#if c}<span class="digit">{c}</span>{/if}
          </span>
        {/each}
      </div>
    {/key}

    <div class="status" role="status" aria-live="polite">
      {#if busy}
        <Spinner size={16} /> <span>Pairing…</span>
      {:else if error}
        <span class="err-text">{error}</span>
      {:else if requestId && remaining > 0}
        <span class="muted">Code expires in <span class="mono">{fmtLeft(remaining)}</span></span>
      {:else}
        <button class="scan" onclick={() => (scanOpen = true)} disabled={done}>
          <Icon name="scan" size={18} stroke={2} />
          Scan QR Code
        </button>
      {/if}
    </div>
  </div>

  <div class="actions">
    <label class="name surface">
      <span class="nchip"><Icon name="phone" size={18} stroke={2} /></span>
      <span class="ncol">
        <span class="nlabel">Pairing as</span>
        <input
          class="ninput"
          type="text"
          bind:value={name}
          maxlength={40}
          autocomplete="off"
          autocapitalize="words"
          enterkeyhint="done"
          aria-label="Device name"
          placeholder={fallbackName}
          onblur={saveName}
          onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        />
      </span>
      <Icon name="pencil" size={16} />
    </label>
    <Button variant={code.length ? 'tinted' : 'filled'} size="lg" full icon="send" loading={requesting} disabled={busy || done} onclick={request}>
      {requestId && remaining > 0 ? 'Send a New Code' : 'Ask My PC for a Code'}
    </Button>
  </div>

  <section class="trust" aria-label="About pairing">
    <div class="trow">
      <span class="ticon good"><Icon name="shield" size={17} stroke={2} /></span>
      <span class="ttext">
        <strong>Direct to your PC</strong>
        <span>This phone talks straight to {pcName ?? 'your PC'} over your network — or Tailscale, encrypted end to end. No cloud account, no relay.</span>
      </span>
    </div>
    <div class="trow">
      <span class="ticon accent"><Icon name="key" size={17} stroke={2} /></span>
      <span class="ttext">
        <strong>A key only this phone holds</strong>
        <span>Pairing gives {device} its own private token. Your PC keeps only a fingerprint of it.</span>
      </span>
    </div>
    <div class="trow">
      <span class="ticon neutral"><Icon name="devices" size={17} stroke={2} /></span>
      <span class="ttext">
        <strong>Revoke anytime</strong>
        <span>Remove this phone in Settings → Devices on any paired device, and it’s signed out instantly.</span>
      </span>
    </div>
  </section>

  <section class="help surface" class:open={helpOpen}>
    <button class="hbtn" aria-expanded={helpOpen} aria-controls="pair-help" onclick={() => ((helpOpen = !helpOpen), haptic('tick'))}>
      <Icon name="info" size={18} />
      <span>Where do I find the code?</span>
      <span class="hchev"><Icon name="chevron-down" size={16} stroke={2.4} /></span>
    </button>
    <div class="hbody" id="pair-help">
      <div class="hinner">
        <ToastIllustration {device} />
      </div>
    </div>
  </section>

  <p class="remote">
    Using Tailscale or away from home?
    <button class="link" onclick={() => (addrOpen = true)}>Enter Address</button>
  </p>
</div>

{#if done}
  <PairSuccess
    from={fromRect}
    {device}
    info={heroInfo}
    {via}
    hold={params.preview === 'success'}
    ondone={() => session.boot()}
    action={{ label: session.state === 'paired' ? 'Done' : 'Open Home', onclick: () => (session.state !== 'paired' ? session.boot() : nav.depth > 0 ? nav.back() : nav.tab('home')) }}
  />
{/if}

<ScanSheet bind:open={scanOpen} onscan={onScan} />
<AddressSheet bind:open={addrOpen} onsave={onAddress} />

<style>
  .pair {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: calc(var(--safe-top) + var(--sp-3)) var(--margin) calc(var(--safe-bottom) + var(--sp-6));
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .pair > * {
    width: 100%;
    max-width: 420px;
  }

  /* ---------------------------------------------------------------- host pill */
  .top {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-height: 52px;
  }
  .host {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    max-width: 100%;
    min-height: 40px;
    padding: 0 14px 0 12px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow: var(--shadow-card), 0 0 0 0.5px var(--hairline);
    color: var(--label-3);
    font: inherit;
    text-align: left;
    cursor: pointer;
    animation: fade-down 500ms var(--ease-out) both;
  }
  .host:active {
    transform: scale(var(--press-scale));
  }
  .ht {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: var(--fs-footnote);
    line-height: 1.25;
    color: var(--label-2);
  }
  .ht strong {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .hip {
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .hcap {
    margin: 6px 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    animation: fade-down 500ms var(--ease-out) 80ms both;
  }
  .hchange {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .dot.good {
    background: var(--good);
    box-shadow: 0 0 0 3px var(--good-bg);
  }
  .dot.bad {
    background: var(--bad);
    box-shadow: 0 0 0 3px var(--bad-bg);
  }
  @keyframes fade-down {
    from {
      opacity: 0;
      transform: translateY(-6px);
    }
  }

  /* ---------------------------------------------------------------- form */
  .content {
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: var(--sp-3);
    padding: var(--sp-6) 0 var(--sp-2);
  }
  .glyph {
    position: relative;
    width: 84px;
    height: 84px;
    display: grid;
    place-items: center;
    margin-bottom: var(--sp-3);
  }
  .done .glyph {
    visibility: hidden; /* it lives on in the success overlay */
  }
  .chip {
    position: relative;
    width: 84px;
    height: 84px;
    border-radius: 24px;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: var(--shadow-card);
  }
  .halo {
    position: absolute;
    inset: 0;
    border-radius: 28px;
    background: var(--accent-soft);
    animation: halo 2.8s var(--ease-out) infinite;
  }
  @keyframes halo {
    0% {
      transform: scale(1);
      opacity: 0.9;
    }
    70%,
    100% {
      transform: scale(1.55);
      opacity: 0;
    }
  }

  h1 {
    margin: 0;
    font-size: var(--fs-title1);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
  }
  .lede {
    margin: 0 0 var(--sp-4);
    max-width: 30ch;
    font-size: var(--fs-body);
    line-height: 1.4;
    color: var(--label-2);
    text-wrap: balance;
  }

  .code {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    cursor: text;
  }
  .real {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    border: 0;
    padding: 0;
    font-size: 16px; /* no iOS zoom */
    color: transparent;
    caret-color: transparent;
    background: transparent;
    z-index: 1;
  }
  .cell {
    width: 46px;
    height: 58px;
    border-radius: var(--r-control);
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--separator);
    display: grid;
    place-items: center;
    transition:
      box-shadow var(--dur-fast) var(--ease-out),
      transform var(--dur-fast) var(--ease-out);
  }
  .cell.caret {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .cell.caret:not(.filled)::after {
    content: '';
    width: 2px;
    height: 26px;
    border-radius: 1px;
    background: var(--accent);
    animation: blink 1.1s steps(1) infinite;
  }
  .cell.err {
    box-shadow: inset 0 0 0 1px var(--bad);
  }
  .digit {
    font-family: var(--font-rounded);
    font-size: 28px;
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    color: var(--label);
    animation: pop var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  .dash {
    width: 10px;
    height: 2px;
    border-radius: 1px;
    background: var(--label-3);
  }
  .code.busy .cell {
    opacity: 0.6;
  }
  .shake {
    animation: shake 420ms var(--ease-out);
  }
  @keyframes shake {
    0%, 100% { transform: translateX(0); }
    20% { transform: translateX(-10px); }
    40% { transform: translateX(9px); }
    60% { transform: translateX(-6px); }
    80% { transform: translateX(3px); }
  }
  @keyframes blink {
    50% { opacity: 0; }
  }
  @keyframes pop {
    from { transform: scale(0.6); opacity: 0; }
    to { transform: scale(1); opacity: 1; }
  }

  .status {
    min-height: 48px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    max-width: 32ch;
  }
  .scan {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 40px;
    padding: 0 16px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    cursor: pointer;
    transition: transform var(--dur-press) var(--ease-out);
  }
  .scan:active {
    transform: scale(var(--press-scale));
  }
  .err-text {
    color: var(--bad);
  }
  .muted {
    color: var(--label-2);
  }
  .mono {
    font-variant-numeric: tabular-nums;
    font-weight: var(--w-semibold);
    color: var(--label);
  }

  /* ---------------------------------------------------------------- name + ask */
  .actions {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
  }
  .name {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 60px;
    padding: 8px var(--sp-4) 8px var(--sp-3);
    border-radius: var(--r-card);
    color: var(--label-3);
    cursor: text;
    transition: box-shadow var(--dur-fast) var(--ease-out);
  }
  .name:focus-within {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .nchip {
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
  }
  .ncol {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .nlabel {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .ninput {
    width: 100%;
    border: 0;
    outline: 0;
    padding: 0;
    background: transparent;
    font: inherit;
    font-size: 17px;
    font-weight: var(--w-semibold);
    color: var(--label);
  }

  /* ---------------------------------------------------------------- trust + help */
  .trust {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    margin-top: var(--sp-8);
    padding: 0 var(--sp-2);
  }
  .trow {
    display: flex;
    gap: var(--sp-3);
    text-align: left;
  }
  .ticon {
    flex: none;
    width: 32px;
    height: 32px;
    border-radius: 10px;
    display: grid;
    place-items: center;
  }
  .ticon.good {
    background: var(--good-bg);
    color: var(--good);
  }
  .ticon.accent {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .ticon.neutral {
    background: var(--fill-3);
    color: var(--label-2);
  }
  .ttext {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
  }
  .ttext strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }

  .help {
    margin-top: var(--sp-6);
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .hbtn {
    width: 100%;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 0 var(--sp-4);
    border: 0;
    background: transparent;
    font: inherit;
    font-size: var(--fs-body);
    color: var(--label);
    text-align: left;
    cursor: pointer;
  }
  .hbtn > :global(svg:first-child) {
    color: var(--accent);
  }
  .hbtn > span:nth-child(2) {
    flex: 1;
  }
  .hchev {
    display: grid;
    color: var(--label-3);
    transition: transform var(--dur-ui) var(--ease-out);
  }
  .open .hchev {
    transform: rotate(180deg);
  }
  .hbody {
    display: grid;
    grid-template-rows: 0fr;
    transition: grid-template-rows var(--dur-sheet) var(--ease-sheet);
  }
  .open .hbody {
    grid-template-rows: 1fr;
  }
  .hinner {
    min-height: 0;
    overflow: hidden;
    padding: 0 var(--sp-4);
  }
  .open .hinner {
    padding-bottom: var(--sp-4);
  }

  .remote {
    margin: var(--sp-6) 0 0;
    text-align: center;
    font-size: var(--fs-footnote);
    line-height: 1.5;
    color: var(--label-3);
  }
  .link {
    border: 0;
    padding: 4px 2px;
    background: none;
    font: inherit;
    font-weight: var(--w-semibold);
    color: var(--accent);
    cursor: pointer;
  }

  .pair.done > :not(.content) {
    opacity: 0;
    transition: opacity 200ms var(--ease-out);
  }

  /* reduced motion: the in-app setting and the OS preference (first run, before settings exist) */
  :global([data-motion='reduce']) .halo,
  :global([data-motion='reduce']) .digit,
  :global([data-motion='reduce']) .shake,
  :global([data-motion='reduce']) .host,
  :global([data-motion='reduce']) .cell.caret:not(.filled)::after {
    animation: none;
  }
  :global([data-motion='reduce']) .hbody,
  :global([data-motion='reduce']) .hchev {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .halo,
    .digit,
    .shake,
    .host,
    .cell.caret:not(.filled)::after {
      animation: none;
    }
    .hbody,
    .hchev {
      transition: none;
    }
  }
  @media (max-width: 360px) {
    .cell {
      width: 40px;
      height: 52px;
    }
  }
</style>
