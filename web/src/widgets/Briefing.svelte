<!--
  AI briefing: the first thing on Home. Written from the SAME live topics the widgets read (system,
  miner, packages, calendar + recent timeline alerts) → `ask(prompt, { topic: 'home.briefing', data: facts })`.
  Before anything is shown, every figure in the reply is checked against those facts (reconcile): a
  contradicting $/day, °, % or update count is corrected, and a reply that contradicts them too much is
  replaced by the on-device composition — so the briefing can't disagree with the cards below.

  Reveal: sentence by sentence as they complete, each fading in (≤ 600 ms for a whole briefing; instant
  with reduced motion). The shimmer shows until the first sentence is on screen; after that, skeleton fact
  rows hold the space of the rows still streaming (no blank band). One loading signal: the refresh button's
  spinner (no "Writing…" text). Rewrites itself when the facts move past a threshold (≤ every 45 s).

  Every bullet deep-links (updates → Packages, miner → Miner …); bullets that imply an action carry a
  one-tap chip (Install 28 updates tonight · Switch to Silent mode · Pause miner for Design review);
  ones that need a confirm hold-to-confirm (accent tint; red only for data-destroying actions). Chips whose
  action is already true by the live facts (miner already paused, nothing to install, already Silent) are
  dropped — AI-proposed ones too. Server proposals (ask onActions) attach to the matching bullet.

  Offline: the last briefing (persisted in localStorage) with "As of 9:12 AM"; with none cached, the
  same briefing composed from the last-known stats; with no stats, an explicit paused state. No spinner.
  Error: message stacked above a full-width Try Again (the header refresh hides).
  Haptics: only from taps (Retry, chips) — never from state changes.

  Demo params: home?briefing=error | quiet | writing (frozen mid-stream)   home?offline=1
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { ask, briefing as getBriefing, type ProposedAction } from '$lib/core/ai';
  import { getTimeline } from '$lib/core/timeline';
  import { session, caps } from '$lib/core/session.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { timeOfDay } from '$lib/core/format';
  import {
    buildFacts,
    significantChange,
    briefingPrompt,
    parseBriefing,
    reconcile,
    composeBriefing,
    chipsFor,
    actionSatisfied,
    kindOfAction,
    KIND_LINK,
    type BriefFacts,
    type BriefKind,
  } from './briefing-facts';
  import { homeRunner, tonightLabel, cancelAutomation, type Scheduled } from './home-actions';
  import { homeOffline, lastSeenAt } from '$pages/core/home/offline.svelte.js';
  import type { AiBriefing } from '$lib/types/ai';
  import type { SystemSample, PerfState } from '$lib/types/system';
  import type { MinerStatus } from '$lib/types/miner';
  import type { PackagesTopic } from '$lib/types/packages';
  import type { CalendarTopic } from '$lib/types/extras';
  import type { TimelineEntry } from '$lib/types/core';

  let { params = {} }: { size?: string; params?: Record<string, string> } = $props();
  const demo = $derived(params.briefing ?? '');
  const demoOffline = $derived(params.offline === '1');
  const offline = $derived(homeOffline(demoOffline));

  type Legacy = AiBriefing | { briefing: AiBriefing | null } | null;
  const sys = topic<SystemSample>('system');
  const miner = topic<MinerStatus>('miner');
  const pk = topic<PackagesTopic>('packages');
  const cal = topic<CalendarTopic>('calendar');
  const legacy = topic<Legacy>('ai.briefing');
  const perf = topic<PerfState>('perf');

  // ------------------------------------------------------------------ facts (same sources as the widgets)
  let alerts = $state<TimelineEntry[] | null>(null);
  let waited = $state(false);
  const has = (c: string) => !caps.known || caps.has(c);
  const ready = $derived(
    waited || ((!has('system') || !!sys.value) && (!has('miner') || !!miner.value) && (!has('packages') || !!pk.value) && (!has('calendar') || !!cal.value)),
  );
  const facts = $derived.by<BriefFacts | null>(() =>
    ready
      ? buildFacts({ name: session.info?.name, system: sys.value, miner: miner.value, packages: pk.value, calendar: cal.value, alerts, perfMode: perf.value?.mode ?? null })
      : null,
  );

  $effect(() => {
    if (offline) return;
    const ac = new AbortController();
    const load = () => {
      const h = new Date().getHours();
      getTimeline({ level: ['warning', 'error'], since: Date.now() - (h >= 5 && h < 11 ? 12 : 3) * 3600e3, limit: 5 }, ac.signal)
        .then((r) => (alerts = r))
        .catch(() => (alerts ??= []));
    };
    load();
    const wait = setTimeout(() => (waited = true), 2500);
    const poll = setInterval(load, 5 * 60e3);
    return () => {
      ac.abort();
      clearTimeout(wait);
      clearInterval(poll);
    };
  });

  // ------------------------------------------------------------------ last briefing (offline)
  const CACHE_KEY = 'ao.home.briefing';
  type Cached = { text: string; at: number; pc?: string };
  function readCache(): Cached | null {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null') as Cached | null;
      return c && typeof c.text === 'string' && c.text.trim() && c.at ? c : null;
    } catch {
      return null;
    }
  }
  function writeCache(text: string, at: number) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ text, at, pc: session.info?.name } satisfies Cached));
    } catch {
      /* storage full / private mode */
    }
  }

  // ------------------------------------------------------------------ generation
  type Status = 'idle' | 'loading' | 'done' | 'error' | 'offline';
  type Source = 'ai' | 'local' | 'cache';
  let status = $state<Status>('idle');
  let source = $state<Source>('ai');
  let error = $state('');
  /** what's on screen: completed, fact-checked sentences only */
  let text = $state('');
  let basis = $state<BriefFacts | null>(null);
  let genAt = $state(0);
  let proposed = $state<ProposedAction[]>([]);
  let chipStatus = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  let ctl: AbortController | null = null;

  const legacyText = (b: AiBriefing | null | undefined) => (b ? [b.text, ...b.bullets.map((x) => `- ${x}`)].join('\n') : '');

  /** Length of the prefix made of complete sentences / lines (safe to fact-check and show). */
  function completeUpTo(raw: string): number {
    let end = 0;
    const re = /[.!?…]["”’)]*(?=\s)|\n/g;
    for (let m = re.exec(raw); m; m = re.exec(raw)) end = m.index + m[0].length;
    return end;
  }

  function finish(full: string, f: BriefFacts, src: Source) {
    const r = reconcile(full.trim(), f);
    text = r.trusted ? r.text : composeBriefing(f);
    source = r.trusted ? src : 'local';
    basis = f;
    genAt = Date.now();
    status = 'done';
    if (source === 'ai') writeCache(text, genAt);
  }

  async function generate(_why = 'first') {
    const f = facts;
    if (!f || offline) return;
    ctl?.abort();
    const ac = (ctl = new AbortController());
    status = 'loading';
    error = '';
    proposed = [];
    let raw = '';
    let replaced = false;
    try {
      if (demo === 'error') {
        await new Promise((r) => setTimeout(r, 500));
        throw new Error('The assistant didn’t answer in time.');
      }
      if (demo === 'writing') {
        // screenshot state: frozen mid-stream (lead + the first fact row, skeleton rows for the rest)
        const full = composeBriefing({ ...f, mode: 'exceptions', noteworthy: true });
        const [lead, first] = full.split('\n').filter((l) => l.trim());
        text = first ? `${lead}\n${first}` : lead;
        return;
      }
      const data = demo === 'quiet' ? { ...f, mode: 'exceptions', noteworthy: false } : f;
      const stream = ask(briefingPrompt(f), { topic: 'home.briefing', title: 'Briefing', data }, ac.signal, {
        onActions: (list) => (proposed = list),
      });
      for await (const d of stream) {
        if (ac.signal.aborted) return;
        raw += d;
        const cut = completeUpTo(raw);
        if (!cut) continue;
        // keep the previous briefing on screen until the new one has a full first sentence
        replaced = true;
        text = reconcile(raw.slice(0, cut), f).text;
      }
      if (ac.signal.aborted) return;
      if (!raw.trim()) throw new Error('The assistant returned an empty briefing.');
      finish(raw, f, 'ai');
    } catch (e) {
      if (ac.signal.aborted) return;
      // fall back to the server's own briefing before showing an error
      const lv = legacy.value;
      let alt = legacyText(lv ? ('briefing' in lv ? lv.briefing : lv) : null);
      if (!alt && demo !== 'error') alt = legacyText(await getBriefing().catch(() => null));
      if (ac.signal.aborted) return;
      if (alt) return finish(alt, f, 'ai');
      if (replaced || demo === 'error') text = '';
      error = (e as Error).message || 'Something went wrong.';
      // a background rewrite that fails keeps the previous (still fact-checked) briefing; only a blank
      // card becomes an error
      status = text ? 'done' : 'error';
    }
  }

  function retry() {
    haptic('light');
    void generate('retry');
  }

  // offline: stop writing; show the last briefing (or compose one from the last-known stats)
  const hasFacts = $derived(!!facts);
  $effect(() => {
    if (!offline) return;
    void hasFacts;
    untrack(() => {
      ctl?.abort();
      proposed = [];
      const c = readCache();
      if (c) {
        text = c.text;
        genAt = c.at;
        source = 'cache';
        basis = null;
        status = 'offline';
      } else if (facts) {
        text = composeBriefing(facts);
        genAt = lastSeenAt(demoOffline) || Date.now();
        source = 'local';
        basis = facts;
        status = 'offline';
      } else {
        text = '';
        status = 'offline';
      }
    });
  });

  // first briefing as soon as the topics have values (and again when the PC comes back)
  $effect(() => {
    if (facts && !offline && (status === 'idle' || status === 'offline')) untrack(() => void generate(status === 'offline' ? 'reconnected' : 'first'));
  });

  // rewrite when the facts move past a threshold (debounced, at most every 45 s)
  const staleWhy = $derived(status === 'done' && basis && facts && !offline ? significantChange(basis, facts) : null);
  $effect(() => {
    const why = staleWhy;
    if (!why) return;
    const wait = Math.max(3000, 45_000 - (Date.now() - untrack(() => genAt)));
    const t = setTimeout(() => void generate(why), wait);
    return () => clearTimeout(t);
  });

  $effect(() => () => ctl?.abort());

  // ------------------------------------------------------------------ view model
  const parsed = $derived(parseBriefing(text));
  const sentences = $derived(
    parsed.lead
      .replace(/([.!?…]["”’)]*)\s+/g, '$1\u0000')
      .split('\u0000')
      .filter(Boolean)
      .map((s, i, all) => (i < all.length - 1 ? `${s} ` : s)),
  );
  const writing = $derived(status === 'loading');
  const quiet = $derived(status === 'done' && !parsed.bullets.length && !!basis && !basis.noteworthy && basis.mode === 'exceptions');
  const pcName = $derived(session.info?.name ?? 'your PC');

  // one loading signal: the refresh button's spinner (plus skeleton rows in the body); no "Writing…" text
  const meta = $derived(
    writing ? undefined : status === 'offline' && text ? `As of ${timeOfDay(genAt)}` : status === 'done' && genAt ? `as of ${timeOfDay(genAt)}` : undefined,
  );
  /** skeleton fact rows while the reply streams: fill up to three rows so the card doesn't jump */
  const pendingRows = $derived(writing && text ? Math.max(0, (parsed.bullets.length ? 3 : 2) - parsed.bullets.length) : 0);

  // one-tap actions: each attached to the first bullet of a matching kind; leftovers under the text.
  // Derived from the facts, and dropped when what they'd do is already true by the LIVE facts (miner
  // already paused, nothing left to install, already Silent…) — AI-proposed actions included. A chip
  // the user just ran keeps showing its result.
  type Chip = ProposedAction & { kinds: BriefKind[]; tone?: 'confirm' | 'destructive' };
  const chipPlan = $derived.by(() => {
    const f = basis;
    const live = facts ?? basis;
    const byBullet = new Map<number, ProposedAction>();
    const rest: ProposedAction[] = [];
    if (!f || !live || status !== 'done' || offline) return { byBullet, rest };
    const keep = (c: { id: string; action: string; args?: Record<string, unknown> }) =>
      chipStatus[c.id] === 'run' || chipStatus[c.id] === 'ok' || !actionSatisfied(c.action, c.args, live);
    const local: Chip[] = chipsFor(f, tonightLabel());
    const server: Chip[] = proposed.filter((p) => !local.some((l) => l.action === p.action)).map((p) => ({ ...p, kinds: kindOfAction(p.action) }));
    for (const c of [...local, ...server]) {
      if (!keep(c)) continue;
      const { kinds, ...a } = c;
      const i = parsed.bullets.findIndex((b, j) => !!b.kind && kinds.includes(b.kind) && !byBullet.has(j));
      if (i >= 0) byBullet.set(i, a);
      else if (rest.length < 2) rest.push(a);
    }
    return { byBullet, rest };
  });

  function ran(a: ProposedAction, result: unknown) {
    if (a.id === 'updates-tonight') {
      const s = result as Scheduled | undefined;
      toast.success(`Updates will install at ${tonightLabel()}`, {
        action: s?.id
          ? {
              label: 'Undo',
              run: () =>
                cancelAutomation(s.id)
                  .then(() => {
                    delete chipStatus[a.id];
                    toast.show('Install cancelled', { icon: 'check' });
                  })
                  .catch((e) => toast.error(e)),
            }
          : undefined,
      });
    } else if (a.id === 'pause-miner') miner.patch((m) => (m ? { ...m, state: 'paused' } : m));
    else if (a.id === 'silent') toast.success('Silent mode on');
  }

  // sentence fade: a whole briefing lands within 600 ms (280 ms fade, ≤ 320 ms of stagger)
  const delay = (i: number) => `animation-delay: ${Math.min(i * 80, 320)}ms`;
</script>

<Card title="Briefing" icon="sparkle" {meta} stale={sys.stale && status === 'done'} class="brief">
  {#snippet accessory()}
    {#if status !== 'error' && status !== 'offline'}
      <Button round variant="plain" size="sm" icon="refresh" label="Rewrite briefing" loading={writing} disabled={!facts} onclick={retry} />
    {/if}
  {/snippet}

  {#if status === 'error'}
    <div class="err" role="alert">
      <div class="erow">
        <span class="eicon"><Icon name="warning" size={18} /></span>
        <div class="etext">
          <strong>Couldn’t write your briefing</strong>
          <span>{error}</span>
        </div>
      </div>
      <Button variant="tinted" full icon="refresh" onclick={retry}>Try Again</Button>
    </div>
  {:else if status === 'offline' && !text}
    <div class="paused" role="status">
      <span class="picon"><Icon name="wifi-off" size={18} /></span>
      <div class="etext">
        <strong>Briefing paused while {pcName} is offline</strong>
        <span>It’ll catch up as soon as {pcName} is back.</span>
      </div>
    </div>
  {:else if !text}
    <div class="shimmer" aria-label="Writing your briefing" role="status">
      <span style="width: 92%"></span><span style="width: 78%"></span><span style="width: 54%"></span>
    </div>
  {:else if quiet}
    <p class="quiet"><Icon name="check-circle" size={17} /><span>{parsed.lead}</span></p>
  {:else}
    <p class="lead" aria-live="polite" aria-busy={writing}>
      {#each sentences as s, i (i)}<span class="sent" style={delay(i)}>{s}</span>{/each}
    </p>

    {#if parsed.bullets.length || pendingRows}
      <ul class="rows">
        {#each parsed.bullets as b, i (i)}
          {@const k = b.kind ? KIND_LINK[b.kind] : null}
          {@const chip = chipPlan.byBullet.get(i)}
          <li class="k-{b.kind ?? 'none'}" style={writing ? undefined : delay(sentences.length + i)}>
            {#if k}
              <Pressable class="brow" feedback="highlight" to={k.to} params={k.params} label="{b.text}. {k.label}">
                <span class="bico"><Icon name={k.icon} size={15} /></span>
                <span class="btxt">{b.text}</span>
                <Icon name="chevron-right" size={13} class="bchev" />
              </Pressable>
            {:else}
              <!-- untagged bullet: nothing to open, so no chevron or press feedback -->
              <div class="brow">
                <span class="bico"><Icon name="info" size={15} /></span>
                <span class="btxt">{b.text}</span>
              </div>
            {/if}
            {#if chip}
              <ProposalChips actions={[chip]} bind:status={chipStatus} runner={homeRunner} onran={ran} class="bchip" />
            {/if}
          </li>
        {/each}
        {#each Array.from({ length: pendingRows }) as _, i (i)}
          <li class="skrow" aria-hidden="true">
            <span class="skico"></span>
            <span class="skline" style="width: {[82, 64, 72][(parsed.bullets.length + i) % 3]}%"></span>
          </li>
        {/each}
      </ul>
    {/if}

    {#if chipPlan.rest.length}
      <ProposalChips actions={chipPlan.rest} bind:status={chipStatus} runner={homeRunner} onran={ran} class="bchips" />
    {/if}

    {#if status === 'offline'}
      <p class="offcap">
        <Icon name="wifi-off" size={13} stroke={2.2} />
        <span>{pcName} is offline · {source === 'cache' ? 'showing the last briefing' : 'written from the last known stats'}</span>
      </p>
    {/if}
  {/if}
</Card>

<style>
  .lead {
    font-size: var(--fs-body);
    line-height: 1.38;
    letter-spacing: -0.012em;
    color: var(--label);
    text-wrap: pretty;
    margin: 0;
  }
  .sent,
  .rows li {
    animation: sent-in 280ms var(--ease-out) both;
  }
  @keyframes sent-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
  .quiet {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    animation: sent-in 280ms var(--ease-out) both;
  }
  .quiet :global(svg) {
    color: var(--good);
    flex: none;
  }

  .shimmer {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 3px 0;
  }
  .shimmer span {
    height: 12px;
    border-radius: 6px;
    background: linear-gradient(90deg, var(--skeleton) 0%, var(--skeleton-hi, var(--fill)) 50%, var(--skeleton) 100%);
    background-size: 200% 100%;
    animation: shim 1.4s linear infinite;
  }
  @keyframes shim {
    from {
      background-position: 100% 0;
    }
    to {
      background-position: -100% 0;
    }
  }

  .rows {
    list-style: none;
    margin: var(--sp-3) calc(var(--card-pad) * -0.5) 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  .rows :global(.brow) {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    padding: 6px calc(var(--card-pad) * 0.5);
    border-radius: 12px;
  }
  .bico {
    flex: none;
    width: 26px;
    height: 26px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--c, var(--accent));
    background: color-mix(in oklch, var(--c, var(--accent)) 16%, transparent);
  }
  .k-miner { --c: var(--good); }
  .k-updates { --c: var(--cool); }
  .k-calendar { --c: var(--bad); }
  .k-system { --c: var(--warn); }
  .k-alerts { --c: var(--warn); }
  .btxt {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-subhead);
    line-height: 1.32;
    color: var(--label);
    text-wrap: pretty;
  }
  .rows :global(.bchev) {
    flex: none;
    color: var(--label-3);
  }
  /* streaming: placeholder fact rows (same 44pt geometry as .brow) so the card never shows a blank band */
  .skrow {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    padding: 6px calc(var(--card-pad) * 0.5);
  }
  .skico,
  .skline {
    background: linear-gradient(90deg, var(--skeleton) 0%, var(--skeleton-hi, var(--fill)) 50%, var(--skeleton) 100%);
    background-size: 200% 100%;
    animation: shim 1.4s linear infinite;
  }
  .skico {
    flex: none;
    width: 26px;
    height: 26px;
    border-radius: 8px;
  }
  .skline {
    height: 12px;
    border-radius: 6px;
  }
  /* a bullet's action sits under its text, aligned with it (icon 26 + gap 10) */
  .rows :global(.bchip) {
    margin: 0 0 6px calc(var(--card-pad) * 0.5 + 36px);
  }
  :global(.brief .bchips) {
    margin-top: var(--sp-3);
  }

  .err {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .erow,
  .paused {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .eicon,
  .picon {
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    display: grid;
    place-items: center;
    color: var(--warn);
    background: color-mix(in oklch, var(--warn) 16%, transparent);
  }
  .picon {
    color: var(--label-2);
    background: var(--fill);
  }
  .etext {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 2px;
  }
  .etext strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    text-wrap: balance;
  }
  .etext span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .offcap {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .offcap :global(svg) {
    flex: none;
    color: var(--warn);
  }

  :global([data-motion='reduce']) .sent,
  :global([data-motion='reduce']) .quiet,
  :global([data-motion='reduce']) .rows li,
  :global([data-motion='reduce']) .shimmer span,
  :global([data-motion='reduce']) .skico,
  :global([data-motion='reduce']) .skline {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .sent,
    .quiet,
    .rows li,
    .shimmer span,
    .skico,
    .skline {
      animation: none;
    }
  }
</style>
