<!--
  Pair: first-run screen (public route, rendered outside the tab shell).
  Six digit cells over one real <input> (one-time-code autofill, paste, backspace all native).
  Auto-submits at 6 digits; `#/pair?code=123456` (QR from the PC) confirms immediately.
  "Ask my PC for a code" → POST /pair/request → PC shows a toast with the code.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { session, deviceName } from '$lib/core/session.svelte';
  import { ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const LEN = 6;
  let code = $state('');
  let input = $state<HTMLInputElement>();
  let focused = $state(false);
  let busy = $state(false);
  let done = $state(false);
  let error = $state<string | null>(null);
  let shake = $state(0);

  let requestId = $state<string | undefined>(undefined);
  let requesting = $state(false);
  let expiresAt = $state(0);
  let now = $state(Date.now());

  const remaining = $derived(Math.max(0, Math.ceil((expiresAt - now) / 1000)));
  const device = deviceName();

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
      if (e.status === 429) return 'Too many tries. Wait a minute, then try again.';
      if (e.code === 'network' || e.code === 'timeout') return "Can't reach your PC. Make sure AlwaysOn is running.";
      return e.message;
    }
    return e instanceof Error ? e.message : 'Something went wrong.';
  }

  async function submit() {
    if (busy || code.length !== LEN) return;
    busy = true;
    error = null;
    input?.blur();
    try {
      await session.confirm(code, device, requestId);
      done = true;
      haptic('success');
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
    try {
      const r = await session.requestCode(device);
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

  const cells = $derived(Array.from({ length: LEN }, (_, i) => code[i] ?? ''));
  const caret = $derived(focused && !busy ? Math.min(code.length, LEN - 1) : -1);
  const fmtLeft = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
</script>

<div class="pair">
  <div class="content">
    <div class="glyph" class:done aria-hidden="true">
      <span class="halo"></span>
      <span class="chip">
        <Icon name={done ? 'check' : 'laptop'} size={34} />
      </span>
    </div>

    <h1>{done ? 'Paired' : 'Pair with your PC'}</h1>
    <p class="lede">
      {#if requestId && remaining > 0}
        Your PC is showing a code now. Enter it below.
      {:else}
        Open AlwaysOn on your PC and enter the 6‑digit code from its tray menu.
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
      {/if}
    </div>
  </div>

  <div class="actions">
    <Button variant="tinted" size="lg" full icon="send" loading={requesting} disabled={busy || done} onclick={request}>
      {requestId && remaining > 0 ? 'Send a New Code' : 'Ask My PC for a Code'}
    </Button>
    <p class="fine">
      Pairing as <strong>{device}</strong>. Your phone stays signed in until you remove it in Settings.
    </p>
  </div>
</div>

<style>
  .pair {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    padding: calc(var(--safe-top) + var(--sp-8)) var(--margin) calc(var(--safe-bottom) + var(--sp-5));
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .content {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: var(--sp-3);
    max-width: 420px;
    width: 100%;
    margin: 0 auto;
  }

  .glyph {
    position: relative;
    width: 84px;
    height: 84px;
    display: grid;
    place-items: center;
    margin-bottom: var(--sp-4);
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
    transition: background var(--dur-ui) var(--ease-out);
  }
  .glyph.done .chip {
    background: var(--good);
  }
  .halo {
    position: absolute;
    inset: 0;
    border-radius: 28px;
    background: var(--accent-soft);
    animation: halo 2.8s var(--ease-out) infinite;
  }
  .glyph.done .halo {
    animation: none;
    opacity: 0;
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
    margin: 0 0 var(--sp-5);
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
    min-height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    max-width: 32ch;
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

  .actions {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    max-width: 420px;
    width: 100%;
    margin: var(--sp-6) auto 0;
  }
  .fine {
    margin: 0;
    text-align: center;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-3);
  }
  .fine strong {
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }

  :global([data-motion='reduce']) .halo,
  :global([data-motion='reduce']) .digit,
  :global([data-motion='reduce']) .shake {
    animation: none;
  }
  @media (max-width: 360px) {
    .cell {
      width: 40px;
      height: 52px;
    }
  }
</style>
