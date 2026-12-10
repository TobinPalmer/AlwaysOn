<!--
  "Choose Coins" sheet (#/miner?sheet=coins): one radio group per device (GPU / CPU) because the
  agent mines one coin per device. Every row shows $/day, the best-paying option per device gets a
  "Best" badge, disabled / wallet-less coins get an inline "Enable" / "Add Wallet" deep link, and the
  CTA only lights up when the selection differs ("Switch to Monero", "Mine Pearl + Monero").
  "Auto" picks the best-paying coin for that device when applied (continuous profit switching
  needs the agent — see backend gaps).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { runAction } from '$lib/core/actions';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { money } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import type { MinerCoin, MinerStatus } from '$lib/types/miner';
  import { coinColor, dailyOf, deviceAlgo, STATE_LABEL } from './shared';

  interface Props {
    open: boolean;
    m: MinerStatus | undefined;
  }
  let { open = $bindable(), m }: Props = $props();

  type Dev = 'gpu' | 'cpu';
  const AUTO = '__auto';
  const DEVS: { id: Dev; label: string }[] = [
    { id: 'gpu', label: 'Graphics Card' },
    { id: 'cpu', label: 'Processor' },
  ];

  const usable = (c: MinerCoin) => c.enabled && c.wallet_configured;
  const isOn = (c: MinerCoin) => c.desired || (c.running && c.state !== 'stopping');
  const current = $derived(m ? m.coins.filter(isOn).map((c) => c.id) : []);

  /** device → coin id | AUTO | null (off) */
  let pick = $state<Record<Dev, string | null>>({ gpu: null, cpu: null });
  let applying = $state(false);
  let seeded = false;
  $effect(() => {
    if (!open) {
      seeded = false;
      return;
    }
    if (seeded || !m) return;
    seeded = true;
    const next: Record<Dev, string | null> = { gpu: null, cpu: null };
    for (const c of m.coins) if (isOn(c)) next[c.device] = c.id;
    pick = next;
  });

  const byDev = (d: Dev) => (m?.coins ?? []).filter((c) => c.device === d);
  function best(d: Dev): MinerCoin | null {
    const cs = byDev(d).filter(usable);
    let b: MinerCoin | null = null;
    for (const c of cs) if ((dailyOf(c) ?? -1) > (b ? (dailyOf(b) ?? -1) : -1)) b = c;
    return b && dailyOf(b) != null ? b : null;
  }
  const resolved = $derived(
    DEVS.map((d) => (pick[d.id] === AUTO ? (best(d.id)?.id ?? null) : pick[d.id])).filter((x): x is string => !!x),
  );
  const name = (id: string) => m?.coins.find((c) => c.id === id)?.name ?? id.toUpperCase();
  const same = $derived(resolved.length === current.length && resolved.every((id) => current.includes(id)));
  const added = $derived(resolved.filter((id) => !current.includes(id)));
  const removed = $derived(current.filter((id) => !resolved.includes(id)));
  const cta = $derived.by(() => {
    if (same) return 'No Changes';
    if (!resolved.length) return 'Stop Mining';
    if (!removed.length) return `Mine ${resolved.map(name).join(' + ')}`;
    if (!added.length) return `Stop ${removed.map(name).join(' + ')}`;
    return `Switch to ${added.map(name).join(' + ')}`;
  });
  const total = $derived(resolved.reduce((s, id) => s + (dailyOf(m!.coins.find((c) => c.id === id)!) ?? 0), 0));

  function choose(d: Dev, id: string | null) {
    if (pick[d] === id) return;
    haptic('select');
    pick = { ...pick, [d]: id };
  }
  function key(d: Dev, e: KeyboardEvent) {
    const opts = [...byDev(d).filter(usable).map((c) => c.id), AUTO, null];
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

  async function apply() {
    if (same || applying || !m) return;
    applying = true;
    const before = [...current];
    try {
      await runAction('miner.set_coins', { coins: resolved }, { silent: true });
      haptic('success');
      open = false;
      const msg = resolved.length ? `Mining ${resolved.map(name).join(' + ')}` : 'Mining stopped';
      toast.undo(msg, () => {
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

<Sheet bind:open title="Choose Coins" subtitle="One coin per device — the GPU and CPU can mine together" detents={['auto']} closeButton>
  {#if m}
    <div class="choose">
      {#each DEVS as d (d.id)}
        {@const coins = byDev(d.id)}
        {@const top = best(d.id)}
        {#if coins.length}
          <section class="grp">
            <h3 class="t-eyebrow gh" id="grp-{d.id}"><Icon name={d.id} size={14} />{d.label}</h3>
            <div class="rows surface" role="radiogroup" aria-labelledby="grp-{d.id}" tabindex="-1" onkeydown={(e) => key(d.id, e)}>
              {#each coins as c (c.id)}
                {@const ok = usable(c)}
                {@const checked = pick[d.id] === c.id}
                {@const daily = dailyOf(c)}
                <div class="row" class:off={!ok}>
                  <button
                    class="opt"
                    role="radio"
                    aria-checked={checked}
                    aria-disabled={!ok}
                    tabindex={ok && (checked || (!pick[d.id] && c === coins.find(usable))) ? 0 : -1}
                    onclick={() => ok && choose(d.id, c.id)}
                  >
                    <span class="sym" style="--c:{ok ? coinColor(c.id) : 'var(--label-3)'}">{c.symbol}</span>
                    <span class="txt">
                      <span class="t">{c.name}{#if top?.id === c.id && coins.filter(usable).length > 1}<Badge tone="good">Best</Badge>{/if}</span>
                      <span class="s">
                        {#if ok}
                          {deviceAlgo(c)}{c.running && c.state !== 'mining' ? ` · ${STATE_LABEL[c.state]}` : ''}
                        {:else}
                          {c.enabled ? 'No wallet yet' : 'Turned off in settings'}
                        {/if}
                      </span>
                    </span>
                    <span class="usd num" class:dim={!ok}>{daily != null ? `${money(daily)}` : '–'}<small>/day</small></span>
                    {#if ok}<span class="radio" class:on={checked} aria-hidden="true"><Icon name="check" size={13} stroke={3} /></span>{/if}
                  </button>
                  {#if !ok}
                    <Button size="sm" variant="tinted" onclick={() => fix(c)}>{c.enabled ? 'Add Wallet' : 'Enable'}</Button>
                  {/if}
                </div>
              {/each}
              {#if coins.filter(usable).length > 1}
                <div class="row">
                  <button class="opt" role="radio" aria-checked={pick[d.id] === AUTO} tabindex={pick[d.id] === AUTO ? 0 : -1} onclick={() => choose(d.id, AUTO)}>
                    <span class="sym auto"><Icon name="sparkle" size={16} /></span>
                    <span class="txt"><span class="t">Most Profitable</span><span class="s">Picks the best payer when applied{top ? ` · now ${top.name}` : ''}</span></span>
                    <span class="radio" class:on={pick[d.id] === AUTO} aria-hidden="true"><Icon name="check" size={13} stroke={3} /></span>
                  </button>
                </div>
              {/if}
              <div class="row">
                <button class="opt" role="radio" aria-checked={pick[d.id] === null} tabindex={pick[d.id] === null ? 0 : -1} onclick={() => choose(d.id, null)}>
                  <span class="sym none"><Icon name="minus" size={16} /></span>
                  <span class="txt"><span class="t">Don't Mine</span><span class="s">Leave the {d.id.toUpperCase()} free</span></span>
                  <span class="radio" class:on={pick[d.id] === null} aria-hidden="true"><Icon name="check" size={13} stroke={3} /></span>
                </button>
              </div>
            </div>
          </section>
        {/if}
      {/each}
      <div class="foot">
        {#if !same && resolved.length}<p class="est num">About <b>{money(total)}/day</b> before electricity</p>{/if}
        <Button variant={same ? 'gray' : resolved.length ? 'filled' : 'destructive'} size="lg" full icon={same ? undefined : resolved.length ? 'play' : 'stop'} disabled={same} loading={applying} haptic={false} onclick={apply}>{cta}</Button>
      </div>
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
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 60px;
    padding: 8px 0 8px var(--sp-4);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: background-color 250ms;
  }
  .opt:active {
    background: var(--fill-3);
    transition: none;
  }
  .opt:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: 10px;
  }
  .off .opt {
    cursor: default;
  }
  .off .opt:active {
    background: none;
  }
  .sym {
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    display: grid;
    place-items: center;
    font-size: 11px;
    font-weight: var(--w-bold);
    letter-spacing: 0.02em;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 16%, transparent);
  }
  .sym.auto {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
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
    align-items: center;
    gap: 8px;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .off .t {
    color: var(--label-2);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .usd {
    flex: none;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .usd small {
    font-weight: var(--w-regular);
    color: var(--label-3);
    font-size: var(--fs-caption1);
  }
  .usd.dim {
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
  .foot {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .est {
    margin: 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .est b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
</style>
