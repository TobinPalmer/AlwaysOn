<!--
  Computer Info (the sidebar's ⓘ, a card's long-press menu, ?manage=<id>): Find My-style quick
  actions on that computer without opening it (Play Sound → POST /find-pc, Lock / Sleep →
  POST /power/*, Wake via another computer), live status (presence, in use / idle from
  /summary.idle_s, uptime, battery), the tailnet connection (Test → POST /vpn/tailscale/ping from
  another computer: direct or relayed, and how fast), rename on this phone, and hold-to-remove
  (revokes this phone's token there when it's reachable).
  computers.managing drives it.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import type { IconName } from '$lib/ui/icons';
  import ComputerGlyph from './ComputerGlyph.svelte';
  import { computers, platformName, type Computer, type PingResult } from '$lib/core/computers.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago, duration, pct } from '$lib/core/format';
  import { presence, hostOf, kindLine, activity } from './status';
  import { findComputer, powerComputer } from './remote';

  let open = $state(false);
  let id = $state<string | null>(null);
  let name = $state('');
  let removing = $state(false);
  let busy = $state<'find' | 'lock' | 'sleep' | 'wake' | null>(null);
  let ping = $state<(PingResult & { via: string }) | null>(null);
  let pinging = $state(false);
  let pingError = $state<string | null>(null);
  let now = $state(Date.now());

  // the live entry (renames, status, lastSeen flow straight in); kept while closing after a removal
  let last = $state<Computer | undefined>();
  const c = $derived(computers.list.find((x) => x.id === id) ?? last);
  $effect(() => {
    const cur = computers.list.find((x) => x.id === id);
    if (cur) last = cur;
  });

  $effect(() => {
    const want = computers.managing;
    untrack(() => {
      if (want && computers.list.some((x) => x.id === want)) {
        if (want !== id || !open) {
          id = want;
          name = computers.list.find((x) => x.id === want)?.name ?? '';
          ping = null;
          pingError = null;
        }
        open = true;
      } else open = false;
    });
  });
  // closed by a swipe, the close button or after removing: the request is over
  let wasOpen = false;
  $effect(() => {
    if (open) wasOpen = true;
    else if (wasOpen) {
      wasOpen = false;
      untrack(() => {
        commitName();
        computers.managing = null;
      });
    }
  });
  // live status while it's up
  $effect(() => {
    if (!open) return;
    const stop = computers.watch();
    const t = setInterval(() => (now = Date.now()), 15_000);
    return () => {
      stop();
      clearInterval(t);
    };
  });

  const st = $derived(c ? computers.status[c.id] : undefined);
  const s = $derived(st?.summary);
  const p = $derived(c ? presence(c, now) : null);
  const online = $derived(!!p?.online);
  const unpaired = $derived(p?.label === 'Needs pairing');
  const act = $derived(online ? activity(s) : null);
  const current = $derived(!!c && c.id === computers.activeId);
  const isOrigin = $derived(!!c && computers.isOrigin(c));
  const relay = $derived(c && !online ? computers.wakeRelay(c) : undefined);
  const pinger = $derived(c && online ? computers.pingRelay(c) : undefined);

  const statusValue = $derived.by(() => {
    if (!c || !p) return '';
    if (unpaired) return 'Needs pairing';
    if (online) return act ? `Online · ${act.label}` : 'Online';
    if (p.label === 'Offline') return c.lastSeen ? `Offline · seen ${ago(c.lastSeen, Math.max(now, c.lastSeen))}` : 'Offline';
    return p.label;
  });
  const batteryValue = $derived.by(() => {
    const b = s?.battery;
    if (!b) return null;
    const tail = b.state === 'charging' ? (b.time_to_full_s ? `full in ${duration(b.time_to_full_s, 2)}` : 'charging') : b.plugged ? 'plugged in' : b.time_to_empty_s ? `${duration(b.time_to_empty_s, 2)} left` : 'on battery';
    return `${pct(b.percent)} · ${tail}`;
  });
  const pingValue = $derived.by(() => {
    if (!ping) return null;
    if (ping.path === 'timeout' || ping.latency_ms == null) return 'No answer';
    const relayed = ping.path === 'relay' || ping.path === 'derp';
    return `${relayed ? `Relayed${ping.relay ? ` (${ping.relay})` : ''}` : 'Direct'} · ${ping.latency_ms} ms`;
  });

  interface Tile {
    key: 'find' | 'lock' | 'sleep' | 'wake' | 'open' | 'pair';
    label: string;
    icon: IconName;
    run: () => void | Promise<unknown>;
    disabled?: boolean;
  }
  const tiles = $derived.by((): Tile[] => {
    if (!c) return [];
    const out: Tile[] = [];
    if (unpaired) out.push({ key: 'pair', label: 'Pair Again', icon: 'key', run: () => {
          computers.adding = { url: c.url };
        } });
    else if (online) {
      out.push({ key: 'find', label: 'Play Sound', icon: 'speaker-wave', run: () => doBusy('find', () => findComputer(c)) });
      out.push({ key: 'lock', label: 'Lock', icon: 'lock', run: () => doBusy('lock', () => powerComputer(c, 'lock')) });
      if (!current) out.push({ key: 'sleep', label: 'Sleep', icon: 'moon', run: () => doBusy('sleep', () => powerComputer(c, 'sleep')) });
    } else if (relay) out.push({ key: 'wake', label: 'Wake', icon: 'power', run: () => doBusy('wake', wake) });
    if (!current || computers.overview) out.push({ key: 'open', label: current ? 'Go Back' : 'Open', icon: 'chevron-right', run: openIt });
    return out;
  });

  async function doBusy(key: NonNullable<typeof busy>, fn: () => Promise<unknown>) {
    if (busy) return;
    busy = key;
    try {
      await fn();
    } finally {
      busy = null;
    }
  }

  async function wake() {
    if (!c) return;
    haptic('medium');
    try {
      const via = await computers.wake(c.id);
      haptic('success');
      toast.success(`Waking ${c.name}`, { detail: `Magic packet sent from ${via}. It can take a minute to come online.` });
    } catch (e) {
      haptic('error');
      toast.error(`Couldn't wake ${c.name}`, { detail: (e as Error).message });
    }
  }

  function openIt() {
    if (!c) return;
    const target = c.id;
    open = false;
    setTimeout(() => computers.switchTo(target), 160);
  }

  async function testConnection() {
    if (!c || pinging) return;
    pinging = true;
    pingError = null;
    haptic('tick');
    try {
      ping = await computers.ping(c.id);
      haptic(ping.path === 'timeout' ? 'warning' : 'success');
    } catch (e) {
      haptic('error');
      pingError = (e as Error).message || 'Couldn’t test the connection';
    } finally {
      pinging = false;
    }
  }

  function commitName() {
    if (!c) return;
    const n = name.trim();
    if (!n) {
      name = c.name;
      return;
    }
    if (n !== c.name) {
      computers.rename(c.id, n);
      haptic('success');
    }
  }

  async function remove() {
    if (!c || removing) return;
    removing = true;
    const label = c.name;
    try {
      await computers.remove(c.id);
      haptic('success');
      toast.show(`Removed ${label}`, { icon: 'trash', detail: 'This phone is no longer paired with it.' });
      open = false;
    } finally {
      removing = false;
    }
  }
</script>

<Sheet bind:open title={c?.name ?? 'Computer'} subtitle={c ? kindLine(c) : undefined} detents={['medium', 'large']}>
  {#snippet leading()}
    {#if c}
      <span class="glyph-wrap">
        <ComputerGlyph platform={c.platform} form={c.form} size={36} dim={!online && !unpaired && p?.label !== 'Checking…'} />
        <span class="sdot tone-{p?.tone ?? 'neutral'}" aria-hidden="true"></span>
      </span>
    {/if}
  {/snippet}
  {#if c}
    <div class="body">
      {#if tiles.length}
        <div class="tiles" style="--n:{tiles.length}">
          {#each tiles as t (t.key)}
            <Pressable class="tile" haptic={false} onclick={t.run} disabled={!!busy && busy !== t.key} label={t.label}>
              <span class="ti" class:accent={t.key !== 'open'}>
                {#if busy === t.key}<Spinner size={18} />{:else}<Icon name={t.icon} size={21} stroke={2} />{/if}
              </span>
              <span class="tl">{t.label}</span>
            </Pressable>
          {/each}
        </div>
      {/if}

      <ListGroup>
        <ListRow title="Status" value={statusValue} />
        {#if online && s?.uptime_s != null}<ListRow title="Up for" value={duration(s.uptime_s, 2)} />{/if}
        {#if online && batteryValue}<ListRow title="Battery" value={batteryValue} />{/if}
        {#if !online && relay && !unpaired}<ListRow title="Can be woken by" value={relay.name} />{/if}
      </ListGroup>

      <ListGroup header="Connection" footer={pinger ? `Test asks ${pinger.name} to reach it over Tailscale.` : undefined}>
        <ListRow title="Address" value={hostOf(c)} mono />
        {#if s?.wake?.lan_ip}<ListRow title="Local IP" value={s.wake.lan_ip} mono />{/if}
        {#if pinger}
          <ListRow title="Route" value={pinging ? undefined : (pingValue ?? (pingError ? 'Couldn’t test' : undefined))} onclick={testConnection} haptic={false} disabled={pinging}>
            {#snippet accessory()}
              {#if pinging}<Spinner size={16} />{:else if !ping && !pingError}<span class="test">Test</span>{/if}
            {/snippet}
          </ListRow>
        {:else if online && st?.ms != null}
          <ListRow title="Response time" value={`${st.ms} ms`} />
        {/if}
        {#if isOrigin}<ListRow title="Serves this app" value="Yes" />{/if}
      </ListGroup>

      <ListGroup header="Name" footer="Only changes how it’s labelled on this phone.">
        <label class="field">
          <input
            type="text"
            bind:value={name}
            maxlength="40"
            autocomplete="off"
            autocapitalize="words"
            spellcheck="false"
            enterkeyhint="done"
            aria-label="Computer name"
            onblur={commitName}
            onkeydown={(e) => {
              if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
            }}
          />
        </label>
      </ListGroup>

      <ListGroup header="About">
        <ListRow title="System" value={platformName(c.platform)} />
        {#if s?.cpu?.name}<ListRow title="Processor" value={s.cpu.name} />{/if}
        {#if s?.version}<ListRow title="AlwaysOn" value={`Version ${s.version}`} />{/if}
        {#if c.macs?.length}<ListRow title="Wake address" value={c.macs[0]} mono />{/if}
        <ListRow title="Added" value={ago(c.addedAt, now)} />
      </ListGroup>

      <div class="remove">
        <HoldButton label="Unpair & Remove" holdingLabel="Keep holding to remove…" icon="trash" busy={removing} onconfirm={remove} />
        <p>
          {#if isOrigin}
            This phone will be unpaired from {c.name}, and you’ll need to pair again to use AlwaysOn here.
          {:else if online}
            {c.name} stops accepting this phone right away.
          {:else}
            {c.name} is offline, so it keeps this phone’s pairing until you remove it there too.
          {/if}
        </p>
      </div>
    </div>
  {/if}
</Sheet>

<style>
  .body {
    padding-bottom: var(--sp-4);
  }
  .glyph-wrap {
    position: relative;
    display: inline-flex;
    flex: none;
  }
  .sdot {
    position: absolute;
    right: -3px;
    bottom: -3px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2.5px solid var(--bg-sheet, var(--bg-grouped));
    background: var(--label-3);
    box-sizing: border-box;
  }
  .sdot.tone-good {
    background: var(--good);
  }
  .sdot.tone-warn {
    background: var(--warn);
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(var(--n), minmax(0, 1fr));
    gap: 10px;
    margin-bottom: var(--sp-5, 20px);
  }
  .tiles :global(.tile) {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 84px;
    padding: 12px 6px 10px;
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .ti {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--label-2);
    background: var(--fill-2);
  }
  .ti.accent {
    color: var(--accent);
    background: color-mix(in oklch, var(--accent) 14%, transparent);
  }
  .tl {
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium);
    color: var(--label);
    white-space: nowrap;
  }
  .test {
    color: var(--accent);
    font-size: var(--fs-body);
  }
  .field {
    display: flex;
    align-items: center;
    min-height: var(--row-h);
    padding: 0 var(--sp-4);
  }
  .field input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-body);
    color: var(--label);
    padding: 10px 0;
    outline: none;
  }
  .remove {
    margin-top: var(--sp-2);
  }
  .remove p {
    margin: 10px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-wrap: pretty;
  }
</style>
