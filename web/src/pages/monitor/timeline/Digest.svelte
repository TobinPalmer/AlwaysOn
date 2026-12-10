<!--
  Daily digest: the page's counts (one source, passed in) + an AI summary constrained to them.
  The three stats (Attention · Privacy · Sign-ins) are one-line, tappable filters with a pressed state.
  Clamped to a 2-line summary and 3 bullets with Show more; tapping a bullet scrolls to the event it
  mentions and flashes it (the page falls back to its sheet). While streaming, the only progress
  cue is the caret inline after the last word (no "Writing…" label over text that's already there). After the first full view of the day it collapses to a
  single line (persisted), so the events stay above the fold.
-->
<script module lang="ts">
  import { AiText } from './ai.svelte.js';

  // outlives the page: coming back doesn't re-run (or re-pay for) the digest
  const ai = new AiText();
  let lastKey = '';
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { haptic } from '$lib/core/haptics';
  import { ago } from '$lib/core/format';
  import { pref } from '../util';
  import { holdBack } from '../streammd';
  import { digestSource } from './ai.svelte.js';
  import { compact, dayKey, isAttention, pl, type Ev, type Stats } from './model';

  interface Props {
    stats: Stats;
    /** the same (unmuted) events the stats were computed from */
    events: Ev[];
    reviewed: (e: Ev) => boolean;
    aiOn: boolean;
    now: number;
    /** morning digest automation is on */
    morning: boolean | null;
    /** a bullet was tapped: scroll to that event's row and highlight it */
    onjump: (id: string) => void;
    /** a stat was tapped: apply that filter (the page fires the selection haptic) */
    onfilter: (id: 'attention' | 'privacy' | 'access') => void;
    onalerts: () => void;
  }
  let { stats, events, reviewed, aiOn, now, morning, onjump, onfilter, onalerts }: Props = $props();

  type Cache = { day: string; key: string; text: string; at: number };
  const cachePref = pref<Cache | null>('timeline.digest', null);
  const seenPref = pref<string>('timeline.digestSeen', '');

  const today = $derived(dayKey(now));
  let collapsed = $state(seenPref.get() === dayKey(Date.now()));
  let more = $state(false);
  const key = $derived(`${stats.events}/${stats.attention}/${stats.privacy}/${stats.access}`);
  const STATS = $derived([
    { id: 'attention' as const, n: stats.attention, label: 'Attention', a11y: `${stats.attention} ${stats.attention === 1 ? 'needs' : 'need'} attention`, warn: stats.attention > 0 },
    { id: 'privacy' as const, n: stats.privacy, label: 'Privacy', a11y: `${pl(stats.privacy, 'camera, microphone or screen session')}`, warn: false },
    { id: 'access' as const, n: stats.access, label: 'Sign-ins', a11y: `${pl(stats.access, 'sign-in')}`, warn: false },
  ]);

  // ------------------------------------------------------------------ generate
  function question(s: Stats) {
    return [
      `Write my PC's daily digest for ${s.windowProse}.`,
      `Use ONLY these numbers, exactly as given: ${s.events} events, ${s.attention} still needing attention, ${s.privacy} camera/microphone/screen sessions, ${s.access} sign-ins.`,
      'Format: one or two short sentences, a blank line, then exactly 3 bullet lines starting with "- ".',
      'Each bullet is about one event from data.events (most important first) and ends with that event id in double brackets, e.g. [[m170]]. No headings, no other numbers.',
    ].join(' ');
  }

  async function run(manual = false) {
    if (manual) haptic('light');
    const s = stats;
    const k = key;
    lastKey = k;
    // attention first, then privacy, then the rest — capped so the prompt stays small
    const ranked = [...events].sort((a, b) => score(b) - score(a) || b.ts - a.ts).slice(0, 40);
    const data = {
      // prose phrase, not the UI label: the model quotes it mid-sentence ("in the last 24 hours")
      window: s.windowProse,
      since: now - 86_400_000,
      counts: { events: s.events, attention: s.attention, privacy: s.privacy, sign_ins: s.access },
      events: ranked.map((e) => ({ ...compact(e), reviewed: reviewed(e) })),
    };
    const ok = await ai.run(digestSource(data, question(s)));
    if (ok) cachePref.set({ day: dayKey(Date.now()), key: k, text: ai.tw.target, at: Date.now() });
  }
  const score = (e: Ev) => (isAttention(e) && !reviewed(e) ? 3 : 0) + (e.level === 'error' ? 1 : 0) + (['camera', 'mic', 'screen'].includes(e.source) ? 1 : 0);

  // cached digest for today with the same counts → show it; otherwise (re)write when visible
  $effect(() => {
    if (!aiOn || collapsed || stats.events < 3 || ai.running) return;
    const k = key;
    if (lastKey === k && ai.started) return;
    const c = cachePref.get();
    if (c && c.day === today && c.key === k) {
      lastKey = k;
      ai.show(c.text, c.at);
      return;
    }
    const t = setTimeout(() => run(), lastKey ? 900 : 200);
    return () => clearTimeout(t);
  });

  // first full view of the day → collapsed next time
  $effect(() => {
    if (!collapsed && ai.finishedAt && !ai.typing) seenPref.set(today);
  });

  function expand() {
    haptic('tick');
    collapsed = false;
  }
  function collapse() {
    haptic('tick');
    collapsed = true;
    more = false;
    seenPref.set(today);
  }

  // ------------------------------------------------------------------ parse (streaming-safe)
  type Tok = { t: string; b: boolean };
  type Line = { toks: Tok[]; ref: string | null };
  function inline(s: string): Tok[] {
    const clean = s
      .replace(/\[\[[^\]]*\]?\]?/g, '')
      .replace(/\*\*$/, '')
      .replace(/\s+$/, (m) => (m.length ? ' ' : ''));
    const out: Tok[] = [];
    const re = /\*\*(.+?)(\*\*|$)/g;
    // single `*` / `_` emphasis isn't styled here: drop the markers rather than show them
    const plain = (t: string) => t.replace(/\*/g, '');
    let i = 0;
    for (const m of clean.matchAll(re)) {
      if (m.index! > i) out.push({ t: plain(clean.slice(i, m.index)), b: false });
      out.push({ t: plain(m[1]), b: true });
      i = m.index! + m[0].length;
    }
    if (i < clean.length) out.push({ t: plain(clean.slice(i)), b: false });
    return out.filter((k) => k.t);
  }
  const parsed = $derived.by(() => {
    // while typing, hold back half-typed tokens (`**Camera*`, a bare `-`, `[[m17`) so no raw markdown flashes
    const text = ai.typing ? holdBack(ai.tw.shown) : ai.tw.shown;
    const summary: Tok[] = [];
    const bullets: Line[] = [];
    const extra: Line[] = [];
    for (const raw of text.split('\n')) {
      const l = raw.trim();
      // empty, or a list marker with nothing after it yet
      if (!l || /^([-*•]|\d+[.)])$/.test(l)) continue;
      const bullet = /^([-*•]|\d+[.)])\s+/.exec(l);
      const ref = /\[\[([\w.:-]+)\]\]/.exec(l)?.[1] ?? null;
      if (bullet) bullets.push({ toks: inline(l.slice(bullet[0].length)), ref });
      else if (!bullets.length) {
        if (summary.length) summary.push({ t: ' ', b: false });
        summary.push(...inline(l));
      } else extra.push({ toks: inline(l), ref });
    }
    return { summary, bullets, extra };
  });
  const shownBullets = $derived(more ? parsed.bullets : parsed.bullets.slice(0, 3));
  /** where the caret goes: end of the last thing rendered */
  const caretAt = $derived(!ai.typing ? null : more && parsed.extra.length ? 'extra' : shownBullets.length ? 'bullet' : 'summary');

  // overflow → Show more
  let body = $state<HTMLElement>();
  let overflow = $state(false);
  $effect(() => {
    void parsed;
    void more;
    if (more || ai.typing) return;
    tick().then(() => {
      if (!body) return;
      const els = body.querySelectorAll<HTMLElement>('.clamp');
      overflow = parsed.bullets.length > 3 || parsed.extra.length > 0 || [...els].some((el) => el.scrollHeight > el.clientHeight + 1);
    });
  });

  function toggleMore() {
    haptic('tick');
    more = !more;
  }

</script>

{#snippet toks(list: Tok[], caret: boolean)}{#each list as k, i (i)}{#if k.b}<strong>{k.t}</strong>{:else}{k.t}{/if}{/each}{#if caret}<span class="caret" aria-hidden="true"></span>{/if}{/snippet}

{#if collapsed}
  <button class="line surface" onclick={expand} aria-expanded="false" aria-label="Daily digest, {stats.window}: {pl(stats.events, 'event')}, {stats.attention} need attention. Show digest">
    <span class="lic"><Icon name={aiOn ? 'sparkle' : 'timeline'} size={16} stroke={2.2} /></span>
    <span class="lt">{aiOn ? 'Digest' : stats.window}</span>
    <span class="ls num">
      {pl(stats.events, 'event')}{#if stats.attention}<span class="lw">&nbsp;· {stats.attention} need attention</span>{/if}
    </span>
    <Icon name="chevron-down" size={16} stroke={2.2} />
  </button>
{:else}
  <Card title={aiOn ? 'Daily digest' : stats.window} icon={aiOn ? 'sparkle' : 'timeline'} meta={aiOn ? stats.window : undefined}>
    {#snippet accessory()}
      {#if aiOn && ai.finishedAt && !ai.typing}
        <Button variant="plain" size="sm" round icon="refresh" label="Write a new digest" onclick={() => run(true)} />
      {/if}
      <Button variant="plain" size="sm" round icon="chevron-up" label="Collapse digest" onclick={collapse} />
    {/snippet}
    <div class="stats" role="group" aria-label="Filter the timeline">
      {#each STATS as s (s.id)}
        <button class="stat" class:warn={s.warn} class:zero={!s.n} aria-label="{s.a11y}. Show them" onclick={() => onfilter(s.id)}>
          <span class="sv metric">{s.n}</span>
          <span class="sl">{s.label}<Icon name="chevron-right" size={12} stroke={2.6} /></span>
        </button>
      {/each}
    </div>

    {#if aiOn}
      <div class="digest" bind:this={body} aria-live="polite" aria-busy={ai.running}>
        {#if ai.error}
          <div class="err" role="alert">
            <Icon name="warning" size={16} stroke={2} />
            <span>{ai.error}</span>
            <Button variant="plain" size="sm" onclick={() => run(true)}>Try again</Button>
          </div>
        {:else if !ai.tw.shown}
          {#if stats.events < 3 && !ai.running}
            <p class="quiet">Not much has happened yet — the digest appears once there's something to summarise.</p>
          {:else}
            <div class="shimmer" aria-label="Writing the digest"><span style="width:92%"></span><span style="width:64%"></span><span style="width:84%"></span><span style="width:76%"></span></div>
          {/if}
        {:else}
          {#if parsed.summary.length}
            <p class="sum" class:clamp={!more}>{@render toks(parsed.summary, caretAt === 'summary')}</p>
          {/if}
          {#if shownBullets.length}
            <ul class="bul">
              {#each shownBullets as b, i (i)}
                {@const last = i === shownBullets.length - 1}
                <li>
                  {#if b.ref}
                    <button class="bl" onclick={() => (haptic('tick'), onjump(b.ref!))}>
                      <span class="bd" aria-hidden="true"></span>
                      <span class="bt" class:clamp={!more}>{@render toks(b.toks, last && caretAt === 'bullet')}</span>
                      <span class="bc" aria-hidden="true"><Icon name="arrow-down" size={14} stroke={2.4} /></span>
                    </button>
                  {:else}
                    <div class="bl static">
                      <span class="bd" aria-hidden="true"></span>
                      <span class="bt" class:clamp={!more}>{@render toks(b.toks, last && caretAt === 'bullet')}</span>
                    </div>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
          {#if more}
            {#each parsed.extra as x, i (i)}
              <p class="extra">{@render toks(x.toks, i === parsed.extra.length - 1 && caretAt === 'extra')}</p>
            {/each}
          {/if}
          {#if !ai.typing}
            <div class="foot">
              {#if overflow || more}
                <button class="more" onclick={toggleMore} aria-expanded={more}>{more ? 'Show less' : 'Show more'}</button>
              {/if}
              <span class="fmeta t-tertiary">{ai.finishedAt ? `Updated ${ago(Math.min(ai.finishedAt, now), now)}` : ''}</span>
              {#if more && morning !== null}
                <button class="more" onclick={onalerts}>
                  <Icon name={morning ? 'bell-ring' : 'bell'} size={14} stroke={2.2} />
                  {morning ? 'Every morning at 7:30' : 'Send every morning'}
                </button>
              {/if}
            </div>
          {/if}
        {/if}
      </div>
    {/if}
  </Card>
{/if}

<style>
  /* ---------------------------------------------------------------- collapsed line */
  .line {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 52px;
    padding: 0 var(--sp-4);
    border: 0;
    border-radius: var(--r-card, 14px);
    color: var(--label-3);
    font: inherit;
    text-align: left;
    -webkit-tap-highlight-color: transparent;
    transition: transform 150ms var(--ease-out);
  }
  .line:active {
    transform: scale(0.985);
  }
  .lic {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: var(--accent-softer, color-mix(in oklch, var(--accent) 14%, transparent));
    color: var(--accent);
    flex: none;
  }
  .lt {
    font-weight: var(--w-semibold);
    color: var(--label);
    flex: none;
  }
  .ls {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .lw {
    color: var(--warn);
    font-weight: var(--w-semibold);
  }

  /* ---------------------------------------------------------------- stats */
  /* cells bleed 10 px so the numbers stay aligned with the card text while the pressed fill has room */
  .stats {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-1, 4px);
    margin: -6px -10px 0;
  }
  .stat {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-height: 52px;
    padding: 6px 10px;
    border: 0;
    border-radius: 12px;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform 160ms var(--ease-out);
  }
  /* pressed: a fill fades in under the cell (opacity only) and the cell dips */
  .stat::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--fill);
    opacity: 0;
    transition: opacity 160ms var(--ease-out);
    pointer-events: none;
  }
  .stat:active {
    transform: scale(0.96);
  }
  .stat:active::before {
    opacity: 1;
  }
  @media (hover: hover) {
    .stat:hover::before {
      opacity: 0.6;
    }
  }
  .stat:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .sv {
    position: relative;
    font-size: var(--fs-title2, 22px);
    line-height: 1.1;
    color: var(--label);
  }
  .stat.warn .sv {
    color: var(--warn);
  }
  .stat.zero .sv {
    color: var(--label-3);
  }
  .sl {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    max-width: 100%;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.25;
    white-space: nowrap;
  }
  .sl :global(svg) {
    flex: none;
    color: var(--label-3);
  }

  /* ---------------------------------------------------------------- digest */
  .digest {
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .sum,
  .extra {
    font-size: var(--fs-subhead);
    line-height: 1.45;
    color: var(--label);
    text-wrap: pretty;
  }
  .extra {
    margin-top: var(--sp-2);
    color: var(--label-2);
  }
  .clamp {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  strong {
    font-weight: var(--w-semibold);
  }
  .bul {
    list-style: none;
    margin: var(--sp-2) 0 0;
    padding: 0;
  }
  .bl {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    width: 100%;
    min-height: 44px;
    padding: 8px 0;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    text-align: left;
    -webkit-tap-highlight-color: transparent;
    transition: opacity 150ms var(--ease-out);
  }
  li + li .bl {
    border-top: 0.5px solid var(--separator);
  }
  button.bl:active {
    opacity: 0.55;
  }
  .bd {
    flex: none;
    width: 6px;
    height: 6px;
    margin-top: 0.55em;
    border-radius: 50%;
    background: var(--accent);
  }
  .bt {
    flex: 1;
    min-width: 0;
  }
  .bc {
    flex: none;
    margin-top: 0.2em;
    color: var(--label-3);
  }
  /* inline caret: a thin bar right after the last word, never on its own line */
  .caret {
    display: inline-block;
    width: 2px;
    height: 1.05em;
    margin-left: 2px;
    vertical-align: -0.15em;
    border-radius: 1px;
    background: var(--accent);
    animation: blink 1s steps(2, jump-none) infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0;
    }
  }
  .foot {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    flex-wrap: wrap;
    margin-top: 2px;
  }
  .fmeta {
    flex: 1;
    font-size: var(--fs-footnote);
    text-align: right;
  }
  .more {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    -webkit-tap-highlight-color: transparent;
  }
  .more:active {
    opacity: 0.55;
  }
  .quiet {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.45;
  }
  .err {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--warn);
    font-size: var(--fs-subhead);
  }
  .err span {
    flex: 1;
    color: var(--label-2);
  }
  .shimmer {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 4px 0;
  }
  .shimmer span {
    height: 12px;
    border-radius: 6px;
    background: var(--skeleton, var(--fill));
    animation: ao-pulse 1.4s ease-in-out infinite;
  }
  :global([data-motion='reduce']) .caret,
  :global([data-motion='reduce']) .shimmer span {
    animation: none;
  }
</style>
