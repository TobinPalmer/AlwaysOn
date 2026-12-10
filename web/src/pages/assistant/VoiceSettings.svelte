<!--
  Voice settings, opened from the sliders button in Voice mode. It's a panel inside the voice overlay
  (that overlay sits above the app's sheets). Sections: speaking rate; Automatic; voices on this
  phone (speechSynthesis, best first, tagged Natural / Basic / Robotic); voices on the PC
  (GET /tts/voices, played through the PC's speakers with POST /speak). Picking a voice plays a
  short sample. Choices persist in speech.ts (voicePrefs).
-->
<script lang="ts">
  import { fade, fly } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { caps, session } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { canSpeak, currentPhoneVoice, onVoicesChanged, phoneVoices, previewVoice, setVoicePrefs, speechEngine, stopSpeaking, voicePrefs, voiceQuality, type VoiceEngine } from './speech';

  interface Props {
    open?: boolean;
  }
  let { open = $bindable(false) }: Props = $props();

  interface PcVoice {
    name: string;
    lang: string;
    gender: 'female' | 'male' | null;
  }

  const reduced = $derived(settings.reducedMotion);
  const pc = $derived(session.info?.name || 'the PC');
  const hasPcTts = $derived(caps.has('tts'));

  let engine = $state<VoiceEngine>(voicePrefs.engine);
  let voice = $state<string | null>(voicePrefs.voice);
  let pcVoice = $state<string | null>(voicePrefs.pcVoice);
  let rate = $state(String(voicePrefs.rate));
  let phone = $state<SpeechSynthesisVoice[]>([]);
  let pcVoices = $state<PcVoice[] | null>(null);
  let pcDefault = $state<string | null>(null);
  let pcLoading = $state(false);
  let pcError = $state<string | null>(null);
  let showAll = $state(false);
  /** bumped when prefs change so "Automatic uses …" re-derives */
  let rev = $state(0);

  $effect(() => {
    if (!open) return;
    engine = voicePrefs.engine;
    voice = voicePrefs.voice;
    pcVoice = voicePrefs.pcVoice;
    rate = String(voicePrefs.rate);
    const load = () => (phone = phoneVoices());
    load();
    const off = onVoicesChanged(load);
    if (hasPcTts && !pcVoices && !pcLoading) void loadPc();
    return off;
  });

  async function loadPc() {
    pcLoading = true;
    pcError = null;
    try {
      const r = await api.get<{ voices: PcVoice[]; default: string | null }>('/tts/voices');
      pcVoices = r.voices;
      pcDefault = r.default;
    } catch {
      pcError = `Couldn’t list ${pc}’s voices.`;
    } finally {
      pcLoading = false;
    }
  }

  const RATES = [
    { value: '0.8', label: 'Slower' },
    { value: '1', label: 'Normal' },
    { value: '1.2', label: 'Faster' },
    { value: '1.45', label: 'Fastest' },
  ];

  function setRate(v: string) {
    setVoicePrefs({ rate: Number(v) });
    previewVoice('This is how fast I’ll talk.');
  }

  function choose(e: VoiceEngine, id: string | null = null) {
    haptic('select');
    engine = e;
    if (e === 'phone') voice = id;
    if (e === 'pc') pcVoice = id;
    setVoicePrefs({ engine: e, ...(e === 'phone' ? { voice: id } : {}), ...(e === 'pc' ? { pcVoice: id } : {}) });
    rev++;
    previewVoice(e === 'pc' ? `Hi! I’ll answer through ${pc}’s speakers in this voice.` : undefined);
  }

  function close() {
    haptic('tick');
    stopSpeaking();
    open = false;
  }

  const auto = $derived.by(() => {
    void rev;
    void phone;
    const where = speechEngine();
    if (where === 'pc') return `Your phone’s voices sound robotic, so ${pc} speaks instead`;
    const v = currentPhoneVoice();
    return v ? `Uses ${v.name.replace(/\s*\(.*\)$/, '')} on this phone` : canSpeak() ? 'Uses this phone’s voice' : 'This browser can’t speak';
  });
  const QUAL = { natural: 'Natural', standard: 'Basic', robotic: 'Robotic' } as const;
  const shown = $derived(showAll ? phone : phone.slice(0, 6));
  const label = (v: SpeechSynthesisVoice) => v.name.replace(/^(Microsoft|Google|Apple)\s+/, '').replace(/\s*-\s*English.*$/, '');
  const genderLine = (v: PcVoice) => [v.gender === 'female' ? 'Female' : v.gender === 'male' ? 'Male' : '', v.lang].filter(Boolean).join(' · ');
</script>

{#snippet check(on: boolean)}
  <span class="ck" aria-hidden="true">{#if on}<Icon name="check" size={18} stroke={2.6} />{/if}</span>
{/snippet}

{#if open}
  <div class="scrim" role="presentation" onclick={close} transition:fade={{ duration: reduced ? 0 : 180 }}></div>
  <div class="panel" role="dialog" aria-modal="true" aria-label="Voice settings" transition:fly={{ y: reduced ? 0 : 420, duration: reduced ? 0 : 300, opacity: 1 }}>
    <header class="hd">
      <h2>Voice</h2>
      <Pressable class="x" onclick={close} haptic={false} label="Done">Done</Pressable>
    </header>
    <div class="body">
      <section class="grp">
        <h3 class="gh">Speaking rate</h3>
        <Segmented options={RATES} bind:value={rate} onchange={setRate} label="Speaking rate" />
      </section>

      <section class="grp">
        <div class="list">
          <Pressable class="vrow" onclick={() => choose('auto')} haptic={false} feedback="highlight" selected={engine === 'auto'} label="Automatic. {auto}">
            <span class="glyph" aria-hidden="true"><Icon name="sparkle" size={18} stroke={2} /></span>
            <span class="txt"><span class="t">Automatic</span><span class="s">{auto}</span></span>
            {@render check(engine === 'auto')}
          </Pressable>
        </div>
      </section>

      {#if phone.length}
        <section class="grp">
          <h3 class="gh">On this phone</h3>
          <div class="list">
            {#each shown as v (v.voiceURI)}
              {@const q = voiceQuality(v)}
              {@const on = engine === 'phone' && voice === v.voiceURI}
              <Pressable class="vrow" onclick={() => choose('phone', v.voiceURI)} haptic={false} feedback="highlight" selected={on} label="{label(v)}, {QUAL[q]}">
                <span class="txt"><span class="t">{label(v)}</span><span class="s">{v.lang}{v.localService ? '' : ' · needs internet'}</span></span>
                <span class="q {q}">{QUAL[q]}</span>
                {@render check(on)}
              </Pressable>
            {/each}
            {#if phone.length > 6}
              <Pressable class="vrow more" onclick={() => ((showAll = !showAll), haptic('select'))} haptic={false} feedback="highlight" label={showAll ? 'Show fewer voices' : 'Show all voices'}>
                <span class="t acc">{showAll ? 'Show fewer' : `Show all ${phone.length}`}</span>
              </Pressable>
            {/if}
          </div>
        </section>
      {/if}

      {#if hasPcTts}
        <section class="grp">
          <h3 class="gh">On {pc}</h3>
          <div class="list">
            {#if pcLoading}
              <div class="vrow busy"><Spinner size={18} /><span class="s">Loading voices…</span></div>
            {:else if pcError}
              <Pressable class="vrow" onclick={() => (haptic('tick'), loadPc())} haptic={false} feedback="highlight" label="Try again">
                <span class="txt"><span class="t">{pcError}</span><span class="s acc">Try again</span></span>
              </Pressable>
            {:else if pcVoices}
              {#each pcVoices as v (v.name)}
                {@const on = engine === 'pc' && (pcVoice ?? pcDefault) === v.name}
                <Pressable class="vrow" onclick={() => choose('pc', v.name)} haptic={false} feedback="highlight" selected={on} label="{v.name} on {pc}">
                  <span class="txt"><span class="t">{v.name.replace(/^Microsoft\s+/, '').replace(/\s+Desktop$/, '')}</span><span class="s">{genderLine(v)}{v.name === pcDefault ? ' · default' : ''}</span></span>
                  {@render check(on)}
                </Pressable>
              {/each}
            {/if}
          </div>
          <p class="fn"><Icon name="speaker" size={13} stroke={2.2} />PC voices play through {pc}’s speakers, not this phone. Handy when you’re in the same room.</p>
        </section>
      {/if}
    </div>
  </div>
{/if}

<style>
  .scrim {
    position: absolute;
    inset: 0;
    z-index: 20;
    background: var(--scrim);
  }
  .panel {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 21;
    max-height: 82%;
    display: flex;
    flex-direction: column;
    border-radius: var(--r-sheet) var(--r-sheet) 0 0;
    background: var(--bg-grouped);
    box-shadow: var(--shadow-pop);
    padding-bottom: var(--safe-bottom);
    text-align: left;
  }
  .hd {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 8px 6px 20px;
  }
  .hd h2 {
    margin: 0;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .hd :global(.x) {
    min-width: 44px;
    min-height: 44px;
    padding: 0 12px;
    color: var(--accent);
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
  }
  .body {
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 6px 16px 20px;
  }
  .grp {
    margin-bottom: var(--sp-5);
  }
  .gh {
    margin: 0;
    padding: 0 var(--sp-4) 7px;
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-regular);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .list {
    overflow: hidden;
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .list :global(.vrow) {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 52px;
    padding: 7px var(--sp-4);
    text-align: left;
  }
  .list :global(.vrow + .vrow)::before {
    content: '';
    position: absolute;
    left: var(--sp-4);
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .list :global(.busy) {
    color: var(--label-3);
  }
  .glyph {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .t {
    color: var(--label);
    font-size: var(--fs-body);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .s {
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }
  .acc {
    color: var(--accent);
  }
  .q {
    flex: none;
    padding: 2px 7px;
    border-radius: var(--r-pill);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    background: var(--fill-2);
  }
  .q.natural {
    color: var(--good);
    background: var(--good-bg);
  }
  .q.robotic {
    color: var(--warn);
    background: var(--warn-bg);
  }
  .ck {
    flex: none;
    width: 20px;
    display: grid;
    place-items: center;
    color: var(--accent);
  }
  .fn {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin: 8px var(--sp-4) 0;
    color: var(--label-3);
    font-size: var(--fs-footnote);
    line-height: 1.4;
  }
  .fn :global(svg) {
    flex: none;
    margin-top: 2px;
  }
</style>
