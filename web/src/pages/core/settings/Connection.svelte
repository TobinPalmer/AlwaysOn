<!--
  Settings › Connection. How this phone reaches the PC right now (connection kind from the origin,
  live round-trip to GET /health with a sparkline of recent pings and a re-test), this address
  (tap or long-press to copy), the Tailscale address for when you're away (typed or suggested from
  GET /vpn/tailscale, tested with timedHealth before it's saved to settings.connection.remoteUrl),
  which address to prefer, and Wake on LAN for this PC (GET/PUT /network/wol/config, optimistic).
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { caps, session } from '$lib/core/session.svelte.js';
  import { settings, type ConnectionPrefs } from '$lib/core/settings.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { TailscaleStatus } from '$lib/types/extras';
  import type { IconName } from '$lib/ui/icons';
  import type { PageProps } from '$lib/router/routes';
  import { connectionKind, copyValue, latencyTone, normaliseBase, timedHealth, type ConnKind, type HealthResult } from './util';

  let { params: _params }: PageProps = $props();

  const pc = $derived(session.info?.name ?? 'your PC');
  const kind = connectionKind();
  const conn = $derived(settings.connection);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // ───────────────────────── live round trip ─────────────────────────
  const KEEP = 24;
  let pings = $state<(number | null)[]>([]);
  let last = $state<HealthResult | null>(null);
  let testing = $state(false);
  let alive = true;

  async function ping() {
    const r = await timedHealth('', 4000);
    if (!alive) return;
    last = r;
    pings = [...pings, r.ok ? r.ms : null].slice(-KEEP);
  }
  async function burst(n: number) {
    if (testing) return;
    testing = true;
    for (let i = 0; i < n && alive; i++) {
      await ping();
      if (i < n - 1) await sleep(220);
    }
    testing = false;
  }
  async function retest() {
    pings = [];
    await burst(8);
    if (!alive || !last) return;
    if (last.ok) haptic('success');
    else haptic('error');
  }
  $effect(() => {
    alive = true;
    untrack(() => void burst(6));
    const id = setInterval(() => {
      if (!testing && document.visibilityState === 'visible') void ping();
    }, 4000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  });

  const okPings = $derived(pings.filter((p): p is number => p !== null));
  const reachable = $derived(last ? last.ok : null);
  const current = $derived(last?.ok ? last.ms : null);
  const tone = $derived(latencyTone(reachable === false ? null : current));
  const avg = $derived(okPings.length ? Math.round(okPings.reduce((a, b) => a + b, 0) / okPings.length) : null);
  const best = $derived(okPings.length ? Math.min(...okPings) : null);
  const lost = $derived(pings.filter((p) => p === null).length);
  const TONE_COLOR = { good: 'var(--good)', warn: 'var(--warn)', bad: 'var(--bad)' } as const;

  const KIND_ICON: Record<ConnKind, IconName> = { demo: 'sparkle', tailscale: 'tailscale', lan: 'wifi', local: 'laptop', remote: 'globe' };
  const heading = $derived(
    reachable === false ? `Can’t Reach ${pc}` : kind.kind === 'demo' ? 'Connected to the Demo PC' : kind.kind === 'local' ? 'Open on the PC Itself' : `Connected over ${kind.label}`,
  );
  const blurb = $derived(
    reachable === false
      ? `Make sure ${pc} is awake and online${kind.kind === 'tailscale' ? ', and that Tailscale is on for both devices' : kind.kind === 'lan' ? ' and that this phone is on the same Wi-Fi' : ''}.`
      : kind.kind === 'tailscale'
        ? 'Encrypted end to end. Works from anywhere you have internet.'
        : kind.kind === 'lan'
          ? 'Same Wi-Fi as your PC. Fastest, but only works at home.'
          : kind.detail,
  );

  const security = $derived.by(() => {
    if (kind.kind === 'demo') return { value: 'Simulated', tone: 'neutral' as const };
    if (location.protocol === 'https:') return { value: 'Encrypted (HTTPS)', tone: 'good' as const };
    if (kind.kind === 'tailscale') return { value: 'Encrypted by Tailscale', tone: 'good' as const };
    if (kind.kind === 'local') return { value: 'Stays on this PC', tone: 'good' as const };
    return { value: 'Not encrypted', tone: 'warn' as const };
  });

  // ───────────────────────── remote (Tailscale) address ─────────────────────────
  let draft = $state(settings.connection.remoteUrl ?? '');
  let checking = $state(false);
  let result = $state<(HealthResult & { base: string }) | null>(null);
  let inputErr = $state<string | null>(null);
  const saved = $derived(conn.remoteUrl ?? '');
  const draftBase = $derived(normaliseBase(draft));
  const dirty = $derived(draftBase !== saved);

  async function check(base: string, quiet = false) {
    checking = true;
    result = null;
    const r = await timedHealth(base, 6000);
    checking = false;
    if (!alive) return null;
    result = { ...r, base };
    if (!quiet) haptic(r.ok ? 'success' : 'error');
    return r;
  }

  async function testAndSave() {
    inputErr = null;
    if (!draft.trim() && saved) return remove();
    if (!draftBase) {
      inputErr = 'Enter an address like zephyrus.tail4c2e.ts.net';
      haptic('warning');
      return;
    }
    const r = await check(draftBase);
    if (r?.ok) save(draftBase, `Reached ${r.name ?? pc} in ${r.ms} ms`);
  }
  function save(base: string, detail?: string) {
    settings.patch('connection', { remoteUrl: base });
    draft = base;
    toast.success('Tailscale address saved', { icon: 'tailscale', detail });
  }
  function remove() {
    const before = $state.snapshot(settings.connection) as ConnectionPrefs;
    settings.patch('connection', { remoteUrl: '', prefer: conn.prefer === 'remote' ? 'auto' : conn.prefer });
    draft = '';
    result = null;
    toast.show('Tailscale address removed', {
      icon: 'trash',
      action: { label: 'Undo', run: () => (settings.set('connection', before), (draft = before.remoteUrl ?? '')) },
    });
  }

  // check the saved address once so you can see it still works
  $effect(() => {
    const s = untrack(() => settings.connection.remoteUrl);
    if (s) void check(s, true);
  });

  // suggest this PC's own Tailscale name when nothing is set yet
  let suggestion = $state<string | null>(null);
  $effect(() => {
    if (settings.connection.remoteUrl || !caps.has('vpn')) return;
    api
      .get<TailscaleStatus>('/vpn/tailscale', { timeoutMs: 8000, retries: 0 })
      .then((t) => {
        const dns = t.self?.dns?.replace(/\.$/, '');
        if (alive && t.backend_state === 'Running' && dns && kind.kind !== 'tailscale') suggestion = `https://${dns}`;
      })
      .catch(() => {});
  });
  function useSuggestion() {
    if (!suggestion) return;
    draft = suggestion;
    inputErr = null;
    void testAndSave();
  }

  // ───────────────────────── preference ─────────────────────────
  const PREFER: { value: NonNullable<ConnectionPrefs['prefer']>; title: string; subtitle: string }[] = [
    { value: 'auto', title: 'Automatic', subtitle: 'Wi-Fi at home, Tailscale when you’re out' },
    { value: 'lan', title: 'Local Wi-Fi', subtitle: 'Fastest, but only works at home' },
    { value: 'remote', title: 'Tailscale', subtitle: 'Always use your Tailscale address' },
  ];
  function setPrefer(v: NonNullable<ConnectionPrefs['prefer']>) {
    if (v === conn.prefer) return;
    settings.patch('connection', { prefer: v });
  }

  // ───────────────────────── Wake on LAN ─────────────────────────
  interface WolConfig {
    supported: boolean;
    enabled: boolean;
    adapter?: string;
    interface?: string;
    mac?: string;
    wake_on?: { magic_packet: boolean; pattern: boolean };
    note?: string;
  }
  let wol = $state<WolConfig | null>(null);
  let wolErr = $state<string | null>(null);
  let wolMissing = $state(false);
  let wolBusy = $state(false);
  async function loadWol() {
    wolErr = null;
    try {
      wol = await api.get<WolConfig>('/network/wol/config', { retries: 1 });
    } catch (e) {
      if (e instanceof ApiError && (e.unsupported || e.status === 404)) wolMissing = true;
      else wolErr = (e as Error).message || 'Couldn’t check Wake on LAN';
    }
  }
  $effect(() => {
    untrack(() => void loadWol());
  });
  async function setWol(v: boolean) {
    if (!wol || wolBusy) return;
    const before = wol;
    wol = { ...wol, enabled: v };
    wolBusy = true;
    try {
      wol = await api.put<WolConfig>('/network/wol/config', { enabled: v });
      toast.success(v ? 'Wake on LAN is on' : 'Wake on LAN is off', { icon: 'power', detail: v ? `${pc} can be woken from your phone while it sleeps` : undefined });
    } catch (e) {
      wol = before;
      haptic('error');
      toast.error(e, { detail: 'Change undone' });
    } finally {
      wolBusy = false;
    }
  }
</script>

<Page title="Connection" large={false}>
  <div class="hero">
    <span class="glyph" class:bad={reachable === false} aria-hidden="true"><Icon name={reachable === false ? 'wifi-off' : KIND_ICON[kind.kind]} size={30} stroke={1.8} /></span>
    <h2>{heading}</h2>
    <p>{blurb}</p>
  </div>

  <ListGroup header="Round Trip" footer={okPings.length > 1 ? `Last ${pings.length} checks · average ${avg} ms · best ${best} ms${lost ? ` · ${lost} lost` : ''}` : 'Time for a request to reach the agent and come back.'}>
    <div class="rtt" aria-live="polite">
      <div class="figure">
        {#if reachable === false}
          <span class="big bad">—</span>
        {:else if current === null}
          <span class="big"><Skeleton w={84} h={34} r="8px" /></span>
        {:else}
          <span class="big num" style="color:{TONE_COLOR[tone.tone]}"><NumberRoll value={current} label={`${current} milliseconds`} /><small>ms</small></span>
        {/if}
        <Badge tone={reachable === null ? 'neutral' : tone.tone} dot>{reachable === null ? 'Measuring' : tone.label}</Badge>
      </div>
      <div class="spark">
        {#if okPings.length > 1}
          <Sparkline data={okPings} color={TONE_COLOR[tone.tone]} height={48} min={0} fill dot label={`Recent round trips, ${okPings.join(', ')} milliseconds`} />
        {:else}
          <span class="spark-empty">{reachable === false ? 'No replies' : 'Collecting…'}</span>
        {/if}
      </div>
    </div>
    <div class="pad">
      <Button variant="gray" icon="refresh" full loading={testing} onclick={retest}>{reachable === false ? 'Try Again' : 'Test Again'}</Button>
    </div>
  </ListGroup>

  <ListGroup header="This Address" footer="Tap the address to copy it.">
    <ListRow title="Address" icon={KIND_ICON[kind.kind]} iconTint="cool" value={location.host} mono onclick={() => copyValue('Address', location.origin)} onlongpress={() => copyValue('Address', location.origin)} />
    <ListRow title="Security" icon="shield" iconTint={security.tone === 'good' ? 'good' : security.tone === 'warn' ? 'warn' : 'neutral'} value={security.value} />
    {#if last?.ok && (last.name || last.version)}
      <ListRow title="Agent" icon="server" iconTint="neutral" value={[last.name, last.version && `v${last.version}`].filter(Boolean).join(' · ')} />
    {/if}
  </ListGroup>

  <ListGroup header="Away From Home" footer={`Your Tailscale address lets AlwaysOn reach ${pc} from anywhere. It’s in the Tailscale app under this PC’s name.`}>
    <label class="field" class:err={!!inputErr}>
      <span class="chip" aria-hidden="true"><Icon name="tailscale" size={18} stroke={2} /></span>
      <span class="sr-only">Tailscale address</span>
      <input
        type="url"
        inputmode="url"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        enterkeyhint="go"
        placeholder="zephyrus.tail4c2e.ts.net"
        bind:value={draft}
        aria-invalid={!!inputErr}
        aria-describedby="remote-status"
        oninput={() => {
          inputErr = null;
          if (result && result.base !== normaliseBase(draft)) result = null;
        }}
        onkeydown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void testAndSave();
          }
        }}
      />
      {#if draft}
        <button
          type="button"
          class="clear"
          aria-label="Clear address"
          onclick={(e) => {
            e.preventDefault();
            draft = '';
            result = null;
            inputErr = null;
          }}><Icon name="close" size={12} stroke={3} /></button
        >
      {/if}
    </label>

    <div id="remote-status" class="status" aria-live="polite">
      {#if inputErr}
        <span class="st bad"><Icon name="warning" size={15} stroke={2.2} />{inputErr}</span>
      {:else if checking}
        <span class="st"><Spinner size={14} />Checking {normaliseBase(draft).replace(/^https?:\/\//, '') || 'address'}…</span>
      {:else if result?.ok}
        <span class="st good"><Icon name="check-circle" size={15} stroke={2.2} />Reached {result.name ?? pc} in {result.ms} ms{result.base === saved ? ' · saved' : ''}</span>
      {:else if result}
        <span class="st bad"><Icon name="warning" size={15} stroke={2.2} />{result.error ?? 'Couldn’t reach that address'}</span>
      {:else if suggestion && !draft}
        <button type="button" class="suggest press" onclick={useSuggestion}>
          <Icon name="sparkle" size={14} stroke={2.2} />Use <span class="mono">{suggestion.replace(/^https:\/\//, '')}</span>
        </button>
      {:else if !draft}
        <span class="st dim">Not set. AlwaysOn only works on your home Wi-Fi.</span>
      {/if}
    </div>

    <div class="pad buttons">
      {#if !draft.trim() && saved}
        <Button variant="gray" icon="trash" full onclick={remove}>Remove Address</Button>
      {:else}
        <Button variant="tinted" icon="tailscale" full loading={checking} disabled={!draft.trim() || (!dirty && !!result?.ok)} onclick={testAndSave}>{saved && !dirty ? 'Test Again' : 'Test & Save'}</Button>
        {#if result && !result.ok && dirty && draftBase}
          <Button variant="plain" onclick={() => save(draftBase, 'Not reachable right now; AlwaysOn will try it when you’re away')}>Save Anyway</Button>
        {/if}
      {/if}
    </div>
  </ListGroup>

  <ListGroup header="Prefer" footer="Which address AlwaysOn tries first when both are available.">
    {#each PREFER as p (p.value)}
      {@const off = p.value === 'remote' && !saved}
      <ListRow title={p.title} subtitle={off ? 'Add a Tailscale address first' : p.subtitle} checked={conn.prefer === p.value} haptic="select" onclick={off ? undefined : () => setPrefer(p.value)} />
    {/each}
  </ListGroup>

  <ListGroup header="Wake on LAN" footer={wol?.supported ? (wol.note ?? `Lets your phone turn ${pc} on while it sleeps.`) : undefined}>
    {#if wolMissing}
      <ListRow title="Not Available" subtitle="This agent can’t manage Wake on LAN yet." icon="power" iconTint="neutral" />
    {:else if wolErr}
      <ListRow title="Couldn’t Check Wake on LAN" subtitle={wolErr} icon="warning" iconTint="warn" onclick={loadWol}>
        {#snippet accessory()}<span class="retry">Retry</span>{/snippet}
      </ListRow>
    {:else if !wol}
      <div class="sk"><Skeleton lines={2} /></div>
    {:else if !wol.supported}
      <ListRow title="Not Supported" subtitle={wol.note ?? 'This PC’s network adapter can’t be woken remotely.'} icon="power" iconTint="neutral" />
    {:else}
      <ListRow title="Wake From Sleep" subtitle={`Turn ${pc} on from your phone`} icon="power" iconTint="good">
        {#snippet accessory()}<Switch checked={wol!.enabled} disabled={wolBusy} label="Wake on LAN" onchange={setWol} />{/snippet}
      </ListRow>
      {#if wol.interface || wol.adapter}
        <ListRow title="Adapter" subtitle={wol.adapter} value={wol.interface ?? ''} icon={/wi-?fi|wireless/i.test(`${wol.interface} ${wol.adapter}`) ? 'wifi' : 'ethernet'} iconTint="cool" />
      {/if}
      {#if wol.mac}
        <ListRow title="MAC Address" value={wol.mac} mono icon="network" iconTint="neutral" onclick={() => copyValue('MAC address', wol!.mac)} onlongpress={() => copyValue('MAC address', wol!.mac)} />
      {/if}
    {/if}
  </ListGroup>
</Page>

<style>
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 6px;
    padding: var(--sp-4) var(--sp-4) var(--sp-6);
  }
  .glyph {
    width: 64px;
    height: 64px;
    border-radius: 18px;
    display: grid;
    place-items: center;
    color: #fff;
    background: oklch(0.6 0.15 245);
    margin-bottom: var(--sp-2);
    transition: background-color var(--dur-ui) var(--ease-out);
  }
  .glyph.bad {
    background: oklch(0.6 0.2 25);
  }
  h2 {
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.01em;
    text-wrap: balance;
  }
  .hero p {
    color: var(--label-2);
    font-size: var(--fs-subhead);
    max-width: 32ch;
    text-wrap: balance;
  }

  .rtt {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    padding: var(--sp-4) var(--sp-4) var(--sp-3);
  }
  .figure {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
    flex: none;
    min-width: 108px;
  }
  .big {
    display: inline-flex;
    align-items: baseline;
    gap: 3px;
    font-family: var(--font-rounded, var(--font-ui));
    font-size: 40px;
    line-height: 1;
    font-weight: var(--w-bold);
    letter-spacing: -0.03em;
    font-variant-numeric: tabular-nums;
    min-height: 40px;
  }
  .big.bad {
    color: var(--bad);
  }
  .big small {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    letter-spacing: 0;
    color: var(--label-2);
  }
  .spark {
    flex: 1;
    min-width: 0;
    height: 48px;
    display: grid;
    align-items: center;
  }
  .spark-empty {
    justify-self: end;
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }
  .pad {
    padding: 0 var(--sp-4) var(--sp-4);
  }
  .buttons {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
  }

  .field {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: var(--row-h, 48px);
    padding: 6px var(--sp-4);
  }
  .chip {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #fff;
    background: var(--label);
  }
  :global([data-theme='dark']) .chip {
    background: oklch(0.42 0.01 var(--hue));
  }
  .field input {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: 17px;
    font-family: var(--font-mono);
    letter-spacing: -0.01em;
    color: var(--label);
    background: var(--fill-3);
    border: 0;
    border-radius: 10px;
    padding: 9px 12px;
    min-height: 40px;
  }
  .field input::placeholder {
    color: var(--label-3);
  }
  .field input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .field.err input {
    outline: 1.5px solid var(--bad);
  }
  .clear {
    position: relative;
    flex: none;
    width: 20px;
    height: 20px;
    margin-left: -2px;
    border-radius: 50%;
    border: 0;
    display: grid;
    place-items: center;
    background: var(--label-3);
    color: var(--surface);
    cursor: pointer;
  }
  .clear::after {
    content: '';
    position: absolute;
    inset: -12px;
  }
  .status {
    min-height: 28px;
    padding: 0 var(--sp-4) var(--sp-3) calc(var(--sp-4) + 30px + var(--sp-3));
    font-size: var(--fs-footnote);
    display: flex;
    align-items: center;
  }
  .st {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--label-2);
  }
  .st.good {
    color: var(--good);
  }
  .st.bad {
    color: var(--bad);
  }
  .st.dim {
    color: var(--label-3);
  }
  .suggest {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    border: 0;
    background: var(--accent-soft);
    color: var(--accent);
    font: var(--w-semibold) var(--fs-footnote) / 1 inherit;
    max-width: 100%;
    cursor: pointer;
  }
  .suggest::after {
    content: '';
    position: absolute;
    inset: -7px -2px;
  }
  .mono {
    font-family: var(--font-mono);
    font-weight: var(--w-medium, 500);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .retry {
    color: var(--accent);
    font-size: var(--fs-body);
  }
  .sk {
    padding: var(--sp-4);
  }
  :global([data-motion='reduce']) .glyph {
    transition: none;
  }
</style>
