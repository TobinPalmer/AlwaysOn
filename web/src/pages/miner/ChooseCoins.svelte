<!--
  "Choose Coins" sheet (#/miner?sheet=coins): one radio group per device (GPU / CPU) because the
  agent mines one coin per device. Every coin shows its $/day next to the name, the best payer per
  device gets a "Best" badge. Coins that can't be picked render as disabled radio rows with a
  trailing accessory ("Add Wallet" / "Turn On"). iOS sheet pattern: Cancel / Done in the nav bar
  (Done is bold and disabled until the draft differs), the estimate line sits in the footer.
  "Auto — Most Profitable" hands the choice to the agent (`miner.auto_switch`, a proposed field —
  backend gap); on agents without it, it picks the best payers once and says so. Recent automatic
  switches (GET /miner/switches — backend gap) are listed under the Auto toggle.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { runAction } from '$lib/core/actions';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { money } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import { api } from '$lib/core/api';
  import type { MinerCoin, MinerStatus } from '$lib/types/miner';
  import { coinColor, dailyOf, deviceAlgo, joinMeta, STATE_LABEL } from './shared';
  import { minerCfg, type MinerConfigX } from './configStore.svelte.js';
  import { relDay } from './when';
  import NumStep from './NumStep.svelte';

  interface Props {
    open: boolean;
    m: MinerStatus | undefined;
  }
  let { open = $bindable(), m }: Props = $props();

  type Dev = 'gpu' | 'cpu';
  const DEVS: { id: Dev; label: string }[] = [
    { id: 'gpu', label: 'Graphics Card' },
    { id: 'cpu', label: 'Processor' },
  ];

  const usable = (c: MinerCoin) => c.enabled && c.wallet_configured;
  const isOn = (c: MinerCoin) => c.desired || (c.running && c.state !== 'stopping');
  const current = $derived(m ? m.coins.filter(isOn).map((c) => c.id) : []);

  // ---- auto (profit switching): proposed config fields `auto_switch` and `auto_switch_min_gain_usd`
  // (hysteresis: only move to another coin when it pays at least this much more per day)
  type CfgAuto = MinerConfigX & { auto_switch?: boolean; auto_switch_min_gain_usd?: number };
  const DEFAULT_GAIN = 0.1;
  const supportsAuto = $derived(!!minerCfg.cfg && 'auto_switch' in minerCfg.cfg);
  const savedAuto = $derived(!!(minerCfg.cfg as CfgAuto | null)?.auto_switch);
  const savedGain = $derived((minerCfg.cfg as CfgAuto | null)?.auto_switch_min_gain_usd ?? DEFAULT_GAIN);

  /** device → coin id | null (off) */
  let pick = $state<Record<Dev, string | null>>({ gpu: null, cpu: null });
  let auto = $state(false);
  let minGain = $state(DEFAULT_GAIN);
  let histOpen = $state(false);
  let applying = $state(false);
  let seeded = false;
  let autoSeeded = false;
  $effect(() => {
    if (!open) {
      seeded = autoSeeded = false;
      return;
    }
    void minerCfg.load();
    void loadSwitches();
  });
  $effect(() => {
    if (!open || seeded || !m) return;
    seeded = true;
    const next: Record<Dev, string | null> = { gpu: null, cpu: null };
    for (const c of m.coins) if (isOn(c)) next[c.device] = c.id;
    pick = next;
  });
  $effect(() => {
    if (!open || autoSeeded || !minerCfg.cfg) return;
    autoSeeded = true;
    auto = savedAuto;
    minGain = savedGain;
    histOpen = false;
  });

  const byDev = (d: Dev) => (m?.coins ?? []).filter((c) => c.device === d);
  function best(d: Dev): MinerCoin | null {
    let b: MinerCoin | null = null;
    for (const c of byDev(d).filter(usable)) if ((dailyOf(c) ?? -1) > (b ? (dailyOf(b) ?? -1) : -1)) b = c;
    return b && dailyOf(b) != null ? b : null;
  }
  /** what each device will mine: the auto pick, else the manual choice */
  const sel = (d: Dev) => (auto ? (best(d)?.id ?? null) : pick[d]);
  const resolved = $derived(DEVS.map((d) => sel(d.id)).filter((x): x is string => !!x));
  const name = (id: string) => m?.coins.find((c) => c.id === id)?.name ?? id.toUpperCase();
  const sameCoins = $derived(resolved.length === current.length && resolved.every((id) => current.includes(id)));
  const autoChanged = $derived(!!minerCfg.cfg && auto !== savedAuto);
  const gainChanged = $derived(!!minerCfg.cfg && supportsAuto && auto && Math.abs(minGain - savedGain) > 1e-9);
  const same = $derived(sameCoins && !autoChanged && !gainChanged);
  const added = $derived(resolved.filter((id) => !current.includes(id)));
  const removed = $derived(current.filter((id) => !resolved.includes(id)));
  const cta = $derived.by(() => {
    if (same) return 'No Changes';
    if (autoChanged) return auto ? 'Turn On Auto' : sameCoins ? 'Turn Off Auto' : `Mine ${resolved.map(name).join(' + ') || 'Nothing'}`;
    if (gainChanged && sameCoins) return `Switch for +${money(minGain)}/day or More`;
    if (!resolved.length) return 'Stop Mining';
    if (!removed.length) return `Mine ${resolved.map(name).join(' + ')}`;
    if (!added.length) return `Stop ${removed.map(name).join(' + ')}`;
    return `Switch to ${added.map(name).join(' + ')}`;
  });
  const total = $derived(resolved.reduce((s, id) => s + (dailyOf(m!.coins.find((c) => c.id === id)!) ?? 0), 0));
  const autoPicks = $derived(DEVS.map((d) => best(d.id)?.name).filter(Boolean) as string[]);

  function choose(d: Dev, id: string | null) {
    if (auto || pick[d] === id) return;
    haptic('select');
    pick = { ...pick, [d]: id };
  }
  function setAuto(v: boolean) {
    haptic('select');
    auto = v;
    // turning auto off keeps the auto picks as the manual starting point
    if (!v) pick = { gpu: best('gpu')?.id ?? pick.gpu, cpu: best('cpu')?.id ?? pick.cpu };
  }
  function key(d: Dev, e: KeyboardEvent) {
    if (auto) return;
    const opts = [...byDev(d).filter(usable).map((c) => c.id), null];
    const i = opts.indexOf(pick[d]);
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    choose(d, opts[(i + step + opts.length) % opts.length]);
    queueMicrotask(() => (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
  }
  function fix(c: MinerCoin) {
    open = false;
    haptic('tick');
    nav.push('miner/config', { section: 'coins', coin: c.id });
  }

  // "Enable" turns a coin that already has a wallet back on in place; otherwise it needs a wallet first
  let enabling = $state<string | null>(null);
  async function enable(c: MinerCoin) {
    if (!c.wallet_configured) return fix(c);
    enabling = c.id;
    try {
      if (!minerCfg.cfg) await minerCfg.load();
      if (!minerCfg.cfg?.coins[c.id]) return fix(c);
      minerCfg.save((x) => (x.coins[c.id].enabled = true));
      haptic('success');
      toast.success(`${c.name} turned on`);
    } finally {
      enabling = null;
    }
  }

  // ---- recent automatic switches (GET /miner/switches — backend gap)
  interface AutoSwitch {
    ts_ms: number;
    device: Dev;
    from: string | null;
    to: string | null;
    gain_usd_day: number;
    reason: string;
  }
  /** null = loading / unknown (route missing): show nothing rather than a false empty state */
  let switches = $state<AutoSwitch[] | null>(null);
  async function loadSwitches() {
    try {
      const r = await api.get<{ switches?: AutoSwitch[] }>('/miner/switches');
      switches = [...(r.switches ?? [])].sort((a, b) => b.ts_ms - a.ts_ms).slice(0, 3);
    } catch {
      switches = null;
    }
  }
  function switchTitle(s: AutoSwitch) {
    if (s.to && s.from) return `Switched to ${name(s.to)}`;
    if (s.to) return `Started ${name(s.to)}`;
    return `Paused ${s.device.toUpperCase()}`;
  }

  const cancel = () => {
    haptic('tick');
    open = false;
  };

  async function apply() {
    if (same || applying || !m) return;
    applying = true;
    const before = [...current];
    const wasAuto = savedAuto;
    const wasGain = savedGain;
    try {
      let fallback = false;
      if (autoChanged || gainChanged) {
        if (supportsAuto)
          minerCfg.save((c) => {
            (c as CfgAuto).auto_switch = auto;
            if (auto) (c as CfgAuto).auto_switch_min_gain_usd = minGain;
          });
        else fallback = auto;
      }
      if (!sameCoins) await runAction('miner.set_coins', { coins: resolved }, { silent: true });
      haptic('success');
      open = false;
      if (fallback) {
        toast.show(`This PC's agent can't switch coins on its own yet — mining the best payers now (${resolved.map(name).join(' + ')})`, { icon: 'info' });
        return;
      }
      const msg = autoChanged
        ? auto
          ? joinMeta('Auto on', resolved.map(name).join(' + '))
          : 'Auto off'
        : !sameCoins
          ? resolved.length
            ? `Mining ${resolved.map(name).join(' + ')}`
            : 'Mining stopped'
          : `Auto switches for +${money(minGain)}/day or more`;
      toast.undo(msg, () => {
        if ((autoChanged || gainChanged) && supportsAuto)
          minerCfg.save((c) => {
            (c as CfgAuto).auto_switch = wasAuto;
            (c as CfgAuto).auto_switch_min_gain_usd = wasGain;
          });
        if (!sameCoins)
          runAction('miner.set_coins', { coins: before }, { silent: true }).then(
            () => haptic('success'),
            (e) => toast.error(e),
          );
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      applying = false;
    }
  }
</script>

<Sheet bind:open title="Choose Coins" subtitle="One coin per device" detents={['auto']} closeButton={false} class="ao-choose">
  {#snippet leading()}
    <Button variant="plain" class="nb" onclick={cancel}>Cancel</Button>
  {/snippet}
  {#snippet trailing()}
    <Button variant="plain" class="nb done" disabled={same} loading={applying} haptic={false} label={same ? 'Done — no changes' : cta} onclick={apply}>Done</Button>
  {/snippet}
  {#snippet footer()}
    {#if m}
      <p class="est num" aria-live="polite">
        {#if same}
          {#if resolved.length}
            Mining {resolved.map(name).join(' + ')} · about <b>{money(total)}/day</b> before electricity
          {:else}
            Not mining
          {/if}
        {:else}
          <span class="act">{cta}</span>{#if resolved.length}&ensp;·&ensp;about <b>{money(total)}/day</b> before electricity{/if}
        {/if}
      </p>
    {/if}
  {/snippet}
  {#if m}
    <div class="choose">
      <section class="grp">
        <div class="rows surface">
          <div class="row">
            <span class="opt static">
              <span class="sym auto"><Icon name="sparkle" size={16} /></span>
              <span class="txt">
                <span class="t">Auto — Most Profitable</span>
                <span class="s">{auto && autoPicks.length ? `Now ${autoPicks.join(' + ')}` : 'Best payer on each device'}</span>
              </span>
            </span>
            <Switch checked={auto} label="Auto — mine the most profitable coin" disabled={!minerCfg.cfg && !minerCfg.err} onchange={setAuto} />
          </div>
          {#if auto && supportsAuto}
            <div class="row">
              <span class="opt static">
                <span class="sym gainic"><Icon name="trending-up" size={16} /></span>
                <span class="txt">
                  <span class="t">Minimum Gain</span>
                  <span class="s">Per day, before switching</span>
                </span>
              </span>
              <NumStep
                label="Minimum gain per day before switching"
                value={minGain}
                min={0}
                max={2}
                step={0.05}
                format={(v) => (v > 0 ? `+${money(v)}` : 'Any')}
                onchange={(v) => (minGain = v)}
              />
            </div>
          {/if}
        </div>
        {#if minerCfg.cfg && !supportsAuto}
          <p class="gf">This PC's agent can't switch on its own yet — Auto picks the best payers when you apply.</p>
        {:else if auto}
          <p class="gf num">
            {minGain > 0 ? `Only switches for +${money(minGain)}/day or more, so small price moves don't cause restarts.` : 'Switches whenever another coin pays more, even by a little.'}
          </p>
        {/if}
      </section>

      {#if switches && (switches.length || auto)}
        {@const collapsed = !auto && !histOpen}
        <section class="grp" class:dim={!auto}>
          <div class="t-eyebrow gh">
            <h3 class="ghh" id="grp-switches">Recent Switches</h3>
            {#if !auto}
              <button class="gdisc" aria-expanded={!collapsed} aria-controls="switch-list" onclick={() => { haptic('select'); histOpen = !histOpen; }}>
                {collapsed ? 'Show' : 'Hide'}<span class="chev" class:open={!collapsed}><Icon name="chevron-down" size={13} stroke={2.6} /></span>
              </button>
            {/if}
          </div>
          {#if !collapsed}
            <div class="rows surface hist" id="switch-list" role="list" aria-labelledby="grp-switches">
              {#each switches as s (s.ts_ms)}
                <div class="hrow" role="listitem">
                  <span class="hsym"><Icon name={s.device} size={15} /></span>
                  <span class="txt">
                    <span class="ht">{switchTitle(s)}</span>
                    <span class="hs">{joinMeta(relDay(s.ts_ms), s.reason)}</span>
                  </span>
                  {#if s.gain_usd_day > 0}<span class="gain num">+{money(s.gain_usd_day)}<small>/day</small></span>{/if}
                </div>
              {:else}
                <p class="hempty">No switches yet — Auto moves when another coin pays more.</p>
              {/each}
            </div>
          {/if}
          {#if !auto}<p class="gf">Auto is off — these are from when it was on.</p>{/if}
        </section>
      {/if}

      {#each DEVS as d (d.id)}
        {@const coins = byDev(d.id)}
        {@const top = best(d.id)}
        {#if coins.length}
          <section class="grp" class:locked={auto}>
            <h3 class="t-eyebrow gh" id="grp-{d.id}"><Icon name={d.id} size={14} />{d.label}{#if auto}<span class="gauto">Auto</span>{/if}</h3>
            <div class="rows surface" role="radiogroup" aria-labelledby="grp-{d.id}" aria-disabled={auto} tabindex="-1" onkeydown={(e) => key(d.id, e)}>
              {#each coins as c (c.id)}
                {@const ok = usable(c)}
                {@const checked = sel(d.id) === c.id}
                {@const daily = dailyOf(c)}
                <div class="row" class:off={!ok}>
                  <button
                    class="opt"
                    role="radio"
                    aria-checked={checked}
                    aria-disabled={!ok || auto}
                    tabindex={ok && !auto && (checked || (!pick[d.id] && c === coins.find(usable))) ? 0 : -1}
                    onclick={() => ok && choose(d.id, c.id)}
                  >
                    <span class="sym" style="--c:{ok ? coinColor(c.id) : 'var(--label-3)'}">{c.symbol}</span>
                    <span class="txt">
                      <span class="t">
                        <span class="nm">{c.name}</span>
                        <span class="usd num" aria-label="{daily != null ? money(daily) : 'unknown'} per day">{daily != null ? money(daily) : '–'}<small>/day</small></span>
                        {#if top?.id === c.id && coins.filter(usable).length > 1}<Badge tone="good">Best</Badge>{/if}
                      </span>
                      <span class="s">
                        {#if ok}
                          {joinMeta(deviceAlgo(c), c.running && c.state !== 'mining' && STATE_LABEL[c.state])}
                        {:else}
                          {joinMeta(deviceAlgo(c), c.wallet_configured ? 'Turned off' : 'Needs a wallet')}
                        {/if}
                      </span>
                    </span>
                    {#if ok}<span class="radio" class:on={checked} aria-hidden="true"><Icon name="check" size={13} stroke={3} /></span>{/if}
                  </button>
                  {#if !ok}
                    <Button
                      size="sm"
                      variant="tinted"
                      class="acc"
                      loading={enabling === c.id}
                      label={c.wallet_configured ? `Turn on ${c.name}` : `Add a wallet for ${c.name}`}
                      onclick={() => (c.wallet_configured ? enable(c) : fix(c))}>{c.wallet_configured ? 'Turn On' : 'Add Wallet'}</Button
                    >
                    <span class="radio dis" aria-hidden="true"></span>
                  {/if}
                </div>
              {/each}
              <div class="row">
                <button class="opt" role="radio" aria-checked={sel(d.id) === null} aria-disabled={auto} tabindex={!auto && pick[d.id] === null ? 0 : -1} onclick={() => choose(d.id, null)}>
                  <span class="sym none"><Icon name="minus" size={16} /></span>
                  <span class="txt"><span class="t">Don't Mine</span><span class="s">Leave the {d.id.toUpperCase()} free</span></span>
                  <span class="radio" class:on={sel(d.id) === null} aria-hidden="true"><Icon name="check" size={13} stroke={3} /></span>
                </button>
              </div>
            </div>
          </section>
        {/if}
      {/each}
    </div>
  {/if}
</Sheet>

<style>
  .choose {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
    padding-bottom: var(--sp-4);
  }
  .gh {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
  }
  .gauto {
    margin-left: auto;
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .gf {
    margin: 7px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.35;
  }
  .grp {
    transition: opacity 250ms var(--ease-out);
  }
  .grp.locked {
    opacity: 0.55;
  }
  .grp.locked .opt {
    cursor: default;
    pointer-events: none;
  }
  :global([data-motion='reduce']) .grp {
    transition: none;
  }
  .rows {
    overflow: hidden;
    border-radius: var(--r-card);
  }
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding-right: var(--sp-3);
  }
  .row + .row::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: 62px;
    height: 0.5px;
    background: var(--separator);
  }
  .opt {
    all: unset;
    box-sizing: border-box;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 60px;
    padding: 7px 0 7px var(--sp-4);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: background-color 250ms;
  }
  .opt:active {
    background: var(--fill-3);
    transition: none;
  }
  .opt.static,
  .off .opt {
    cursor: default;
  }
  .opt.static:active,
  .off .opt:active {
    background: none;
  }
  .opt:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: 10px;
  }
  .sym {
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    display: grid;
    place-items: center;
    font-size: 0.8125rem;
    font-weight: var(--w-bold);
    letter-spacing: 0.02em;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 16%, transparent);
  }
  .sym.auto {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .sym.gainic {
    color: var(--good);
    background: color-mix(in srgb, var(--good) 14%, transparent);
  }
  .sym.none {
    color: var(--label-3);
    background: var(--fill-2);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .t {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
    font-size: var(--fs-body);
    line-height: 1.25;
    color: var(--label);
  }
  .t :global(.badge) {
    align-self: center;
  }
  .nm {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .off .t {
    color: var(--label-2);
  }
  .s {
    font-size: var(--fs-footnote);
    line-height: 1.25;
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .usd {
    flex: none;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--good);
  }
  .usd small {
    font-weight: var(--w-regular);
    color: var(--label-3);
    font-size: var(--fs-caption1);
  }
  .off .usd {
    color: var(--label-3);
  }
  .radio {
    flex: none;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    box-shadow: inset 0 0 0 1.5px var(--label-4);
    color: transparent;
    transition:
      background-color 200ms var(--ease-out),
      box-shadow 200ms var(--ease-out),
      transform 300ms var(--spring-snappy, ease-out);
  }
  .radio.on {
    background: var(--accent);
    box-shadow: none;
    color: var(--on-accent, #fff);
    transform: scale(1.04);
  }
  /* disabled radio row: dimmed glyph + trailing accessory */
  .off .sym {
    opacity: 0.7;
  }
  .row :global(.acc) {
    flex: none;
  }
  .radio.dis {
    box-shadow: inset 0 0 0 1.5px var(--fill);
  }
  /* recent auto switches: their own section (dimmed + collapsed behind a disclosure while Auto is off) */
  .grp.dim .hist,
  .grp.dim .ghh {
    opacity: 0.6;
  }
  .ghh {
    margin: 0;
    font: inherit;
    letter-spacing: inherit;
    text-transform: inherit;
  }
  .gdisc {
    margin: -12px -8px -12px auto;
    min-height: 44px;
    padding: 0 8px;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    border: 0;
    background: none;
    font: inherit;
    text-transform: none;
    letter-spacing: 0;
    font-size: var(--fs-footnote);
    color: var(--accent);
    cursor: pointer;
  }
  .chev {
    display: grid;
    place-items: center;
    transition: transform 220ms var(--ease-out);
  }
  .chev.open {
    transform: rotate(180deg);
  }
  :global([data-motion='reduce']) .chev {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .chev {
      transition: none;
    }
  }
  .hist {
    padding: 0 var(--sp-3) 0 var(--sp-4);
  }
  .hrow {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 56px;
    padding: 8px 0;
  }
  .hrow + .hrow::before {
    content: '';
    position: absolute;
    top: 0;
    right: calc(-1 * var(--sp-3));
    left: 40px;
    height: 0.5px;
    background: var(--separator);
  }
  .hsym {
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--label-2);
    background: var(--fill-2);
  }
  .ht {
    font-size: var(--fs-subhead);
    line-height: 1.25;
    color: var(--label);
  }
  .hs {
    font-size: var(--fs-footnote);
    line-height: 1.3;
    color: var(--label-3);
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }
  .gain {
    flex: none;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--good);
  }
  .gain small {
    font-weight: var(--w-regular);
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .hempty {
    margin: 0;
    padding: 12px 0;
    min-height: 44px;
    box-sizing: border-box;
    font-size: var(--fs-footnote);
    line-height: 1.3;
    color: var(--label-3);
  }
  .est {
    margin: 0;
    text-align: center;
    font-size: var(--fs-footnote);
    line-height: 1.3;
    color: var(--label-2);
  }
  .est b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .est .act {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  /* nav-bar Cancel / Done (iOS sheet): centred title, equal side slots, bold Done */
  :global(.panel.ao-choose .titles) {
    text-align: center;
  }
  :global(.panel.ao-choose .lead),
  :global(.panel.ao-choose .trail) {
    min-width: 76px;
  }
  :global(.panel.ao-choose .trail) {
    justify-content: flex-end;
  }
  :global(.ao-choose .nb) {
    min-height: 44px;
  }
  :global(.ao-choose .nb.done) {
    font-weight: var(--w-semibold);
  }
</style>
