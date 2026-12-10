<!--
  "Say it for me": type (or pick a saved phrase) and the PC reads it aloud with the chosen voice.
  An AI step can rewrite the text first (politer / shorter / Spanish); the suggestion streams in and
  you can use it, speak it straight away, or dismiss it. Saved phrases: tap to speak, long-press for
  Edit / Move / Delete, "+" to add. They live in localStorage (ao.talkback.phrases).
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { api } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { rateLabel, type Phrases, type VoicePrefs } from './stores.svelte';
  import { voiceName, langLabel } from './types';

  type Mode = 'polite' | 'short' | 'es';
  interface Props {
    phrases: Phrases;
    voice: VoicePrefs;
    /** prefill (deep link `say=`) */
    initial?: string;
    /** run a rewrite on mount (deep link `rewrite=`) */
    autoRewrite?: Mode | null;
    onvoice: () => void;
    /** open the phrase editor: index to edit, or null to add (prefilled with `text`) */
    onphrase: (index: number | null, text: string) => void;
  }
  let { phrases, voice, initial = '', autoRewrite = null, onvoice, onphrase }: Props = $props();

  const aiOn = $derived(!caps.known || caps.has('ai'));

  let text = $state(untrack(() => initial));
  let speaking = $state<string | null>(null);

  // ---------------------------------------------------------------- speak
  async function speak(t: string, over?: { voice?: string | null }) {
    const s = t.trim();
    if (!s || speaking) return;
    speaking = s;
    haptic('light');
    const v = over?.voice ?? voice.voice ?? undefined;
    try {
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

  // ---------------------------------------------------------------- phrases
  function menu(i: number) {
    const last = phrases.list.length - 1;
    return [
      { label: 'Speak', icon: 'volume' as IconName, run: () => void speak(phrases.list[i]) },
      { label: 'Edit…', icon: 'edit' as IconName, run: () => onphrase(i, phrases.list[i]) },
      { label: 'Move left', icon: 'chevron-left' as IconName, disabled: i === 0, run: () => phrases.move(i, -1) },
      { label: 'Move right', icon: 'chevron-right' as IconName, disabled: i === last, run: () => phrases.move(i, 1) },
      { label: 'Delete', icon: 'trash' as IconName, destructive: true, run: () => phrases.remove(i) },
    ];
  }

  const cur = $derived(voice.current);
  const sugVoice = $derived(sug?.voice ? voice.voices.find((v) => v.name === sug?.voice) : null);
  const voiceSummary = $derived(
    voice.status === 'ok' ? [cur ? voiceName(cur.name) : 'PC default', rateLabel(voice.rate) === 'Normal' ? null : `Rate ${rateLabel(voice.rate)}`, voice.chime ? 'Chime' : null].filter(Boolean).join(' · ') : voice.status === 'loading' ? '…' : 'PC default',
  );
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
    <div class="ai" role="group" aria-label="Rewrite with AI">
      {#each MODES as m (m.mode)}
        <Pressable class="tb-ai {sug?.mode === m.mode ? 'on' : ''}" label={m.label} onclick={() => rewrite(m.mode)} disabled={!!sug && !sug.done && sug.mode === m.mode}>
          <Icon name={m.icon} size={15} stroke={2} />{m.label}
        </Pressable>
      {/each}
    </div>
  {/if}

  {#if sug}
    <div class="sug" aria-live="polite">
      <div class="sug-h">
        <Icon name="sparkle" size={14} stroke={2.2} />
        <span>{MODES.find((m) => m.mode === sug?.mode)?.label}</span>
        <span class="sp"></span>
        <button class="x" aria-label="Dismiss suggestion" onclick={dismiss}><Icon name="close" size={14} stroke={2.4} /></button>
      </div>
      <p class="sug-t" class:pending={!sug.done}>
        {sug.text || ' '}{#if !sug.done}<span class="caret" aria-hidden="true"></span>{/if}
      </p>
      {#if sug.done}
        {#if sugVoice}
          <p class="sug-v"><Icon name="translate" size={13} stroke={2} />Will be read by {voiceName(sugVoice.name)} · {langLabel(sugVoice.lang)}</p>
        {:else if sug.mode === 'es' && voice.status === 'ok'}
          <p class="sug-v warn"><Icon name="warning" size={13} stroke={2} />No Spanish voice on your PC — it may sound odd</p>
        {/if}
        <div class="sug-a">
          <Button size="sm" variant="gray" icon="edit" onclick={useSuggestion}>Use text</Button>
          <Button size="sm" variant="filled" icon="volume" loading={speaking === sug.text} disabled={!!speaking} onclick={() => sug && speak(sug.text, { voice: sug.voice })}>Speak this</Button>
        </div>
      {/if}
    </div>
  {/if}

  <div class="ph-h">
    <h4 class="t-eyebrow">Quick phrases</h4>
    <span class="hint">Hold a phrase to edit</span>
  </div>
  <div class="quick">
    {#each phrases.list as p, i (p)}
      <ContextMenu items={menu(i)} title={p}>
        <Pressable class="tb-phrase {speaking === p ? 'busy' : ''}" label="Say “{p}”" onclick={() => speak(p)}>
          {#if speaking === p}<Icon name="speaker-wave" size={15} stroke={2} />{/if}{p}
        </Pressable>
      </ContextMenu>
    {/each}
    <Pressable class="tb-phrase add" label="Add a phrase" onclick={() => onphrase(null, text.trim())}>
      <Icon name="plus" size={18} stroke={2.2} />{phrases.list.length ? '' : 'Add a phrase'}
    </Pressable>
  </div>

  <Pressable class="tb-voice" label="Voice settings: {voiceSummary}" onclick={onvoice} feedback="highlight">
    <span class="vi"><Icon name="user" size={16} stroke={2} /></span>
    <span class="vl">Voice</span>
    <span class="vv">{voiceSummary}</span>
    <Icon name="chevron-right" size={15} stroke={2.25} />
  </Pressable>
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

  .ai {
    display: flex;
    gap: var(--sp-2);
    margin: var(--sp-3) calc(-1 * var(--card-pad)) 0;
    padding: 0 var(--card-pad);
    overflow-x: auto;
    scrollbar-width: none;
    pointer-events: auto;
  }
  .ai::-webkit-scrollbar {
    display: none;
  }
  :global(.tb-ai) {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    box-shadow: inset 0 0 0 1px var(--separator);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  :global(.tb-ai.on) {
    background: var(--accent-soft);
    box-shadow: none;
  }

  .sug {
    margin-top: var(--sp-3);
    padding: var(--sp-3);
    border-radius: var(--r-control);
    background: var(--accent-soft);
    animation: ao-fade-in 200ms var(--ease-out);
    pointer-events: auto;
  }
  .sug-h {
    display: flex;
    align-items: center;
    gap: 6px;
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
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    margin: -8px -6px -8px 0;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--label-2);
    cursor: pointer;
  }
  .sug-t {
    margin: 6px 0 0;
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
    justify-content: flex-end;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }

  .ph-h {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin: var(--sp-5) 0 var(--sp-2);
  }
  .ph-h h4 {
    margin: 0;
  }
  .hint {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .quick {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    pointer-events: auto;
  }
  :global(.tb-phrase) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 16px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
  }
  :global(.tb-phrase.busy) {
    background: var(--accent-soft);
    color: var(--accent);
  }
  :global(.tb-phrase.add) {
    width: 44px;
    padding: 0;
    justify-content: center;
    background: none;
    box-shadow: inset 0 0 0 1.5px var(--separator);
    color: var(--accent);
  }

  :global(.tb-voice) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    min-height: 48px;
    margin: var(--sp-4) calc(-1 * var(--card-pad)) calc(-1 * var(--card-pad));
    padding: 0 var(--card-pad);
    border-top: 0.5px solid var(--separator);
    border-radius: 0 0 var(--r-card) var(--r-card);
    color: var(--label-3);
    pointer-events: auto;
  }
  .vi {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 7px;
    background: var(--accent);
    color: var(--on-accent);
  }
  .vl {
    flex: 1;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .vv {
    font-size: var(--fs-subhead);
    color: var(--label-2);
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
