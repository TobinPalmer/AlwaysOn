<!-- "Is it safe to update?": the deterministic plan from `buildPlan` (safe now / best tonight / hold back),
     explained by the AI (`/ai/ask` topic `packages.safety`), with one button that installs only the safe
     ones (one POST /packages/upgrade per manager, via `requestsFor`). Tap a row to leave it out. -->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import AiAnswer from '../AiAnswer.svelte';
  import AppIcon from './AppIcon.svelte';
  import { buildPlan, clock, isSecurity, verDiff, type Maintenance, type MgrX, type PlanItem } from './model';

  interface Props {
    open: boolean;
    managers: MgrX[];
    maintenance?: Maintenance | null;
    /** an update job is already running */
    running?: boolean;
    onrun: (items: PlanItem[]) => Promise<unknown>;
    onopen: (it: PlanItem) => void;
    ontonight: () => void;
    /** "Install anyway" on a held-back update (one POST /packages/upgrade for it) */
    oninstall: (it: PlanItem) => Promise<unknown>;
  }
  let { open = $bindable(), managers, maintenance = null, running = false, onrun, onopen, ontonight, oninstall }: Props = $props();

  const plan = $derived(buildPlan(managers));
  const key = (it: PlanItem) => `${it.m.id}|${it.u.id}`;
  // excluded rows survive live updates; installed ones simply drop out of the plan
  let off = $state<Record<string, boolean>>({});
  const chosen = $derived(plan.run.filter((it) => !off[key(it)]));

  let nonce = $state(0);
  let wasOpen = false;
  $effect(() => {
    if (open && !wasOpen) {
      off = {};
      armed = null;
      started = {};
      nonce = Date.now();
    }
    wasOpen = open;
  });
  const aiOk = $derived(!caps.known || caps.has('ai'));
  // snapshot for the AI once per open (AiAnswer re-asks whenever its context changes, and live progress
  // changes the plan every few seconds)
  const ctx = $derived.by(() => {
    if (!nonce) return null;
    const p = untrack(() => buildPlan(managers));
    return {
      topic: 'packages.safety',
      title: 'Is it safe to update?',
      data: {
        plan: {
          run: p.run.map((i) => ({ name: i.u.name, security: isSecurity(i.u) })),
          hold: p.hold.map((i) => ({ name: i.u.name, id: i.u.id, from: i.u.current, to: i.u.latest, reason: i.reason ?? '', why: i.why })),
          later: p.later.map((i) => ({ name: i.u.name, reason: i.reason ?? '' })),
        },
      },
    };
  });

  let starting = $state(false);
  async function go() {
    starting = true;
    try {
      await onrun(chosen);
      open = false;
    } finally {
      starting = false;
    }
  }
  const short = (it: PlanItem) =>
    it.m.id === 'winupdate' ? it.u.name.replace(/^\d{4}-\d{2}\s+/, '').replace(/ for Windows 11, version \w+/, '').replace(/^Microsoft Defender Antivirus – /, 'Defender ') : it.u.name;

  // "Install anyway": the first tap arms an in-place Confirm (resets after 4 s), the second installs.
  // Firmware and Update-All-only items can't install on their own here: the button opens their sheet instead.
  let armed = $state<string | null>(null);
  let started = $state<Record<string, boolean>>({});
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  const direct = (it: PlanItem) => !it.u.firmware && !it.u.truncated && (it.m.features.upgrade_selected || it.m.updates.length === 1);
  function anyway(it: PlanItem) {
    if (!direct(it)) return onopen(it);
    armed = key(it);
    haptic('warning');
    clearTimeout(armTimer);
    armTimer = setTimeout(() => (armed = null), 4000);
  }
  async function confirmInstall(it: PlanItem) {
    const k = key(it);
    clearTimeout(armTimer);
    armed = null;
    started[k] = true;
    try {
      await oninstall(it);
    } catch {
      started[k] = false;
    }
  }
  $effect(() => () => clearTimeout(armTimer));
</script>

<!-- held-back row: an invisible full-row button opens the details, the Install anyway capsule is its sibling -->
{#snippet held(it: PlanItem)}
  {@const k = key(it)}
  <div class="hr">
    <Pressable class="hr-hit" feedback="highlight" haptic="tick" onclick={() => onopen(it)} label="{it.u.name}: {it.reason}. {it.why ?? ''} Details">
      <span class="sr-only">Details</span>
    </Pressable>
    <span class="ico"><AppIcon manager={it.m.id} id={it.u.id} name={it.u.name} size={32} glyph={it.m.id === 'winupdate' ? 'download' : undefined} /></span>
    <span class="pt">
      <span class="pn">{short(it)}</span>
      <span class="ps"><b class="why tone-{it.tone ?? 'neutral'}">{it.reason}</b>{#if it.why}<span class="wy"> · {it.why}</span>{/if}</span>
    </span>
    <span class="ha">
      {#if started[k]}
        <span class="hst"><Spinner size={15} />Started</span>
      {:else if armed === k}
        <Button variant="filled" size="sm" class="hp" haptic="medium" disabled={running} label="Confirm installing {it.u.name} {it.u.latest}" onclick={() => confirmInstall(it)}>Confirm</Button>
      {:else}
        <Button variant="gray" size="sm" class="hp" disabled={running} label="Install {it.u.name} anyway" onclick={() => anyway(it)}>Install anyway</Button>
      {/if}
    </span>
  </div>
{/snippet}

{#snippet row(it: PlanItem, mode: 'run' | 'later' | 'hold')}
  {@const out = mode === 'run' && !!off[key(it)]}
  <Pressable
    class="pi"
    feedback="highlight"
    haptic={mode === 'run' ? 'select' : 'tick'}
    onclick={() => (mode === 'run' ? (off[key(it)] = !off[key(it)]) : onopen(it))}
    label={mode === 'run' ? `${out ? 'Include' : 'Leave out'} ${it.u.name}` : `${it.u.name}: ${it.reason}`}
  >
    <span class="ico" class:out><AppIcon manager={it.m.id} id={it.u.id} name={it.u.name} size={32} glyph={it.m.id === 'winupdate' ? 'download' : undefined} /></span>
    <span class="pt" class:out>
      <span class="pn">{short(it)}</span>
      <span class="ps num">
        {#if mode === 'run'}
          {@const vd = verDiff(it.u.current, it.u.latest)}
          {#if vd.base}{vd.base}{' · '}{/if}{vd.from} → <b class="vto">{vd.to}</b>{#if isSecurity(it.u)}<span class="sec">&nbsp;· Security</span>{/if}
        {:else}
          <span class="why tone-{it.tone ?? 'neutral'}">{it.reason}</span>
        {/if}
      </span>
    </span>
    {#if mode === 'run'}
      <span class="chk" class:on={!out} aria-hidden="true"><Icon name="check" size={13} stroke={3} /></span>
    {:else}
      <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={14} stroke={2.4} /></span>
    {/if}
  </Pressable>
{/snippet}

<Sheet bind:open title="Is it safe to update?" detents={['large']}>
  <div class="sum">
    <span class="big num">{plan.run.length}</span>
    <div>
      <h3>{plan.run.length === 1 ? 'update is' : 'updates are'} safe to install now</h3>
      <p>
        {plan.security ? `${plan.security} with security fixes` : 'Patch and minor releases'}{plan.later.length ? ` · ${plan.later.length} best tonight` : ''}{plan.hold.length ? ` · ${plan.hold.length} to hold back` : ''}
      </p>
    </div>
  </div>

  {#if aiOk && nonce && ctx}
    <div class="ai">
      <AiAnswer context={ctx} question="Which of my pending updates are safe to install now, and why should the others wait?" title="Why" {nonce} onclose={() => (nonce = 0)} />
    </div>
  {/if}

  {#if plan.run.length}
    <ListGroup header="Safe now" footer={chosen.length < plan.run.length ? `${plan.run.length - chosen.length} left out. Tap to include again.` : 'Tap an update to leave it out.'}>
      {#each plan.run as it (key(it))}{@render row(it, 'run')}{/each}
    </ListGroup>
  {/if}

  {#if plan.later.length}
    <ListGroup
      header="Best tonight"
      footer={maintenance?.enabled && maintenance.next_ms ? `Overnight updates will install these at ${clock(maintenance.next_ms)}.` : 'These restart the PC or pause mining, so they’re best left for while you sleep.'}
    >
      {#snippet action()}
        <Button variant="plain" size="sm" icon="moon" onclick={ontonight}>{maintenance?.enabled ? 'Overnight' : 'Set up'}</Button>
      {/snippet}
      {#each plan.later as it (key(it))}{@render row(it, 'later')}{/each}
    </ListGroup>
  {/if}

  {#if plan.hold.length}
    <ListGroup header="Held back ({plan.hold.length})" footer="Each waits for a reason. Tap one for its release notes, or install it anyway; the second tap confirms.">
      {#each plan.hold as it (key(it))}{@render held(it)}{/each}
    </ListGroup>
  {/if}

  {#snippet footer()}
    <Button full size="lg" icon="download" loading={starting} disabled={!chosen.length || running} onclick={go}>
      {running ? 'Wait for the current update' : chosen.length ? `Install ${chosen.length} safe ${chosen.length === 1 ? 'update' : 'updates'}` : 'Nothing selected'}
    </Button>
  {/snippet}
</Sheet>

<style>
  .sum {
    display: flex;
    align-items: center;
    gap: 14px;
    margin: 0 4px var(--sp-5);
  }
  .big {
    flex: none;
    display: grid;
    place-items: center;
    width: 52px;
    height: 52px;
    border-radius: 15px;
    background: color-mix(in oklch, var(--good) 16%, transparent);
    color: var(--good);
    font-size: 26px;
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
  }
  .sum h3 {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .sum p {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .ai {
    margin-bottom: var(--sp-5);
  }
  :global(.pi) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 52px;
    padding: 8px var(--card-pad) !important;
    position: relative;
    text-align: left;
  }
  :global(.pi)::after {
    content: '';
    position: absolute;
    left: calc(var(--card-pad) + 44px);
    right: 0;
    bottom: 0;
    border-bottom: 0.5px solid var(--separator);
  }
  :global(.rows > .pi:last-child)::after {
    display: none;
  }
  .ico,
  .pt {
    transition: opacity 180ms var(--ease-out);
  }
  .out {
    opacity: 0.4;
  }
  .pt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .pn {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ps {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .vto {
    color: var(--label-2);
    font-weight: var(--w-semibold);
  }
  .sec {
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .why {
    font-weight: var(--w-medium);
  }
  .why.tone-bad {
    color: var(--bad);
  }
  .why.tone-warn {
    color: color-mix(in srgb, var(--warn) 78%, var(--label));
  }
  .why.tone-accent {
    color: var(--accent);
  }
  .why.tone-neutral {
    color: var(--label-2);
  }
  .chk {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: 1.5px solid var(--label-4);
    color: transparent;
    transition:
      background 160ms var(--ease-out),
      border-color 160ms var(--ease-out);
  }
  .chk.on {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  .chev {
    flex: none;
    color: var(--label-4);
    display: inline-flex;
  }
  .hr {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 58px;
    padding: 8px var(--card-pad);
  }
  .hr + .hr::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--card-pad) + 44px);
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  .hr :global(.hr-hit) {
    position: absolute;
    inset: 0;
    z-index: 0;
    border-radius: 0;
  }
  .hr > :not(.ha) {
    position: relative;
    z-index: 1;
    pointer-events: none;
  }
  .hr > .ha {
    position: relative;
    z-index: 1;
  }
  .hr .ps {
    color: var(--label-2);
  }
  .wy {
    color: var(--label-2);
  }
  .ha {
    flex: none;
    display: grid;
    place-items: center;
    min-width: 44px;
  }
  /* 30 px capsule, 44 px hit area (App Store style) */
  .ha :global(.btn.hp) {
    height: 30px;
    padding: 0 12px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    animation: ao-fade-in 160ms var(--ease-out) both;
  }
  .ha :global(.btn.hp)::after {
    content: '';
    position: absolute;
    inset: -7px -2px;
  }
  .hst {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
