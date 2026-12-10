<!--
  Time-synced lyrics (Apple Music style): big bold lines, the current one bright, the rest dimmed;
  it follows the song and keeps the current line in view unless you've just scrolled yourself.
  Tap a line to jump there. Instrumental gaps show as three breathing dots.
  Footer: Lyrics | Meaning, plus Translate (AI, line by line under each lyric; hold to pick a language).
  Always renders something — skeleton while the track loads, "Nothing playing", "Lyrics unavailable"
  (with a jump to the AI meaning), or an error with retry — so `?sheet=lyrics` never opens blank.
  Backed by GET /media/lyrics (agent extension; mocked) and POST /ai/ask topics media.lyrics.*.
-->
<script lang="ts" module>
  /** translations survive closing the sheet: `${title}|${lang}` → one entry per lyric line ('' for gaps) */
  const cache = new Map<string, string[]>();
  const meanings = new Map<string, string>();
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import type { Lyrics, NowPlaying } from './types';

  interface Props {
    open: boolean;
    m: NowPlaying | null;
    pos: number | null;
    onseek: (t: number) => void;
  }
  let { open = $bindable(), m, pos, onseek }: Props = $props();

  const active = $derived(!!m?.active && !!m.title);
  const key = $derived(active && m ? `${m.title}\u0000${m.artist}` : '');
  const noLyrics = $derived(m?.has_lyrics === false);

  // ---------------------------------------------------------------- lyrics
  let lyr = $state<Lyrics | null>(null);
  let phase = $state<'loading' | 'ok' | 'none' | 'error'>('loading');
  let box = $state<HTMLDivElement>();

  async function load() {
    phase = 'loading';
    lyr = null;
    try {
      const l = await api.get<Lyrics>('/media/lyrics');
      lyr = l;
      phase = l.lines.some((x) => x.text) ? 'ok' : 'none';
    } catch (e) {
      phase = e instanceof ApiError && e.status === 404 ? 'none' : 'error';
    }
  }
  $effect(() => {
    if (!open || !key) return;
    if (noLyrics) {
      lyr = null;
      phase = 'none';
      return;
    }
    void load();
  });

  const cur = $derived.by(() => {
    if (!lyr?.synced || pos == null) return -1;
    let k = -1;
    for (let i = 0; i < lyr.lines.length; i++) if (lyr.lines[i].t_s <= pos + 0.25) k = i;
    return k;
  });

  // follow the current line unless the user scrolled in the last 4 s
  let userAt = 0;
  const touched = () => (userAt = Date.now());
  $effect(() => {
    const k = cur;
    if (k < 0 || !box || phase !== 'ok' || mode !== 'lyrics' || Date.now() - userAt < 4000) return;
    const el = box.querySelector<HTMLElement>(`[data-i="${k}"]`);
    el?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });

  function tap(t: number) {
    if (!lyr?.synced) return;
    haptic('select');
    userAt = 0;
    onseek(t);
  }

  // ---------------------------------------------------------------- mode
  let mode = $state<'lyrics' | 'meaning'>('lyrics');
  const modes = [
    { value: 'lyrics', label: 'Lyrics' },
    { value: 'meaning', label: 'Meaning', icon: 'sparkle' as const },
  ];

  // ---------------------------------------------------------------- translate (AI)
  const LANGS = ['Spanish', 'French', 'German', 'Japanese', 'Portuguese', 'Korean'];
  function deviceLang(): string {
    try {
      const code = (navigator.language || 'en').split('-')[0];
      if (code === 'en') return 'Spanish';
      const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
      return name || 'Spanish';
    } catch {
      return 'Spanish';
    }
  }
  let lang = $state(deviceLang());
  let trOn = $state(false);
  let trBusy = $state(false);
  let trErr = $state<string | null>(null);
  let tr = $state<string[] | null>(null);
  let trCtrl: AbortController | null = null;

  async function translate() {
    if (!m || !lyr) return;
    const k = `${key}|${lang}`;
    trErr = null;
    const hit = cache.get(k);
    if (hit) {
      tr = hit;
      return;
    }
    trCtrl?.abort();
    const my = new AbortController();
    trCtrl = my;
    trBusy = true;
    tr = null;
    const src = lyr.lines.map((l) => l.text).filter(Boolean);
    let out = '';
    try {
      for await (const d of ask(
        `Translate these song lyrics into ${lang}, line by line. Reply with exactly one translated line per input line and nothing else.`,
        { topic: 'media.lyrics.translate', title: m.title ?? 'Lyrics', data: { title: m.title, artist: m.artist, lang, lines: src } },
        my.signal,
      ))
        out += d;
      if (my.signal.aborted) return;
      const got = out
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      if (got.length < Math.ceil(src.length * 0.6)) throw new Error("The translation didn't line up with the lyrics.");
      let j = 0;
      const lines = lyr.lines.map((l) => (l.text ? (got[j++] ?? '') : ''));
      cache.set(k, lines);
      tr = lines;
      haptic('light');
    } catch (e) {
      if (!my.signal.aborted) trErr = (e as Error).message || 'Translation is unavailable right now.';
    } finally {
      if (trCtrl === my) trBusy = false;
    }
  }
  function toggleTranslate() {
    haptic('select');
    if (mode !== 'lyrics') mode = 'lyrics';
    trOn = !trOn;
    if (!trOn) {
      trCtrl?.abort();
      trBusy = false;
      trErr = null;
    }
  }
  function pickLang(l: string) {
    haptic('select');
    lang = l;
    mode = 'lyrics';
    trOn = true;
  }
  const langMenu = $derived<MenuItem[]>([
    ...LANGS.map((l) => ({ label: l, checked: trOn && lang === l, run: () => pickLang(l) })),
    ...(trOn ? [{ label: 'Show Original', icon: 'close' as const, run: toggleTranslate }] : []),
  ]);
  // re-translate when the song changes (or drop it if the new one has no lyrics)
  $effect(() => {
    void key;
    void lang;
    if (phase !== 'ok') {
      tr = null;
      return;
    }
    if (trOn) untrack(() => void translate());
  });

  // ---------------------------------------------------------------- meaning (AI)
  let tw = $state(new Typewriter());
  let mErr = $state<string | null>(null);
  let mBusy = $state(false);
  let mCtrl: AbortController | null = null;
  let mKey = '';

  async function explain(force = false) {
    if (!m || !key) return;
    if (!force && mKey === key && (mBusy || tw.shown)) return;
    mCtrl?.abort();
    const my = new AbortController();
    mCtrl = my;
    mKey = key;
    const t = new Typewriter();
    tw = t;
    mErr = null;
    const hit = !force && meanings.get(key);
    if (hit) {
      t.push(hit);
      t.end();
      return;
    }
    mBusy = true;
    let full = '';
    try {
      const lines = (lyr?.lines ?? []).map((l) => l.text).filter(Boolean).slice(0, 40);
      for await (const d of ask(
        `What is “${m.title}” by ${m.artist} about? Explain the meaning of the lyrics in a few short points.`,
        { topic: 'media.lyrics.meaning', title: m.title ?? 'Meaning', data: { title: m.title, artist: m.artist, album: m.album, lines } },
        my.signal,
      )) {
        full += d;
        t.push(d);
      }
      if (!my.signal.aborted) {
        meanings.set(key, full);
        haptic('light');
      }
    } catch (e) {
      if (!my.signal.aborted) mErr = (e as Error).message || 'The assistant is unavailable right now.';
    } finally {
      t.end();
      if (mCtrl === my) mBusy = false;
    }
  }
  $effect(() => {
    if (open && mode === 'meaning' && key) untrack(() => void explain());
  });

  // stop any streaming when the sheet closes
  $effect(() => {
    if (open) return;
    trCtrl?.abort();
    mCtrl?.abort();
    trBusy = false;
    mBusy = false;
    if (mKey && !meanings.has(mKey)) mKey = '';
  });

  function about() {
    haptic('select');
    mode = 'meaning';
  }
</script>

<Sheet bind:open title={active ? (m?.title ?? 'Lyrics') : 'Lyrics'} subtitle={active ? m?.artist : undefined} detents={['large']} surface="plain">
  {#if !m}
    <div class="sk" aria-busy="true" aria-label="Loading lyrics">
      <Skeleton w="80%" h={28} /><Skeleton w="64%" h={28} /><Skeleton w="72%" h={28} /><Skeleton w="50%" h={28} /><Skeleton w="68%" h={28} />
    </div>
  {:else if !active}
    <div class="es">
      <EmptyState icon="music" title="Nothing playing" body="Start a song on your PC and its lyrics will show up here." />
    </div>
  {:else if mode === 'meaning'}
    <div class="meaning" aria-live="polite">
      {#if mErr}
        <EmptyState icon="warning" tone="warn" title="Couldn't explain this song" body={mErr} action={{ label: 'Try again', onclick: () => explain(true), icon: 'refresh' }} compact />
      {:else if !tw.shown}
        <div class="sk sm" aria-busy="true" aria-label="Thinking">
          <Skeleton w="92%" h={18} /><Skeleton w="84%" h={18} /><Skeleton w="88%" h={18} /><Skeleton w="60%" h={18} />
        </div>
      {:else}
        <div class="md">{@html md(tw.shown)}</div>
        {#if tw.done && !mBusy}
          <p class="note"><Icon name="sparkle" size={12} stroke={2.2} /> AI-generated interpretation — it can be wrong.</p>
        {/if}
      {/if}
    </div>
  {:else if phase === 'loading'}
    <div class="sk" aria-busy="true" aria-label="Loading lyrics">
      <Skeleton w="80%" h={28} /><Skeleton w="64%" h={28} /><Skeleton w="72%" h={28} /><Skeleton w="50%" h={28} /><Skeleton w="68%" h={28} />
    </div>
  {:else if phase === 'none'}
    <div class="es">
      <EmptyState icon="music" title="Lyrics unavailable" body="{m.app || 'Your music app'} doesn't have lyrics for this song. The assistant can still tell you what it's about.">
        {#snippet action()}
          <Pressable class="np-ly-about" haptic={false} onclick={about}>
            <Icon name="sparkle" size={16} stroke={2.2} /><span>What's It About?</span>
          </Pressable>
        {/snippet}
      </EmptyState>
    </div>
  {:else if phase === 'error'}
    <div class="es">
      <EmptyState icon="warning" tone="warn" title="Couldn't load lyrics" body="Your PC didn't answer in time." action={{ label: 'Try Again', onclick: load, icon: 'refresh' }} />
    </div>
  {:else if lyr}
    {#if trOn && (trBusy || trErr)}
      <div class="trstat" class:err={!!trErr} role="status">
        {#if trErr}
          <Icon name="warning" size={14} stroke={2.2} /><span>{trErr}</span>
          <button class="retry" onclick={() => translate()}>Retry</button>
        {:else}
          <Spinner size={14} /><span>Translating into {lang}…</span>
        {/if}
      </div>
    {/if}
    <div class="lyrics" class:unsynced={!lyr.synced} bind:this={box} role="group" aria-label="Lyrics" onwheel={touched} ontouchmove={touched}>
      {#each lyr.lines as l, i (i)}
        {@const st = !lyr.synced ? 'cur' : i === cur ? 'cur' : i < cur ? 'past' : 'next'}
        {@const t = trOn && tr ? tr[i] : ''}
        <button
          class="line {st}"
          class:gap={!l.text}
          data-i={i}
          onclick={() => tap(l.t_s)}
          aria-current={i === cur ? 'true' : undefined}
          aria-label={l.text ? (t ? `${l.text} — ${t}` : l.text) : 'Instrumental'}
        >
          {#if l.text}
            <span class="tx">{l.text}</span>
            {#if t}<span class="tl" lang={lang.slice(0, 2).toLowerCase()}>{t}</span>{:else if trOn && trBusy}<span class="tl-sk" aria-hidden="true"></span>{/if}
          {:else}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>{/if}
        </button>
      {/each}
      <p class="credit">
        {#if !lyr.synced}Not time-synced for this song · {/if}Lyrics provided by {m.app || 'your music app'}{#if trOn && tr} · Translation by AI{/if}
      </p>
    </div>
  {/if}

  {#snippet footer()}
    {#if active}
      <div class="ctl">
        <div class="seg"><Segmented options={modes} bind:value={mode} label="Lyrics view" size="md" onchange={() => haptic('select')} /></div>
        <ContextMenu items={langMenu} title="Translate Lyrics" disabled={phase !== 'ok'}>
          <Pressable
            class="np-ly-tr {trOn ? 'on' : ''}"
            label={trOn ? `Translated into ${lang}. Tap to show original, hold to change language` : `Translate into ${lang}. Hold to choose a language`}
            pressed={trOn}
            disabled={phase !== 'ok'}
            haptic={false}
            onclick={toggleTranslate}
          >
            {#if trBusy}<Spinner size={16} />{:else}<Icon name="translate" size={18} stroke={2} />{/if}
            <span>{trOn ? lang : 'Translate'}</span>
          </Pressable>
        </ContextMenu>
      </div>
    {/if}
  {/snippet}
</Sheet>

<style>
  .sk {
    display: flex;
    flex-direction: column;
    gap: 18px;
    padding: var(--sp-4) 0;
  }
  .sk.sm {
    gap: 12px;
  }
  .es {
    padding: var(--sp-8) 0;
  }
  .es :global(.np-ly-about) {
    display: inline-flex !important;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 0 18px;
    border-radius: var(--r-pill);
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }

  .lyrics {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    padding: var(--sp-2) 0 40vh;
  }
  .lyrics.unsynced {
    padding-bottom: var(--sp-8);
  }
  .line {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    font: inherit;
    text-align: left;
    background: none;
    border: 0;
    padding: 8px 10px;
    margin: 0 -10px;
    border-radius: 12px;
    color: var(--label);
    font-size: 28px;
    line-height: 1.22;
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    opacity: 0.28;
    transform-origin: left center;
    transform: scale(0.97);
    cursor: pointer;
    transition:
      opacity 420ms var(--ease-out),
      transform var(--dur-spring-smooth) var(--spring-smooth),
      background-color var(--dur-fast) var(--ease-out);
  }
  .unsynced .line {
    cursor: default;
    font-size: 24px;
  }
  .line.past {
    opacity: 0.2;
  }
  .line.cur {
    opacity: 1;
    transform: scale(1);
  }
  .line:active {
    background: var(--fill-3);
  }
  .unsynced .line:active {
    background: none;
  }
  .line.gap {
    padding-block: 14px;
  }
  .tl {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    line-height: 1.25;
    color: var(--label-2);
    animation: ao-fade-in 320ms var(--ease-out) both;
  }
  .tl-sk {
    display: block;
    width: 55%;
    height: 14px;
    margin: 4px 0;
    border-radius: 7px;
    background: var(--fill-3);
  }
  .dots {
    display: inline-flex;
    gap: 9px;
  }
  .dots i {
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: currentColor;
  }
  .cur .dots i {
    animation: breathe 1.6s var(--ease-in-out) infinite both;
  }
  .cur .dots i:nth-child(2) {
    animation-delay: 0.2s;
  }
  .cur .dots i:nth-child(3) {
    animation-delay: 0.4s;
  }
  @keyframes breathe {
    0%,
    100% {
      transform: scale(0.7);
      opacity: 0.45;
    }
    50% {
      transform: scale(1);
      opacity: 1;
    }
  }
  .credit {
    margin: var(--sp-6) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }

  .trstat {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    margin: 0 0 var(--sp-2);
    padding: 0 12px;
    border-radius: 12px;
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium);
  }
  .trstat.err {
    color: var(--warn);
  }
  .trstat span {
    flex: 1;
    min-width: 0;
  }
  .retry {
    font: inherit;
    font-weight: var(--w-semibold);
    min-height: 36px;
    padding: 0 6px;
    border: 0;
    background: none;
    color: var(--accent);
    cursor: pointer;
  }

  .meaning {
    padding: var(--sp-2) 0 var(--sp-8);
  }
  .md {
    font-size: var(--fs-body);
    line-height: 1.5;
    color: var(--label);
  }
  .md :global(p) {
    margin: 0 0 var(--sp-3);
  }
  .md :global(ul) {
    margin: 0 0 var(--sp-3);
    padding-left: 1.2em;
  }
  .md :global(li) {
    margin: 0 0 var(--sp-2);
  }
  .md :global(li::marker) {
    color: var(--label-3);
  }
  .md :global(em) {
    color: var(--label-2);
  }
  .note {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: var(--sp-4) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    animation: ao-fade-in 320ms var(--ease-out) both;
  }

  .ctl {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .seg {
    flex: 1;
    min-width: 0;
  }
  .ctl :global(.cm-host) {
    flex: none;
    border-radius: var(--r-pill);
  }
  .ctl :global(.np-ly-tr) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .ctl :global(.np-ly-tr.on) {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    color: var(--accent);
  }

  :global([data-motion='reduce']) .line {
    transition: opacity 200ms linear;
    transform: none;
  }
  :global([data-motion='reduce']) .dots i,
  :global([data-motion='reduce']) .tl,
  :global([data-motion='reduce']) .note {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .line {
      transition: opacity 200ms linear;
      transform: none;
    }
    .dots i,
    .tl,
    .note {
      animation: none;
    }
  }
</style>
