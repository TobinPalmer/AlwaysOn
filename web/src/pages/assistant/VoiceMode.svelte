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
  Confirm by voice: when a reply proposes a low-risk action, it asks "Want me to …?" and listens for
  yes / no (or the Yes, do it / Cancel buttons), runs it, then says "Done. Say undo to reverse it"
  and keeps an ~8 s spoken undo window. Dangerous actions still go to the chat for the hold-to-confirm.
  The sliders button opens Voice settings (voice + speaking rate, see VoiceSettings / speech.ts).
  `demo` plays a scripted conversation (reply → "Want me to…?" → "Yes, do it" → Done + undo) for
  screenshots and the mock.
-->
<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { onFrame, portal } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte.js';
  import { chat, type Msg, type Prop } from './store.svelte.js';
  import { plainText } from './md';
  import { Dictation, MicMeter, SpeechStream, canDictate, canSpeak, clock, isIOSDevice } from './speech';
  import VoiceSettings from './VoiceSettings.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';

  interface Props {
    open?: boolean;
    onclose?: () => void;
    /** screenshot/demo: a scripted conversation with a synthetic voice level ('live' = the same) */
    demo?: boolean | string;
  }
  let { open = $bindable(false), onclose, demo: demoProp = false }: Props = $props();
  const demo = $derived(!!demoProp);

  type Phase = 'starting' | 'listening' | 'thinking' | 'speaking' | 'muted' | 'paused' | 'error' | 'unsupported';

  let phase = $state<Phase>('starting');
  let muted = $state(false);
  let heard = $state('');
  let heardInterim = $state('');
  let userLine = $state('');
  let botId = $state<string | null>(null);
  let spoken = $state(0);
  let error = $state('');
  let errorTitle = $state('Can’t hear you');
  let sessionStart = $state(0);
  let now = $state(0);
  let orb = $state<HTMLDivElement>();
  let caps = $state<HTMLDivElement>();
  let settingsOpen = $state(false);

  // ------------------------------------------------------------ confirm by voice
  interface Confirm {
    stage: 'ask' | 'running' | 'done' | 'failed' | 'undoing';
    title: string;
    effect?: string;
    error?: string;
    /** spoken undo window closes at (ms) */
    undoUntil?: number;
  }
  let confirm = $state<Confirm | null>(null);
  /** a line the voice says itself ("Done. Say undo to reverse it"), shown instead of the reply */
  let sysLine = $state('');
  let cMsg: Msg | null = null;
  let cProp: Prop | null = null;
  let undoTimer: ReturnType<typeof setTimeout> | 0 = 0;
  const YES = /\b(yes|yeah|yep|yup|sure|do it|go ahead|go for it|ok(ay)?|please do|confirm|absolutely|sounds good)\b/i;
  const NO = /\b(no|nope|cancel|stop|don'?t|never ?mind|not now|leave it|skip)\b/i;
  const UNDO = /\b(undo|reverse|put it back|change it back|revert)\b/i;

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
  const pendingActions = $derived(bot?.props?.filter((p) => p.status === 'proposed' && (p.dangerous || !confirm)).length ?? 0);

  const DEMO_USER = 'Is the GPU running hot right now?';
  const DEMO_REPLY =
    'Your RTX 5080 is at 66°C with the miner running, which is comfortable for a laptop GPU. It would only need attention above about 85°C. Want me to switch the fans to Turbo while you game tonight?';

  const replyText = $derived(demo ? DEMO_REPLY : reply);
  let demoCut = $state(136);
  const cut = $derived(demo ? demoCut : confirm || sysLine ? replyText.length : !voiceOut || phase !== 'speaking' ? (phase === 'thinking' ? 0 : replyText.length) : Math.min(spoken, replyText.length));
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
      if (status === 'error') {
        ss?.stop();
        ss = null;
        errorTitle = 'Gemini unavailable';
        error = m.error ?? 'Couldn’t connect to Gemini.';
        phase = 'error';
        haptic('error');
        return;
      }
      if (!ss) return;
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
    confirm = null;
    sysLine = '';
    // the overlay reads replies itself; keep the chat from reading them a second time
    savedSpeak = chat.speakReplies;
    chat.speakReplies = false;
    if (demo) {
      sessionStart -= 84_000;
      userLine = DEMO_USER;
      runDemo();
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
    for (const t of demoTimers) clearTimeout(t);
    demoTimers = [];
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = 0;
    settingsOpen = false;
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
          if (t.trim()) void heardText(t.trim());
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
            errorTitle = 'Can’t hear you';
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
    confirm = null;
    sysLine = '';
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
      engine: 'phone',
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
        afterReply();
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

  /** What was heard goes to the open question (yes / no / undo) first, else it's a new request. */
  function heardText(t: string) {
    const c = confirm;
    if (c?.stage === 'ask') {
      // "no" wins over "yes" ("no, don't do it" / "yes… actually cancel")
      if (NO.test(t)) return cancelConfirm(t);
      if (YES.test(t)) return doConfirm(t);
    } else if (c?.stage === 'done' && c.undoUntil && Date.now() < c.undoUntil && UNDO.test(t)) return doUndo(t);
    // anything else: a new request (an unanswered action stays in the chat)
    return submit(t);
  }

  /** Say a short line of our own; resolves true when it finished (false if interrupted). */
  function say(text: string): Promise<boolean> {
    return new Promise((resolve) => {
      ss?.stop();
      sysLine = text;
      const s: SpeechStream = new SpeechStream({
        engine: 'phone',
        onstart: () => {
          if (ss !== s) return;
          phase = 'speaking';
          echo = 0;
          speakT0 = performance.now();
        },
        onend: (stopped) => {
          if (ss === s) ss = null;
          resolve(!stopped && alive);
        },
      });
      ss = s;
      s.push(text);
      s.end();
    });
  }

  const phrase = (title: string) => title.charAt(0).toLowerCase() + title.slice(1);

  /** The reply is finished: ask about a low-risk proposal by voice, point dangerous ones at the chat. */
  async function afterReply() {
    const m = bot;
    const open_ = m?.props?.filter((p) => p.status === 'proposed') ?? [];
    const safe = open_.find((p) => !p.dangerous);
    if (m && safe) {
      cMsg = m;
      cProp = safe;
      confirm = { stage: 'ask', title: safe.title, effect: safe.effect };
      haptic('tick');
      // the reply often ends with the question already; don't ask twice
      const asked = /\?\s*$/.test(plainText(reply).trim());
      if (!asked && !(await say(`Want me to ${phrase(safe.title)}?`))) return;
      return listen();
    }
    if (open_.some((p) => p.dangerous)) {
      if (!(await say('That one needs you to confirm it in the chat.'))) return;
    }
    if (muted) phase = 'muted';
    else listen();
  }

  async function doConfirm(t: string) {
    const m = cMsg;
    const p = cProp;
    if (!m || !p || confirm?.stage !== 'ask') return;
    haptic('medium');
    dict?.cancel();
    dict = null;
    if (t) userLine = t;
    heard = '';
    heardInterim = '';
    sysLine = '';
    confirm = { ...confirm, stage: 'running' };
    phase = 'thinking';
    await chat.runProp(m, p, { quiet: true });
    if (!alive) return;
    if (p.status === 'executed') {
      haptic('success');
      confirm = { ...confirm, stage: 'done' };
      const undoable = !!p.undo;
      if (!(await say(undoable ? 'Done. Say undo to reverse it.' : 'Done.'))) return;
      if (undoable) openUndoWindow();
    } else {
      haptic('error');
      confirm = { ...confirm, stage: 'failed', error: p.error };
      if (!(await say(`That didn’t work. ${p.error ?? ''}`.trim()))) return;
    }
    listen();
  }

  function openUndoWindow() {
    if (!confirm) return;
    confirm = { ...confirm, undoUntil: Date.now() + 8000 };
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = setTimeout(() => {
      undoTimer = 0;
      if (confirm?.stage === 'done') confirm = { ...confirm, undoUntil: undefined };
    }, 8000);
  }

  async function cancelConfirm(t: string) {
    if (confirm?.stage !== 'ask') return;
    haptic('tick');
    dict?.cancel();
    dict = null;
    if (t) userLine = t;
    if (cProp) chat.dismissProp(cProp, true);
    confirm = null;
    if (!(await say('Okay, I’ll leave it.'))) return;
    listen();
  }

  async function doUndo(t: string) {
    const m = cMsg;
    const p = cProp;
    if (!m || !p || confirm?.stage !== 'done') return;
    haptic('medium');
    dict?.cancel();
    dict = null;
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = 0;
    if (t) userLine = t;
    sysLine = '';
    confirm = { ...confirm, stage: 'undoing', undoUntil: undefined };
    phase = 'thinking';
    let ok = true;
    try {
      await chat.undoProp(m, p);
    } catch {
      ok = false;
    }
    if (!alive) return;
    confirm = null;
    if (!(await say(ok ? 'Undone. It’s back how it was.' : 'Sorry, I couldn’t undo that. It’s in the chat if you want to try again.'))) return;
    listen();
  }

  function confirmTap(yes: boolean) {
    if (demo) return demoAnswer(yes);
    if (yes) void doConfirm('');
    else void cancelConfirm('');
  }
  function undoTap() {
    if (demo) return demoUndo();
    void doUndo('');
  }

  // ------------------------------------------------------------ demo script
  let demoTimers: ReturnType<typeof setTimeout>[] = [];
  const at = (ms: number, f: () => void) => demoTimers.push(setTimeout(() => alive && f(), ms));
  const DEMO_TITLE = 'Switch fans to Turbo';
  function runDemo() {
    phase = 'speaking';
    demoCut = 120;
    at(350, () => (demoCut = DEMO_REPLY.length));
    at(800, () => {
      phase = 'listening';
      confirm = { stage: 'ask', title: DEMO_TITLE, effect: '~8°C cooler · louder fans' };
    });
    // hold the question long enough to read it (and for a static screenshot to land on it)
    at(5200, () => (heardInterim = 'Yes'));
    at(5700, () => ((heard = 'Yes, do it'), (heardInterim = '')));
    at(6400, () => demoAnswer(true));
  }
  function demoAnswer(yes: boolean) {
    for (const t of demoTimers) clearTimeout(t);
    demoTimers = [];
    haptic(yes ? 'medium' : 'tick');
    userLine = heard || (yes ? 'Yes, do it' : 'Cancel');
    heard = '';
    heardInterim = '';
    if (!yes) {
      confirm = null;
      sysLine = 'Okay, I’ll leave it.';
      phase = 'speaking';
      at(1400, () => (phase = 'listening'));
      return;
    }
    confirm = { stage: 'running', title: DEMO_TITLE };
    phase = 'thinking';
    at(900, () => {
      haptic('success');
      confirm = { stage: 'done', title: DEMO_TITLE, undoUntil: Date.now() + 8000 + 1600 };
      sysLine = 'Done. Say undo to reverse it.';
      phase = 'speaking';
    });
    at(2500, () => (phase = 'listening'));
    at(10_500, () => confirm && (confirm = { ...confirm, undoUntil: undefined }));
  }
  function demoUndo() {
    for (const t of demoTimers) clearTimeout(t);
    demoTimers = [];
    haptic('medium');
    userLine = 'Undo';
    confirm = null;
    sysLine = 'Undone. It’s back how it was.';
    phase = 'speaking';
    at(1500, () => (phase = 'listening'));
  }

  // settings: stop listening while the panel is open (voice previews would be heard as words)
  let settingsWas = false;
  $effect(() => {
    const o = settingsOpen;
    untrack(() => {
      if (o && !settingsWas && !demo) {
        dict?.cancel();
        dict = null;
        ss?.stop();
        ss = null;
        if (phase === 'listening' || phase === 'speaking') phase = 'paused';
      } else if (!o && settingsWas && !demo && alive && phase === 'paused' && !muted) listen(false);
      settingsWas = o;
    });
  });
  function openSettings() {
    haptic('select');
    settingsOpen = true;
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
    if (settingsOpen) return;
    if (phase === 'speaking' || phase === 'thinking') interrupt();
    else if (phase === 'paused' || phase === 'muted' || phase === 'error') {
      haptic('medium');
      muted = false;
      error = '';
      errorTitle = 'Can’t hear you';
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
    if (!open || settingsOpen) return;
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
      if (demo) target = phase === 'speaking' ? 0.3 + 0.32 * Math.abs(Math.sin(t / 210) * Math.sin(t / 83)) + 0.12 * Math.abs(Math.sin(t / 37)) : phase === 'listening' ? 0.1 + (heard || heardInterim ? 0.35 * Math.abs(Math.sin(t / 120) * Math.sin(t / 51)) : 0.05 * Math.sin(t / 300)) : 0.16 + 0.1 * Math.sin(t / 260);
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
        if (confirm?.stage === 'ask') return heard || heardInterim ? 'Listening…' : 'Say “yes” or “cancel”';
        if (confirm?.undoUntil) return 'Say “undo” to reverse it';
        return heard || heardInterim ? 'Listening…' : 'Go ahead, I’m listening';
      case 'thinking':
        return confirm?.stage === 'running' ? 'Working on it…' : confirm?.stage === 'undoing' ? 'Undoing…' : 'Thinking…';
      case 'speaking':
        return ios || !meter.live ? 'Tap to interrupt' : 'Talk or tap to interrupt';
      case 'muted':
        return 'You’re muted';
      case 'paused':
        return 'Tap the orb to talk';
      case 'error':
        return errorTitle;
      case 'unsupported':
        return 'Voice isn’t available here';
    }
  });

  const undoLeft = $derived.by(() => {
    void now;
    return confirm?.undoUntil ? Math.max(0, Math.ceil((confirm.undoUntil - Date.now()) / 1000)) : 0;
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
      <button class="gear" onclick={openSettings} aria-label="Voice and speaking rate">
        <Icon name="sliders" size={20} stroke={2.1} />
      </button>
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
          <h2>{errorTitle}</h2>
          <p>{error}</p>
          <button class="type" onclick={orbTap}><Icon name="refresh" size={18} />Try again</button>
        </div>
      {:else if phase === 'listening'}
        {#if userLine && !heard && !heardInterim && (sysLine || replyText)}
          <p class="prev">{sysLine || plainText(replyText)}</p>
        {:else if confirm?.stage === 'ask' && replyText}
          <p class="prev">{plainText(replyText)}</p>
        {/if}
        <p class="you live-words">
          {#if heard}<span class="fin">{heard}</span>{/if}{#if heardInterim}<span class="int">{heard ? ' ' : ''}{heardInterim}</span>{/if}
        </p>
      {:else}
        {#if userLine}<p class="you said-you">{userLine}</p>{/if}
        {#if sysLine && (phase === 'speaking' || !confirm || confirm.stage === 'done')}
          <p class="reply"><span class="said">{sysLine}</span></p>
        {:else if confirm && phase === 'thinking'}
          <!-- the confirm card shows progress -->
        {:else if replyText}
          <p class="reply"><span class="said">{said}</span><span class="todo">{todo}</span></p>
        {:else if phase === 'thinking'}
          <p class="reply dots" aria-label="Thinking"><span></span><span></span><span></span></p>
        {/if}
      {/if}
    </div>

    {#if confirm}
      {@const c = confirm}
      <div class="confirm" role="group" aria-label="Confirm {c.title}" transition:fade={{ duration: reduced ? 0 : 160 }}>
        <div class="ch">
          <span class="cg {c.stage}" aria-hidden="true">
            {#if c.stage === 'running' || c.stage === 'undoing'}<Spinner size={16} />{:else if c.stage === 'done'}<Icon name="check" size={16} stroke={2.6} />{:else if c.stage === 'failed'}<Icon name="warning" size={16} stroke={2.2} />{:else}<Icon name="bolt" size={16} stroke={2.2} />{/if}
          </span>
          <span class="ct">
            <span class="cn">{c.stage === 'ask' ? c.title : c.stage === 'running' ? `${c.title}…` : c.stage === 'undoing' ? 'Undoing…' : c.stage === 'done' ? `Done · ${c.title}` : 'Didn’t work'}</span>
            <span class="cs">{c.stage === 'ask' ? (c.effect ?? 'Low risk · you can undo it') : c.stage === 'failed' ? (c.error ?? 'Try it from the chat') : c.stage === 'done' ? (c.undoUntil ? `Say “undo” within ${undoLeft} s` : 'In the chat if you need to undo it later') : 'On your PC'}</span>
          </span>
          {#if c.stage === 'done' && c.undoUntil}
            <button class="cbtn ghost" onclick={undoTap}>Undo</button>
          {/if}
        </div>
        {#if c.stage === 'ask'}
          <div class="cbtns">
            <button class="cbtn" onclick={() => confirmTap(false)}>Cancel</button>
            <button class="cbtn yes" onclick={() => confirmTap(true)}><Icon name="check" size={16} stroke={2.6} />Yes, do it</button>
          </div>
        {/if}
        {#if c.stage === 'done' && c.undoUntil}
          <span class="cbar" style="--t:{Math.max(0, (c.undoUntil - Date.now()) / 1000)}s" aria-hidden="true"></span>
        {/if}
      </div>
    {:else if pendingActions && !demo}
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
    <VoiceSettings bind:open={settingsOpen} />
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
    animation: orb-in var(--dur-spring-smooth) var(--spring-smooth) both;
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
  /* the orb settles in (≥0.95, no overshoot); the living --lvl scale is on .halo/.core, not here */
  @keyframes orb-in {
    from {
      transform: scale(0.95);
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

  .gear {
    position: absolute;
    right: 0;
    top: 7px;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--label-2);
  }
  .gear:active {
    background: var(--fill-2);
  }
  .confirm {
    position: relative;
    overflow: hidden;
    width: 100%;
    max-width: 420px;
    margin-top: 6px;
    padding: 12px 14px;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    text-align: left;
  }
  .ch {
    display: flex;
    align-items: center;
    gap: 11px;
  }
  .cg {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .cg.done {
    color: var(--good);
    background: var(--good-bg);
  }
  .cg.failed {
    color: var(--warn);
    background: var(--warn-bg);
  }
  .ct {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .cn {
    font-size: var(--fs-callout);
    font-weight: var(--w-semibold);
  }
  .cs {
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-variant-numeric: tabular-nums;
  }
  .cbtns {
    display: grid;
    grid-template-columns: 1fr 1.4fr;
    gap: 8px;
    margin-top: 12px;
  }
  .cbtn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 16px;
    border-radius: var(--r-pill);
    background: var(--fill-2);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    transition: transform var(--dur-press) var(--ease-out);
  }
  .cbtn:active {
    transform: scale(0.97);
  }
  .cbtn.yes {
    background: var(--accent);
    color: var(--on-accent);
  }
  .cbtn.ghost {
    flex: none;
    min-height: 36px;
    color: var(--accent);
    background: var(--accent-soft);
  }
  /* the undo window running out */
  .cbar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 3px;
    background: var(--accent);
    transform-origin: left;
    animation: drain var(--t) linear forwards;
  }
  @keyframes drain {
    from {
      transform: scaleX(1);
    }
    to {
      transform: scaleX(0);
    }
  }
  .reduced .cbar {
    animation: none;
    opacity: 0.5;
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
