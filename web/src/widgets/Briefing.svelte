<!--
  AI briefing: the first thing on Home. Written from the SAME live topics the widgets read (system,
  miner, packages, calendar + recent timeline alerts) → `ask(prompt, { topic: 'home.briefing', data: facts })`,
  so its numbers can't contradict the cards below. Streams in sentence by sentence, shows "as of 7:02",
  and rewrites itself when the facts move past a threshold (significantChange, at most every 45 s).
  Adaptive: mornings = overnight summary; daytime = exceptions only; nothing noteworthy = one line.
  Each bullet deep-links (updates → Packages, miner → Miner …) and 1–2 action chips run through
  ProposalChips (dangerous ones hold-to-confirm). Failure → inline error with Retry (falls back to the
  legacy `ai.briefing` topic / GET /ai/briefing first).
  Demo params: home?briefing=error | expanded | quiet
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { ask, briefing as getBriefing, type ProposedAction } from '$lib/core/ai';
  import { Typewriter } from '$lib/core/typewriter.svelte';
  import { getTimeline } from '$lib/core/timeline';
  import { session, caps } from '$lib/core/session.svelte';
  import { nav } from '$lib/router/router.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { timeOfDay } from '$lib/core/format';
  import { buildFacts, significantChange, briefingPrompt, parseBriefing, KIND_LINK, type BriefFacts } from './briefing-facts';
  import { homeRunner, tonightLabel } from './home-actions';
  import type { AiBriefing } from '$lib/types/ai';
  import type { SystemSample } from '$lib/types/system';
  import type { MinerStatus } from '$lib/types/miner';
  import type { PackagesTopic } from '$lib/types/packages';
  import type { CalendarTopic } from '$lib/types/extras';
  import type { TimelineEntry } from '$lib/types/core';

  let { params = {} }: { size?: string; params?: Record<string, string> } = $props();
  const demo = $derived(params.briefing ?? '');

  type Legacy = AiBriefing | { briefing: AiBriefing | null } | null;
  const sys = topic<SystemSample>('system');
  const miner = topic<MinerStatus>('miner');
  const pk = topic<PackagesTopic>('packages');
  const cal = topic<CalendarTopic>('calendar');
  const legacy = topic<Legacy>('ai.briefing');

  // ------------------------------------------------------------------ facts (same sources as the widgets)
  let alerts = $state<TimelineEntry[] | null>(null);
  let waited = $state(false);
  const has = (c: string) => !caps.known || caps.has(c);
  const ready = $derived(
    waited || ((!has('system') || !!sys.value) && (!has('miner') || !!miner.value) && (!has('packages') || !!pk.value) && (!has('calendar') || !!cal.value)),
  );
  const facts = $derived.by<BriefFacts | null>(() =>
    ready
      ? buildFacts({ name: session.info?.name, system: sys.value, miner: miner.value, packages: pk.value, calendar: cal.value, alerts })
      : null,
  );

  $effect(() => {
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

  // ------------------------------------------------------------------ generation
  type Status = 'idle' | 'loading' | 'streaming' | 'done' | 'error';
  let status = $state<Status>('idle');
  let error = $state('');
  let basis = $state<BriefFacts | null>(null);
  let genAt = $state(0);
  let expanded = $state(untrack(() => params.briefing === 'expanded'));
  const tw = new Typewriter();
  let ctl: AbortController | null = null;

  const legacyText = (b: AiBriefing | null | undefined) => (b ? [b.text, ...b.bullets.map((x) => `- ${x}`)].join('\n') : '');

  async function generate(_why = 'first') {
    const f = facts;
    if (!f) return;
    ctl?.abort();
    const ac = (ctl = new AbortController());
    status = 'loading';
    error = '';
    tw.reset();
    try {
      if (demo === 'error') {
        await new Promise((r) => setTimeout(r, 500));
        throw new Error('The assistant didn’t answer in time.');
      }
      const data = demo === 'quiet' ? { ...f, mode: 'exceptions', noteworthy: false } : f;
      for await (const d of ask(briefingPrompt(f), { topic: 'home.briefing', title: 'Briefing', data }, ac.signal)) {
        if (ac.signal.aborted) return;
        if (status === 'loading') status = 'streaming';
        tw.push(d);
      }
      if (!tw.target.trim()) throw new Error('The assistant returned an empty briefing.');
      tw.end();
      basis = f;
      genAt = Date.now();
      status = 'done';
    } catch (e) {
      if (ac.signal.aborted) return;
      // fall back to the server's own briefing before showing an error
      const lv = legacy.value;
      let text = legacyText(lv ? ('briefing' in lv ? lv.briefing : lv) : null);
      if (!text && demo !== 'error') text = legacyText(await getBriefing().catch(() => null));
      if (text) {
        tw.reset();
        tw.push(text);
        tw.end();
        basis = f;
        genAt = Date.now();
        status = 'done';
        return;
      }
      tw.reset();
      error = (e as Error).message || 'Something went wrong.';
      status = 'error';
      haptic('error');
    }
  }

  function retry() {
    haptic('light');
    void generate('retry');
  }

  // first briefing as soon as the topics have values
  $effect(() => {
    if (facts && status === 'idle') untrack(() => void generate());
  });

  // rewrite when the facts move past a threshold (debounced, at most every 45 s)
  const staleWhy = $derived(status === 'done' && basis && facts ? significantChange(basis, facts) : null);
  $effect(() => {
    const why = staleWhy;
    if (!why) return;
    const wait = Math.max(3000, 45_000 - (Date.now() - untrack(() => genAt)));
    const t = setTimeout(() => void generate(why), wait);
    return () => clearTimeout(t);
  });

  $effect(() => () => ctl?.abort());

  // ------------------------------------------------------------------ view model
  const parsed = $derived(parseBriefing(tw.shown));
  const sentences = $derived(parsed.lead.match(/[^.!?…]+(?:[.!?…]+["”’)]*|$)\s*/g) ?? []);
  const quiet = $derived(status === 'done' && !parsed.bullets.length && !!basis && !basis.noteworthy && basis.mode === 'exceptions');
  const writing = $derived(status === 'loading' || status === 'streaming' || (status === 'done' && !tw.done));

  const meta = $derived(writing ? 'Writing…' : genAt && status === 'done' ? `as of ${timeOfDay(genAt)}` : undefined);

  const chips = $derived.by<ProposedAction[]>(() => {
    const f = basis;
    if (!f || writing) return [];
    const out: ProposedAction[] = [];
    const ev = f.calendar?.current ?? (f.calendar?.next && f.calendar.next.start_ms - Date.now() < 90 * 60e3 ? f.calendar.next : null);
    if (ev && f.miner?.state === 'mining') out.push({ id: 'pause-miner', action: 'miner.pause', title: 'Pause miner for meeting', reason: `${ev.title} at ${timeOfDay(ev.start_ms)}` });
    if (f.pc?.hot) out.push({ id: 'silent', action: 'perf.set_mode', args: { mode: 'silent' }, title: 'Switch to Silent mode' });
    if (f.updates && f.updates.total > 0 && !f.updates.running)
      out.push({ id: 'updates-tonight', action: 'packages.upgrade_all', title: `Install ${f.updates.total} updates tonight`, dangerous: true });
    return out.slice(0, 2);
  });
  let chipStatus = $state<Record<string, 'run' | 'ok' | 'err'>>({});

  function ran(a: ProposedAction) {
    if (a.id === 'updates-tonight') toast.success(`Updates scheduled for ${tonightLabel()}`, { action: { label: 'View', run: () => nav.push('automations') } });
    else if (a.id === 'pause-miner') miner.patch((m) => (m ? { ...m, state: 'paused' } : m));
  }

  function toggle() {
    haptic('select');
    expanded = !expanded;
  }
</script>

<Card title="Briefing" icon="sparkle" {meta} stale={sys.stale && status === 'done'} class="brief">
  {#snippet accessory()}
    <Button round variant="plain" size="sm" icon="refresh" label="Rewrite briefing" loading={writing} onclick={retry} />
  {/snippet}

  {#if status === 'error'}
    <div class="err" role="alert">
      <span class="eicon"><Icon name="warning" size={18} /></span>
      <div class="etext">
        <strong>Couldn’t write your briefing</strong>
        <span>{error}</span>
      </div>
      <Button variant="tinted" size="sm" icon="refresh" onclick={retry}>Retry</Button>
    </div>
  {:else if !parsed.lead && !parsed.bullets.length}
    <div class="shimmer" aria-label="Writing your briefing" role="status">
      <span style="width: 92%"></span><span style="width: 78%"></span><span style="width: 54%"></span>
    </div>
  {:else if quiet}
    <p class="quiet"><Icon name="check-circle" size={17} /><span>{parsed.lead}</span></p>
  {:else}
    <p class="lead" class:clamp={!expanded} aria-live="polite" aria-busy={writing}>
      {#each sentences as s, i (i)}<span class="sent">{s}</span>{/each}
    </p>

    {#if expanded && parsed.bullets.length}
      <ul class="rows">
        {#each parsed.bullets as b, i (i)}
          {@const k = b.kind ? KIND_LINK[b.kind] : null}
          <li>
            {#if k}
              <Pressable class="brow k-{b.kind}" feedback="highlight" to={k.to} params={k.params} label="{b.text}. {k.label}">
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
          </li>
        {/each}
      </ul>
    {/if}

    {#if parsed.bullets.length && !writing}
      <button class="more" aria-expanded={expanded} onclick={toggle}>
        {expanded ? 'Less' : `More · ${parsed.bullets.length} detail${parsed.bullets.length === 1 ? '' : 's'}`}
        <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={12} stroke={2.5} />
      </button>
    {/if}
  {/if}

  {#if chips.length && status === 'done'}
    <ProposalChips actions={chips} bind:status={chipStatus} runner={homeRunner} onran={ran} class="bchips" />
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
  .lead.clamp {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }
  .sent {
    animation: sent-in 520ms var(--ease-out) both;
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
    animation: sent-in 400ms var(--ease-out) both;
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
    animation: sent-in 360ms var(--ease-out) both;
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
  .rows :global(.k-miner) { --c: var(--good); }
  .rows :global(.k-updates) { --c: var(--cool); }
  .rows :global(.k-calendar) { --c: var(--bad); }
  .rows :global(.k-system) { --c: var(--warn); }
  .rows :global(.k-alerts) { --c: var(--warn); }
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

  .more {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 44px;
    margin: 0 0 -10px;
    padding: 0;
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--accent);
    background: none;
    border: 0;
    cursor: pointer;
  }

  .err {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 10px;
  }
  .eicon {
    width: 32px;
    height: 32px;
    border-radius: 10px;
    display: grid;
    place-items: center;
    color: var(--warn);
    background: color-mix(in oklch, var(--warn) 16%, transparent);
  }
  .etext {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 1px;
  }
  .etext strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .etext span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  :global(.brief .bchips) {
    margin-top: var(--sp-3);
  }

  :global([data-motion='reduce']) .sent,
  :global([data-motion='reduce']) .quiet,
  :global([data-motion='reduce']) .rows :global(.brow),
  :global([data-motion='reduce']) .shimmer span {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .sent,
    .quiet,
    .rows :global(.brow),
    .shimmer span {
      animation: none;
    }
  }
</style>
