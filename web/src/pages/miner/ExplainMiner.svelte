<!--
  Ask About My Miner — the one context-aware AI sheet for the miner tab (header Ask button,
  `#/miner?sheet=explain`). The question is pre-filled from the miner's state and asked on open:
    failed  → "Why did my miner crash and how do I fix it?"
    held    → "Why is my miner paused and when will it resume?"
    mining  → "Is my miner healthy and profitable right now?"
  It stays editable (ask anything), with follow-up chips. Answers stream from POST /ai/ask with the
  miner digest + the deterministic findings as context; proposed actions render as confirmable
  ProposalChips. The answer to the default question is cached per state for 15 minutes. The
  findings list (each with a one-tap action) sits under the answer as "What I checked".
-->
<script lang="ts" module>
  import type { ProposedAction } from '$lib/core/ai';
  const KEY = 'ao.miner.ask';
  interface Cached {
    ts: number;
    q: string;
    text: string;
    actions: ProposedAction[];
  }
  function readCache(q: string): Cached | null {
    try {
      const c = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Cached | null;
      return c && typeof c.ts === 'number' && typeof c.text === 'string' && c.q === q ? { ...c, actions: Array.isArray(c.actions) ? c.actions : [] } : null;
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

  export type AskKind = 'failed' | 'held' | 'mining' | 'idle';
  export const ASK_DEFAULT: Record<AskKind, string> = {
    failed: 'Why did my miner crash and how do I fix it?',
    held: 'Why is my miner paused and when will it resume?',
    mining: 'Is my miner healthy and profitable right now?',
    idle: 'Is it worth mining right now?',
  };
  const FOLLOW: Record<AskKind, string[]> = {
    failed: ['Is my overclock too aggressive?', 'Should I update the GPU driver?', 'What does the log say?'],
    held: ['Can I mine while gaming?', 'How do I change my rules?', 'How much am I missing while paused?'],
    mining: ['Why did the hashrate change?', 'How can I lower the temperature?', 'When is my next payout?'],
    idle: ['Which coin pays best right now?', 'How much would I earn per day?', 'Is my GPU set up correctly?'],
  };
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
  import { nav } from '$lib/router/router.svelte.js';
  import type { MinerConfig, MinerStatus } from '$lib/types/miner';
  import { primaryCoin, digest, holdText, failSummary, joinMeta, STATE_LABEL, type Anomaly, type Tone } from './shared';

  interface Props {
    open?: boolean;
    m: MinerStatus;
    cfg: MinerConfig | null;
    /** drops detected in the last 24 h */
    drops: Anomaly[];
    onDrop?: (a: Anomaly) => void;
  }
  let { open = $bindable(false), m, cfg, drops, onDrop }: Props = $props();

  const held = $derived(!m.rules.allowed && !!m.rules.hold_reason && m.state !== 'mining');
  const kind = $derived<AskKind>(m.state === 'failed' ? 'failed' : held ? 'held' : m.state === 'mining' ? 'mining' : 'idle');
  const defaultQ = $derived(ASK_DEFAULT[kind]);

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
    // 1. state
    if (m.state === 'mining') out.push({ id: 'state', tone: 'good', icon: 'miner', title: `Mining ${c.name} at ${c.hashrate_text ?? '–'}`, detail: joinMeta(c.pool, c.latency_ms != null ? `${c.latency_ms} ms` : null) });
    else if (m.state === 'failed') {
      const f = failSummary(c.error, c.restarts);
      out.push({ id: 'state', tone: 'bad', icon: 'error', title: f.title, detail: f.hint, action: { label: 'View Log', run: () => go('miner/log', { doctor: '1' }) } });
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

  // ----- the conversation (one question at a time; the default one is cached)
  let draft = $state('');
  let asked = $state('');
  let answeredAt = $state<number | null>(null);
  let text = $state('');
  let actions = $state<ProposedAction[]>([]);
  let status = $state({});
  let busy = $state(false);
  let err = $state<string | null>(null);
  let ctl: AbortController | null = null;
  let input = $state<HTMLTextAreaElement>();

  async function run(q: string) {
    q = q.trim();
    if (!q) return;
    ctl?.abort();
    const ac = (ctl = new AbortController());
    asked = q;
    draft = q;
    busy = true;
    err = null;
    text = '';
    actions = [];
    status = {};
    answeredAt = null;
    try {
      const c = primaryCoin(m);
      const data = {
        ...digest(m),
        state: m.state,
        held,
        hold_reason: m.rules.hold_reason,
        restarts: c?.restarts ?? 0,
        error: m.state === 'failed' ? (c?.error ?? null) : undefined,
        findings: findings.map((f) => ({ tone: f.tone, title: f.title, detail: f.detail })),
      };
      for await (const chunk of ask(`${q}\n\nAnswer in 2–3 short sentences, most important first. If a change would help, propose it as an action.`, { topic: 'miner', title: 'Miner', data }, ac.signal, {
        onActions: (a) => (actions = a),
      }))
        text += chunk;
      if (ac.signal.aborted) return;
      answeredAt = Date.now();
      if (q === defaultQ) writeCache({ ts: answeredAt, q, text, actions: $state.snapshot(actions) as ProposedAction[] });
    } catch (e) {
      if (!ac.signal.aborted) err = (e as Error).message;
    } finally {
      if (ctl === ac) busy = false;
    }
  }

  function submit(e?: Event) {
    e?.preventDefault();
    if (!draft.trim() || busy) return;
    haptic('light');
    input?.blur();
    run(draft);
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) submit(e);
  }

  // on open: pre-fill the state's question and answer it (fresh cache → reuse)
  $effect(() => {
    if (!open) {
      ctl?.abort();
      return;
    }
    const q = untrack(() => defaultQ);
    const c = readCache(q);
    if (c && Date.now() - c.ts < 15 * 60e3) {
      draft = asked = q;
      text = c.text;
      actions = c.actions;
      answeredAt = c.ts;
      err = null;
    } else untrack(() => run(q));
  });

  const chips = $derived([...(asked !== defaultQ ? [defaultQ] : []), ...FOLLOW[kind]].filter((q) => q !== asked).slice(0, 3));
</script>

<Sheet bind:open title="Ask About My Miner" subtitle={busy ? 'Thinking…' : answeredAt ? `Answered ${ago(answeredAt)}` : undefined} detents={['auto', 'large']}>
  {#snippet trailing()}
    <Button
      variant="plain"
      round
      icon="refresh"
      label="Ask again"
      disabled={busy || !asked}
      onclick={() => {
        haptic('tick');
        run(asked);
      }}
    />
  {/snippet}
  <div class="wrap">
    <form class="composer surface" onsubmit={submit}>
      <textarea bind:this={input} bind:value={draft} rows="2" aria-label="Your question" placeholder="Ask anything about your miner" enterkeyhint="send" onkeydown={onKey}></textarea>
      <button class="send" type="submit" aria-label="Ask" disabled={busy || !draft.trim() || draft.trim() === asked}>
        <Icon name="arrow-up" size={18} />
      </button>
    </form>

    <section>
      <div class="ai surface" aria-live="polite" aria-busy={busy}>
        {#if err}
          <p class="muted">Couldn't answer right now: {err}</p>
          <Button size="sm" variant="tinted" onclick={() => run(asked || defaultQ)}>Try Again</Button>
        {:else if text}
          <div class="answer" class:typing={busy}>{@html md(text)}</div>
        {:else}
          <div class="skel"><Skeleton w="96%" h="13px" /><Skeleton w="88%" h="13px" /><Skeleton w="54%" h="13px" /></div>
        {/if}
        {#if actions.length}
          <ProposalChips {actions} bind:status onran={() => haptic('success')} />
        {/if}
      </div>
      {#if chips.length && !busy}
        <div class="chips" role="group" aria-label="Suggested questions">
          {#each chips as q (q)}
            <button
              class="chip"
              onclick={() => {
                haptic('tick');
                run(q);
              }}>{q}</button
            >
          {/each}
        </div>
      {/if}
    </section>

    <section>
      <h3 class="t-eyebrow">What I Checked</h3>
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
      {#if answeredAt && !busy && asked === defaultQ}<p class="foot">Answered at {timeOfDay(answeredAt)} · kept for 15 minutes</p>{/if}
    </section>
  </div>
</Sheet>

<style>
  .composer {
    display: flex;
    align-items: flex-end;
    gap: 8px;
    padding: 10px 10px 10px var(--sp-4);
    border-radius: var(--r-card);
  }
  .composer textarea {
    all: unset;
    flex: 1;
    min-width: 0;
    min-height: 2.8em;
    font-size: var(--fs-body);
    line-height: 1.4;
    color: var(--label);
    white-space: pre-wrap;
    field-sizing: content;
    max-height: 7em;
    overflow-y: auto;
  }
  .composer textarea::placeholder {
    color: var(--label-3);
  }
  .send {
    all: unset;
    flex: none;
    position: relative;
    cursor: pointer;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: #fff;
    background: var(--accent);
    transition:
      transform 150ms var(--ease-out),
      opacity 150ms;
  }
  .send::before {
    content: '';
    position: absolute;
    inset: -6px;
  }
  .send:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .send:not(:disabled):active {
    transform: scale(0.92);
  }
  .send:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: var(--sp-3);
  }
  .chip {
    all: unset;
    cursor: pointer;
    min-height: 34px;
    display: inline-flex;
    align-items: center;
    padding: 0 14px;
    border-radius: 999px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
    background: var(--accent-soft);
    transition: transform 150ms var(--ease-out);
  }
  .chip:active {
    transform: scale(0.96);
  }
  .chip:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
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
