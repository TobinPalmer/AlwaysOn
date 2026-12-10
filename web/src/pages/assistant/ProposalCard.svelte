<!--
  An action the assistant proposes. Nothing runs until you confirm: a tap for safe actions, a hold
  for dangerous ones (restart, shut down, install updates…).
-->
<script lang="ts" module>
  import type { IconName } from '$lib/ui/icons';

  const ICONS: [RegExp, IconName][] = [
    [/^power\.(lock)/, 'lock'],
    [/^power\.(sleep|hibernate)/, 'sleep'],
    [/^power\.restart/, 'restart'],
    [/^power\.(shutdown|logout)/, 'power'],
    [/^power\.display/, 'moon'],
    [/^power\./, 'power'],
    [/^perf\.set_fan|^fans?\./, 'fan'],
    [/^perf\./, 'gauge'],
    [/^audio\.(set_)?mute/, 'volume-mute'],
    [/^audio\./, 'volume'],
    [/^display\./, 'sun'],
    [/^media\./, 'play'],
    [/^miner\./, 'miner'],
    [/^packages\./, 'package'],
    [/^vpn\./, 'vpn'],
    [/^screen\./, 'screen'],
    [/^camera\./, 'camera'],
    [/^process(es)?\./, 'activity'],
    [/^notify|^notifications?\./, 'bell'],
    [/^clipboard\./, 'clipboard'],
    [/^apps?\.|^windows?\./, 'apps'],
    [/^automations?\./, 'automation'],
    [/^shortcuts?\./, 'shortcut'],
    [/^ai\./, 'sparkle'],
    [/^network\.|^wifi\./, 'wifi'],
  ];
  export const iconFor = (action: string): IconName => ICONS.find(([re]) => re.test(action))?.[1] ?? 'bolt';

  /** {mode:'silent', value:0.35} → ["Silent", "35%"] */
  export function argChips(args: Record<string, unknown>): string[] {
    return Object.entries(args ?? {})
      .filter(([, v]) => v !== null && v !== undefined && v !== '' && typeof v !== 'object')
      .slice(0, 4)
      .map(([k, v]) => {
        if (typeof v === 'number' && /value|volume|level|brightness|pct/.test(k) && v <= 1) return `${Math.round(v * 100)}%`;
        if (typeof v === 'boolean') return `${k.replace(/_/g, ' ')}: ${v ? 'on' : 'off'}`;
        if (typeof v === 'string' && v.length < 24) return v[0].toUpperCase() + v.slice(1).replace(/_/g, ' ');
        return `${k.replace(/_/g, ' ')}: ${String(v).slice(0, 24)}`;
      });
  }
</script>

<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import type { Prop } from './store.svelte';

  let { p, onrun, ondismiss }: { p: Prop; onrun: () => void | Promise<unknown>; ondismiss: () => void } = $props();

  const chips = $derived(argChips(p.args));
  const icon = $derived(iconFor(p.action));
  const open = $derived(p.status === 'proposed' || p.status === 'failed');
</script>

<div class="prop" class:danger={p.dangerous} class:closed={!open} data-status={p.status} role="group" aria-label="Suggested action: {p.title}">
  <div class="head">
    <span class="ico" aria-hidden="true"><Icon name={icon} size={20} stroke={2} /></span>
    <div class="txt">
      <div class="title">{p.title}</div>
      {#if p.reason}<div class="reason">{p.reason}</div>{/if}
    </div>
    {#if p.status === 'executed'}
      <span class="state good"><Icon name="check-circle" size={18} stroke={2.2} />Done</span>
    {:else if p.status === 'running'}
      <span class="state"><Spinner size={16} />Running</span>
    {:else if p.status === 'rejected'}
      <span class="state muted">Dismissed</span>
    {/if}
  </div>

  {#if chips.length && open}
    <div class="chips">
      {#each chips as c (c)}<span class="chip">{c}</span>{/each}
      {#if p.dangerous}<span class="chip warn"><Icon name="shield" size={12} stroke={2.2} />Needs confirmation</span>{/if}
    </div>
  {:else if p.dangerous && open}
    <div class="chips"><span class="chip warn"><Icon name="shield" size={12} stroke={2.2} />Needs confirmation</span></div>
  {/if}

  {#if p.status === 'failed' && p.error}
    <p class="err"><Icon name="error" size={15} stroke={2.2} />{p.error}</p>
  {/if}

  {#if open}
    <div class="row">
      {#if p.dangerous}
        <div class="hold"><HoldButton label="Hold to {p.title.toLowerCase()}" holdingLabel="Keep holding…" icon={icon} tone="bad" onconfirm={onrun} /></div>
        <Button variant="plain" size="sm" onclick={ondismiss}>Not now</Button>
      {:else}
        <Button variant="gray" size="sm" onclick={ondismiss}>Not now</Button>
        <Button variant="filled" size="sm" icon={p.status === 'failed' ? 'refresh' : 'check'} haptic="medium" onclick={() => onrun()}>{p.status === 'failed' ? 'Try again' : 'Run'}</Button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .prop {
    margin-top: 10px;
    padding: 14px;
    border-radius: 18px;
    background: var(--surface);
    border: 0.5px solid var(--hairline);
    animation: ao-rise-in var(--dur-spring-smooth) var(--spring-smooth) both;
  }
  .prop.danger {
    border-color: color-mix(in oklch, var(--bad) 35%, transparent);
  }
  .prop.closed {
    padding: 10px 14px;
    background: var(--fill-3);
    border-color: transparent;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .ico {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 11px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .danger .ico {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .closed .ico {
    width: 28px;
    height: 28px;
    border-radius: 9px;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .txt {
    flex: 1;
    min-width: 0;
  }
  .title {
    font-size: var(--fs-callout);
    font-weight: var(--w-semibold);
    line-height: 1.25;
  }
  .closed .title {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .reason {
    margin-top: 2px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }
  .closed .reason {
    display: none;
  }
  .state {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .state.good {
    color: var(--good);
    animation: ao-rise-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .state.muted {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 10px 0 0 48px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 9px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .chip.warn {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .err {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin: 10px 0 0 48px;
    color: var(--bad);
    font-size: var(--fs-footnote);
    line-height: 1.35;
  }
  .err :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 12px;
  }
  .hold {
    flex: 1;
    min-width: 0;
  }
</style>
