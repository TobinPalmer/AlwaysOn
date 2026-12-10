<!--
  Time-synced lyrics (Apple Music style) over a full-bleed wash of the cover's colours (the same
  blurred artwork + sampled hue as the Now Playing page): big bold lines, the current one at full
  label colour, the rest at ~35%; it follows the song and keeps the current line centred unless
  you've just scrolled yourself. Tap a line to jump there. Instrumental gaps breathe as three dots.
  Footer: Lyrics | Meaning, plus Translate (hold to pick a language). Both AI outputs sit inline under
  the line they belong to: translations under every line; Meaning annotates the lines that matter
  (media.lyrics.annotate, streamed note by note) and any other line can be tapped for its own note
  (media.lyrics.line). Without lyrics, Meaning falls back to a short overall explanation.
  Always renders something — skeleton while the track loads, "Nothing playing", "Lyrics unavailable"
  (with a jump to the AI meaning), or an error with retry — so `?sheet=lyrics` never opens blank.
  Backed by GET /media/lyrics (agent extension; mocked) and POST /ai/ask topics media.lyrics.*.
-->
<script lang="ts" module>
  /** translations survive closing the sheet: `${title}|${lang}` → one entry per lyric line ('' for gaps) */
  const cache = new Map<string, string[]>();
  const meanings = new Map<string, string>();
  /** inline notes: track key → lyric-line index → note */
  const annos = new Map<string, Map<number, string>>();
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
  import { ambientOf, type Hsl } from '../ambient';
  import type { Lyrics, NowPlaying } from './types';

  interface Props {
    open: boolean;
    m: NowPlaying | null;
    pos: number | null;
    /** cover URL: blurred into the background and sampled for the wash */
    art?: string | null;
    /** Lyrics | Meaning (bindable so `?sheet=meaning` can open straight into the notes) */
    mode?: 'lyrics' | 'meaning';
    onseek: (t: number) => void;
  }
  let { open = $bindable(), m, pos, art = null, mode = $bindable('lyrics'), onseek }: Props = $props();

  // ---------------------------------------------------------------- ambient background
  let amb = $state<Hsl | null>(null);
  $effect(() => {
    const src = art;
    amb = null;
    if (!src) return;
    let live = true;
    void ambientOf(src).then((c) => live && (amb = c));
    return () => {
      live = false;
    };
  });
  const washStyle = $derived(amb ? `--h:${Math.round(amb.h * 360)};--s:${Math.round(amb.s * 100)}%;--l:${Math.round(amb.l * 100)}%` : '');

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

  function tap(i: number) {
    if (mode === 'meaning') return void explainLine(i);
    if (!lyr?.synced) return;
    haptic('select');
    userAt = 0;
    onseek(lyr.lines[i].t_s);
  }

  // ---------------------------------------------------------------- mode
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
  // ---------------------------------------------------------------- inline notes (AI)
  /** lyric-line index → note; filled progressively as the stream arrives */
  let notes = $state<Map<number, string>>(new Map());
  let nBusy = $state(false);
  let nErr = $state<string | null>(null);
  /** a single line the user tapped and is waiting on */
  let lineBusy = $state<number | null>(null);
  let nCtrl: AbortController | null = null;
  let nKey = '';

  /** index of the n-th (1-based) non-empty lyric line in lyr.lines */
  function lineIndex(n: number): number {
    if (!lyr) return -1;
    let c = 0;
    for (let i = 0; i < lyr.lines.length; i++) if (lyr.lines[i].text && ++c === n) return i;
    return -1;
  }
  function parseNotes(out: string, into: Map<number, string>) {
    for (const row of out.split('\n')) {
      const mm = /^\s*(\d+)\s*[|:.)-]\s*(.+?)\s*$/.exec(row);
      if (!mm) continue;
      const i = lineIndex(Number(mm[1]));
      if (i >= 0 && !into.has(i)) into.set(i, mm[2]);
    }
  }

  async function annotate(force = false) {
    if (!m || !key || !lyr || phase !== 'ok') return;
    if (!force && nKey === key && (nBusy || notes.size)) return;
    const hit = !force && annos.get(key);
    nKey = key;
    nErr = null;
    if (hit) {
      notes = new Map(hit);
      return;
    }
    nCtrl?.abort();
    const my = new AbortController();
    nCtrl = my;
    nBusy = true;
    notes = new Map();
    const src = lyr.lines.map((l) => l.text).filter(Boolean);
    let out = '';
    try {
      for await (const d of ask(
        `Explain the meaning of “${m.title}” by ${m.artist} through its lyrics. Pick the 4–6 lines that carry the song and reply with one line each in the form "<line number>|<one-sentence note>" (line numbers are 1-based into the given lines). Nothing else.`,
        { topic: 'media.lyrics.annotate', title: m.title ?? 'Meaning', data: { title: m.title, artist: m.artist, album: m.album, lines: src } },
        my.signal,
      )) {
        out += d;
        // reveal each note as soon as its row is complete
        const done = out.slice(0, out.lastIndexOf('\n') + 1);
        if (done) {
          const next = new Map(notes);
          parseNotes(done, next);
          if (next.size !== notes.size) notes = next;
        }
      }
      if (my.signal.aborted) return;
      const next = new Map(notes);
      parseNotes(out, next);
      if (!next.size) throw new Error("The assistant couldn't connect its notes to these lyrics.");
      notes = next;
      annos.set(key, new Map(next));
      haptic('light');
    } catch (e) {
      if (!my.signal.aborted) nErr = (e as Error).message || 'The assistant is unavailable right now.';
    } finally {
      if (nCtrl === my) nBusy = false;
    }
  }

  async function explainLine(i: number) {
    const l = lyr?.lines[i];
    if (!m || !l?.text || notes.has(i) || lineBusy != null) return;
    haptic('select');
    lineBusy = i;
    let out = '';
    const forKey = key;
    try {
      for await (const d of ask(
        `In one or two sentences, what does the line “${l.text}” mean in “${m.title}” by ${m.artist}?`,
        { topic: 'media.lyrics.line', title: m.title ?? 'Line', data: { title: m.title, artist: m.artist, line: l.text } },
      ))
        out += d;
      if (forKey !== key || !out.trim()) return;
      const next = new Map(notes);
      next.set(i, out.trim());
      notes = next;
      annos.set(key, new Map(next));
      haptic('light');
    } catch {
      haptic('error');
    } finally {
      lineBusy = null;
    }
  }

  $effect(() => {
    if (!open || mode !== 'meaning' || !key) return;
    // with lyrics: inline notes; without: the short overall explanation
    if (phase === 'ok') untrack(() => void annotate());
    else if (phase !== 'loading') untrack(() => void explain());
  });
  // a new song drops the old notes
  $effect(() => {
    void key;
    untrack(() => {
      if (nKey && nKey !== key) {
        nCtrl?.abort();
        notes = new Map();
        nBusy = false;
        nErr = null;
        nKey = '';
      }
    });
  });

  // stop any streaming when the sheet closes
  $effect(() => {
    if (open) return;
    trCtrl?.abort();
    mCtrl?.abort();
    nCtrl?.abort();
    trBusy = false;
    mBusy = false;
    nBusy = false;
    if (mKey && !meanings.has(mKey)) mKey = '';
    if (nKey && !annos.has(nKey)) nKey = '';
  });

  function about() {
    haptic('select');
    mode = 'meaning';
  }
</script>

<Sheet bind:open title={active ? (m?.title ?? 'Lyrics') : 'Lyrics'} subtitle={active ? m?.artist : undefined} detents={['large']} surface="plain" class="np-lyrics {art && active ? 'np-lyrics-art' : ''}">
  {#if !m}
    <div class="sk" aria-busy="true" aria-label="Loading lyrics">
      <Skeleton w="80%" h={28} /><Skeleton w="64%" h={28} /><Skeleton w="72%" h={28} /><Skeleton w="50%" h={28} /><Skeleton w="68%" h={28} />
    </div>
  {:else if !active}
    <div class="es">
      <EmptyState icon="music" title="Nothing playing" body="Start a song on your PC and its lyrics will show up here." />
    </div>
  {:else if mode === 'meaning' && phase !== 'ok'}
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
    {@const meaning = mode === 'meaning'}
    {#if !meaning && trOn && (trBusy || trErr)}
      <div class="trstat" class:err={!!trErr} role="status">
        {#if trErr}
          <Icon name="warning" size={14} stroke={2.2} /><span>{trErr}</span>
          <button class="retry" onclick={() => translate()}>Retry</button>
        {:else}
          <Spinner size={14} /><span>Translating into {lang}…</span>
        {/if}
      </div>
    {:else if meaning && (nBusy || nErr)}
      <div class="trstat" class:err={!!nErr} role="status">
        {#if nErr}
          <Icon name="warning" size={14} stroke={2.2} /><span>{nErr}</span>
          <button class="retry" onclick={() => annotate(true)}>Retry</button>
        {:else}
          <Spinner size={14} /><span>Reading the lyrics…</span>
        {/if}
      </div>
    {/if}
    <div class="lyrics" class:unsynced={!lyr.synced} class:meaning bind:this={box} role="group" aria-label="Lyrics" onwheel={touched} ontouchmove={touched}>
      {#if meaning}
        <p class="hint"><Icon name="sparkle" size={12} stroke={2.2} /> Tap any line to ask what it means</p>
      {/if}
      {#each lyr.lines as l, i (i)}
        {@const note = meaning ? notes.get(i) : undefined}
        {@const st = meaning ? (note || lineBusy === i ? 'cur' : 'next') : !lyr.synced ? 'cur' : i === cur ? 'cur' : i < cur ? 'past' : 'next'}
        {@const t = !meaning && trOn && tr ? tr[i] : ''}
        <div class="row" class:gap={!l.text}>
          <button
            class="line {st}"
            class:gap={!l.text}
            data-i={i}
            disabled={meaning && !l.text}
            onclick={() => tap(i)}
            aria-current={!meaning && i === cur ? 'true' : undefined}
            aria-label={l.text ? (t ? `${l.text} — ${t}` : meaning && !note ? `${l.text}. Ask what it means` : l.text) : 'Instrumental'}
          >
            {#if l.text}
              <span class="tx">{l.text}</span>
              {#if t}<span class="tl" lang={lang.slice(0, 2).toLowerCase()}>{t}</span>{:else if !meaning && trOn && trBusy}<span class="tl-sk" aria-hidden="true"></span>{/if}
            {:else}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>{/if}
          </button>
          {#if note}
            <p class="note-in"><Icon name="sparkle" size={13} stroke={2.2} /><span>{note}</span></p>
          {:else if lineBusy === i}
            <p class="note-in busy" aria-busy="true"><Spinner size={13} /><span>Thinking…</span></p>
          {/if}
        </div>
      {/each}
      <p class="credit">
        {#if meaning}Notes are AI-generated and can be wrong · {:else if !lyr.synced}Not time-synced for this song · {/if}Lyrics provided by {m.app || 'your music app'}{#if !meaning && trOn && tr} · Translation by AI{/if}
      </p>
    </div>
  {/if}

  {#snippet footer()}
    {#if art && active}
      <!-- full-bleed cover wash, positioned against the sheet panel so it stays put while the lyrics
           scroll. It lives in the footer (not the scrolling content, whose edge-fade mask would clip it) -->
      {#key art}
        <div class="ly-bg" style={washStyle} aria-hidden="true">
          <img src={art} alt="" />
          {#if amb}<div class="ly-wash"></div>{/if}
        </div>
      {/key}
    {/if}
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

  /* lines fade out under the header and above the footer instead of being sliced off */
  :global(.panel.np-lyrics > .content) {
    -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 24px, #000 calc(100% - 24px), transparent 100%);
    mask-image: linear-gradient(to bottom, transparent 0, #000 24px, #000 calc(100% - 24px), transparent 100%);
  }
  .lyrics {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
    padding: var(--sp-2) 0 40vh;
  }
  .lyrics.meaning {
    padding-bottom: var(--sp-8);
  }
  .row {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
  }
  .hint {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 var(--sp-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium);
    color: var(--label-2);
  }
  /* the AI note under its line: smaller, secondary, with the sparkle so it never reads as lyrics */
  .note-in {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    margin: 0 0 var(--sp-2);
    max-width: 36em;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    font-weight: var(--w-medium);
    color: var(--label-2);
    animation: ao-fade-in 320ms var(--ease-out) both;
  }
  .note-in :global(svg) {
    flex: none;
    margin-top: 3px;
    color: var(--accent);
  }
  .note-in.busy {
    align-items: center;
    color: var(--label-3);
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
    opacity: 0.35;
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
    opacity: 0.35;
  }
  .line:disabled {
    cursor: default;
  }
  .meaning .line {
    font-size: 24px;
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
    background: color-mix(in srgb, var(--surface) 70%, transparent);
    -webkit-backdrop-filter: blur(20px) saturate(1.4);
    backdrop-filter: blur(20px) saturate(1.4);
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

  /* full-bleed cover wash (same recipe as the Now Playing page): the cover blurred into a field of
     its colours plus its sampled hue, under a theme scrim so lyrics keep ≥ 7:1 at full opacity */
  .ly-bg {
    position: absolute;
    inset: 0;
    z-index: -1;
    overflow: hidden;
    pointer-events: none;
    background: var(--surface);
    animation: ao-fade-in 600ms var(--ease-out) both;
  }
  .ly-bg img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    transform: scale(1.6);
    filter: blur(64px) saturate(1.5);
    opacity: 0.7;
  }
  .ly-wash {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(140% 70% at 30% 20%, hsl(var(--h) var(--s) var(--l) / 0.5), hsl(var(--h) var(--s) var(--l) / 0) 70%),
      radial-gradient(120% 60% at 80% 85%, hsl(var(--h) var(--s) calc(var(--l) * 0.7) / 0.45), hsl(var(--h) var(--s) var(--l) / 0) 70%);
  }
  .ly-bg::after {
    content: '';
    position: absolute;
    inset: 0;
    background: hsl(var(--h, 220) calc(var(--s, 10%) * 0.5) 7% / 0.5);
  }
  :global([data-theme='light']) .ly-bg img {
    opacity: 0.45;
    filter: blur(64px) saturate(1.3) brightness(1.15);
  }
  :global([data-theme='light']) .ly-wash {
    background:
      radial-gradient(140% 70% at 30% 20%, hsl(var(--h) var(--s) 74% / 0.5), hsl(var(--h) var(--s) 82% / 0) 70%),
      radial-gradient(120% 60% at 80% 85%, hsl(var(--h) var(--s) 70% / 0.4), hsl(var(--h) var(--s) 82% / 0) 70%);
  }
  :global([data-theme='light']) .ly-bg::after {
    background: hsl(var(--h, 220) calc(var(--s, 10%) * 0.5) 97% / 0.42);
  }
  /* controls over the wash: translucent material instead of the flat grey fills */
  :global(.panel.np-lyrics-art) {
    --fill-3: color-mix(in srgb, var(--label) 10%, transparent);
    --fill-2: color-mix(in srgb, var(--label) 14%, transparent);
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
  :global([data-motion='reduce']) .note-in,
  :global([data-motion='reduce']) .ly-bg,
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
    .note-in,
    .ly-bg,
    .note {
      animation: none;
    }
  }
</style>
