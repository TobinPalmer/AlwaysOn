<!--
  Live captions of what the PC microphone hears (streaming partials that settle into final lines),
  with detected sounds interleaved as pills. Newest at the bottom; follows along unless you scroll up.
    • "What did I miss?" — the assistant summarises the recent captions + sounds (ask(), topic
      `talkback.summary`), streamed into an inset quote above the transcript.
    • Live translation — each settled line is translated (topic `talkback.translate`) into the
      chosen language; the translation leads, the original sits underneath.
-->
<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import { ask } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { timeOfDay } from '$lib/core/format';
  import type { CaptionPrefs, LiveCaptions } from './stores.svelte';
  import { soundMeta, TRANSLATE_LANGS, translateLabel } from './types';

  interface Props {
    captions: LiveCaptions;
    prefs: CaptionPrefs;
    /** stream is live (vs. still connecting) */
    live: boolean;
    /** run "What did I miss?" once a little has been heard (deep link `summary=1`) */
    autoSummary?: boolean;
  }
  let { captions, prefs, live, autoSummary = false }: Props = $props();

  const aiOn = $derived(!caps.known || caps.has('ai'));

  let box = $state<HTMLDivElement>();
  let follow = true;

  function onscroll() {
    if (!box) return;
    follow = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
  }

  $effect(() => {
    // re-run on every caption change (partials too)
    void captions.items.map((i) => (i.kind === 'line' ? i.text : i.id)).join('|');
    void tr;
    if (!follow) return;
    void tick().then(() => box && (box.scrollTop = box.scrollHeight));
  });

  const finals = $derived(captions.items.filter((i) => i.kind === 'line' && i.final));

  // ---------------------------------------------------------------- what did I miss?
  let sum = $state<{ text: string; done: boolean; from: number } | null>(null);
  let sumCtl: AbortController | null = null;

  async function summarise() {
    const lines = captions.items.filter((i) => i.kind === 'line').map((i) => (i.kind === 'line' ? i.text : ''));
    const sounds = captions.items.filter((i) => i.kind === 'sound').map((i) => (i.kind === 'sound' ? { kind: i.sound, ts: i.ts } : null));
    if (!lines.length && !sounds.length) {
      toast.show('Nothing heard yet — give it a moment', { icon: 'waveform' });
      return;
    }
    sumCtl?.abort();
    const c = (sumCtl = new AbortController());
    const from = captions.items[0]?.ts ?? Date.now();
    haptic('light');
    sum = { text: '', done: false, from };
    try {
      const transcript = lines.join('\n');
      for await (const piece of ask(
        `Here's what the microphone at my PC picked up recently. In 2–4 short bullets, tell me what I missed: who or what was speaking, anything said to me or that needs action, and any notable sounds. Be brief.\n\n${transcript}`,
        { topic: 'talkback.summary', data: { lines, sounds, since: from } },
        c.signal,
      )) {
        if (c.signal.aborted || !sum) return;
        sum.text += piece;
      }
      if (sum && !c.signal.aborted) sum.done = true;
    } catch (e) {
      if (c.signal.aborted) return;
      sum = null;
      toast.error((e as Error).message || "Couldn't summarise that");
    }
  }
  function closeSummary() {
    sumCtl?.abort();
    sum = null;
  }
  const sumMins = $derived(sum ? Math.max(1, Math.round((Date.now() - sum.from) / 60000)) : 0);

  let autoRan = false;
  $effect(() => {
    if (!autoSummary || autoRan || !aiOn) return;
    if (captions.items.length < 2) return;
    autoRan = true;
    untrack(() => void summarise());
  });

  // ---------------------------------------------------------------- live translation
  let tr = $state<Record<number, string>>({});
  let trLang = '';
  let trCtl: AbortController | null = null;
  let trBusy = false;

  async function pump() {
    if (trBusy) return;
    trBusy = true;
    try {
      while (prefs.translate && aiOn) {
        const next = finals.find((i) => i.kind === 'line' && tr[i.id] === undefined);
        if (!next || next.kind !== 'line') break;
        const lang = prefs.lang;
        const c = (trCtl = new AbortController());
        let out = '';
        tr[next.id] = '';
        try {
          for await (const piece of ask(`Translate into natural ${translateLabel(lang)}. Reply with only the translation.\n\n${next.text}`, { topic: 'talkback.translate', data: { text: next.text, lang } }, c.signal)) out += piece;
        } catch {
          if (c.signal.aborted) break;
          delete tr[next.id];
          break;
        }
        if (c.signal.aborted || lang !== prefs.lang) break;
        tr[next.id] = out.trim();
      }
    } finally {
      trBusy = false;
    }
  }
  $effect(() => {
    // language switched → start over
    if (prefs.lang !== trLang) {
      trLang = prefs.lang;
      trCtl?.abort();
      tr = {};
    }
    void finals.length;
    if (prefs.translate && aiOn) untrack(() => void pump());
  });

  function toggleTranslate() {
    prefs.setTranslate(!prefs.translate);
    haptic('select');
    if (!prefs.translate) trCtl?.abort();
  }
  let langMenu = $state<ContextMenu>();
  const langItems = $derived(
    TRANSLATE_LANGS.map((l) => ({
      label: l.label,
      checked: prefs.lang === l.code,
      run: () => {
        prefs.setLang(l.code);
        if (!prefs.translate) prefs.setTranslate(true);
      },
    })),
  );

  onDestroy(() => {
    sumCtl?.abort();
    trCtl?.abort();
  });
</script>

<Card title="Live captions" icon="waveform" tint="warn">
  {#snippet accessory()}
    {#if aiOn}
      <Pressable class="tb-miss" label="What did I miss? Summarise with AI" onclick={summarise} disabled={!!sum && !sum.done}>
        <Icon name="sparkle" size={14} stroke={2.2} />What did I miss?
      </Pressable>
    {/if}
  {/snippet}

  {#if sum}
    <blockquote class="sum" aria-live="polite">
      <div class="sum-h">
        <Icon name="sparkle" size={13} stroke={2.2} />
        <span>Catch-up · {sumMins <= 1 ? "last minute" : `last ${sumMins} min`}</span>
        <span class="sp"></span>
        <button class="x" aria-label="Close summary" onclick={closeSummary}><Icon name="close" size={14} stroke={2.4} /></button>
      </div>
      <div class="sum-t" class:pending={!sum.done}>
        {#if sum.text}{@html md(sum.text)}{:else}<p><span class="caret" aria-hidden="true"></span></p>{/if}
      </div>
    </blockquote>
  {/if}

  <div class="box" bind:this={box} {onscroll} role="log" aria-live="polite" aria-label="Live captions">
    {#if !captions.items.length}
      <p class="empty">
        <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
        {live ? 'Listening for speech…' : 'Connecting…'}
      </p>
    {:else}
      {#each captions.items as it (it.kind + it.id)}
        {#if it.kind === 'line'}
          {@const t = prefs.translate && aiOn ? tr[it.id] : undefined}
          <p class="line" class:partial={!it.final} class:translated={!!t}>
            <time>{timeOfDay(it.ts)}</time>
            <span class="t">
              {#if t}
                <span class="tl">{t}</span>
                <span class="orig">{it.text}</span>
              {:else}
                {it.text}{#if !it.final}<span class="caret" aria-hidden="true"></span>{:else if t === ''}<span class="trp" aria-label="Translating">…</span>{/if}
              {/if}
            </span>
          </p>
        {:else}
          {@const m = soundMeta(it.sound)}
          <p class="sound">
            <time>{timeOfDay(it.ts)}</time>
            <span class="pill"><Icon name={m.icon} size={14} stroke={2.2} />{m.label}<span class="conf">{Math.round(it.confidence * 100)}%</span></span>
          </p>
        {/if}
      {/each}
    {/if}
  </div>

  <div class="foot">
    <span class="note">On your PC · not saved</span>
    {#if aiOn}
      <div class="trc" class:on={prefs.translate}>
        <Pressable class="tb-tr" role="switch" selected={prefs.translate} label="Translate captions to {translateLabel(prefs.lang)}" haptic={false} onclick={toggleTranslate}>
          <Icon name="translate" size={15} stroke={2} />{prefs.translate ? translateLabel(prefs.lang) : 'Translate'}
        </Pressable>
        <ContextMenu bind:this={langMenu} items={langItems} title="Translate captions to">
          <Pressable class="tb-lang" label="Choose translation language" onclick={() => langMenu?.show()}>
            <Icon name="chevron-down" size={14} stroke={2.4} />
          </Pressable>
        </ContextMenu>
      </div>
    {/if}
  </div>
</Card>

<style>
  :global(.card .tb-miss) {
    display: inline-flex !important;
    align-items: center;
    gap: 5px;
    min-height: 32px;
    margin: -6px 5px -6px 0;
    padding: 0 12px 0 10px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  :global(.card .tb-miss)::after {
    content: '';
    position: absolute;
    inset: -6px 0;
  }

  .sum {
    margin: var(--sp-3) 0 0;
    padding: 2px 0 2px var(--sp-3);
    border-left: 3px solid var(--accent);
    animation: ao-fade-in 200ms var(--ease-out);
    pointer-events: auto;
  }
  .sum-h {
    display: flex;
    align-items: center;
    gap: 5px;
    min-height: 24px;
    color: var(--accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .sp {
    flex: 1;
  }
  .x {
    position: relative;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--label-2);
    cursor: pointer;
  }
  .x::after {
    content: '';
    position: absolute;
    inset: -9px;
  }
  .sum-t {
    margin-top: 4px;
    font-size: var(--fs-subhead);
    line-height: 1.42;
    color: var(--label);
  }
  .sum-t.pending {
    color: var(--label-2);
  }
  .sum-t :global(p),
  .sum-t :global(ul) {
    margin: 0 0 6px;
  }
  .sum-t :global(ul) {
    padding-left: 1.1em;
  }
  .sum-t :global(li + li) {
    margin-top: 3px;
  }
  .sum-t :global(:last-child) {
    margin-bottom: 0;
  }

  .box {
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-height: 212px;
    min-height: 72px;
    margin-top: var(--sp-3);
    overflow-y: auto;
    overscroll-behavior: contain;
    scroll-behavior: smooth;
    pointer-events: auto;
    mask-image: linear-gradient(to bottom, transparent 0, #000 14px);
  }
  .box > :first-child {
    margin-top: auto;
  }
  .empty {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: auto 0;
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .dots {
    display: inline-flex;
    gap: 4px;
  }
  .dots i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--label-3);
    animation: ao-pulse 1.2s ease-in-out infinite;
  }
  .dots i:nth-child(2) {
    animation-delay: 0.15s;
  }
  .dots i:nth-child(3) {
    animation-delay: 0.3s;
  }
  .line,
  .sound {
    display: grid;
    grid-template-columns: 4.6em 1fr;
    align-items: baseline;
    gap: var(--sp-2);
    margin: 0;
  }
  time {
    font-size: var(--fs-caption1);
    font-variant-numeric: tabular-nums;
    color: var(--label-3);
  }
  .t {
    font-size: var(--fs-body);
    line-height: 1.35;
    color: var(--label);
  }
  .partial .t {
    color: var(--label-2);
  }
  .tl {
    display: block;
    animation: ao-fade-in 200ms var(--ease-out);
  }
  .orig {
    display: block;
    margin-top: 2px;
    font-size: var(--fs-footnote);
    line-height: 1.3;
    color: var(--label-3);
  }
  .trp {
    margin-left: 4px;
    color: var(--label-3);
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1em;
    margin-left: 3px;
    vertical-align: -0.12em;
    border-radius: 1px;
    background: var(--warn);
    animation: ao-pulse 1s ease-in-out infinite;
  }
  .sum .caret {
    background: var(--accent);
  }
  .sound {
    align-items: center;
  }
  .pill {
    justify-self: start;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    border-radius: var(--r-pill);
    background: var(--warn-bg);
    color: var(--warn);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .conf {
    color: var(--label-3);
    font-weight: var(--w-regular);
    font-variant-numeric: tabular-nums;
  }

  .foot {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .note {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .trc {
    display: flex;
    align-items: center;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    pointer-events: auto;
  }
  .trc.on {
    background: var(--accent-soft);
  }
  .trc :global(.tb-tr) {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 6px 0 12px;
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .trc :global(.tb-lang) {
    display: grid;
    place-items: center;
    width: 36px;
    min-height: 44px;
    color: var(--label-3);
  }
  .trc.on :global(.tb-tr),
  .trc.on :global(.tb-lang) {
    color: var(--accent);
  }
  @media (prefers-reduced-motion: reduce) {
    .dots i,
    .caret,
    .sum,
    .tl {
      animation: none;
    }
    .box {
      scroll-behavior: auto;
    }
  }
  :global([data-motion='reduce']) .dots i,
  :global([data-motion='reduce']) .caret,
  :global([data-motion='reduce']) .sum,
  :global([data-motion='reduce']) .tl {
    animation: none;
  }
</style>
