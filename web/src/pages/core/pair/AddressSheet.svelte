<!--
  "Enter address": connect to the PC by a different address — Tailscale (MagicDNS name or 100.x IP),
  a port-forward, or another LAN IP. Tests GET {url}/api/v1/health (public) before saving to
  settings.connection.remoteUrl, which the transport uses when away from the LAN.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import { classify, normalizeAddress, NETWORK_LABEL, type Health } from './devices';

  interface Props {
    open: boolean;
    onsave?: (url: string | null, h: Health | null) => void;
  }
  let { open = $bindable(false), onsave }: Props = $props();

  let value = $state('');
  let input = $state<HTMLInputElement>();
  let testing = $state(false);
  let result = $state<{ ok: true; h: Health; url: string } | { ok: false; msg: string } | null>(null);

  $effect(() => {
    if (open) {
      value = settings.current.connection?.remoteUrl ?? '';
      result = null;
    }
  });

  const url = $derived(normalizeAddress(value));
  const kind = $derived.by(() => {
    if (!url) return null;
    const n = classify(new URL(url).hostname);
    return n ? NETWORK_LABEL[n] : null;
  });

  async function test(): Promise<boolean> {
    const u = url;
    if (!u) {
      result = { ok: false, msg: 'That doesn’t look like an address. Try zephyrus.tail4c21.ts.net:7766 or 100.101.4.20:7766.' };
      haptic('error');
      return false;
    }
    testing = true;
    result = null;
    try {
      const h = await api.get<Health>(`${u}/api/v1/health`, {
        target: { id: 'address-test', origin: u, token: null },
        retries: 0,
        timeoutMs: 6000,
      });
      if (!h?.ok) throw new Error('Not an AlwaysOn agent');
      result = { ok: true, h, url: u };
      haptic('success');
      return true;
    } catch (e) {
      const msg =
        e instanceof ApiError && e.offline
          ? `Couldn’t reach ${new URL(u).host}. Check that the PC is on and, for Tailscale, that both devices are connected.`
          : e instanceof ApiError && e.status === 404
            ? 'Something answered, but it isn’t AlwaysOn. Check the port (default 7766).'
            : e instanceof Error
              ? e.message
              : 'Connection failed';
      result = { ok: false, msg };
      haptic('error');
      return false;
    } finally {
      testing = false;
    }
  }

  async function save() {
    if (!value.trim()) {
      const { remoteUrl: _drop, ...rest } = settings.current.connection ?? {};
      settings.set('connection', rest);
      haptic('select');
      onsave?.(null, null);
      open = false;
      return;
    }
    if (!(result?.ok && result.url === url) && !(await test())) return;
    if (!result?.ok) return;
    settings.set('connection', { ...settings.current.connection, remoteUrl: result.url });
    onsave?.(result.url, result.h);
    open = false;
  }

  function onkey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      test();
    }
  }
</script>

<!-- Keep the address field and action buttons above the iPhone keyboard while pasting. -->
<Sheet bind:open title="Connect by Address" detents={['large']}>
  <div class="addr">
    <p class="intro">Away from home, or using Tailscale? Enter the address your PC is reachable at.</p>

    <label class="field surface" class:ok={result?.ok} class:bad={result && !result.ok}>
      <Icon name="globe" size={18} />
      <input
        bind:this={input}
        bind:value
        type="url"
        inputmode="url"
        autocapitalize="off"
        autocomplete="off"
        spellcheck="false"
        placeholder="zephyrus.tail4c21.ts.net:7766"
        aria-label="PC address"
        oninput={() => (result = null)}
        onkeydown={onkey}
      />
      {#if testing}
        <Spinner size={16} />
      {:else if result?.ok}
        <span class="st good"><Icon name="check-circle" size={18} /></span>
      {:else if value}
        <button class="clear" aria-label="Clear" onclick={() => ((value = ''), (result = null), input?.focus())}>
          <Icon name="close" size={12} stroke={2.6} />
        </button>
      {/if}
    </label>

    <div class="result" role="status" aria-live="polite">
      {#if result?.ok}
        <span class="good">
          Reached <strong>{result.h.hostname ?? result.h.name ?? 'AlwaysOn'}</strong>{result.h.version ? ` · AlwaysOn ${result.h.version}` : ''}{kind ? ` · ${kind}` : ''}
        </span>
      {:else if result}
        <span class="bad">{result.msg}</span>
      {:else if url && kind}
        <span class="muted">{kind} address · {new URL(url).host}</span>
      {/if}
    </div>

    <ul class="tips">
      <li>
        <span class="ti"><Icon name="tailscale" size={16} /></span>
        <span><strong>Tailscale</strong> — your PC’s MagicDNS name (<code>zephyrus.tail4c21.ts.net</code>) or its <code>100.x</code> address.</span>
      </li>
      <li>
        <span class="ti"><Icon name="wifi" size={16} /></span>
        <span><strong>Same network</strong> — the PC’s local IP, e.g. <code>192.168.1.20:7766</code>.</span>
      </li>
    </ul>

    <div class="btns">
      <Button variant="gray" size="lg" full icon="activity" loading={testing} disabled={!value.trim()} onclick={test}>Test</Button>
      <Button size="lg" full disabled={testing || (!value.trim() && !settings.current.connection?.remoteUrl)} onclick={save}>
        {value.trim() ? 'Save' : 'Use Local Network'}
      </Button>
    </div>
  </div>
</Sheet>

<style>
  .addr {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-4);
  }
  .intro {
    margin: 0 var(--sp-1);
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label-2);
  }
  .field {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 0 var(--sp-4);
    border-radius: var(--r-control);
    color: var(--label-3);
    box-shadow: inset 0 0 0 1px transparent;
    transition: box-shadow var(--dur-fast) var(--ease-out);
  }
  .field:focus-within {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .field.ok {
    box-shadow: inset 0 0 0 1.5px var(--good);
  }
  .field.bad {
    box-shadow: inset 0 0 0 1.5px var(--bad);
  }
  input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    font: inherit;
    font-size: 17px;
    color: var(--label);
  }
  input::placeholder {
    color: var(--label-4);
  }
  .clear {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 0;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--bg-sheet);
  }
  .st.good {
    color: var(--good);
    display: grid;
  }
  .result {
    min-height: 20px;
    margin: 0 var(--sp-1);
    font-size: var(--fs-footnote);
    line-height: 1.4;
  }
  .good {
    color: var(--good);
  }
  .result strong {
    font-weight: var(--w-semibold);
  }
  .bad {
    color: var(--bad);
  }
  .muted {
    color: var(--label-3);
  }
  .tips {
    list-style: none;
    margin: 0;
    padding: 0 var(--sp-1);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .tips li {
    display: flex;
    gap: var(--sp-3);
    font-size: var(--fs-footnote);
    line-height: 1.45;
    color: var(--label-2);
  }
  .tips strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .ti {
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    background: var(--fill-3);
    color: var(--label-2);
  }
  code {
    font-family: var(--font-mono);
    font-size: 0.92em;
    color: var(--label);
  }
  .btns {
    display: grid;
    grid-template-columns: 1fr 2fr;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
</style>
