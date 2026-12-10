<!--
  Talk & Listen: hear the room through the PC microphone (/stream/mic → WebAudio, with live captions
  and sound detection), hold to talk through the PC speakers (PushToTalk → /stream/talk), and have
  the PC say things for you (/speak with a chosen voice, optionally rewritten by the assistant).
  Privacy state is always explicit: off / connecting / listening / talking / error.

  Deep links (screenshots, shortcuts): ?listen=1 · ?sheet=voice|phrase · ?say=<text>&rewrite=polite|short|es
  · ?edit=1 (quick phrases in edit mode) · ?summary=1 (runs "What did I miss?": with listen over the
    captions, without it over the background sound-alert log)
  · ?tr=es|fr|de… (with listen: live translation for this visit)
  · mock only: ?talk=1 (holds the talk button) · ?talk=1&lock=1 (locked talk) · ?busy=<name> (someone else talking).
-->
<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { optimistic } from '$lib/core/actions';
  import { caps } from '$lib/core/session.svelte.js';
  import { transport } from '$lib/core/transport';
  import type { PageProps } from '$lib/router/routes';
  import type { AudioState, ViewerState } from '$lib/types/desktop';
  import { usePageVisible } from './media/visible.svelte.js';
  import { MicListener } from './media/listen.svelte.js';
  import { PushToTalk } from './media/talk.svelte.js';
  import { shortName } from './media/audio';
  import StatusCard from './media/talkback/StatusCard.svelte';
  import PttButton from './media/talkback/PttButton.svelte';
  import CaptionsCard from './media/talkback/CaptionsCard.svelte';
  import CaptionsIdle from './media/talkback/CaptionsIdle.svelte';
  import SayCard from './media/talkback/SayCard.svelte';
  import SoundAlertsCard from './media/talkback/SoundAlerts.svelte';
  import VoiceSheet from './media/talkback/VoiceSheet.svelte';
  import PhraseSheet from './media/talkback/PhraseSheet.svelte';
  import ListenPill from './media/talkback/ListenPill.svelte';
  import { CaptionPrefs, LiveCaptions, Phrases, SoundAlerts, VoicePrefs } from './media/talkback/stores.svelte.js';
  import { soundMeta, TRANSLATE_LANGS, type TalkMode, type TranslateLang } from './media/talkback/types';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const canListen = $derived(has('mic'));
  const canTalk = $derived(has('talkback'));
  const canSpeak = $derived(has('tts'));
  const canCaption = $derived(has('mic_captions'));

  const vis = usePageVisible();
  const at = topic<AudioState>('audio');
  const mt = topic<ViewerState>('mic');

  // ---------------------------------------------------------------- state
  const captions = new LiveCaptions();
  const alerts = new SoundAlerts();
  const phrases = new Phrases();
  const voice = new VoicePrefs();
  const cprefs = new CaptionPrefs();
  const isMock = transport().kind === 'mock';

  const mic = new MicListener();
  let listenVol = $state(1);
  const ptt = new PushToTalk({ duck: mic, restoreVolume: () => listenVol, chime: () => voice.chime });

  mic.onevent = (m) => {
    const s = captions.handle(m);
    if (s) alerts.heard(s);
    if (s && alerts.on(s.kind)) {
      const meta = soundMeta(s.kind);
      haptic('warning');
      toast.warning(`${meta.label} heard at your PC`, { icon: meta.icon });
    }
  };

  const alertsOn = $derived(has('mic_alerts') && alerts.status !== 'unsupported');

  // ---------------------------------------------------------------- listen
  function toggleListen() {
    if (mic.status === 'error') {
      mic.stop();
      mic.start();
      haptic('medium');
    } else if (mic.on) {
      mic.stop();
      haptic('light');
    } else {
      captions.clear();
      mic.start();
      haptic('medium');
    }
  }
  function setListenVol(v: number) {
    listenVol = v;
    if (!ptt.talking) mic.volume = v;
  }

  // streams that touch the mic / speakers only run while this page is on screen
  $effect(() => {
    if (!vis.value)
      untrack(() => {
        ptt.stop(false);
        mic.stop();
      });
  });

  // ---------------------------------------------------------------- PC mic mute
  function unmutePcMic() {
    void optimistic({
      apply: () => at.patch((a) => ({ ...a, mic_muted: false })),
      rollback: () => at.patch((a) => ({ ...a, mic_muted: true })),
      run: () => api.post('/audio/mic-mute', { muted: false }),
    });
  }

  // ---------------------------------------------------------------- sheets
  let voiceOpen = $state(false);
  let phraseOpen = $state(false);
  let phraseIndex = $state<number | null>(null);
  let phraseText = $state('');
  function openPhrase(i: number | null, text: string) {
    phraseIndex = i;
    phraseText = text;
    phraseOpen = true;
  }

  // ---------------------------------------------------------------- mini player
  let statusEl = $state<HTMLElement>();
  let statusInView = $state(true);
  $effect(() => {
    const el = statusEl;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => (statusInView = e.isIntersecting), { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
  });

  // ---------------------------------------------------------------- lifecycle
  onMount(() => {
    if (canSpeak) void voice.load();
    if (has('mic_alerts')) void alerts.load();
    if (params.listen === '1' && canListen) mic.start();
    if (params.sheet === 'voice') voiceOpen = true;
    if (params.sheet === 'phrase') openPhrase(null, params.say ?? '');
    const tr = TRANSLATE_LANGS.find((l) => l.code === params.tr)?.code;
    if (tr) cprefs.preview(tr as TranslateLang);
    if (params.talk === '1' && isMock && canTalk)
      setTimeout(async () => {
        await ptt.start();
        if (params.lock === '1') ptt.lock();
      }, 250);
  });

  // ---------------------------------------------------------------- Media Session (lock screen / notification controls)
  const hasMediaSession = typeof navigator !== 'undefined' && 'mediaSession' in navigator && typeof MediaMetadata !== 'undefined';
  $effect(() => {
    if (!hasMediaSession) return;
    const ms = navigator.mediaSession;
    if (!mic.on) return;
    untrack(() => {
      ms.metadata = new MediaMetadata({ title: 'Listening to your PC', artist: lastLine ?? 'Talk & Listen', album: 'AlwaysOn' });
    });
    ms.playbackState = 'playing';
    const stop = () => (mic.stop(), haptic('light'));
    for (const a of ['pause', 'stop'] as const) {
      try {
        ms.setActionHandler(a, stop);
      } catch {
        /* action unsupported */
      }
    }
    return () => {
      ms.metadata = null;
      ms.playbackState = 'none';
      for (const a of ['pause', 'stop'] as const) {
        try {
          ms.setActionHandler(a, null);
        } catch {
          /* action unsupported */
        }
      }
    };
  });
  // keep the lock-screen subtitle on the latest settled caption
  $effect(() => {
    const line = lastLine;
    if (!hasMediaSession || !mic.on || !navigator.mediaSession.metadata) return;
    navigator.mediaSession.metadata.artist = line ?? 'Talk & Listen';
  });
  onDestroy(() => {
    ptt.dispose();
    mic.dispose();
  });

  // ---------------------------------------------------------------- derived
  const mode = $derived<TalkMode>(
    ptt.talking ? 'talking' : mic.status === 'error' ? 'error' : mic.on ? (mic.status === 'live' ? 'listening' : 'connecting') : 'off',
  );
  const output = $derived(at.value?.devices.find((d) => d.default)?.name ?? null);
  const outShort = $derived(output ? shortName(output) : null);
  const busyWith = $derived(ptt.talking ? null : ((isMock && params.busy) || (mt.value?.talkback ?? [])[0] || null));
  const lastLine = $derived.by(() => {
    for (let i = captions.items.length - 1; i >= 0; i--) {
      const it = captions.items[i];
      if (it.kind === 'line') return it.text;
    }
    return null;
  });
  const listeners = $derived(mt.value?.viewers ?? []);
  const rewriteMode = $derived(params.rewrite === 'polite' || params.rewrite === 'short' || params.rewrite === 'es' ? params.rewrite : null);
  const subtitle = $derived(
    mode === 'talking'
      ? ptt.phase === 'connecting'
        ? 'Hear the room and talk through your PC'
        : ptt.locked
          ? 'Talking hands-free on the PC speakers'
          : 'Your voice is on the PC speakers'
      : mode === 'listening'
        ? 'The PC microphone is open'
        : 'Hear the room and talk through your PC',
  );
  const showAlerts = $derived(alertsOn && canListen);
  /** the one footnote under the page (only who's listening when the alert groups already end it) */
  const footnote = $derived(
    showAlerts
      ? listeners.length
        ? `Listening now: ${listeners.join(', ')}.`
        : ''
      : `Live audio only flows while this page is open${listeners.length ? ` · Listening now: ${listeners.join(', ')}` : ''}.`,
  );
</script>

<Page title="Talk & Listen" {subtitle}>
  {#if !canListen && !canTalk && !canSpeak}
    <EmptyState icon="mic-off" title="Not available" body="Listening, talkback and speech are turned off in AlwaysOn on your PC." />
  {:else}
    <div class="wrap">
      <div class="statusbox" role="region" aria-label="Listening and talking">
        <StatusCard bind:el={statusEl} {mode} {mic} {ptt} {canListen} volume={listenVol} {output} ontoggle={toggleListen} onvolume={setListenVol} />
      </div>

      {#if at.value?.mic_muted && canListen}
        <div class="warnbar" role="status">
          <Icon name="mic-off" size={18} />
          <span>The PC microphone is muted — you'll hear silence.</span>
          <Button size="sm" variant="gray" onclick={unmutePcMic}>Unmute</Button>
        </div>
      {/if}

      {#if canTalk}
        <PttButton {ptt} blocked={ptt.supported ? null : 'Needs a secure (HTTPS) connection to use your microphone'} {busyWith} output={outShort} chime={voice.chime} />
      {/if}

      {#if canCaption && canListen}
        {#if mic.on && mic.status !== 'error'}
          <CaptionsCard {captions} prefs={cprefs} live={mic.status === 'live'} autoSummary={params.summary === '1'} />
        {:else}
          <CaptionsIdle {alerts} {alertsOn} autoSummary={params.summary === '1' && params.listen !== '1'} />
        {/if}
      {/if}

      {#if canSpeak}
        <SayCard {phrases} {voice} initial={params.say ?? ''} autoRewrite={rewriteMode} editPhrases={params.edit === '1'} onvoice={() => (voiceOpen = true)} onphrase={openPhrase} />
      {/if}

      {#if showAlerts}
        <SoundAlertsCard {alerts} {captions} />
      {/if}
      {#if footnote}
        <p class="foot">{footnote}</p>
      {/if}
    </div>
  {/if}
</Page>

{#if canListen}
  <ListenPill {mic} talking={ptt.talking} caption={canCaption ? lastLine : null} visible={!statusInView} onstop={() => (mic.stop(), haptic('light'))} onopen={() => statusEl?.scrollIntoView({ behavior: 'smooth', block: 'center' })} />
{/if}
{#if canSpeak}
  <VoiceSheet bind:open={voiceOpen} {voice} />
  <PhraseSheet bind:open={phraseOpen} {phrases} index={phraseIndex} text={phraseText} />
{/if}

<style>
  .wrap {
    max-width: 560px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding: var(--sp-2) 0 calc(var(--sp-8) + 56px);
  }
  .warnbar {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 10px 10px 10px var(--sp-4);
    border-radius: var(--r-control);
    background: var(--warn-bg);
    color: var(--warn);
    font-size: var(--fs-footnote);
  }
  .warnbar span {
    flex: 1;
    color: var(--label);
  }
  .foot {
    margin: calc(-1 * var(--sp-2)) var(--sp-4) 0;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-3);
  }
</style>
