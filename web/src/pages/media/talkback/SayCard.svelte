<!--
  "Say it for me": type (or pick a saved phrase) and the PC reads it aloud with the chosen voice
  (POST /speak {text, rate, voice}). An AI step can rewrite the text first (politer / shorter /
  Spanish); the suggestion streams in as an inset quote you can use, speak straight away, or
  dismiss. Saved phrases (PhraseGrid): tap to speak, Edit for drag-to-reorder + delete. The voice
  is picked inline from the PC's installed voices (GET /tts/voices); Options opens rate + chime.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { api } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { rateLabel, type Phrases, type VoicePrefs } from './stores.svelte';
  import { voiceName, voiceQuality, langLabel, type TtsVoice } from './types';
  import PhraseGrid from './PhraseGrid.svelte';

  type Mode = 'polite' | 'short' | 'es';
  interface Props {
    phrases: Phrases;
    voice: VoicePrefs;
    /** prefill (deep link `say=`) */
    initial?: string;
    /** run a rewrite on mount (deep link `rewrite=`) */
    autoRewrite?: Mode | null;
    /** start with the phrases in edit mode (deep link `edit=1`) */
    editPhrases?: boolean;
    onvoice: () => void;
    /** open the phrase editor: index to edit, or null to add (prefilled with `text`) */
    onphrase: (index: number | null, text: string) => void;
  }
  let { phrases, voice, initial = '', autoRewrite = null, editPhrases = false, onvoice, onphrase }: Props = $props();

  const aiOn = $derived(!caps.known || caps.has('ai'));

  let text = $state(untrack(() => initial));
  let speaking = $state<string | null>(null);
  let editing = $state(untrack(() => editPhrases));

  // ---------------------------------------------------------------- speak
  async function speak(t: string, over?: { voice?: string | null }) {
    const s = t.trim();
    if (!s || speaking) return;
    speaking = s;
    haptic('light');
    const v = over?.voice ?? voice.voice ?? undefined;
    try {
      // `chime` is a proposed /speak field (backend gap); the agent ignores unknown fields
      await api.post('/speak', { text: s, rate: voice.rate || undefined, voice: v, chime: voice.chime || undefined });
      haptic('success');
      toast.success('Speaking on your PC', { icon: 'volume', action: { label: 'Repeat', run: () => void speak(s, over) } });
      if (s === text.trim()) text = '';
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      speaking = null;
    }
  }

  // ---------------------------------------------------------------- AI rewrite
  const MODES: { mode: Mode; label: string; icon: IconName; prompt: string }[] = [
    { mode: 'polite', label: 'Say it politely', icon: 'wand', prompt: 'Rewrite this to be said out loud through a speaker at home, warmer and more polite. Reply with only the new sentence.' },
    { mode: 'short', label: 'Make it shorter', icon: 'text', prompt: 'Make this shorter and punchier for a quick announcement over a speaker. Reply with only the new sentence.' },
    { mode: 'es', label: 'Translate to Spanish', icon: 'translate', prompt: 'Translate this into natural spoken Spanish. Reply with only the translation.' },
  ];
  let sug = $state<{ mode: Mode; from: string; text: string; done: boolean; voice: string | null } | null>(null);
  let ctrl: AbortController | null = null;

  const clean = (s: string) => s.trim().replace(/^["“'«]+|["”'»]+$/g, '').trim();

  async function rewrite(mode: Mode) {
    const from = text.trim();
    if (!from) return;
    ctrl?.abort();
    const c = (ctrl = new AbortController());
    const m = MODES.find((x) => x.mode === mode)!;
    haptic('light');
    sug = { mode, from, text: '', done: false, voice: mode === 'es' ? (voice.forLang('es')?.name ?? null) : null };
    try {
      for await (const piece of ask(`${m.prompt}\n\n${from}`, { topic: 'talkback.rewrite', data: { text: from, mode } }, c.signal)) {
        if (c.signal.aborted || !sug) return;
        sug.text += piece;
      }
      if (!sug || c.signal.aborted) return;
      sug.text = clean(sug.text);
      sug.done = true;
      if (!sug.text) {
        sug = null;
        toast.warning("The assistant didn't suggest anything");
      }
    } catch (e) {
      if (c.signal.aborted) return;
      sug = null;
      toast.error((e as Error).message || "Couldn't rewrite that");
    }
  }
  function dismiss() {
    ctrl?.abort();
    sug = null;
  }
  function useSuggestion() {
    if (!sug?.done) return;
    text = sug.text;
    if (sug.voice && sug.voice !== voice.voice) {
      const n = voiceName(sug.voice);
      toast.show(`Speak it with ${n}?`, { icon: 'translate', action: { label: `Use ${n}`, run: () => voice.setVoice(sug?.voice ?? null) } });
    }
    sug = null;
    haptic('select');
  }
  // typing something new invalidates the suggestion
  $effect(() => {
    if (sug && text.trim() !== sug.from) untrack(dismiss);
  });

  $effect(() => {
    if (!autoRewrite || !aiOn) return;
    // wait for the voice list so the Spanish hint can name a voice
    if (voice.status === 'loading') return;
    untrack(() => {
      if (text.trim() && !sug) void rewrite(autoRewrite);
    });
  });

  onDestroy(() => ctrl?.abort());

  // ---------------------------------------------------------------- inline voice picker
  /** the voices worth a chip: the current language first (natural before standard), then the
   *  best voice of each other language; the rest live in the Voice sheet */
  const chips = $derived.by(() => {
    const all = voice.voices;
    if (!all.length) return [] as TtsVoice[];
    const base = (voice.current?.lang ?? all[0].lang).slice(0, 2).toLowerCase();
    const rank = (v: TtsVoice) => (voiceQuality(v.name) === 'Natural' ? 0 : 1);
    const mine = all.filter((v) => v.lang.toLowerCase().startsWith(base)).sort((a, b) => rank(a) - rank(b));
    const others = new Map<string, TtsVoice>();
    for (const v of [...all].sort((a, b) => rank(a) - rank(b))) {
      const l = v.lang.slice(0, 2).toLowerCase();
      if (l !== base && !others.has(l)) others.set(l, v);
    }
    const out = [...mine.slice(0, 4), ...others.values()];
    // never hide the selected voice
    const cur = voice.current;
    if (cur && !out.includes(cur)) out.unshift(cur);
    return out.slice(0, 6);
  });
  const baseLang = $derived((voice.current?.lang ?? voice.voices[0]?.lang ?? 'en').slice(0, 2).toLowerCase());
  // quality only tells voices apart when the PC has both kinds; otherwise say who they sound like
  const mixedQuality = $derived(new Set(voice.voices.map((v) => voiceQuality(v.name))).size > 1);
  const chipSub = (v: TtsVoice) => {
    if (v.lang.slice(0, 2).toLowerCase() !== baseLang) return langLabel(v.lang.slice(0, 2));
    const region = v.lang.slice(3).toUpperCase();
    const curRegion = (voice.current?.lang ?? '').slice(3).toUpperCase();
    const kind = mixedQuality ? voiceQuality(v.name) : v.gender === 'female' ? 'Female' : v.gender === 'male' ? 'Male' : voiceQuality(v.name);
    return [kind, region && region !== curRegion ? (region === 'GB' ? 'UK' : region) : null].filter(Boolean).join(' · ');
  };
  const curName = $derived(voice.current?.name ?? null);
  const options = $derived([rateLabel(voice.rate) === 'Normal' ? null : `Rate ${rateLabel(voice.rate)}`, voice.chime ? 'Chime on' : null].filter(Boolean).join(' · '));

  function pick(v: TtsVoice) {
    if (v.name === curName) return;
    voice.setVoice(v.name === voice.systemDefault ? null : v.name);
  }

  const sugVoice = $derived(sug?.voice ? voice.voices.find((v) => v.name === sug?.voice) : null);
</script>

<Card title="Say it for me" icon="speaker-wave" label="Say it for me">
  <form
    class="say"
    onsubmit={(e) => {
      e.preventDefault();
      void speak(text);
    }}
  >
    <input bind:value={text} placeholder="Type something to say out loud…" maxlength="300" enterkeyhint="send" autocomplete="off" aria-label="Text to speak on your PC" />
    <Button round variant="filled" icon="send" label="Speak on PC" loading={!!speaking && speaking === text.trim()} disabled={!text.trim() || !!speaking} onclick={() => speak(text)} />
  </form>

  {#if aiOn && text.trim()}
    <div class="row ai" role="group" aria-label="Rewrite with AI">
      {#each MODES as m (m.mode)}
        <Pressable class="tb-ai {sug?.mode === m.mode ? 'on' : ''}" label={m.label} onclick={() => rewrite(m.mode)} disabled={!!sug && !sug.done && sug.mode === m.mode}>
          <Icon name={m.icon} size={16} stroke={2} /><span>{m.label}</span>
        </Pressable>
      {/each}
    </div>
  {/if}

  {#if sug}
    <blockquote class="sug" aria-live="polite">
      <div class="sug-h">
        <Icon name="sparkle" size={13} stroke={2.2} />
        <span>{MODES.find((m) => m.mode === sug?.mode)?.label}</span>
        <span class="sp"></span>
        <button class="x" aria-label="Dismiss suggestion" onclick={dismiss}><Icon name="close" size={14} stroke={2.4} /></button>
      </div>
      <p class="sug-t" class:pending={!sug.done}>
        {sug.text || ' '}{#if !sug.done}<span class="caret" aria-hidden="true"></span>{/if}
      </p>
      {#if sug.done}
        {#if sugVoice}
          <p class="sug-v"><Icon name="translate" size={13} stroke={2} />Read by {voiceName(sugVoice.name)} · {langLabel(sugVoice.lang)}</p>
        {:else if sug.mode === 'es' && voice.status === 'ok'}
          <p class="sug-v warn"><Icon name="warning" size={13} stroke={2} />No Spanish voice on your PC — it may sound odd</p>
        {/if}
        <div class="sug-a">
          <Button size="sm" variant="gray" icon="edit" onclick={useSuggestion}>Use text</Button>
          <Button size="sm" variant="tinted" icon="volume" loading={speaking === sug.text} disabled={!!speaking} onclick={() => sug && speak(sug.text, { voice: sug.voice })}>Speak this</Button>
        </div>
      {/if}
    </blockquote>
  {/if}

  <div class="sec-h">
    <h4 class="t-eyebrow">Quick phrases</h4>
    {#if phrases.list.length}
      <button class="link" class:done={editing} onclick={() => ((editing = !editing), haptic('select'))}>{editing ? 'Done' : 'Edit'}</button>
    {/if}
  </div>
  <PhraseGrid {phrases} {speaking} bind:editing onspeak={(p) => speak(p)} onedit={(i, t) => onphrase(i, t)} onadd={() => onphrase(null, text.trim())} />
  {#if editing}
    <p class="hint">Drag to reorder · tap to edit · <Icon name="minus" size={11} stroke={3} /> to delete</p>
  {/if}

  {#if voice.status !== 'unsupported'}
    <div class="sec-h">
      <h4 class="t-eyebrow">Voice</h4>
      <button class="link opts" onclick={onvoice} aria-label="Voice options{options ? `: ${options}` : ''}">
        {options || 'Options'}<Icon name="chevron-right" size={13} stroke={2.4} />
      </button>
    </div>
    {#if voice.status === 'loading'}
      <div class="row voices" aria-hidden="true">
        {#each [78, 70, 84, 92] as w, i (i)}<Skeleton w={w} h={52} r="14px" delay={0} />{/each}
      </div>
    {:else if voice.status === 'error'}
      <div class="verr">
        <span>Couldn't load your PC's voices — using its default.</span>
        <Button size="sm" variant="gray" icon="refresh" onclick={() => voice.load()}>Retry</Button>
      </div>
    {:else}
      <div class="row voices" role="listbox" aria-label="Voice">
        {#each chips as v (v.name)}
          {@const on = v.name === curName}
          <Pressable class="tb-voice {on ? 'on' : ''}" role="option" selected={on} label="{voiceName(v.name)}, {langLabel(v.lang)}" haptic="select" onclick={() => pick(v)}>
            <span class="vn">{voiceName(v.name)}{#if on}<Icon name="check" size={13} stroke={2.8} />{/if}</span>
            <span class="vs">{chipSub(v)}</span>
          </Pressable>
        {/each}
        {#if voice.voices.length > chips.length}
          <Pressable class="tb-voice more" label="All voices" onclick={onvoice}>
            <span class="vn">All</span>
            <span class="vs">{voice.voices.length} voices</span>
          </Pressable>
        {/if}
      </div>
    {/if}
  {/if}
</Card>

<style>
  .say {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
    padding: 4px 4px 4px var(--sp-4);
    border-radius: var(--r-pill);
    background: var(--fill-3);
    pointer-events: auto;
  }
  .say:focus-within {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .say input {
    flex: 1;
    min-width: 0;
    height: 44px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    outline: none;
  }
  .say input::placeholder {
    color: var(--label-3);
  }

  /* horizontally scrolling chip rows, bleeding to the card edge with soft edge fades */
  .row {
    display: flex;
    gap: var(--sp-2);
    margin: var(--sp-3) calc(-1 * var(--card-pad)) 0;
    padding: 0 var(--card-pad);
    overflow-x: auto;
    scrollbar-width: none;
    scroll-padding: 0 var(--card-pad);
    pointer-events: auto;
    -webkit-mask-image: linear-gradient(to right, transparent, #000 var(--card-pad), #000 calc(100% - 28px), transparent);
    mask-image: linear-gradient(to right, transparent, #000 var(--card-pad), #000 calc(100% - 28px), transparent);
  }
  .row::-webkit-scrollbar {
    display: none;
  }
  .row::after {
    /* trailing room so the last chip can scroll clear of the fade */
    content: '';
    flex: none;
    width: 12px;
  }
  .row :global(.tb-ai) {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px 0 12px;
    border-radius: var(--r-pill);
    box-shadow: inset 0 0 0 1px var(--separator);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .row :global(.tb-ai.on) {
    background: var(--accent-soft);
    box-shadow: none;
  }

  /* AI suggestion: an inset quote, not a card */
  .sug {
    margin: var(--sp-4) 0 0;
    padding: 2px 0 2px var(--sp-3);
    border-left: 3px solid var(--accent);
    animation: ao-fade-in 200ms var(--ease-out);
    pointer-events: auto;
  }
  .sug-h {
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
  .sug-t {
    margin: 4px 0 0;
    min-height: 1.4em;
    font-size: var(--fs-body);
    line-height: 1.4;
    color: var(--label);
  }
  .sug-t.pending {
    color: var(--label-2);
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1em;
    margin-left: 3px;
    vertical-align: -0.12em;
    border-radius: 1px;
    background: var(--accent);
    animation: ao-pulse 1s ease-in-out infinite;
  }
  .sug-v {
    display: flex;
    align-items: center;
    gap: 5px;
    margin: 6px 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .sug-v.warn {
    color: var(--warn);
  }
  .sug-a {
    display: flex;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }

  .sec-h {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    margin: var(--sp-3) 0 var(--sp-1);
  }
  .sec-h h4 {
    margin: 0;
  }
  .link {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-height: 44px;
    margin-right: -8px;
    padding: 0 8px;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    cursor: pointer;
    pointer-events: auto;
  }
  .link.done {
    font-weight: var(--w-semibold);
  }
  .link.opts {
    color: var(--label-2);
  }
  .hint {
    display: flex;
    align-items: center;
    gap: 4px;
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }

  .voices {
    margin-top: 0;
  }
  .row :global(.tb-voice) {
    flex: none;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 1px;
    min-width: 72px;
    min-height: 52px;
    padding: 6px 14px;
    border-radius: 14px;
    background: var(--fill-3);
    white-space: nowrap;
  }
  .row :global(.tb-voice.on) {
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .vn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .row :global(.tb-voice.on .vn) {
    color: var(--accent);
  }
  .vs {
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .row :global(.tb-voice.more .vn) {
    color: var(--accent);
  }
  .verr {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .verr span {
    flex: 1;
  }
  @media (prefers-reduced-motion: reduce) {
    .sug,
    .caret {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .sug,
  :global([data-motion='reduce']) .caret {
    animation: none;
  }
</style>
