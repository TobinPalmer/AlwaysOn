<!--
  Hands-free voice conversation (Gemini Live style), full screen.

    <VoiceMode bind:open={voiceOpen} onclose={() => composer?.focus()} demo={voiceDemo} />

  Turn loop: listen (SpeechRecognition, ends itself after ~1.1s of quiet) → chat.send(text) → the
  reply is spoken sentence-by-sentence *while it streams* (SpeechStream fed from the typewriter) →
  listen again. Barge-in: tap the orb (or, where a mic meter is available, just start talking) to
  stop the voice and the reply and take the turn. The orb follows the mic level while you talk and
  the voice while it answers; captions show the current turn (interim words lighter, spoken part of
  the reply brighter). Mute keeps the conversation but stops listening. Where SpeechRecognition
  isn't available (most non-Safari/Chrome browsers) it explains instead of failing silently.
  `demo` shows a realistic mid-reply state for screenshots.
-->
<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { onFrame, portal } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte';
  import { chat } from './store.svelte';
  import { plainText } from './md';
  import { Dictation, MicMeter, SpeechStream, canDictate, canSpeak, clock, isIOSDevice } from './speech';

  interface Props {
    open?: boolean;
    onclose?: () => void;
    /** screenshot/demo: a mid-conversation state with a synthetic voice level */
    demo?: boolean;
  }
  let { open = $bindable(false), onclose, demo = false }: Props = $props();

  type Phase = 'starting' | 'listening' | 'thinking' | 'speaking' | 'muted' | 'paused' | 'error' | 'unsupported';

  let phase = $state<Phase>('starting');
  let muted = $state(false);
  let heard = $state('');
  let heardInterim = $state('');
  let userLine = $state('');
  let botId = $state<string | null>(null);
  let spoken = $state(0);
  let error = $state('');
  let sessionStart = $state(0);
  let now = $state(0);
  let orb = $state<HTMLDivElement>();
  let caps = $state<HTMLDivElement>();

  let dict: Dictation | null = null;
  let ss: SpeechStream | null = null;
  const meter = new MicMeter();
  let savedSpeak = false;
  let restarts = 0;
  let everHeard = false;
  let alive = false;

  const reduced = $derived(settings.reducedMotion);
  const ios = isIOSDevice();
  const voiceOut = canSpeak();

  // ------------------------------------------------------------ the reply being answered
  const bot = $derived(botId ? (chat.current?.messages.find((m) => m.id === botId) ?? null) : null);
  const reply = $derived(bot ? chat.display(bot) : '');
  const pendingActions = $derived(bot?.props?.filter((p) => p.status === 'proposed').length ?? 0);

  const DEMO_USER = 'Is the GPU running hot right now?';
  const DEMO_REPLY =
    'Your RTX 5080 is at 66°C with the miner running, which is comfortable for a laptop GPU. It would only need attention above about 85°C. Want me to switch the fans to Turbo while you game tonight?';

  const replyText = $derived(demo ? DEMO_REPLY : reply);
  const cut = $derived(demo ? 136 : !voiceOut || phase !== 'speaking' ? (phase === 'thinking' ? 0 : replyText.length) : Math.min(spoken, replyText.length));
  const said = $derived(plainText(replyText.slice(0, cut)));
  const todo = $derived(plainText(replyText.slice(cut)));

  // feed the voice as the reply streams in; finish when the reply is complete
  $effect(() => {
    const m = bot;
    const txt = reply;
    if (!m || demo) return;
    const status = m.status;
    const typing = chat.isTyping(m);
    untrack(() => {
      if (!ss) return;
      if (status === 'error') {
        ss.push(`${txt}\n\n${m.error ?? 'Something went wrong.'}\n`);
        ss.end();
        haptic('error');
        return;
      }
      if (txt) ss.push(txt);
      if ((status === 'done' || status === 'stopped') && !typing) {
        if (!txt && m.props?.length) ss.push(`I’ve put ${m.props.length === 1 ? 'an action' : `${m.props.length} actions`} in the chat for you to confirm.\n`);
        ss.end();
      }
    });
  });

  // keep captions scrolled to the newest words
  $effect(() => {
    void said;
    void todo;
    void heard;
    void heardInterim;
    void tick().then(() => caps && (caps.scrollTop = caps.scrollHeight));
  });

  // ------------------------------------------------------------ session
  $effect(() => {
    if (!open) return;
    untrack(begin);
    return () => untrack(finish);
  });

  function begin() {
    alive = true;
    sessionStart = performance.now();
    now = sessionStart;
    muted = false;
    userLine = '';
    heard = '';
    heardInterim = '';
    botId = null;
    error = '';
    restarts = 0;
    everHeard = false;
    // the overlay reads replies itself; keep the chat from reading them a second time
    savedSpeak = chat.speakReplies;
    chat.speakReplies = false;
    if (demo) {
      sessionStart -= 84_000;
      phase = 'speaking';
      userLine = DEMO_USER;
      return;
    }
    if (!canDictate()) {
      phase = 'unsupported';
      return;
    }
    void meter.start();
    listen(false);
  }

  function finish() {
    alive = false;
    dict?.cancel();
    dict = null;
    ss?.stop();
    ss = null;
    meter.stop();
    chat.speakReplies = savedSpeak;
  }

  onDestroy(() => {
    if (alive) finish();
  });

  function close() {
    haptic('medium');
    open = false;
    onclose?.();
  }

  // ------------------------------------------------------------ turns
  function listen(auto = true) {
    if (!alive) return;
    dict?.cancel();
    dict = null;
    if (muted) {
      phase = 'muted';
      return;
    }
    heard = '';
    heardInterim = '';
    phase = 'listening';
    const d: Dictation = new Dictation(
      {
        onText: (_t, _f, s, i) => {
          heard = s;
          heardInterim = i;
        },
        onSpeech: () => {
          restarts = 0;
          everHeard = true;
        },
        onEnd: (t) => {
          if (dict !== d) return;
          dict = null;
          if (!alive) return;
          if (t.trim()) void submit(t.trim());
          else if (phase === 'listening') {
            // engines end continuous sessions after a quiet spell: keep listening for a while
            if (++restarts > 5) phase = 'paused';
            else setTimeout(() => alive && phase === 'listening' && !dict && listen(), 180);
          }
        },
        onError: (msg, code) => {
          if (dict !== d) return;
          d.cancel();
          dict = null;
          const fatal = code === 'audio-capture' || code === 'language-not-supported' || ((code === 'not-allowed' || code === 'service-not-allowed') && !(auto && everHeard));
          if (fatal) {
            phase = 'error';
            error = msg;
            haptic('error');
          } else phase = 'paused'; // e.g. iOS wanting a fresh tap to reopen the mic
        },
      },
      { silenceMs: 1100, meter: meter.live ? meter : null },
    );
    dict = d;
    void d.start().then((ok) => {
      if (!ok && dict === d) {
        dict = null;
        if (phase === 'listening') phase = 'paused';
      }
    });
  }

  async function submit(text: string) {
    userLine = text;
    heard = '';
    heardInterim = '';
    phase = 'thinking';
    haptic('light');
    ss?.stop();
    if (chat.busy) {
      chat.stop();
      for (let i = 0; i < 50 && chat.busy; i++) await new Promise((r) => setTimeout(r, 30));
    }
    if (!alive) return;
    const s: SpeechStream = new SpeechStream({
      onstart: () => {
        if (ss === s && phase === 'thinking') {
          phase = 'speaking';
          echo = 0;
          speakT0 = performance.now();
        }
      },
      onend: (stopped) => {
        if (ss !== s) return;
        ss = null;
        if (stopped || !alive) return;
        if (muted) phase = 'muted';
        else listen();
      },
    });
    ss = s;
    spoken = 0;
    void chat.send(text);
    const last = chat.current?.messages[chat.current.messages.length - 1];
    botId = last?.role === 'assistant' ? last.id : null;
    if (!botId) {
      // nothing was sent (busy / offline): back to listening
      ss = null;
      listen();
    }
  }

  /** Take the turn: stop the voice and the reply, start listening. */
  function interrupt() {
    haptic('medium');
    ss?.stop();
    ss = null;
    if (chat.busy) chat.stop();
    if (muted) {
      muted = false;
    }
    listen(false);
  }

  function orbTap() {
    if (demo) return haptic('tick');
    if (phase === 'speaking' || phase === 'thinking') interrupt();
    else if (phase === 'paused' || phase === 'muted' || phase === 'error') {
      haptic('medium');
      muted = false;
      error = '';
      restarts = 0;
      listen(false);
    } else if (phase === 'listening' && dict && (heard || heardInterim)) {
      haptic('light');
      dict.stop(); // done talking: send now
    }
  }

  function toggleMute() {
    muted = !muted;
    haptic('select');
    if (demo) return;
    if (muted) {
      dict?.cancel();
      dict = null;
      if (phase === 'listening' || phase === 'paused') phase = 'muted';
    } else if (phase === 'muted' || phase === 'paused') listen(false);
  }

  function reviewActions() {
    haptic('tick');
    close();
  }

  function keydown(e: KeyboardEvent) {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === ' ' && (e.target as HTMLElement | null)?.tagName !== 'BUTTON') {
      e.preventDefault();
      orbTap();
    }
  }

  // ------------------------------------------------------------ living orb + barge-in
  let echo = 0;
  let speakT0 = 0;
  let loud = 0;
  $effect(() => {
    if (!open) return;
    const el = orb;
    const still = reduced;
    let x = 0;
    let v = 0;
    let lastClock = 0;
    const stop = onFrame((t, dt) => {
      if (t - lastClock > 250) {
        now = performance.now();
        lastClock = t;
      }
      if (ss && ss.cursor !== spoken) spoken = ss.cursor;
      if (!el || still) return;
      let target = 0;
      if (demo) target = 0.3 + 0.32 * Math.abs(Math.sin(t / 210) * Math.sin(t / 83)) + 0.12 * Math.abs(Math.sin(t / 37));
      else if (phase === 'listening') target = dict ? dict.level : meter.live ? meter.read() : 0.08;
      else if (phase === 'speaking') {
        target = ss ? ss.level(t) : 0.3;
        // barge-in: someone talking over the voice (needs a real mic meter; iOS uses tap-to-interrupt)
        if (meter.live) {
          const raw = meter.read();
          if (t - speakT0 < 700) echo = Math.max(echo, raw);
          else if (raw > Math.max(0.42, echo * 1.7)) {
            if (++loud > 7) {
              loud = 0;
              interrupt();
            }
          } else loud = Math.max(0, loud - 1);
        }
      } else if (phase === 'thinking') target = 0.16 + 0.1 * Math.sin(t / 260);
      // spring toward the level
      const s = Math.min(0.05, dt / 1000);
      for (let r = s; r > 0; r -= 1 / 240) {
        const h = Math.min(r, 1 / 240);
        v += (-260 * (x - target) - 20 * v) * h;
        x += v * h;
      }
      el.style.setProperty('--lvl', Math.max(0, Math.min(1.2, x)).toFixed(3));
    });
    return () => {
      stop();
      el?.style.setProperty('--lvl', '0');
    };
  });

  const status = $derived.by(() => {
    switch (phase) {
      case 'starting':
        return 'Starting…';
      case 'listening':
        return heard || heardInterim ? 'Listening…' : 'Go ahead, I’m listening';
      case 'thinking':
        return 'Thinking…';
      case 'speaking':
        return ios || !meter.live ? 'Tap to interrupt' : 'Talk or tap to interrupt';
      case 'muted':
        return 'You’re muted';
      case 'paused':
        return 'Tap the orb to talk';
      case 'error':
        return 'Microphone unavailable';
      case 'unsupported':
        return 'Voice isn’t available here';
    }
  });

  const unsupportedBody = $derived(
    ios
      ? 'Speech recognition is off on this iPhone. Turn on Dictation in Settings › General › Keyboard, then open AlwaysOn again. You can still use the mic key on the keyboard.'
      : 'This browser doesn’t include speech recognition. Use Safari on iPhone, or Chrome or Edge on Android and desktop. Your keyboard’s mic key still works for typing by voice.',
  );
</script>

<svelte:window onkeydown={keydown} />

{#if open}
  <div
    class="vm"
    class:reduced
    use:portal
    role="dialog"
    aria-modal="true"
    aria-label="Voice conversation"
    transition:fade={{ duration: reduced ? 0 : 220 }}
  >
    <div class="glow {phase}" aria-hidden="true"></div>

    <header class="top">
      <span class="live" class:off={phase === 'muted' || phase === 'paused' || phase === 'error' || phase === 'unsupported'}>
        <span class="ldot" aria-hidden="true"></span>Live
        <span class="sep" aria-hidden="true">·</span>
        <span class="tnum" aria-label="Elapsed {clock(now - sessionStart)}">{clock(now - sessionStart)}</span>
      </span>
    </header>

    <div class="stage">
      <button class="orb-hit" onclick={orbTap} aria-label={status} disabled={phase === 'unsupported'}>
        <div class="orb {phase}" class:muted bind:this={orb}>
          <span class="halo"></span>
          <span class="core">
            <span class="blob b1"></span>
            <span class="blob b2"></span>
            <span class="blob b3"></span>
            <span class="shine"></span>
          </span>
          {#if muted || phase === 'unsupported' || phase === 'error'}
            <span class="badge"><Icon name="mic-off" size={30} stroke={2} /></span>
          {/if}
        </div>
      </button>
      <p class="status" aria-live="polite">{status}</p>
    </div>

    <div class="captions" bind:this={caps} aria-live="polite">
      {#if phase === 'unsupported'}
        <div class="explain">
          <h2>Voice conversations need speech recognition</h2>
          <p>{unsupportedBody}</p>
          <button class="type" onclick={close}><Icon name="keyboard" size={18} />Type instead</button>
        </div>
      {:else if phase === 'error'}
        <div class="explain">
          <h2>Can’t hear you</h2>
          <p>{error}</p>
          <button class="type" onclick={orbTap}><Icon name="refresh" size={18} />Try again</button>
        </div>
      {:else if phase === 'listening'}
        {#if userLine && !heard && !heardInterim && replyText}
          <p class="prev">{plainText(replyText)}</p>
        {/if}
        <p class="you live-words">
          {#if heard}<span class="fin">{heard}</span>{/if}{#if heardInterim}<span class="int">{heard ? ' ' : ''}{heardInterim}</span>{/if}
        </p>
      {:else}
        {#if userLine}<p class="you said-you">{userLine}</p>{/if}
        {#if replyText}
          <p class="reply"><span class="said">{said}</span><span class="todo">{todo}</span></p>
        {:else if phase === 'thinking'}
          <p class="reply dots" aria-label="Thinking"><span></span><span></span><span></span></p>
        {/if}
      {/if}
    </div>

    {#if pendingActions && !demo}
      <button class="review" onclick={reviewActions} transition:fade={{ duration: reduced ? 0 : 160 }}>
        <Icon name="check-circle" size={16} stroke={2.2} />
        {pendingActions === 1 ? '1 action' : `${pendingActions} actions`} to review in chat
        <Icon name="chevron-right" size={14} stroke={2.4} />
      </button>
    {/if}

    <footer class="controls">
      {#if phase !== 'unsupported'}
        <div class="ctl">
          <button class="round" class:on={muted} onclick={toggleMute} aria-pressed={muted} aria-label={muted ? 'Unmute' : 'Mute'}>
            <Icon name={muted ? 'mic-off' : 'mic'} size={26} stroke={2} />
          </button>
          <span>{muted ? 'Unmute' : 'Mute'}</span>
        </div>
      {/if}
      <div class="ctl">
        <button class="round end" onclick={close} aria-label="End voice conversation">
          <Icon name="close" size={28} stroke={2.4} />
        </button>
        <span>End</span>
      </div>
    </footer>
  </div>
{/if}

<style>
  .vm {
    position: fixed;
    inset: 0;
    z-index: calc(var(--z-sheet) + 5);
    display: flex;
    flex-direction: column;
    align-items: center;
    background: var(--bg);
    padding: var(--safe-top) 20px calc(var(--safe-bottom) + 18px);
    overflow: hidden;
    color: var(--label);
  }
  /* soft light behind the orb; brightens while the assistant speaks */
  .glow {
    position: absolute;
    left: 50%;
    top: 34%;
    width: 560px;
    height: 560px;
    margin: -280px 0 0 -280px;
    border-radius: 50%;
    background: radial-gradient(closest-side, color-mix(in oklch, var(--accent) 22%, transparent), transparent);
    opacity: 0.8;
    pointer-events: none;
    transition: opacity 500ms var(--ease-out);
  }
  .glow.speaking {
    opacity: 1;
  }
  .glow.muted,
  .glow.paused,
  .glow.error,
  .glow.unsupported {
    opacity: 0.25;
  }

  .top {
    position: relative;
    display: flex;
    justify-content: center;
    width: 100%;
    padding-top: 14px;
  }
  .live {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--fill-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ldot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--good);
    box-shadow: 0 0 0 3px color-mix(in oklch, var(--good) 25%, transparent);
  }
  .live.off .ldot {
    background: var(--label-3);
    box-shadow: none;
  }
  .sep {
    color: var(--label-3);
  }
  .tnum {
    font-variant-numeric: tabular-nums;
    color: var(--label-2);
  }

  .stage {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 22px;
    margin-top: 9vh;
  }
  .orb-hit {
    display: grid;
    place-items: center;
    width: 248px;
    height: 248px;
    border-radius: 50%;
    -webkit-tap-highlight-color: transparent;
  }
  .orb-hit:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }

  /* ---- the orb ---- */
  .orb {
    --lvl: 0;
    position: relative;
    width: 200px;
    height: 200px;
    animation: orb-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
    transition: filter 450ms var(--ease-out);
  }
  .halo {
    position: absolute;
    inset: -26%;
    border-radius: 50%;
    background: radial-gradient(closest-side, color-mix(in oklch, var(--accent) 45%, transparent), transparent 72%);
    transform: scale(calc(0.82 + var(--lvl) * 0.42));
    opacity: calc(0.45 + var(--lvl) * 0.55);
    will-change: transform;
  }
  .core {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    overflow: hidden;
    background: radial-gradient(circle at 34% 28%, oklch(0.9 0.06 calc(var(--a-h) - 25)), oklch(0.62 var(--a-c) var(--a-h)) 58%, oklch(0.42 calc(var(--a-c) * 0.9) var(--a-h)));
    box-shadow:
      inset 0 -14px 40px oklch(0.25 0.08 var(--a-h) / 0.45),
      0 18px 50px color-mix(in oklch, var(--accent) 35%, transparent);
    transform: scale(calc(1 + var(--lvl) * 0.13));
    will-change: transform;
    isolation: isolate;
  }
  .blob {
    position: absolute;
    border-radius: 50%;
    filter: blur(18px);
    mix-blend-mode: screen;
    will-change: transform;
  }
  .b1 {
    width: 72%;
    height: 72%;
    left: -6%;
    top: 30%;
    background: oklch(0.8 0.13 205);
    animation: orbit 9s linear infinite;
    transform-origin: 70% 30%;
  }
  .b2 {
    width: 64%;
    height: 64%;
    right: -10%;
    top: -4%;
    background: oklch(0.72 0.15 calc(var(--a-h) - 8));
    animation: orbit 12s linear infinite reverse;
    transform-origin: 20% 80%;
  }
  .b3 {
    width: 50%;
    height: 50%;
    left: 30%;
    bottom: -12%;
    background: oklch(0.86 0.1 185);
    opacity: 0.8;
    animation: orbit 7s linear infinite;
    transform-origin: 40% -10%;
  }
  .shine {
    position: absolute;
    left: 18%;
    top: 10%;
    width: 42%;
    height: 30%;
    border-radius: 50%;
    background: radial-gradient(closest-side, oklch(1 0 0 / 0.55), transparent);
    filter: blur(4px);
  }
  .orb.speaking .blob {
    animation-duration: 4.5s;
  }
  .orb.thinking .core {
    animation: breathe 1.8s var(--ease-in-out) infinite;
  }
  .orb.thinking .blob {
    animation-duration: 3s;
  }
  .orb.muted,
  .orb.paused,
  .orb.error,
  .orb.unsupported,
  .orb.starting {
    filter: saturate(0.12) brightness(0.92);
  }
  .orb.muted .blob,
  .orb.paused .blob,
  .orb.error .blob,
  .orb.unsupported .blob {
    animation-play-state: paused;
  }
  .badge {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: oklch(1 0 0 / 0.92);
  }

  @keyframes orbit {
    to {
      transform: rotate(360deg);
    }
  }
  @keyframes breathe {
    0%,
    100% {
      transform: scale(0.94);
    }
    50% {
      transform: scale(1.04);
    }
  }
  @keyframes orb-in {
    from {
      transform: scale(0.6);
      opacity: 0;
    }
  }

  .status {
    margin: 0;
    min-height: 1.4em;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    text-align: center;
  }

  /* ---- captions ---- */
  .captions {
    position: relative;
    flex: 1;
    width: 100%;
    max-width: 560px;
    margin-top: 18px;
    padding: 18px 6px 8px;
    overflow-y: auto;
    scrollbar-width: none;
    -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 36px);
    mask-image: linear-gradient(to bottom, transparent 0, #000 36px);
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    gap: 10px;
  }
  .captions p {
    margin: 0;
  }
  .you {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.35;
  }
  .said-you {
    align-self: flex-end;
    max-width: 85%;
    padding: 8px 13px;
    border-radius: 18px;
    background: var(--fill-2);
    color: var(--label);
  }
  .live-words {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    line-height: 1.3;
    text-align: center;
    min-height: 2.6em;
  }
  .prev {
    font-size: var(--fs-subhead);
    color: var(--label-3);
    line-height: 1.35;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .fin {
    color: var(--label);
  }
  .int {
    color: var(--label-3);
  }
  .reply {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    line-height: 1.32;
    letter-spacing: -0.01em;
  }
  .said {
    color: var(--label);
  }
  .todo {
    color: var(--label-3);
    transition: color var(--dur-ui) var(--ease-out);
  }
  .dots {
    display: flex;
    gap: 6px;
    padding: 6px 0;
  }
  .dots span {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--label-3);
    animation: ao-pulse 1.1s var(--ease-in-out) infinite;
  }
  .dots span:nth-child(2) {
    animation-delay: 0.15s;
  }
  .dots span:nth-child(3) {
    animation-delay: 0.3s;
  }

  .explain {
    text-align: center;
    padding: 0 10px 8px;
  }
  .explain h2 {
    margin: 0 0 8px;
    font-size: var(--fs-title3);
    font-weight: var(--w-bold, 700);
  }
  .explain p {
    margin: 0 0 18px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.4;
  }
  .type {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 44px;
    padding: 0 18px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .type:active {
    transform: scale(0.96);
  }

  .review {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 40px;
    margin-top: 6px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }

  /* ---- controls ---- */
  .controls {
    display: flex;
    justify-content: center;
    gap: 44px;
    width: 100%;
    padding-top: 16px;
  }
  .ctl {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .round {
    display: grid;
    place-items: center;
    width: 68px;
    height: 68px;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label);
    transition:
      transform var(--dur-spring-press) var(--spring-press),
      background-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }
  .round:active {
    transform: scale(0.9);
  }
  .round.on {
    background: var(--label);
    color: var(--bg);
  }
  .round.end {
    background: var(--bad);
    color: oklch(1 0 0);
  }

  /* reduce motion: a still orb that only changes colour with the state */
  .reduced .orb,
  .reduced .blob,
  .reduced .core,
  .reduced .dots span {
    animation: none !important;
  }
  .reduced .halo,
  .reduced .core {
    transform: none;
  }
</style>
