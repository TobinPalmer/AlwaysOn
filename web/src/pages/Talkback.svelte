<!--
  Talk & Listen: hear the room through the PC microphone (/stream/mic → WebAudio) and talk through
  the PC speakers (hold to talk: getUserMedia → /stream/talk). Privacy state is always explicit:
  off / listening (PC mic open) / talking (your mic → PC speakers).
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { optimistic } from '$lib/core/actions';
  import { caps } from '$lib/core/session.svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { AudioServerMsg, AudioState, ViewerState } from '$lib/types/desktop';
  import { StreamClient } from './media/stream.svelte';
  import { usePageVisible } from './media/visible.svelte';
  import { MicListener } from './media/listen.svelte';
  import { MicCapture } from './media/pcm';

  let { params: _params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const canListen = $derived(has('mic'));
  const canTalk = $derived(has('talkback'));
  const canSpeak = $derived(has('tts'));
  const micSupported = MicCapture.supported;

  const vis = usePageVisible();
  const at = topic<AudioState>('audio');
  const mt = topic<ViewerState>('mic');

  // ---------------------------------------------------------------- listen
  const mic = new MicListener();
  let listenVol = $state(1);
  $effect(() => {
    if (!vis.value) untrack(() => mic.stop());
  });
  function toggleListen() {
    if (mic.on) {
      mic.stop();
      haptic('light');
    } else {
      mic.start();
      haptic('medium');
    }
  }
  function setListenVol(v: number) {
    listenVol = v;
    if (!talking) mic.volume = v;
  }

  // ---------------------------------------------------------------- talk (hold)
  let talking = $state(false);
  let starting = $state(false);
  let holding = false;
  let myLevel = $state(0);
  let capture: MicCapture | null = null;
  const talk = new StreamClient<AudioServerMsg>({ path: '/stream/talk', kind: 'none', retries: 0 });

  async function talkStart() {
    if (talking || !canTalk) return;
    if (!micSupported) {
      toast.warning('Talking needs a secure (HTTPS) connection to use your microphone', { icon: 'mic-off' });
      return;
    }
    holding = true;
    talking = true;
    starting = true;
    haptic('medium');
    mic.volume = 0; // no echo while you talk
    talk.open();
    const c = (capture = new MicCapture());
    c.onchunk = (b) => talk.send(b);
    c.onlevel = (l) => (myLevel = l > myLevel ? l : myLevel * 0.8 + l * 0.2);
    try {
      await c.start();
    } catch (e) {
      const denied = (e as Error).name === 'NotAllowedError';
      toast.error(denied ? 'Microphone access was blocked — allow it in your browser settings' : "Couldn't start your microphone", { icon: 'mic-off' });
      talkStop();
      return;
    } finally {
      starting = false;
    }
    if (!holding) talkStop();
  }
  function talkStop() {
    holding = false;
    if (!talking) return;
    talking = false;
    capture?.stop();
    capture = null;
    talk.close();
    myLevel = 0;
    mic.volume = listenVol;
    haptic('light');
  }
  $effect(() => {
    if (talk.status === 'error' && talking) {
      untrack(() => {
        toast.warning(talk.error && talk.error !== "Couldn't connect to the stream" ? talk.error : 'Someone else may be talking right now', { icon: 'mic-off' });
        talkStop();
      });
    }
  });
  $effect(() => {
    if (!vis.value) untrack(() => talkStop());
  });
  function key(e: KeyboardEvent, down: boolean) {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (down && !e.repeat) void talkStart();
    if (!down) talkStop();
  }

  // ---------------------------------------------------------------- PC mic mute
  function unmutePcMic() {
    void optimistic({
      apply: () => at.patch((a) => ({ ...a, mic_muted: false })),
      rollback: () => at.patch((a) => ({ ...a, mic_muted: true })),
      run: () => api.post('/audio/mic-mute', { muted: false }),
    });
  }

  // ---------------------------------------------------------------- say something (TTS)
  let phrase = $state('');
  let speaking = $state(false);
  const QUICK = ['Dinner’s ready!', 'Be right there', 'Can you check your phone?', 'Time to go'];
  async function speak(text = phrase) {
    const t = text.trim();
    if (!t || speaking) return;
    speaking = true;
    haptic('light');
    try {
      await api.post('/speak', { text: t });
      toast.success('Said it on your PC', { icon: 'volume' });
      if (text === phrase) phrase = '';
    } catch (e) {
      toast.error(e);
    } finally {
      speaking = false;
    }
  }

  onDestroy(() => {
    talkStop();
    talk.dispose();
    mic.dispose();
  });

  const mode = $derived<'off' | 'listening' | 'talking'>(talking ? 'talking' : mic.on ? 'listening' : 'off');
  const level = $derived(talking ? myLevel : mic.level);
  const others = $derived((mt.value?.talkback ?? []).filter(() => !talking));
  const listeners = $derived(mt.value?.viewers ?? []);
</script>

<Page title="Talk & Listen" large={false}>
  {#if !canListen && !canTalk}
    <EmptyState icon="mic-off" title="Not available" body="Microphone and talkback are turned off in AlwaysOn on your PC." />
  {:else}
    <div class="wrap">
      <!-- privacy + level -->
      <section class="hero mode-{mode}" aria-live="polite">
        <div class="orb" aria-hidden="true">
          <span class="halo h2" style="transform: scale({1 + level * 0.55})"></span>
          <span class="halo h1" style="transform: scale({1 + level * 0.3})"></span>
          <span class="core"><Icon name={mode === 'talking' ? 'mic' : mode === 'listening' ? 'headphones' : 'mic-off'} size={34} /></span>
        </div>
        <div class="state">
          {#if mode === 'talking'}
            <span class="tag"><span class="dot"></span>Talking</span>
            <h2>Your voice is playing on your PC</h2>
            <p>Through {talk.status === 'live' ? 'the PC speakers' : 'the PC speakers (connecting…)'}. Let go to stop.</p>
          {:else if mode === 'listening'}
            <span class="tag"><span class="dot"></span>Listening</span>
            <h2>Your PC's microphone is on</h2>
            <p>{mic.status === 'live' ? `Hearing ${mic.device ?? 'the PC microphone'}` : 'Connecting…'}</p>
          {:else}
            <span class="tag off">Off</span>
            <h2>Microphone and speaker are off</h2>
            <p>Nothing is being heard or played.</p>
          {/if}
        </div>
        {#if mode !== 'off'}
          <div class="spark">
            <Sparkline data={mode === 'listening' && mic.history.length > 1 ? mic.history : [0, 0]} min={0} max={1} height={40} dot={false} color={mode === 'talking' ? 'var(--accent)' : 'var(--warn)'} label="Sound level" />
          </div>
        {/if}
      </section>

      {#if at.value?.mic_muted}
        <div class="warnbar">
          <Icon name="mic-off" size={18} />
          <span>The PC microphone is muted — you'll hear silence.</span>
          <Button size="sm" variant="gray" onclick={unmutePcMic}>Unmute</Button>
        </div>
      {/if}

      <div class="controls">
        {#if canListen}
          <div class="listen">
            <Button variant={mic.on ? 'gray' : 'filled'} size="lg" full icon={mic.on ? 'pause' : 'headphones'} onclick={toggleListen}>
              {mic.on ? 'Stop listening' : 'Listen'}
            </Button>
            {#if mic.on}
              <div class="lvol">
                <Slider variant="line" label="Listening volume" icon="volume" value={listenVol} oninput={setListenVol} onchange={setListenVol} />
              </div>
              {#if mic.blocked}
                <button class="unblock" onclick={() => mic.unblock()}><Icon name="volume" size={16} />Tap to hear audio</button>
              {/if}
            {/if}
          </div>
        {/if}

        {#if canTalk}
          <div class="talk">
            <button
              class="ptt"
              class:active={talking}
              disabled={!micSupported}
              aria-pressed={talking}
              aria-label="Hold to talk through your PC speakers"
              onpointerdown={(e) => {
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                void talkStart();
              }}
              onpointerup={talkStop}
              onpointercancel={talkStop}
              onkeydown={(e) => key(e, true)}
              onkeyup={(e) => key(e, false)}
              oncontextmenu={(e) => e.preventDefault()}
            >
              <span class="ptt-ring" style="transform: scale({1 + myLevel * 0.35})" aria-hidden="true"></span>
              <span class="ptt-core"><Icon name="mic" size={36} /></span>
            </button>
            <span class="ptt-l">{!micSupported ? 'Needs a secure connection' : talking ? (starting ? 'Starting…' : 'Release to stop') : 'Hold to talk'}</span>
            {#if others.length}<span class="ptt-s">{others.join(', ')} is talking</span>{/if}
          </div>
        {/if}
      </div>

      {#if canSpeak}
        <section class="say">
          <h3 class="t-eyebrow">Say it for me</h3>
          <form class="say-row" onsubmit={(e) => (e.preventDefault(), speak())}>
            <input bind:value={phrase} placeholder="Type something to say out loud…" maxlength="300" enterkeyhint="send" aria-label="Text to speak on your PC" />
            <Button round variant="filled" icon="send" label="Speak" loading={speaking} disabled={!phrase.trim()} onclick={() => speak()} />
          </form>
          <div class="quick">
            {#each QUICK as q (q)}
              <Pressable class="chip" label="Say “{q}”" onclick={() => speak(q)}>{q}</Pressable>
            {/each}
          </div>
        </section>
      {/if}

      <p class="foot">
        Audio only flows while this page is open. {listeners.length ? `Listening now: ${listeners.join(', ')}.` : ''}
      </p>
    </div>
  {/if}
</Page>

<style>
  .wrap {
    max-width: 560px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
    padding: var(--sp-2) 0 var(--sp-8);
  }

  .hero {
    --c: var(--label-3);
    --bg: var(--fill-3);
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--sp-4);
    padding: var(--sp-6) var(--sp-4) var(--sp-5);
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .hero.mode-listening {
    --c: var(--warn);
    --bg: var(--warn-bg);
  }
  .hero.mode-talking {
    --c: var(--accent);
    --bg: var(--accent-soft);
  }
  .orb {
    position: relative;
    width: 116px;
    height: 116px;
    display: grid;
    place-items: center;
  }
  .halo {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background: var(--bg);
    transition: transform 90ms linear;
  }
  .halo.h1 {
    inset: 12px;
    opacity: 0.9;
  }
  .core {
    position: relative;
    display: grid;
    place-items: center;
    width: 76px;
    height: 76px;
    border-radius: 50%;
    background: var(--c);
    color: #fff;
    transition: background-color 240ms var(--ease-out);
  }
  .mode-off .core {
    background: var(--fill-2);
    color: var(--label-3);
  }
  .state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 10px;
    border-radius: var(--r-pill);
    background: var(--c);
    color: #fff;
    font-size: var(--fs-caption1);
    font-weight: var(--w-bold);
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .tag.off {
    background: var(--fill-2);
    color: var(--label-2);
  }
  .tag .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #fff;
    animation: ao-pulse 1.4s ease-in-out infinite;
  }
  .state h2 {
    margin: 6px 0 0;
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    color: var(--label);
  }
  .state p {
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .spark {
    width: 100%;
    max-width: 320px;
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

  .controls {
    display: flex;
    flex-direction: column;
    gap: var(--sp-6);
  }
  .listen {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .lvol {
    padding: 0 var(--sp-2);
  }
  .unblock {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }

  .talk {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
  }
  .ptt {
    position: relative;
    width: 112px;
    height: 112px;
    border: 0;
    padding: 0;
    border-radius: 50%;
    background: none;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    cursor: pointer;
  }
  .ptt:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .ptt-ring {
    position: absolute;
    inset: -8px;
    border-radius: 50%;
    background: var(--accent-soft);
    opacity: 0;
    transition: opacity 200ms var(--ease-out), transform 90ms linear;
  }
  .ptt.active .ptt-ring {
    opacity: 1;
  }
  .ptt-core {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--surface);
    color: var(--accent);
    box-shadow: var(--shadow-float);
    transition: transform 260ms var(--spring-press), background-color 200ms var(--ease-out), color 200ms var(--ease-out);
  }
  .ptt.active .ptt-core {
    background: var(--accent);
    color: var(--on-accent);
    transform: scale(0.94);
  }
  .ptt-l {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ptt-s {
    font-size: var(--fs-footnote);
    color: var(--warn);
  }

  .say {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .say h3 {
    margin: 0 var(--sp-4);
  }
  .say-row {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 4px 4px 4px var(--sp-4);
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .say-row input {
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
  .say-row input::placeholder {
    color: var(--label-3);
  }
  .quick {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .quick :global(.chip) {
    display: inline-flex;
    align-items: center;
    min-height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-subhead);
  }
  .foot {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
  }

  @media (prefers-reduced-motion: reduce) {
    .halo,
    .ptt-ring,
    .ptt-core,
    .tag .dot {
      transition: none;
      animation: none;
    }
  }
</style>
