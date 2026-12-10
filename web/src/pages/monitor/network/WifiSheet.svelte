<!--
  Wi-Fi networks sheet: switch the PC to another saved or nearby network when the current one is
  bad. Current network (signal, band, channel, link rate), Saved and Other networks with signal
  bars, lock and band; tapping one opens an inline confirm (the PC's link drops for a few seconds
  and AlwaysOn reconnects over Tailscale), with a password field for new secured networks and a
  warning for open ones. Joining shows progress on the row and succeeds when the network topic
  reports the new SSID. Also a Wi-Fi on/off switch (blocked when Wi-Fi is the only link) and
  "Prefer Ethernet when plugged in". Polls every 6 s while open.
  Data: GET /network/wifi, POST /network/wifi/connect {ssid,password?} → {ok,ssid,changed},
  POST /network/wifi/enabled {on}, POST /network/wifi/prefs {prefer_ethernet} (docs/API.md "Wi-Fi").
  An older agent (404) shows an "update the agent" state; `prefer_ethernet: null` hides that row.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { NetworkStatus } from '$lib/types/system';
  import { errText } from './net';
  import { mbps } from '../util';
  import { barsOf, betterKnown, loadWifi, wifi, type WifiConnectResult, type WifiNetwork } from './wifi.svelte.js';
  import WifiGlyph from './WifiGlyph.svelte';

  interface Props {
    open?: boolean;
    net: NetworkStatus | null;
  }
  let { open = $bindable(false), net }: Props = $props();

  const d = $derived(wifi.data);
  const cur = $derived(d?.current ?? null);
  const saved = $derived((d?.networks ?? []).filter((n) => n.known && !n.current && n.ssid !== cur?.ssid));
  const others = $derived((d?.networks ?? []).filter((n) => !n.known && !n.current && n.ssid !== cur?.ssid));
  const better = $derived(betterKnown(d));
  const ethUp = $derived(!!net?.interfaces.some((i) => i.kind === 'ethernet' && i.up));
  /** Wi-Fi is how the PC (and so this app) is online: turning it off would strand it */
  const onlyLink = $derived(!!d?.enabled && !ethUp);

  // poll while open
  $effect(() => {
    if (!open) return;
    loadWifi();
    const t = setInterval(() => !document.hidden && !joining && loadWifi(), 6000);
    return () => clearInterval(t);
  });

  // ---------------------------------------------------------------- join
  let sel = $state<string | null>(null);
  let pw = $state('');
  let showPw = $state(false);
  let joinErr = $state<string | null>(null);
  let joining = $state<string | null>(null);
  let joinT0 = 0;
  let pwField = $state<HTMLInputElement | null>(null);
  const selNet = $derived(sel ? ((d?.networks ?? []).find((n) => n.ssid === sel) ?? null) : null);
  const needsPw = $derived(!!selNet && selNet.secure && !selNet.known);

  function pick(n: WifiNetwork) {
    if (joining) return;
    haptic('select');
    joinErr = null;
    pw = '';
    showPw = false;
    sel = sel === n.ssid ? null : n.ssid;
    if (sel && n.secure && !n.known) requestAnimationFrame(() => pwField?.focus());
  }

  async function join() {
    const n = selNet;
    if (!n || joining) return;
    if (needsPw && pw.length < 8) {
      joinErr = 'Wi-Fi passwords are at least 8 characters.';
      haptic('warning');
      return;
    }
    haptic('medium');
    joinErr = null;
    joining = n.ssid;
    joinT0 = Date.now();
    try {
      const r = await api.post<WifiConnectResult>('/network/wifi/connect', needsPw ? { ssid: n.ssid, password: pw } : { ssid: n.ssid }, { timeoutMs: 30000 });
      if (r && r.changed === false) {
        joining = null;
        sel = null;
        haptic('success');
        toast.show(`Already on ${n.ssid}`, { icon: 'check', duration: 1800 });
        loadWifi();
        return;
      }
      // success is confirmed by the network topic (effect below); if the topic never says so, time out
      setTimeout(() => {
        if (joining === n.ssid && Date.now() - joinT0 >= 29000) {
          joining = null;
          joinErr = `Couldn't confirm the switch to ${n.ssid}. Check the Wi-Fi row above in a moment.`;
          haptic('error');
          loadWifi();
        }
      }, 30000);
    } catch (e) {
      joining = null;
      haptic('error');
      joinErr = errText(e, `Couldn't join ${n.ssid}`);
      // the agent answers 400 "Wrong password for …" (older builds used 401): select the field to retype
      if (e instanceof ApiError && (e.status === 401 || (e.status === 400 && /password/i.test(joinErr)))) requestAnimationFrame(() => pwField?.select());
      if (e instanceof ApiError && e.status === 404) loadWifi();
    }
  }
  $effect(() => {
    const target = joining;
    if (target && net?.online && net.ssid === target) {
      joining = null;
      sel = null;
      pw = '';
      haptic('success');
      toast.success(`Joined ${target}`);
      loadWifi();
    }
  });

  // ---------------------------------------------------------------- switches
  let blockedNote = $state(false);
  let prefKey = $state(0);
  let swKey = $state(0);
  let enBusy = $state(false);
  async function setEnabled(on: boolean) {
    if (!d) return;
    if (!on && onlyLink) {
      // revert the switch's own flip and explain
      swKey++;
      blockedNote = true;
      haptic('warning');
      return;
    }
    enBusy = true;
    const before = d.enabled;
    d.enabled = on;
    try {
      await api.post('/network/wifi/enabled', { on });
      haptic('success');
      loadWifi();
    } catch (e) {
      d.enabled = before;
      swKey++;
      haptic('error');
      if (e instanceof ApiError && e.status === 409) blockedNote = true;
      else toast.error(errText(e, "Couldn't change Wi-Fi"));
    } finally {
      enBusy = false;
    }
  }
  async function setPrefer(on: boolean) {
    if (!d) return;
    const before = d.prefer_ethernet;
    d.prefer_ethernet = on;
    try {
      await api.post('/network/wifi/prefs', { prefer_ethernet: on });
      haptic('success');
      toast.show(on ? 'Ethernet first when a cable is in' : 'Windows picks the connection', { icon: 'check', duration: 1800 });
    } catch (e) {
      haptic('error');
      // 501: this OS can't set it; 409: no Ethernet adapter → the row goes away
      if (e instanceof ApiError && (e.status === 501 || e.status === 409)) d.prefer_ethernet = null;
      else {
        d.prefer_ethernet = before;
        prefKey++;
      }
      toast.error(errText(e, "Couldn't save that"));
    }
  }

  $effect(() => {
    if (!open) {
      sel = null;
      blockedNote = false;
      joinErr = null;
    }
  });

  const sub = (n: WifiNetwork) => [n.band, n.known ? 'Saved' : n.secure ? (n.auth?.replace('-Personal', '') ?? 'Secured') : 'Open'].filter(Boolean).join(' \u00b7 ');
</script>

{#snippet row(n: WifiNetwork)}
  {@const on = sel === n.ssid}
  {@const busy = joining === n.ssid}
  <div class="nwrap" class:on>
    <button class="nrow interactive-child" onclick={() => pick(n)} aria-expanded={on} disabled={!!joining && !busy} aria-label="{n.ssid}, {n.signal_pct}% signal, {n.secure ? 'secured' : 'open'}{n.known ? ', saved' : ''}">
      <span class="nm">
        <span class="ns">{n.ssid}</span>
        <span class="nsub">
          {#if busy}<span class="joining"><Spinner size={12} /> Joining…</span>{:else}{sub(n)}{#if better?.ssid === n.ssid}<span class="best">Stronger</span>{/if}{/if}
        </span>
      </span>
      {#if n.secure}<span class="lock" aria-hidden="true"><Icon name="lock" size={14} stroke={2.2} /></span>{/if}
      <span class="sig" class:weak={n.signal_pct < 35} aria-hidden="true"><WifiGlyph bars={barsOf(n.signal_pct)} size={20} /></span>
    </button>
    {#if on}
      <div class="confirm">
        <p class="cx">
          {#if cur}Your PC leaves <b>{cur.ssid}</b> for a few seconds while it joins.{:else}Your PC joins <b>{n.ssid}</b>.{/if}
          AlwaysOn reconnects over Tailscale by itself; this page pauses until it's back.
        </p>
        {#if !n.secure}
          <p class="warn"><Icon name="warning" size={14} stroke={2.2} /> Open network: anyone nearby can see traffic that isn't encrypted.</p>
        {/if}
        {#if needsPw}
          <form
            class="pwrow"
            onsubmit={(e) => {
              e.preventDefault();
              join();
            }}
          >
            <input class="field" bind:this={pwField} bind:value={pw} type={showPw ? 'text' : 'password'} placeholder="Password for {n.ssid}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" aria-label="Wi-Fi password" />
            <button type="button" class="eye interactive-child" onclick={() => (showPw = !showPw)} aria-label={showPw ? 'Hide password' : 'Show password'}><Icon name={showPw ? 'eye-off' : 'eye'} size={18} stroke={2} /></button>
          </form>
        {/if}
        {#if joinErr}<p class="jerr" role="alert"><Icon name="error" size={14} stroke={2.2} /> {joinErr}</p>{/if}
        <div class="cbtns">
          <Button variant="gray" disabled={busy} onclick={() => (sel = null)}>Cancel</Button>
          <Button variant="filled" icon="wifi" loading={busy} disabled={needsPw && !pw} onclick={join}>Join</Button>
        </div>
      </div>
    {/if}
  </div>
{/snippet}

<Sheet bind:open title="Wi-Fi" subtitle={wifi.loading && !d ? 'Scanning\u2026' : d?.enabled ? `${(d?.networks.length ?? 0)} networks in range` : undefined} closeButton detents={['large']}>
  <div class="sheet">
    {#if wifi.gone}
      <EmptyState icon="wifi" title="Wi-Fi control isn't available yet" body="This PC's AlwaysOn agent can't list or join Wi-Fi networks. Update the agent to switch networks from here." />
    {:else if !d && wifi.err}
      <EmptyState icon="wifi-off" tone="warn" title="Couldn't scan for networks" body={wifi.err} action={{ label: 'Try again', icon: 'refresh', onclick: () => loadWifi() }} />
    {:else if !d}
      <div class="skel" aria-busy="true" aria-label="Scanning for networks">
        {#each [0, 1, 2, 3, 4] as k (k)}
          <div class="srow"><span class="sl"><Skeleton w="{48 - k * 4}%" h="14px" /><Skeleton w="28%" h="11px" /></span><Skeleton w="20px" h="20px" r="6px" /></div>
        {/each}
      </div>
    {:else}
      <ListGroup footer={blockedNote ? undefined : d.enabled ? undefined : 'Turn Wi-Fi on to see networks in range.'}>
        <div class="trow">
          <span class="ti"><Icon name={d.enabled ? 'wifi' : 'wifi-off'} size={18} stroke={2.2} /></span>
          <span class="tt">Wi-Fi</span>
          {#key swKey}<Switch checked={d.enabled} disabled={enBusy} label="Wi-Fi" onchange={setEnabled} />{/key}
        </div>
        {#if cur && d.enabled}
          <div class="cur">
            <span class="ck"><Icon name="check" size={16} stroke={2.8} /></span>
            <span class="nm">
              <span class="ns">{cur.ssid}</span>
              <span class="nsub num">{[cur.band, cur.channel ? `ch ${cur.channel}` : null, cur.link_mbps ? mbps(cur.link_mbps) : null].filter(Boolean).join(' \u00b7 ')}</span>
            </span>
            <span class="pct num">{cur.signal_pct}%</span>
            {#if cur.secure !== false}<span class="lock" aria-hidden="true"><Icon name="lock" size={14} stroke={2.2} /></span>{/if}
            <span class="sig" class:weak={cur.signal_pct < 35}><WifiGlyph bars={barsOf(cur.signal_pct)} size={20} label="{cur.signal_pct}% signal" /></span>
          </div>
        {/if}
      </ListGroup>
      {#if blockedNote}
        <p class="blocked" role="status"><Icon name="info" size={15} stroke={2.2} /> Wi-Fi is this PC's only connection. Turning it off would take the PC offline, and AlwaysOn couldn't turn it back on. Plug in Ethernet first.</p>
      {/if}

      {#if d.enabled}
        {#if saved.length}
          <ListGroup header="Saved networks">
            {#each saved as n (n.ssid)}{@render row(n)}{/each}
          </ListGroup>
        {/if}
        <ListGroup header="Other networks" footer={others.length ? 'New secured networks ask for the password once; the PC saves it.' : undefined}>
          {#if others.length}
            {#each others as n (n.ssid)}{@render row(n)}{/each}
          {:else}
            <p class="none">{wifi.loading ? 'Scanning\u2026' : d.scan_error ? `Couldn't scan: ${d.scan_error}` : 'No other networks in range.'}</p>
          {/if}
        </ListGroup>
      {/if}

      {#if d.prefer_ethernet != null}
        <ListGroup footer="When a cable is plugged in, the PC uses it instead of Wi-Fi: faster and steadier for calls and games. Wi-Fi takes over again when you unplug.">
          <div class="trow">
            <span class="ti eth"><Icon name="ethernet" size={18} stroke={2.2} /></span>
            <span class="tt">Prefer Ethernet when plugged in<span class="tsub">{ethUp ? 'Cable connected' : 'No cable right now'}</span></span>
            {#key prefKey}<Switch checked={!!d.prefer_ethernet} label="Prefer Ethernet when plugged in" onchange={setPrefer} />{/key}
          </div>
        </ListGroup>
      {/if}
    {/if}
  </div>
</Sheet>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    padding-bottom: var(--sp-6);
  }
  .sheet :global(.group) {
    margin-bottom: var(--sp-5, 20px);
  }
  .trow,
  .cur,
  .nrow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 52px;
    padding: 8px var(--sp-4);
  }
  .cur {
    border-top: 0.5px solid var(--separator);
    min-height: 60px;
  }
  .ti {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 8px;
    background: var(--accent);
    color: white;
  }
  .ti.eth {
    background: var(--good);
  }
  .tt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    font-size: var(--fs-body);
  }
  .tsub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .ck {
    width: 30px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    color: var(--accent);
  }
  .nwrap + .nwrap {
    border-top: 0.5px solid var(--separator);
  }
  .nwrap.on {
    background: var(--fill-3, color-mix(in oklch, var(--fill) 50%, transparent));
  }
  .nrow {
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    transition: opacity 160ms;
  }
  .nrow:active {
    opacity: 0.55;
  }
  .nrow:disabled {
    opacity: 0.45;
  }
  .nm {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .ns {
    font-size: var(--fs-body);
    color: var(--label);
    overflow-wrap: anywhere;
  }
  .nsub {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .joining {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--accent);
    font-weight: var(--w-medium);
  }
  .best {
    padding: 0 7px;
    border-radius: var(--r-pill);
    background: var(--good-bg, color-mix(in oklch, var(--good) 16%, transparent));
    color: var(--good);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    line-height: 18px;
  }
  .pct {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .lock {
    flex-shrink: 0;
    color: var(--label-2);
    display: grid;
  }
  .sig {
    flex-shrink: 0;
    color: var(--label);
    display: grid;
  }
  .sig.weak {
    color: var(--warn);
  }
  .confirm {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: 0 var(--sp-4) var(--sp-4);
    animation: ao-fade-in 200ms both;
  }
  .cx {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.45;
  }
  .cx b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .warn,
  .jerr {
    display: flex;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.4;
  }
  .warn {
    color: var(--warn);
  }
  .jerr {
    color: var(--bad);
  }
  .warn :global(svg),
  .jerr :global(svg) {
    flex-shrink: 0;
    margin-top: 1px;
  }
  .pwrow {
    position: relative;
    display: flex;
  }
  .field {
    flex: 1;
    min-width: 0;
    height: 44px;
    padding: 0 48px 0 var(--sp-3);
    border: 0;
    border-radius: var(--r-control);
    background: var(--fill);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    outline: none;
  }
  .field:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .field::placeholder {
    color: var(--label-3);
  }
  .eye {
    position: absolute;
    right: 0;
    top: 0;
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    background: none;
    color: var(--label-2);
  }
  .cbtns {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-2);
  }
  .blocked {
    display: flex;
    gap: 8px;
    margin: calc(-1 * var(--sp-3)) 0 var(--sp-5, 20px);
    padding: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
    animation: ao-fade-in 200ms both;
  }
  .blocked :global(svg) {
    flex-shrink: 0;
    color: var(--accent);
    margin-top: 1px;
  }
  .none {
    margin: 0;
    padding: 14px var(--sp-4);
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .skel {
    border-radius: var(--r-card);
    background: var(--surface);
    margin-top: var(--sp-2);
  }
  .srow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 56px;
    padding: 0 var(--sp-4);
  }
  .srow + .srow {
    border-top: 0.5px solid var(--separator);
  }
  .sl {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  @media (prefers-reduced-motion: reduce) {
    .confirm,
    .blocked {
      animation: none;
    }
  }
</style>
