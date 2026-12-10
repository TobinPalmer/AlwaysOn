<!--
  Add Computer: find AlwaysOn on the tailnet (peers of every reachable paired computer that answer
  GET /health) or type an address, then pair from the phone: POST {url}/pair/request makes that
  computer show a 6-digit code, POST {url}/pair/confirm trades it for a token stored with that
  computer only. A code printed by `alwayson pair` works too ("I have a code"), and
  `?pair=<url>&code=<code>` links open straight into the code step (auto-confirming a full code).
-->
<script lang="ts">
  import { tick, untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ComputerGlyph from './ComputerGlyph.svelte';
  import { computers, normalizeUrl, platformName, type Candidate, type Computer, type Health } from '$lib/core/computers.svelte.js';
  import { ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';

  const LEN = 6;
  type Step = 'find' | 'code' | 'done';

  let open = $state(false);
  let step = $state<Step>('find');
  let scanning = $state(false);
  let found = $state<Candidate[]>([]);
  let manual = $state('');
  let connecting = $state<string | null>(null); // url being contacted
  let findError = $state<string | null>(null);

  // code step
  let url = $state('');
  let who = $state<{ name: string; platform?: string } | null>(null);
  let requestId = $state<string | undefined>();
  let codeOrigin = $state<'request' | 'cli'>('request');
  let code = $state('');
  let busy = $state(false);
  let codeError = $state<string | null>(null);
  let shake = $state(0);
  let input = $state<HTMLInputElement>();
  let focused = $state(false);
  let added = $state<Computer | null>(null);

  // computers.adding drives the sheet (sidebar, overview, card "Pair Again", ?pair= links)
  $effect(() => {
    const a = computers.adding;
    untrack(() => {
      if (!a) {
        open = false;
        return;
      }
      if (open) return;
      reset();
      open = true;
      if (a.url) {
        const u = normalizeUrl(a.url);
        if (u) {
          if (a.code) void enterCode(u, 'cli', a.code);
          else void connect(u);
          return;
        }
        manual = a.url;
      }
      void scan();
    });
  });
  // however the sheet goes away (swipe, close button, Not Now), the request is over
  let wasOpen = false;
  $effect(() => {
    if (open) wasOpen = true;
    else if (wasOpen) {
      wasOpen = false;
      untrack(() => (computers.adding = null));
    }
  });

  function reset() {
    step = 'find';
    found = [];
    manual = '';
    connecting = null;
    findError = null;
    url = '';
    who = null;
    requestId = undefined;
    code = '';
    codeError = null;
    busy = false;
    added = null;
  }

  async function scan() {
    scanning = true;
    try {
      found = await computers.discover();
    } catch {
      found = [];
    } finally {
      scanning = false;
    }
  }

  function friendly(e: unknown, host: string): string {
    const err = e as ApiError;
    if (err instanceof ApiError) {
      if (err.status === 429) return `${host} is getting too many pairing requests. Wait a minute and try again.`;
      if (err.code === 'timeout') return `${host} took too long to answer.`;
      if (err.status && err.message) return err.message;
    }
    return `Couldn’t reach ${host}. Make sure AlwaysOn is running there and it’s shared on your tailnet (tailscale serve).`;
  }

  async function identify(u: string): Promise<Health> {
    return computers.probe(u, 6000);
  }

  /** Probe, then ask that computer to show a code. */
  async function connect(u: string, known?: Candidate) {
    if (connecting) return;
    connecting = u;
    findError = null;
    const host = new URL(u).host;
    try {
      const h = known ? ({ ok: true, name: known.name, platform: known.platform, machine_id: known.machineId } as Health) : await identify(u);
      const r = await computers.requestPair(u);
      haptic('success');
      url = u;
      who = { name: h.name || host.split('.')[0], platform: h.platform };
      requestId = r.request_id;
      codeOrigin = 'request';
      step = 'code';
      await focusCode();
    } catch (e) {
      haptic('error');
      findError = friendly(e, host);
    } finally {
      connecting = null;
    }
  }

  /** Straight to the code step (a code from `alwayson pair`, or a ?pair=&code= link). */
  async function enterCode(u: string, origin: 'cli' | 'request', initial = '') {
    url = u;
    codeOrigin = origin;
    requestId = undefined;
    step = 'code';
    const h = await identify(u).catch(() => null);
    who = { name: h?.name || new URL(u).host.split('.')[0], platform: h?.platform };
    code = initial.replace(/\D/g, '').slice(0, LEN);
    if (code.length === LEN) void submit();
    else await focusCode();
  }

  async function focusCode() {
    await tick();
    setTimeout(() => input?.focus({ preventScroll: true }), 350);
  }

  function useManual(withCode: boolean) {
    const u = normalizeUrl(manual);
    if (!u) {
      haptic('error');
      findError = 'Enter an address like macbook.your-tailnet.ts.net';
      return;
    }
    if (withCode) void enterCode(u, 'cli');
    else void connect(u);
  }

  function onInput(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const v = el.value.replace(/\D/g, '').slice(0, LEN);
    el.value = v;
    if (v.length > code.length) haptic('tick');
    code = v;
    codeError = null;
    if (v.length === LEN) void submit();
  }

  async function submit() {
    if (busy || code.length !== LEN) return;
    busy = true;
    codeError = null;
    try {
      added = await computers.confirmPair(url, code, requestId);
      haptic('success');
      step = 'done';
      input?.blur();
    } catch (e) {
      const err = e as ApiError;
      haptic('error');
      codeError =
        err.status === 400 || err.status === 401 || err.status === 403
          ? `That code didn’t work. Check ${who?.name ?? 'the computer'} and try again.`
          : err.status === 429
            ? 'Too many tries. Wait a minute, then ask for a new code.'
            : friendly(e, new URL(url).host);
      shake++;
      code = '';
      if (input) input.value = '';
      await focusCode();
    } finally {
      busy = false;
    }
  }

  async function resend() {
    try {
      const r = await computers.requestPair(url);
      requestId = r.request_id;
      codeOrigin = 'request';
      codeError = null;
      haptic('success');
      toast.show(`New code on ${who?.name ?? 'your computer'}`, { icon: 'key' });
    } catch (e) {
      codeError = friendly(e, new URL(url).host);
    }
  }

  function openAdded() {
    const c = added;
    open = false;
    computers.adding = null;
    if (c) setTimeout(() => computers.switchTo(c.id), 180);
  }

  const cells = $derived(Array.from({ length: LEN }, (_, i) => code[i] ?? ''));
  const caret = $derived(focused && !busy ? Math.min(code.length, LEN - 1) : -1);
  const fresh = $derived(found.filter((f) => !f.paired));
  const title = $derived(step === 'find' ? 'Add Computer' : step === 'code' ? 'Enter Code' : 'Added');
</script>

<Sheet bind:open {title} detents={['large']}>
  {#snippet leading()}
    {#if step === 'code'}
      <Button round variant="gray" size="sm" icon="chevron-left" label="Back" onclick={() => ((step = 'find'), (codeError = null))} />
    {/if}
  {/snippet}

  {#if step === 'find'}
    <div class="find">
      <section>
        <div class="sh">
          <h3 class="t-eyebrow">On your tailnet</h3>
          {#if scanning}<Spinner size={14} />{:else}<button class="rescan" onclick={() => (haptic('tick'), scan())}>Refresh</button>{/if}
        </div>
        <div class="group">
          {#if scanning && !found.length}
            <div class="empty"><Spinner size={18} /><span>Looking for computers running AlwaysOn…</span></div>
          {:else if !found.length}
            <div class="empty col">
              <Icon name="tailscale" size={26} stroke={1.75} />
              <span>No other AlwaysOn computers found. Make sure the agent is running and shared with <code>tailscale serve --bg 7777</code>, or enter its address below.</span>
            </div>
          {:else}
            {#each found as f (f.url)}
              <Pressable class="cand" feedback="highlight" haptic="select" disabled={f.paired || !!connecting} onclick={() => connect(f.url, f)} label="Add {f.name}">
                <ComputerGlyph platform={f.platform} size={36} dim={f.paired} />
                <span class="ctext">
                  <span class="cname">{f.name}</span>
                  <span class="csub">{platformName(f.platform)} · {new URL(f.url).host}</span>
                </span>
                {#if connecting === f.url}
                  <Spinner size={18} />
                {:else if f.paired}
                  <span class="tag">Added</span>
                {:else}
                  <Icon name="chevron-right" size={15} stroke={2.25} class="chev" />
                {/if}
              </Pressable>
            {/each}
          {/if}
        </div>
        {#if found.length && !fresh.length && !scanning}
          <p class="foot">Every computer found here is already added.</p>
        {/if}
      </section>

      <section>
        <div class="sh"><h3 class="t-eyebrow">Or enter its address</h3></div>
        <div class="group">
          <label class="field">
            <Icon name="globe" size={18} stroke={2} />
            <input
              type="url"
              inputmode="url"
              autocapitalize="off"
              autocomplete="off"
              spellcheck="false"
              enterkeyhint="go"
              placeholder="macbook.your-tailnet.ts.net"
              bind:value={manual}
              oninput={() => (findError = null)}
              onkeydown={(e) => e.key === 'Enter' && useManual(false)}
              aria-label="Computer address"
            />
          </label>
        </div>
        {#if findError}<p class="err" role="alert">{findError}</p>{/if}
        <div class="buttons">
          <Button full loading={!!connecting && connecting === normalizeUrl(manual)} disabled={!manual.trim() || !!connecting} onclick={() => useManual(false)}>Show a Code on It</Button>
          <Button full variant="plain" disabled={!manual.trim() || !!connecting} onclick={() => useManual(true)}>I Have a Code from “alwayson pair”</Button>
        </div>
      </section>
    </div>
  {:else if step === 'code'}
    <div class="code-step">
      <ComputerGlyph platform={who?.platform} size={64} />
      <h2 class="ctitle">{who?.name ?? 'Your computer'}</h2>
      <p class="lead">
        {#if codeOrigin === 'request'}
          A 6-digit code just appeared on {who?.name ?? 'the computer'}. Enter it here.
        {:else}
          Enter the code printed by <code>alwayson pair</code> on {who?.name ?? 'the computer'}.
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
            aria-invalid={codeError ? 'true' : undefined}
            disabled={busy}
            value={code}
            oninput={onInput}
            onfocus={() => (focused = true)}
            onblur={() => (focused = false)}
            onkeydown={(e) => e.key === 'Enter' && submit()}
          />
          {#each cells as d, i (i)}
            {#if i === 3}<span class="dash" aria-hidden="true"></span>{/if}
            <span class="cell" class:filled={d} class:caret={caret === i} class:err={!!codeError} aria-hidden="true">
              {#if d}<span class="digit">{d}</span>{/if}
            </span>
          {/each}
        </div>
      {/key}
      <div class="status" role="status" aria-live="polite">
        {#if busy}
          <Spinner size={16} /><span>Pairing…</span>
        {:else if codeError}
          <span class="err-text">{codeError}</span>
        {/if}
      </div>
      <Button variant="plain" onclick={resend}>{codeOrigin === 'request' ? 'Show a New Code' : 'Show a Code on It Instead'}</Button>
    </div>
  {:else if added}
    <div class="done">
      <span class="ok"><Icon name="check" size={34} stroke={2.6} /></span>
      <h2 class="ctitle">{added.name} is added</h2>
      <p class="lead">Switch between your computers from the sidebar. The token stays on this phone.</p>
      <Button full size="lg" onclick={openAdded}>Open {added.name}</Button>
      <Button full variant="plain" onclick={() => (open = false)}>Not Now</Button>
    </div>
  {/if}
</Sheet>

<style>
  .find {
    display: flex;
    flex-direction: column;
    gap: 22px;
    padding-bottom: var(--sp-6);
  }
  .sh {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 28px;
    padding: 0 var(--sp-4) 6px;
  }
  .sh h3 {
    margin: 0;
  }
  .rescan {
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    min-height: 32px;
    padding: 0 2px;
  }
  .group {
    border-radius: var(--r-card);
    background: var(--surface);
    overflow: hidden;
  }
  .empty {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 16px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .empty.col {
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 22px 20px;
    color: var(--label-2);
    text-wrap: pretty;
  }
  code {
    font-family: var(--font-mono);
    font-size: 0.92em;
    color: var(--label);
  }
  .group :global(.cand) {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 60px;
    padding: 10px 16px;
  }
  .group :global(.cand + .cand)::before {
    content: '';
    position: absolute;
    top: 0;
    left: 64px;
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .ctext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .cname {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .csub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tag {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .group :global(.chev) {
    color: var(--label-3);
  }
  .foot {
    margin: 8px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .field {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: var(--row-h);
    padding: 0 16px;
    color: var(--label-3);
  }
  .field input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    font: inherit;
    font-size: 17px;
    color: var(--label);
    padding: 12px 0;
    outline: none;
  }
  .field input::placeholder {
    color: var(--label-3);
  }
  .err {
    margin: 8px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--bad);
    text-wrap: pretty;
  }
  .buttons {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 14px;
  }

  .code-step,
  .done {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 12px 8px var(--sp-6);
    gap: 10px;
  }
  .ctitle {
    margin: 6px 0 0;
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    color: var(--label);
  }
  .lead {
    margin: 0 0 12px;
    max-width: 30ch;
    font-size: var(--fs-subhead);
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
    font-size: 16px;
    color: transparent;
    caret-color: transparent;
    background: transparent;
    z-index: 1;
  }
  .cell {
    width: 44px;
    height: 56px;
    border-radius: var(--r-control);
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--separator);
    display: grid;
    place-items: center;
    transition: box-shadow var(--dur-fast) var(--ease-out);
  }
  .cell.caret {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .cell.caret:not(.filled)::after {
    content: '';
    width: 2px;
    height: 24px;
    border-radius: 1px;
    background: var(--accent);
    animation: blink 1.1s steps(1) infinite;
  }
  .cell.err {
    box-shadow: inset 0 0 0 1px var(--bad);
  }
  .digit {
    font-family: var(--font-rounded);
    font-size: 27px;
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
  .status {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 40px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    max-width: 32ch;
    text-wrap: balance;
  }
  .err-text {
    color: var(--bad);
  }
  .ok {
    width: 72px;
    height: 72px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--good);
    background: var(--good-bg);
    animation: pop var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .done :global(.btn) {
    max-width: 340px;
  }
  @keyframes shake {
    0%,
    100% {
      transform: translateX(0);
    }
    20% {
      transform: translateX(-10px);
    }
    40% {
      transform: translateX(9px);
    }
    60% {
      transform: translateX(-6px);
    }
    80% {
      transform: translateX(3px);
    }
  }
  @keyframes blink {
    50% {
      opacity: 0;
    }
  }
  @keyframes pop {
    from {
      transform: scale(0.6);
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .digit,
  :global([data-motion='reduce']) .ok,
  :global([data-motion='reduce']) .shake {
    animation: none;
  }
</style>
