<!--
  "Pair New Device" sheet: scans while open (POST /bluetooth/scan streams `device` events), lists
  nearby accessories with signal strength, and pairs from each row (POST /bluetooth/pair {address}).
  Every row carries its own state: a trailing "Pair" button → spinner ("Pairing…") → checkmark with a
  success haptic, or an inline error (red reason + "Retry") with an error haptic.
  Opens at roughly the medium detent and grows upward as devices are found (auto detent + min-height).
    <PairSheet bind:open onpaired={(d) => reload()} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { sse } from '$lib/core/sse';
  import { haptic } from '$lib/core/haptics';
  import { session } from '$lib/core/session.svelte.js';
  import { bars, iconFor, kindLabel, signalLabel } from './device';
  import type { Device, Found } from './types';

  interface Props {
    open?: boolean;
    onpaired?: (d: Device) => void;
  }
  let { open = $bindable(false), onpaired }: Props = $props();

  let found = $state<Found[]>([]);
  let scanning = $state(false);
  let unsupported = $state(false);
  let scanError = $state<string | null>(null);
  type RowState = { s: 'pairing' } | { s: 'paired' } | { s: 'error'; msg: string };
  let rows = $state<Record<string, RowState>>({});
  const pairing = $derived(Object.keys(rows).find((a) => rows[a].s === 'pairing') ?? null);
  let ctl: AbortController | null = null;

  const pcName = $derived(session.info?.name || session.info?.hostname || 'your PC');

  function add(f: Found) {
    if (!f?.address || found.some((x) => x.address === f.address)) return;
    found = [...found, f].sort((a, b) => b.rssi - a.rssi);
    haptic('tick');
  }

  async function scan() {
    ctl?.abort();
    const my = new AbortController();
    ctl = my;
    found = [];
    rows = {};
    scanError = null;
    unsupported = false;
    scanning = true;
    try {
      for await (const ev of sse('/bluetooth/scan', { duration_s: 8 }, { signal: my.signal })) {
        if (my.signal.aborted) return;
        if (ev.event === 'device') add(ev.json as Found);
        else if (ev.event === 'message') {
          // non-streaming agent: {devices:[…]}
          const list = (ev.json as { devices?: Found[] } | undefined)?.devices ?? [];
          list.forEach(add);
        } else if (ev.event === 'error') throw new Error((ev.json as { error?: string })?.error ?? 'Scan failed');
        else if (ev.event === 'done') break;
      }
    } catch (e) {
      if (my.signal.aborted) return;
      if (e instanceof ApiError && (e.unsupported || e.status === 404 || e.status === 501)) unsupported = true;
      else scanError = e instanceof ApiError && e.offline ? 'Can’t reach your PC.' : e instanceof Error ? e.message : 'Scan failed';
    } finally {
      if (ctl === my) scanning = false;
    }
  }

  $effect(() => {
    if (!open) return;
    rows = {};
    scan();
    return () => {
      ctl?.abort();
      ctl = null;
      scanning = false;
    };
  });

  function setRow(a: string, v: RowState) {
    rows = { ...rows, [a]: v };
  }
  /** "Mia's Pixel 8 declined the pairing request" → "Declined the pairing request" (the title has the name) */
  function reason(e: unknown, f: Found): string {
    if (e instanceof ApiError && e.offline) return 'Can’t reach your PC';
    const m = (e instanceof Error && e.message ? e.message : 'Couldn’t pair').replace(/\.$/, '');
    const short = m.startsWith(f.name + ' ') ? m.slice(f.name.length + 1) : m;
    return short.charAt(0).toUpperCase() + short.slice(1);
  }

  async function pair(f: Found) {
    if (pairing || rows[f.address]?.s === 'paired') return;
    setRow(f.address, { s: 'pairing' });
    try {
      const r = await api.post<{ ok: boolean; device: Device }>('/bluetooth/pair', { address: f.address }, { timeoutMs: 30_000 });
      setRow(f.address, { s: 'paired' });
      haptic('success');
      onpaired?.(r.device);
    } catch (e) {
      setRow(f.address, { s: 'error', msg: reason(e, f) });
      haptic('error');
    }
  }

  function subtitleFor(f: Found, st: RowState | undefined): string {
    if (st?.s === 'pairing') return 'Pairing…';
    if (st?.s === 'paired') return `Paired · Connected to ${pcName}`;
    if (st?.s === 'error') return st.msg;
    return `${kindLabel(f)} · ${signalLabel(f.rssi)} signal`;
  }
</script>

<!-- opens at about half height (the body's min-height), then grows with the list as devices turn up -->
<Sheet bind:open title="Pair New Device" subtitle={scanning ? 'Searching…' : found.length ? `${found.length} nearby` : undefined} detents={['auto']} closeButton>
  {#snippet trailing()}
    {#if !scanning && !unsupported}
      <Button size="sm" variant="gray" icon="refresh" label="Scan Again" onclick={scan} />
    {/if}
  {/snippet}

  <div class="body">
    {#if unsupported}
      <EmptyState icon="bluetooth" title="Pairing isn’t available yet" body="This PC can’t pair new devices remotely. Pair them in Windows Settings › Bluetooth & devices and they’ll show up here." />
    {:else}
      <div class="radar" class:on={scanning} aria-hidden="true">
        <span class="wave"></span>
        <span class="wave w2"></span>
        <span class="core"><Icon name="bluetooth" size={28} stroke={1.8} /></span>
      </div>
      <p class="lede">Put your accessory in pairing mode. It’ll appear here when {pcName} finds it.</p>

      {#if scanError}
        <EmptyState compact icon="warning" tone="warn" title="Scan failed" body={scanError} action={{ label: 'Try Again', onclick: scan }} />
      {:else if found.length}
        <ListGroup header="Nearby devices" footer="{pcName} stays discoverable only while this sheet is open.">
          {#each found as f (f.address)}
            {@const b = bars(f.rssi)}
            {@const st = rows[f.address]}
            <div class="row-in" class:error={st?.s === 'error'} class:paired={st?.s === 'paired'}>
              <ListRow
                title={f.name}
                subtitle={subtitleFor(f, st)}
                icon={iconFor(f)}
                iconTint={st?.s === 'paired' ? 'good' : st?.s === 'error' ? 'bad' : 'accent'}
                onclick={st?.s === 'paired' ? undefined : () => pair(f)}
                disabled={!!pairing && pairing !== f.address}
                haptic="light"
              >
                {#snippet accessory()}
                  {#if st?.s === 'pairing'}
                    <span class="state" aria-label="Pairing"><Spinner size={20} /></span>
                  {:else if st?.s === 'paired'}
                    <span class="state ok" aria-label="Paired"><Icon name="check-circle" size={24} /></span>
                  {:else if st?.s === 'error'}
                    <span class="pill retry">Retry</span>
                  {:else}
                    <span class="bars" aria-label="{signalLabel(f.rssi)} signal">
                      {#each [0, 1, 2] as i (i)}<i class:lit={i < Math.max(1, b)} style="height:{5 + i * 4}px"></i>{/each}
                    </span>
                    <span class="pill">Pair</span>
                  {/if}
                {/snippet}
              </ListRow>
            </div>
          {/each}
        </ListGroup>
      {:else if scanning}
        <p class="looking"><Spinner size={16} /> Looking for devices…</p>
      {:else}
        <EmptyState compact icon="bluetooth" title="No devices found" body="Make sure the accessory is on, nearby and in pairing mode." action={{ label: 'Scan Again', onclick: scan }} />
      {/if}
    {/if}
  </div>
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    /* medium detent: ~half the screen while searching; rows past that grow the sheet upward */
    min-height: calc(52dvh - 72px);
    padding-bottom: var(--sp-6);
  }
  .radar {
    position: relative;
    display: grid;
    place-items: center;
    width: 96px;
    height: 96px;
    margin: var(--sp-2) auto 0;
  }
  .core {
    position: relative;
    z-index: 1;
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .wave {
    position: absolute;
    inset: 16px;
    border-radius: 50%;
    border: 1.5px solid var(--accent);
    opacity: 0;
  }
  .radar.on .wave {
    animation: ping 2.4s var(--ease-out) infinite;
  }
  .radar.on .w2 {
    animation-delay: 1.2s;
  }
  @keyframes ping {
    from {
      transform: scale(1);
      opacity: 0.55;
    }
    to {
      transform: scale(1.5);
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .radar.on .wave {
    animation: none;
  }
  .lede {
    margin: 0 var(--sp-4) var(--sp-2);
    text-align: center;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label-2);
  }
  .looking {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    margin: var(--sp-4) 0;
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .row-in {
    animation: rowIn var(--dur-ui) var(--ease-out) both;
  }
  @keyframes rowIn {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }
  :global([data-motion='reduce']) .row-in {
    animation: none;
  }
  .state {
    display: inline-grid;
    place-items: center;
    min-width: 56px;
    height: 30px;
  }
  .ok {
    color: var(--good);
    animation: pop var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  @keyframes pop {
    from {
      transform: scale(0.4);
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .ok {
    animation: none;
  }
  /* trailing capsule button (the whole row is the hit target; this is its visible affordance) */
  .pill {
    display: inline-grid;
    place-items: center;
    min-width: 56px;
    height: 30px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .pill.retry {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .row-in.error :global(.sub) {
    color: var(--bad);
  }
  .row-in.paired :global(.sub) {
    color: var(--good);
  }
  .bars {
    display: inline-flex;
    align-items: flex-end;
    gap: 2px;
    height: 14px;
    margin-right: var(--sp-1);
  }
  .bars i {
    width: 4px;
    border-radius: 1.5px;
    background: var(--fill);
  }
  .bars i.lit {
    background: var(--label-2);
  }
</style>
