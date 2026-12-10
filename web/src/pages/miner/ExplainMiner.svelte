<!--
  Explain My Miner: structured findings first (deterministic, each with a one-tap action), then a
  short AI summary whose proposed actions render as confirmable chips. The last AI explanation is
  cached (localStorage) with its timestamp and reused for 15 minutes.
-->
<script lang="ts" module>
  import type { ProposedAction } from '$lib/core/ai';
  const KEY = 'ao.miner.explain';
  interface Cached {
    ts: number;
    text: string;
    actions: ProposedAction[];
  }
  function readCache(): Cached | null {
    try {
      const c = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Cached | null;
      return c && typeof c.ts === 'number' && typeof c.text === 'string' ? { ...c, actions: Array.isArray(c.actions) ? c.actions : [] } : null;
    } catch {
      return null;
    }
  }
  function writeCache(c: Cached) {
    try {
      localStorage.setItem(KEY, JSON.stringify(c));
    } catch {
      /* private mode */
    }
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { ask } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { haptic } from '$lib/core/haptics';
  import { money, timeOfDay, ago } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import type { MinerConfig, MinerStatus } from '$lib/types/miner';
  import { primaryCoin, digest, holdText, failSummary, STATE_LABEL, type Anomaly, type Tone } from './shared';

  interface Props {
    open?: boolean;
    m: MinerStatus;
    cfg: MinerConfig | null;
    /** drops detected in the last 24 h */
    drops: Anomaly[];
    onDrop?: (a: Anomaly) => void;
  }
  let { open = $bindable(false), m, cfg, drops, onDrop }: Props = $props();

  interface Finding {
    id: string;
    tone: Tone;
    icon: IconName;
    title: string;
    detail: string;
    action?: { label: string; run: () => void };
  }
  const go = (route: string, params?: Record<string, string>) => {
    open = false;
    nav.push(route, params);
  };

  const findings = $derived.by<Finding[]>(() => {
    const out: Finding[] = [];
    const c = primaryCoin(m);
    if (!c) return out;
    const held = !m.rules.allowed && !!m.rules.hold_reason;
    // 1. state
    if (m.state === 'mining') out.push({ id: 'state', tone: 'good', icon: 'miner', title: `Mining ${c.name} at ${c.hashrate_text ?? '–'}`, detail: [c.pool, c.latency_ms != null ? `${c.latency_ms} ms` : null].filter(Boolean).join(' · ') });
    else if (m.state === 'failed') {
      const f = failSummary(c.error, c.restarts);
      out.push({ id: 'state', tone: 'bad', icon: 'error', title: f.title, detail: f.hint, action: { label: 'Log Doctor', run: () => go('miner/log', { doctor: '1' }) } });
    } else if (held) out.push({ id: 'state', tone: 'warn', icon: 'clock', title: holdText(m.rules.hold_reason), detail: 'Your rules are holding the miner. It resumes on its own.', action: { label: 'Rules', run: () => go('miner/config', { section: 'rules' }) } });
    else out.push({ id: 'state', tone: m.state === 'cooling' ? 'cool' : 'neutral', icon: 'miner', title: STATE_LABEL[m.state], detail: m.message ?? '' });
    // 2. shares
    if (c.accepted) {
      const rej = ((c.rejected ?? 0) / Math.max(1, c.accepted + (c.rejected ?? 0))) * 100;
      if (rej >= 1)
        out.push({
          id: 'shares',
          tone: rej >= 3 ? 'bad' : 'warn',
          icon: 'warning',
          title: `${rej.toFixed(1)}% of shares rejected`,
          detail: c.latency_ms != null && c.latency_ms > 120 ? `Pool latency is ${c.latency_ms} ms — a closer pool region may help.` : 'Often a stale job or an unstable overclock.',
          action: { label: 'Pool Settings', run: () => go('miner/config', { section: 'coins', coin: c.id }) },
        });
      else out.push({ id: 'shares', tone: 'good', icon: 'check', title: 'Shares are healthy', detail: `${rej.toFixed(2)}% rejected of ${c.accepted.toLocaleString()}` });
    }
    // 3. heat
    const gt = m.gpu.temp_c;
    const reduce = cfg?.thermal.gpu_reduce_c ?? m.thermal_gpu.reduce_c;
    if (gt != null) {
      const margin = reduce - gt;
      if (m.thermal.state !== 'normal') out.push({ id: 'heat', tone: 'warn', icon: 'thermometer', title: m.thermal.message ?? 'Thermal guard is easing off', detail: `GPU ${Math.round(gt)}°, limit ${reduce}°`, action: { label: 'Optimize', run: () => go('miner/optimize') } });
      else if (margin <= 4) out.push({ id: 'heat', tone: 'warn', icon: 'thermometer', title: `GPU ${Math.round(gt)}°, close to the ${reduce}° limit`, detail: 'A lower power limit keeps most of the hashrate with less heat.', action: { label: 'Optimize', run: () => go('miner/optimize') } });
      else out.push({ id: 'heat', tone: 'good', icon: 'thermometer', title: `GPU ${Math.round(gt)}°, ${Math.round(margin)}° below the limit`, detail: m.gpu.fan_pct != null ? `Fans at ${m.gpu.fan_pct}%` : '' });
    }
    // 4. drops
    if (drops.length) {
      const last = drops[drops.length - 1];
      out.push({
        id: 'drops',
        tone: 'warn',
        icon: 'trending-down',
        title: `${drops.length} hashrate drop${drops.length > 1 ? 's' : ''} in 24 h`,
        detail: `Last at ${timeOfDay(last.start)}, ${last.minutes} min, −${Math.round(last.depth * 100)}%${last.kind === 'thermal' ? ' (thermal)' : ''}`,
        action: onDrop ? { label: 'Details', run: () => ((open = false), onDrop(last)) } : undefined,
      });
    } else out.push({ id: 'drops', tone: 'good', icon: 'activity', title: 'No hashrate drops in 24 h', detail: 'Hashrate held steady.' });
    // 5. profit
    const E = m.earnings;
    if (m.state === 'mining') {
      if (E.net_daily_usd < 0) out.push({ id: 'profit', tone: 'bad', icon: 'dollar', title: `Losing ${money(-E.net_daily_usd)}/day after electricity`, detail: `Earns ${money(E.daily_usd_estimate)}, power costs ${money(E.electricity_daily_usd)}`, action: { label: 'Optimize', run: () => go('miner/optimize') } });
      else out.push({ id: 'profit', tone: 'good', icon: 'dollar', title: `Net ${money(E.net_daily_usd)}/day after electricity`, detail: `Earns ${money(E.daily_usd_estimate)}, power costs ${money(E.electricity_daily_usd)}` });
    }
    return out;
  });

  // ----- AI summary (cached)
  let cached = $state<Cached | null>(readCache());
  let text = $state('');
  let actions = $state<ProposedAction[]>([]);
  let status = $state({});
  let busy = $state(false);
  let err = $state<string | null>(null);
  let ctl: AbortController | null = null;

  async function run() {
    ctl?.abort();
    const ac = (ctl = new AbortController());
    busy = true;
    err = null;
    text = '';
    actions = [];
    status = {};
    try {
      const data = { ...digest(m), findings: findings.map((f) => ({ tone: f.tone, title: f.title, detail: f.detail })) };
      for await (const chunk of ask(
        'Explain my miner in 2–3 short sentences: what matters most right now and what to do about it. If a change would help, propose it as an action.',
        { topic: 'miner', title: 'Miner', data },
        ac.signal,
        { onActions: (a) => (actions = a) },
      ))
        text += chunk;
      if (ac.signal.aborted) return;
      cached = { ts: Date.now(), text, actions: $state.snapshot(actions) as ProposedAction[] };
      writeCache(cached);
    } catch (e) {
      if (!ac.signal.aborted) err = (e as Error).message;
    } finally {
      if (ctl === ac) busy = false;
    }
  }

  // on open: reuse a fresh cache, otherwise ask
  $effect(() => {
    if (!open) {
      ctl?.abort();
      return;
    }
    const c = readCache();
    if (c && Date.now() - c.ts < 15 * 60e3) {
      cached = c;
      text = c.text;
      actions = c.actions;
    } else untrack(run);
  });
</script>

<Sheet bind:open title="Explain My Miner" subtitle={cached && !busy ? `Updated ${ago(cached.ts)}` : busy ? 'Thinking…' : undefined} detents={['auto', 'large']}>
  {#snippet trailing()}
    <Button
      variant="plain"
      round
      icon="refresh"
      label="Explain again"
      disabled={busy}
      onclick={() => {
        haptic('tick');
        run();
      }}
    />
  {/snippet}
  <div class="wrap">
    <section>
      <h3 class="t-eyebrow">Findings</h3>
      <ul class="finds surface">
        {#each findings as f (f.id)}
          <li class="find">
            <span class="fi tint-{f.tone}"><Icon name={f.icon} size={17} /></span>
            <span class="ft">
              <b>{f.title}</b>
              {#if f.detail}<span>{f.detail}</span>{/if}
            </span>
            {#if f.action}
              <button
                class="fa"
                onclick={() => {
                  haptic('tick');
                  f.action!.run();
                }}>{f.action.label}</button
              >
            {/if}
          </li>
        {/each}
      </ul>
    </section>

    <section>
      <h3 class="t-eyebrow"><Icon name="sparkle" size={12} /> AI Summary</h3>
      <div class="ai surface" aria-live="polite" aria-busy={busy}>
        {#if err}
          <p class="muted">Couldn't explain right now: {err}</p>
          <Button size="sm" variant="tinted" onclick={run}>Try Again</Button>
        {:else if text}
          <div class="answer" class:typing={busy}>{@html md(text)}</div>
        {:else}
          <div class="skel"><Skeleton w="96%" h="13px" /><Skeleton w="88%" h="13px" /><Skeleton w="54%" h="13px" /></div>
        {/if}
        {#if actions.length}
          <ProposalChips {actions} bind:status onran={() => haptic('success')} />
        {/if}
      </div>
      {#if cached && !busy}<p class="foot">Explained at {timeOfDay(cached.ts)} · answers are cached for 15 minutes</p>{/if}
    </section>
  </div>
</Sheet>

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
    padding-bottom: var(--sp-6);
  }
  h3 {
    display: flex;
    align-items: center;
    gap: 5px;
    margin: 0 0 7px;
    padding: 0 var(--sp-4);
    font-weight: var(--w-regular);
  }
  .finds {
    list-style: none;
    margin: 0;
    padding: 0;
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .find {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 11px var(--sp-4);
    min-height: 44px;
  }
  .find + .find::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: calc(var(--sp-4) + 30px + var(--sp-3));
    height: 0.5px;
    background: var(--separator);
  }
  .fi {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
  }
  .tint-good {
    color: var(--good);
    background: color-mix(in oklch, var(--good) 18%, transparent);
  }
  .tint-warn {
    color: var(--warn);
    background: color-mix(in oklch, var(--warn) 18%, transparent);
  }
  .tint-bad {
    color: var(--bad);
    background: color-mix(in oklch, var(--bad) 18%, transparent);
  }
  .tint-cool {
    color: var(--cool);
    background: color-mix(in oklch, var(--cool) 18%, transparent);
  }
  .tint-accent {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .tint-neutral {
    color: var(--label-2);
    background: var(--fill);
  }
  .ft {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .ft b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .ft span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }
  .fa {
    all: unset;
    flex: none;
    position: relative;
    cursor: pointer;
    padding: 6px 12px;
    border-radius: 999px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
    background: var(--accent-soft);
  }
  .fa::before {
    content: '';
    position: absolute;
    inset: -8px -4px;
  }
  .fa:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .ai {
    border-radius: var(--r-card);
    padding: var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .answer {
    font-size: var(--fs-subhead);
    line-height: 1.45;
  }
  .answer :global(p) {
    margin: 0;
  }
  .answer :global(p + p),
  .answer :global(ul) {
    margin-top: 8px;
  }
  .answer :global(ul) {
    padding-left: 1.2em;
    margin-bottom: 0;
  }
  .answer :global(strong) {
    font-weight: var(--w-semibold);
  }
  .answer.typing > :global(:last-child)::after {
    content: '';
    display: inline-block;
    width: 7px;
    height: 1em;
    margin-left: 2px;
    vertical-align: -2px;
    border-radius: 2px;
    background: var(--accent);
    animation: blink 1s steps(2) infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0;
    }
  }
  .skel {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .muted {
    margin: 0;
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }
  .foot {
    margin: 7px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
