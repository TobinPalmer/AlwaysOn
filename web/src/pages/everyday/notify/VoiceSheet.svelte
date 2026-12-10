<!--
  Voice picker for Speak (GET /tts/voices). Grouped by language, current choice checked, a play
  button previews each voice on the PC. The choice is remembered on this phone.
-->
<script lang="ts" module>
  const KEY = 'ao.everyday.voice';
  export function loadVoice(): string | null {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  }
  export function saveVoice(v: string | null) {
    try {
      if (v) localStorage.setItem(KEY, v);
      else localStorage.removeItem(KEY);
    } catch {
      /* private mode */
    }
  }
  /** "Microsoft Aria Online (Natural) - English (United States)" → "Aria" */
  export function voiceLabel(name: string | null | undefined) {
    if (!name) return 'Default';
    return name.replace(/^Microsoft\s+/i, '').replace(/\s*(Online|Desktop).*$/i, '').replace(/\s+-\s+.*$/, '').trim() || name;
  }
</script>

<script lang="ts">
  import type { TtsVoice, TtsVoices } from '$lib/types/desktop';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';

  interface Props {
    open: boolean;
    value: string | null;
    onchange: (name: string | null) => void;
    /** filled once loaded so the page can show the default's name */
    voices?: TtsVoices | null;
  }
  let { open = $bindable(false), value, onchange, voices = $bindable(null) }: Props = $props();

  let err = $state<string | null>(null);
  let loading = $state(false);
  async function load() {
    loading = true;
    err = null;
    try {
      voices = await api.get<TtsVoices>('/tts/voices', { timeoutMs: 8000 });
    } catch (e) {
      err = e instanceof Error ? e.message : 'Couldn’t load voices';
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    if (open && !voices && !loading) load();
  });

  const langName = (code: string) => {
    try {
      return new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' }).of(code) ?? code;
    } catch {
      return code;
    }
  };
  const groups = $derived.by(() => {
    const m = new Map<string, TtsVoice[]>();
    for (const v of voices?.voices ?? []) {
      const k = v.lang || 'other';
      m.set(k, [...(m.get(k) ?? []), v]);
    }
    const mine = (navigator.language || 'en-US').toLowerCase();
    return [...m.entries()].sort(([a], [b]) => Number(b.toLowerCase() === mine) - Number(a.toLowerCase() === mine) || a.localeCompare(b));
  });
  const current = $derived(value ?? voices?.default ?? null);
  const natural = (n: string) => /Natural|Online|Neural/i.test(n);

  let previewing = $state<string | null>(null);
  async function preview(v: TtsVoice) {
    previewing = v.name;
    try {
      await api.post('/speak', { text: `Hi, I’m ${voiceLabel(v.name)}. This is how I sound.`, voice: v.name });
    } catch (e) {
      toast.error(e);
    } finally {
      setTimeout(() => (previewing = previewing === v.name ? null : previewing), 1800);
    }
  }
  function choose(v: TtsVoice) {
    onchange(v.name === voices?.default ? null : v.name);
  }
  /** ↑/↓ move between voices */
  function onKey(e: KeyboardEvent) {
    const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    const all = [...document.querySelectorAll<HTMLElement>('.vsheet .vmain')];
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    all[Math.min(all.length - 1, Math.max(0, i + d))]?.focus();
  }
</script>

<Sheet bind:open title="Voice" subtitle="Used when your PC speaks" detents={['medium', 'large']} class="vsheet">
  {#if !voices && (loading || !err)}
    <div class="vl surface">
      {#each [0, 1, 2, 3] as i (i)}
        <div class="vsk"><Skeleton w="55%" h={15} /><Skeleton w="22%" h={12} /></div>
      {/each}
    </div>
  {:else if err}
    <EmptyState icon="warning" title="Couldn’t Load Voices" body={err} compact action={{ label: 'Try Again', onclick: load }} />
  {:else if !voices?.voices.length}
    <EmptyState icon="speaker-wave" title="No Voices" body="This PC has no text-to-speech voices installed." compact />
  {:else}
    {#each groups as [lang, list] (lang)}
      <p class="vh t-footnote">{langName(lang)}</p>
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <ul class="vl surface" aria-label={langName(lang)} onkeydown={onKey}>
        {#each list as v (v.name)}
          {@const on = current === v.name}
          <li class="vrow">
            <Pressable class="vmain" pressed={on} haptic={on ? false : 'select'} feedback="highlight" onclick={() => choose(v)}>
              <span class="vin">
                <span class="vck" aria-hidden="true">{#if on}<Icon name="check" size={17} stroke={2.6} />{/if}</span>
                <span class="vtx">
                  <span class="vn">{voiceLabel(v.name)}{#if v.name === voices.default}<span class="vdef">{" · Default"}</span>{/if}</span>
                  <span class="vs t-footnote">{v.gender === 'female' ? 'Female' : v.gender === 'male' ? 'Male' : 'Voice'}{natural(v.name) ? ' · Natural' : ''}</span>
                </span>
              </span>
            </Pressable>
            <Pressable class="vplay" haptic="light" label={`Preview ${voiceLabel(v.name)} on PC`} onclick={() => preview(v)}>
              {#if previewing === v.name}<Spinner size={16} />{:else}<Icon name="play" size={15} stroke={2.2} />{/if}
            </Pressable>
          </li>
        {/each}
      </ul>
    {/each}
    <p class="vf t-footnote">Tap ▶ to hear a voice on your PC.</p>
  {/if}
</Sheet>

<style>
  .vh {
    margin: var(--sp-4) var(--sp-4) var(--sp-2);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .vh:first-child {
    margin-top: 0;
  }
  .vl {
    margin: 0;
    padding: 0;
    list-style: none;
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .vsk {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px var(--card-pad);
  }
  .vrow {
    position: relative;
    display: flex;
    align-items: center;
  }
  .vrow + .vrow::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--card-pad) + 30px);
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  .vrow :global(.vmain) {
    flex: 1;
    min-width: 0;
  }
  .vrow :global(.vmain:focus-visible),
  .vrow :global(.vplay:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
    border-radius: var(--r-sm);
  }
  .vin {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 56px;
    padding: 6px 0 6px var(--card-pad);
    color: var(--label);
    text-align: left;
  }
  .vck {
    width: 18px;
    flex-shrink: 0;
    color: var(--accent);
    display: grid;
    place-items: center;
  }
  .vtx {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .vn {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .vdef,
  .vs {
    color: var(--label-2);
  }
  .vrow :global(.vplay) {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 44px;
    height: 44px;
    margin-right: 6px;
    border-radius: 50%;
    color: var(--accent);
  }
  .vf {
    margin: var(--sp-3) var(--sp-4) var(--sp-2);
    color: var(--label-2);
    text-align: center;
  }
</style>
