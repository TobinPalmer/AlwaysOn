<!--
  One computer on the Computers screen: identity, live presence and a glanceable vitals row (CPU,
  GPU, battery or memory, temperatures), plus the miner when it has one. Offline computers stay
  honest — dimmed vitals from the last check, "Last seen …" and a Wake button when another online
  computer can send the magic packet. A rejected token shows "Pair Again".
-->
<script lang="ts">
  import Pressable from '$lib/ui/Pressable.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import ContextMenu, { type MenuEntry } from '$lib/ui/ContextMenu.svelte';
  import ComputerGlyph from './ComputerGlyph.svelte';
  import { computers, type Computer } from '$lib/core/computers.svelte.js';
  import { pct, temp, money, duration } from '$lib/core/format';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { presence, kindLine, activity } from './status';
  import { findComputer, powerComputer } from './remote';

  interface Props {
    computer: Computer;
    now: number;
    index?: number;
  }
  let { computer: c, now, index = 0 }: Props = $props();

  const st = $derived(computers.status[c.id]);
  const s = $derived(st?.summary);
  const p = $derived(presence(c, now));
  const current = $derived(c.id === computers.activeId);
  const relay = $derived(p.online ? undefined : computers.wakeRelay(c));
  const act = $derived(p.online ? activity(s) : null);
  const unpaired = $derived(p.label === 'Needs pairing');
  let waking = $state(false);

  interface Metric {
    label: string;
    value: number | null;
    sub: string | null;
    warn?: boolean;
  }
  const metrics = $derived.by((): Metric[] => {
    if (!s) return [];
    const out: Metric[] = [{ label: 'CPU', value: s.cpu.usage, sub: s.cpu.temp_c != null ? temp(s.cpu.temp_c) : null, warn: (s.cpu.temp_c ?? 0) >= 90 }];
    if (s.gpu && s.gpu.usage != null) out.push({ label: 'GPU', value: s.gpu.usage, sub: s.gpu.temp_c != null ? temp(s.gpu.temp_c) : null, warn: (s.gpu.temp_c ?? 0) >= 85 });
    if (s.battery) {
      const b = s.battery;
      const sub = b.state === 'charging' ? 'Charging' : b.plugged ? 'Plugged in' : b.time_to_empty_s ? `${duration(b.time_to_empty_s, 1)} left` : 'On battery';
      out.push({ label: 'Battery', value: b.percent, sub, warn: !b.plugged && b.percent <= 20 });
    }
    if (out.length < 3) out.push({ label: 'Memory', value: s.mem.percent, sub: null });
    return out.slice(0, 3);
  });

  const MINER_LABEL: Record<string, string> = {
    mining: 'Mining',
    paused: 'Paused',
    stopped: 'Not mining',
    starting: 'Starting…',
    stopping: 'Stopping…',
    retrying: 'Retrying',
  };
  const miner = $derived.by(() => {
    const m = s?.miner;
    if (!m) return null;
    const running = m.coins.filter((x) => x.state === 'mining');
    const rate = running
      .map((x) => (x.hashrate_text ? `${x.symbol} ${x.hashrate_text}` : x.symbol))
      .slice(0, 2)
      .join(' · ');
    return {
      label: MINER_LABEL[m.state] ?? m.state.charAt(0).toUpperCase() + m.state.slice(1),
      on: m.state === 'mining',
      detail: m.state === 'mining' ? rate : (m.message ?? null),
      net: m.state === 'mining' && m.net_daily_usd != null ? `${money(m.net_daily_usd)}/day` : null,
    };
  });

  function open() {
    computers.switchTo(c.id);
  }

  async function wake() {
    if (waking) return;
    waking = true;
    haptic('medium');
    try {
      const via = await computers.wake(c.id);
      haptic('success');
      toast.success(`Waking ${c.name}`, { detail: `Magic packet sent from ${via}. It can take a minute to come online.` });
    } catch (e) {
      haptic('error');
      toast.error(`Couldn't wake ${c.name}`, { detail: (e as Error).message });
    } finally {
      waking = false;
    }
  }

  /** Long-press: everything you can do to this computer without opening it. */
  const menu = $derived.by((): MenuEntry[] => {
    const out: MenuEntry[] = [{ label: `Open ${c.name}`, icon: 'chevron-right', run: open }];
    if (unpaired) out.push({ label: 'Pair Again', icon: 'key', run: () => (computers.adding = { url: c.url }) });
    else if (p.online) {
      out.push(
        { separator: true },
        { label: 'Play Sound', icon: 'speaker-wave', run: () => void findComputer(c) },
        { label: 'Lock', icon: 'lock', run: () => void powerComputer(c, 'lock') },
      );
      if (!current) out.push({ label: 'Sleep', icon: 'moon', run: () => void powerComputer(c, 'sleep') });
    } else if (relay) out.push({ separator: true }, { label: 'Wake', icon: 'power', run: wake });
    out.push({ separator: true }, { label: 'Computer Info', icon: 'info', run: () => (computers.managing = c.id) });
    return out;
  });
</script>

<ContextMenu items={menu} title={c.name}>
<article class="card" class:off={!p.online} style="--i:{index}" aria-label="{c.name}, {p.label}{act ? `, ${act.label}` : ''}">
  <Pressable class="main" onclick={open} haptic="select" label="Open {c.name}">
    <div class="head">
      <ComputerGlyph platform={c.platform} form={c.form} size={52} dim={!p.online} />
      <div class="id">
        <h2 class="name">{c.name}</h2>
        <p class="kind">{kindLine(c)}{#if current}<span class="cur">{'\u00a0· Current'}</span>{/if}</p>
      </div>
      <div class="state">
        <span class="presence tone-{p.tone}">
          <span class="dot" aria-hidden="true"></span>{p.label}
        </span>
        {#if act}<span class="act" class:inuse={act.inUse}>{act.label}</span>{/if}
      </div>
    </div>

    {#if metrics.length}
      <div class="vitals" class:stale={!p.online}>
        {#each metrics as m (m.label)}
          <div class="metric">
            <span class="ml">{m.label}</span>
            <span class="mv" class:warn={m.warn}><NumberRoll value={m.value} format={(n) => pct(n)} label="{m.label} {pct(m.value)}" /></span>
            <span class="ms">{m.sub ?? ' '}</span>
          </div>
        {/each}
      </div>
    {:else if p.label === 'Checking…'}
      <div class="vitals skeleton" aria-hidden="true">
        {#each [0, 1, 2] as i (i)}<div class="metric"><span class="sk sk-l"></span><span class="sk sk-v"></span></div>{/each}
      </div>
    {/if}

    {#if miner}
      <div class="miner" class:stale={!p.online}>
        <span class="mi" class:on={miner.on && p.online}><Icon name="pickaxe" size={15} stroke={2} /></span>
        <span class="mlabel">{miner.label}</span>
        {#if miner.detail}<span class="mdetail">{miner.detail}</span>{/if}
        {#if miner.net}<span class="mnet">{miner.net}</span>{/if}
      </div>
    {/if}

    {#if !p.online && p.seen}
      <p class="seen"><Icon name="clock" size={14} stroke={2} /> {p.seen}{#if st?.summary}<span> · showing its last reading</span>{/if}</p>
    {/if}
    {#if unpaired}
      <p class="seen warnline"><Icon name="key" size={14} stroke={2} /> {c.name} no longer accepts this phone.</p>
    {/if}
  </Pressable>

  {#if unpaired}
    <div class="actions">
      <Button variant="tinted" size="sm" icon="key" onclick={() => (computers.adding = { url: c.url })}>Pair Again</Button>
    </div>
  {:else if !p.online && relay}
    <div class="actions">
      <Button variant="tinted" size="sm" icon="power" loading={waking} onclick={wake}>Wake</Button>
      <span class="via">via {relay.name}</span>
    </div>
  {/if}
</article>
</ContextMenu>

<style>
  .card {
    position: relative;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    overflow: hidden;
    animation: rise var(--dur-spring-smooth) var(--spring-smooth) both;
    animation-delay: calc(var(--i) * 50ms);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(14px) scale(0.98);
    }
  }
  :global([data-motion='reduce']) .card {
    animation: fade var(--dur-fade) linear both;
  }
  @media (prefers-reduced-motion: reduce) {
    .card {
      animation: fade var(--dur-fade) linear both;
    }
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  .card :global(.main) {
    display: block;
    padding: 16px var(--card-pad, 16px) 14px;
    border-radius: var(--r-card);
  }
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .id {
    flex: 1;
    min-width: 0;
  }
  .name {
    margin: 0;
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .kind {
    margin: 1px 0 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cur {
    color: var(--accent);
    font-weight: var(--w-medium);
  }
  .presence {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium);
    color: var(--label-2);
  }
  .state {
    flex: none;
    align-self: flex-start;
    margin-top: 4px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 3px;
  }
  .act {
    font-size: var(--fs-caption1);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .act.inuse {
    color: var(--label);
    font-weight: var(--w-medium);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--label-3);
  }
  .tone-good {
    color: var(--good);
  }
  .tone-good .dot {
    background: var(--good);
    box-shadow: 0 0 0 3px color-mix(in oklch, var(--good) 22%, transparent);
  }
  .tone-warn {
    color: var(--warn);
  }
  .tone-warn .dot {
    background: var(--warn);
  }
  .tone-neutral .dot {
    background: transparent;
    box-shadow: inset 0 0 0 1.5px var(--label-3);
  }

  .vitals {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    margin-top: 16px;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .vitals.stale,
  .miner.stale {
    opacity: 0.45;
  }
  .metric {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .ml {
    font-size: var(--fs-caption1);
    font-weight: var(--w-medium);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .mv {
    margin-top: 2px;
    font-family: var(--font-rounded);
    font-size: 26px;
    line-height: 1.1;
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    color: var(--label);
  }
  .mv.warn {
    color: var(--warn);
  }
  .ms {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sk {
    display: block;
    border-radius: 6px;
    background: var(--skeleton);
  }
  .sk-l {
    width: 36px;
    height: 11px;
  }
  .sk-v {
    width: 56px;
    height: 24px;
    margin-top: 6px;
  }

  .miner {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 14px;
    padding-top: 12px;
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-subhead);
    color: var(--label-2);
    min-width: 0;
    white-space: nowrap;
  }
  .mi {
    flex: none;
    width: 26px;
    height: 26px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--label-2);
    background: var(--fill-2);
  }
  .mi.on {
    color: var(--good);
    background: var(--good-bg);
  }
  .mlabel {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .mdetail {
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
    font-variant-numeric: tabular-nums;
  }
  .mnet {
    margin-left: auto;
    flex: none;
    color: var(--good);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
  }

  .seen {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 14px 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .seen span {
    color: var(--label-3);
  }
  .warnline {
    color: var(--warn);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 var(--card-pad, 16px) 14px;
    margin-top: -2px;
  }
  .via {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
