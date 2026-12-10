<!--
  Voice settings for "Say it for me": the PC's installed voices (GET /tts/voices) grouped by
  language, speaking rate (SAPI −10..10), a chime before speaking, and a sample.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { rateLabel, type VoicePrefs } from './stores.svelte.js';
  import { voiceName, voiceQuality, langLabel, type TtsVoice } from './types';

  interface Props {
    open: boolean;
    voice: VoicePrefs;
  }
  let { open = $bindable(), voice }: Props = $props();

  const groups = $derived.by(() => {
    const m = new Map<string, TtsVoice[]>();
    for (const v of voice.voices) {
      const k = langLabel(v.lang);
      m.set(k, [...(m.get(k) ?? []), v]);
    }
    // the language of the current voice first, then alphabetical
    const first = voice.current ? langLabel(voice.current.lang) : '';
    return [...m.entries()].sort(([a], [b]) => (a === first ? -1 : b === first ? 1 : a.localeCompare(b)));
  });

  const SAMPLES: Record<string, string> = {
    es: 'Hola, así sonará mi voz en tu ordenador.',
    fr: 'Bonjour, voici ma voix sur ton ordinateur.',
    de: 'Hallo, so klingt meine Stimme auf deinem PC.',
  };
  let playing = $state(false);
  async function sample() {
    const v = voice.current;
    const lang = v?.lang.slice(0, 2).toLowerCase() ?? 'en';
    const name = v ? voiceName(v.name) : 'your PC';
    playing = true;
    haptic('light');
    try {
      await api.post('/speak', { text: SAMPLES[lang] ?? `Hi, this is ${name}. This is how I'll sound on your PC.`, rate: voice.rate || undefined, voice: voice.voice ?? undefined, chime: voice.chime || undefined });
      toast.success('Playing a sample on your PC', { icon: 'volume' });
    } catch (e) {
      toast.error(e);
    } finally {
      playing = false;
    }
  }

  const sub = (v: TtsVoice) => [v.gender ? v.gender[0].toUpperCase() + v.gender.slice(1) : null, voiceQuality(v.name)].filter(Boolean).join(' · ');
</script>

<Sheet bind:open title="Voice" subtitle="How your PC reads things out" detents={['large']}>
  <div class="body">
    {#if voice.status === 'loading'}
      <ListGroup header="Voices">
        {#each [0, 1, 2, 3] as i (i)}<div class="sk"><Skeleton w="45%" h={15} /><Skeleton w="28%" h={12} /></div>{/each}
      </ListGroup>
    {:else if voice.status === 'unsupported'}
      <EmptyState icon="speaker" title="Voices aren't available" body="Your PC can't list its text-to-speech voices. Phrases will use the default voice." />
    {:else if voice.status === 'error'}
      <EmptyState icon="warning" title="Couldn't load voices" body="Check that AlwaysOn is running on your PC." compact action={{ label: 'Try again', icon: 'refresh', variant: 'gray', onclick: () => voice.load() }} />
    {:else}
      <ListGroup>
        <ListRow title="PC default" subtitle={voice.systemDefault ? voiceName(voice.systemDefault) : 'Whatever Windows uses'} checked={voice.voice == null} onclick={() => voice.setVoice(null)} haptic="select" />
      </ListGroup>
      {#each groups as [lang, list] (lang)}
        <ListGroup header={lang}>
          {#each list as v (v.name)}
            <ListRow title={voiceName(v.name)} subtitle={sub(v)} checked={voice.voice === v.name} onclick={() => voice.setVoice(v.name)} haptic="select" />
          {/each}
        </ListGroup>
      {/each}
    {/if}

    <ListGroup header="Delivery" footer="The chime plays on your PC before it speaks or before your voice comes through, so nobody is startled.">
      <ListRow title="Speaking rate" subtitle={rateLabel(voice.rate) === 'Normal' ? 'Normal' : voice.rate > 0 ? 'Faster' : 'Slower'}>
        {#snippet accessory()}
          <Stepper value={voice.rate} min={-10} max={10} label="speaking rate" format={rateLabel} onchange={(r) => voice.setRate(r)} />
        {/snippet}
      </ListRow>
      <ListRow title="Chime Before Speaking" subtitle="A soft two-note tone">
        {#snippet accessory()}
          <Switch checked={voice.chime} label="Chime before speaking" tint="accent" onchange={(c) => voice.setChime(c)} />
        {/snippet}
      </ListRow>
    </ListGroup>

    <Button variant="tinted" full icon="play" loading={playing} disabled={voice.status === 'error'} onclick={sample}>Play a sample on PC</Button>
  </div>
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
    padding-bottom: var(--sp-6);
  }
  .sk {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px var(--sp-4);
  }
</style>
