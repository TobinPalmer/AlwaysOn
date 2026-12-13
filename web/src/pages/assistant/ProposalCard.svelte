<!--
  An action the assistant proposes. Nothing runs until you confirm: a tap for safe actions, a hold
  for dangerous ones (restart, shut down, install updates…). Shows the expected effect before you
  confirm ("~78°C · −12% hashrate"), then "Done · 3:42 PM" with a 10-second Undo (draining ring) for
  reversible actions, "Undone" after, and Retry when it failed.

    <ProposalCard {p} onrun={() => chat.runProp(m, p)} ondismiss={() => chat.dismissProp(p)} onundo={() => chat.undoProp(m, p)} />

  The module also exports the bits PlanCard / Message reuse: `iconFor`, `argChips`, `UNDO_MS`,
  `undoLeft`, `undoClock`, `doneAt` (the Undo pill itself is ./UndoPill.svelte).
-->
<script lang="ts" module>
  import type { IconName } from '$lib/ui/icons';
  import { timeOfDay, dayDate } from '$lib/core/format';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { UNDO_MS } from './UndoPill.svelte';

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

  /** Generic name for an action id, for "Always allow …" / the Allowed list ("Change volume", not "Set volume to 30%"). */
  const LABELS: [RegExp, string][] = [
    [/^perf\.set_mode/, 'Change performance mode'],
    [/^perf\.set_fan|^fans?\./, 'Change fan speed'],
    [/^audio\.(set_)?mute/, 'Mute or unmute'],
    [/^audio\./, 'Change volume'],
    [/^display\.set_brightness/, 'Change brightness'],
    [/^display\./, 'Change display settings'],
    [/^miner\.stop|^miner\.pause/, 'Pause the miner'],
    [/^miner\.start|^miner\.resume/, 'Start the miner'],
    [/^miner\./, 'Control the miner'],
    [/^media\./, 'Control playback'],
    [/^power\.lock/, 'Lock the PC'],
    [/^power\.display/, 'Turn off the display'],
    [/^vpn\./, 'Connect or disconnect VPN'],
    [/^notify|^notifications?\./, 'Change notifications'],
  ];
  export const actionLabel = (action: string, fallback?: string): string => LABELS.find(([re]) => re.test(action))?.[1] ?? fallback ?? action;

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

  /** how long a finished reversible action offers Undo */
  export { UNDO_MS };
  /** ms of Undo window left (0 = expired / no timestamp) */
  export const undoLeft = (done_ms: number | undefined, now: number) => (done_ms ? Math.max(0, UNDO_MS - (now - done_ms)) : 0);
  /** "3:42 PM" today, "Tue, Dec 8" otherwise */
  export function doneAt(ms: number | undefined): string {
    if (!ms) return '';
    return new Date(ms).toDateString() === new Date().toDateString() ? timeOfDay(ms) : dayDate(ms);
  }

  /**
   * Re-render while any Undo window is open (the ring drains in CSS; this flips it off at expiry and
   * keeps the seconds fresh). Call during component init: `const clock = undoClock(() => [p.done_ms])`.
   */
  export function undoClock(stamps: () => (number | undefined)[]) {
    const s = $state({ now: Date.now() });
    $effect(() => {
      const open = stamps().some((t) => undoLeft(t, Date.now()) > 0);
      if (!open) return;
      s.now = Date.now();
      const id = setInterval(() => (s.now = Date.now()), 500);
      return () => clearInterval(id);
    });
    return s;
  }

</script>

<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import UndoPill from './UndoPill.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { chat, type Prop } from './store.svelte.js';
  import { jobProgress } from './delta';

  interface Props {
    p: Prop;
    onrun: () => void | Promise<unknown>;
    ondismiss: () => void;
    /** reverse a finished reversible action (offered for 10 s when `p.undo` exists) */
    onundo?: () => void | Promise<unknown>;
    onimage?: (src: string, name?: string) => void;
  }
  let { p, onrun, ondismiss, onundo, onimage }: Props = $props();

  const chips = $derived(argChips(p.args));
  const icon = $derived(iconFor(p.action));
  const open = $derived(p.status === 'proposed' || p.status === 'failed');
  const reversible = $derived(p.status === 'executed' && !!p.undo && !p.undone && !!onundo);
  const clock = undoClock(() => [reversible ? p.done_ms : undefined]);
  const left = $derived(reversible ? undoLeft(p.done_ms, clock.now) : 0);
  let undoing = $state(false);

  async function undo() {
    if (undoing || !onundo) return;
    haptic('medium');
    undoing = true;
    try {
      await onundo();
    } finally {
      undoing = false;
    }
  }

  // ---------------------------------------------------------------- trust ("Always allow")
  const label = $derived(actionLabel(p.action, p.title));
  const trusted = $derived(chat.isTrusted(p.action));
  // risky actions always ask, so they never offer "Always allow"
  const canTrust = $derived(!p.dangerous && (open || p.status === 'executed'));
  let trustMenu = $state<ReturnType<typeof ContextMenu>>();
  const trustItems = $derived(
    trusted
      ? [{ label: 'Stop allowing', icon: 'shield' as const, run: () => setTrust(false) }]
      : [{ label: `Always allow “${label}”`, icon: 'check-circle' as const, run: () => setTrust(true) }],
  );
  function setTrust(on: boolean) {
    chat.setTrusted(p.action, on, label);
    haptic('success');
    toast.success(on ? `“${label}” will run without asking` : `“${label}” will ask first again`, { duration: 2200 });
  }

  // ---------------------------------------------------------------- long-running job progress
  let now = $state(Date.now());
  $effect(() => {
    if (!p.job || p.job.done) return;
    now = Date.now();
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });
  const progress = $derived(p.job ? jobProgress(p.job, now) : 0);
  const minsLeft = $derived(p.job && !p.job.done ? Math.max(0, Math.ceil((p.job.started_ms + p.job.eta_ms - now) / 60e3)) : 0);
</script>

<div class="prop" class:danger={p.dangerous && open} class:closed={!open} class:undone={p.undone} data-status={p.status} role="group" aria-label="Suggested action: {p.title}">
  <div class="head">
    <span class="ico" aria-hidden="true"><Icon name={p.undone ? 'history' : icon} size={open ? 20 : 16} stroke={2} /></span>
    <div class="txt">
      <div class="title">{p.title}</div>
      {#if open && p.reason}<div class="reason">{p.reason}</div>{/if}
      {#if !open}
        <div class="sub" aria-live="polite">
          {#if p.undone}
            <span class="muted">Undone</span>
          {:else if p.status === 'executed'}
            <span class="good">Done</span>{#if p.done_ms}<span class="when"> · {doneAt(p.done_ms)}</span>{/if}{#if p.auto}<span class="when"> · Ran without asking</span>{/if}
          {:else if p.status === 'running'}
            <span>Running…</span>
          {:else if p.status === 'rejected'}
            <span class="muted">Dismissed</span>
          {/if}
        </div>
      {/if}
    </div>
    {#if p.status === 'running'}
      <span class="state"><Spinner size={16} /></span>
    {:else if left > 0 || undoing}
      <span class="state"><UndoPill {left} busy={undoing} onclick={undo} /></span>
    {:else if p.status === 'executed' && !p.undone}
      <span class="state good pop" aria-hidden="true"><Icon name="check-circle" size={20} stroke={2.2} /></span>
    {/if}
    {#if canTrust}
      <ContextMenu bind:this={trustMenu} items={trustItems} title={trusted ? 'Runs without asking' : undefined}>
        <button
          class="more"
          class:on={trusted}
          onclick={() => { haptic('tick'); void trustMenu?.show(); }}
          aria-label={trusted ? `${label}: runs without asking. Options` : 'Action options'}
          aria-haspopup="menu"
        >
          <Icon name={trusted ? 'shield' : 'ellipsis'} size={18} stroke={2.2} />
        </button>
      </ContextMenu>
    {/if}
  </div>

  {#if p.status === 'executed' && p.delta && !p.undone}
    <div class="delta" aria-label="{p.delta.label} {p.delta.from} to {p.delta.to}{p.delta.unit ?? ''}">
      <span class="dk">{p.delta.label}</span>
      <span class="dfrom num">{p.delta.from}</span>
      <Icon name="chevron-right" size={12} stroke={2.6} />
      <span class="dto num">{p.delta.to}{#if p.delta.unit}<span class="du">{p.delta.unit === '%' || p.delta.unit === '°C' ? '' : ' '}{p.delta.unit}</span>{/if}</span>
    </div>
  {/if}

  {#if p.job && p.status === 'executed' && !p.undone}
    <div class="job" role="status">
      <div class="jtop">
        <Icon name={p.job.done ? 'check-circle' : 'desktop'} size={14} stroke={2.2} />
        <span class="jl">{p.job.done ? 'Finished on your PC' : 'Continues on your PC'}</span>
        <span class="jr num">{p.job.done ? '' : minsLeft <= 1 ? 'under a minute' : `about ${minsLeft} min left`}</span>
      </div>
      <div class="bar" aria-hidden="true"><span style="transform:scaleX({progress})" class:done={p.job.done}></span></div>
      <div class="jsub">{p.job.label}</div>
    </div>
  {/if}

  {#if p.status === 'executed' && (p.image ?? p.thumb) && !p.undone}
    {@const shot = p.image ?? p.thumb!}
    <button
      type="button"
      class="shot tap"
      aria-label="Open captured image: {p.title}"
      onclick={() => {
        haptic('light');
        onimage?.(shot, p.title);
      }}
    >
      <img src={shot} alt={p.title} />
      <span class="shot-cap">Tap to view full screen</span>
    </button>
  {/if}

  {#if open && p.effect}
    <div class="effect">
      <Icon name="trending-up" size={13} stroke={2.4} />
      <span><span class="ek">Expected</span> {p.effect}</span>
    </div>
  {/if}

  {#if open && (chips.length || p.dangerous)}
    <div class="chips">
      {#each chips as c (c)}<span class="chip">{c}</span>{/each}
      {#if p.dangerous}<span class="chip warn"><Icon name="shield" size={12} stroke={2.2} />Needs confirmation</span>{/if}
    </div>
  {/if}

  {#if p.status === 'failed'}
    <p class="err" role="alert">
      <Icon name="error" size={15} stroke={2.2} />
      <span>{p.error ?? 'It didn’t work.'}{#if p.done_ms}<span class="when"> · {doneAt(p.done_ms)}</span>{/if}</span>
    </p>
  {/if}

  {#if open}
    <div class="row">
      {#if p.dangerous}
        <div class="hold"><HoldButton label="Hold to {p.title.toLowerCase()}" holdingLabel="Keep holding…" icon={p.status === 'failed' ? 'refresh' : icon} tone="bad" onconfirm={onrun} /></div>
        <Button variant="plain" size="sm" onclick={ondismiss}>Not now</Button>
      {:else}
        <Button variant="gray" size="sm" onclick={ondismiss}>Not now</Button>
        <Button variant="filled" size="sm" icon={p.status === 'failed' ? 'refresh' : 'check'} haptic="medium" onclick={() => onrun()}>{p.status === 'failed' ? 'Retry' : 'Run'}</Button>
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
    padding: 6px 8px 6px 10px;
    min-height: 56px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    background: var(--fill-3);
    border-color: transparent;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .closed .head {
    gap: 10px;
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
    width: 32px;
    height: 32px;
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
  }
  .undone .title {
    color: var(--label-2);
  }
  .reason {
    margin-top: 2px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }
  .sub {
    margin-top: 1px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .sub .good {
    color: var(--good);
    font-weight: var(--w-semibold);
  }
  .sub .muted,
  .when {
    color: var(--label-3);
  }
  .state {
    flex: none;
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding-right: 4px;
    color: var(--label-2);
  }
  .state.good {
    color: var(--good);
    padding-right: 6px;
  }
  .state.pop {
    animation: ao-rise-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }

  .effect {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 10px 0 0 48px;
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
  }
  .effect :global(svg) {
    flex: none;
    color: var(--accent);
  }
  .ek {
    color: var(--label-2);
    font-weight: var(--w-regular);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 8px 0 0 48px;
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

  /* ---------------- trust menu button ---------------- */
  .more {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -6px -8px -6px -6px;
    border-radius: 12px;
    color: var(--label-3);
    transition:
      color var(--dur-fast) var(--ease-out),
      transform var(--dur-press) var(--ease-out);
  }
  .closed .more {
    margin: -6px -4px -6px -8px;
  }
  .more.on {
    color: var(--accent);
  }
  .more:hover {
    color: var(--label);
  }
  .more:active {
    transform: scale(0.9);
    background: var(--fill-3);
  }
  .more:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }

  /* ---------------- live result ("Fans 2400 › 1600 rpm") ---------------- */
  .delta {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    margin: 4px 0 2px 42px;
    padding: 0 10px;
    border-radius: var(--r-pill);
    background: var(--good-bg);
    color: var(--good);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    animation: ao-rise-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .dk {
    color: var(--label-2);
    font-weight: var(--w-medium);
  }
  .dfrom {
    color: var(--label-3);
    text-decoration: line-through;
    text-decoration-thickness: 1px;
  }
  .delta :global(svg) {
    color: var(--label-3);
  }
  .dto {
    display: inline-block;
    animation: delta-in 520ms var(--spring-smooth, var(--ease-out)) 180ms both;
  }
  .du {
    font-weight: var(--w-medium);
  }
  @keyframes delta-in {
    from {
      opacity: 0;
      transform: translateX(-6px) scale(0.92);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  /* ---------------- long-running job ---------------- */
  .job {
    margin: 6px 4px 4px 42px;
  }
  .jtop {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .jtop :global(svg) {
    flex: none;
    color: var(--accent);
  }
  .jl {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .jr {
    margin-left: auto;
    color: var(--label-3);
  }
  .bar {
    height: 4px;
    margin-top: 6px;
    border-radius: 2px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left center;
    transition: transform 1s linear;
  }
  .bar span.done {
    background: var(--good);
  }
  .jsub {
    margin-top: 4px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }

  :global([data-motion='reduce']) .state.pop,
  :global([data-motion='reduce']) .delta,
  :global([data-motion='reduce']) .dto {
    animation: none;
  }
  :global([data-motion='reduce']) .bar span {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .delta,
    .dto {
      animation: none;
    }
    .bar span {
      transition: none;
    }
  }
  .shot {
    display: flex;
    flex-direction: column;
    gap: 5px;
    width: 100%;
    margin-top: 10px;
    padding: 0;
    border: 0;
    background: none;
    text-align: left;
  }
  .shot img {
    display: block;
    width: 100%;
    max-height: 280px;
    object-fit: cover;
    border-radius: 12px;
    border: 0.5px solid var(--hairline);
    background: var(--fill-2);
  }
  .shot-cap {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    padding: 0 2px;
  }
</style>
