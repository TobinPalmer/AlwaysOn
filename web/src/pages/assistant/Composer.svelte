<!--
  Chat composer (ChatGPT/Gemini style): attachment tray (photos, screenshots, PC context docs),
  auto-growing field, and a bottom row with [+] attach, "Run without asking" toggle, mic and
  send / stop / voice mode.

  Resting (empty or one short line, not focused, no attachments) it is ONE row like iMessage:
  [+] [Ask anything] [mic] [voice] (+ the Auto-run capsule while that's on). Focus, multi-line text or
  attachments expand it to the field-over-toolbar layout; the switch is FLIP-animated (controls glide
  with transforms, the glass box eases its height, anchored at the bottom).

  Mic: tap = dictation you finish with ■ (stop and edit) or the send arrow (or cancel with ×). Press and hold = talk while held,
  release to send, slide left to cancel. Interim words show in a lighter label and settle into the
  primary label as recognition finalises them.

    <Composer bind:text bind:atts {busy} commandMode={chat.commandMode} oncommand={setCommand}
              onvoicemode={() => (voiceOpen = true)} onfocuschange={(f) => (composerFocused = f)} … />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { tick, onDestroy, untrack } from 'svelte';
  import Waveform from './Waveform.svelte';
  import { Dictation, canDictate, clock, primeSpeech } from './speech';
  import type { Attachment } from './store.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import CoachMark, { coachSeen, markCoach } from '$lib/ui/CoachMark.svelte';

  interface Props {
    text?: string;
    atts?: Attachment[];
    busy?: boolean;
    disabled?: boolean;
    /** "Run without asking": safe actions run straight away, risky ones still ask */
    commandMode?: boolean;
    placeholder?: string;
    /** attachment kinds being captured right now (shows a spinner tile) */
    capturing?: string | null;
    onsend: () => void;
    onstop: () => void;
    onattach: () => void;
    oncommand?: (on: boolean) => void;
    onimage?: (src: string) => void;
    /** shows the voice-conversation button (in place of send while the field is empty) */
    onvoicemode?: () => void;
    /** the field (or a control inside the composer) gained / lost focus */
    onfocuschange?: (focused: boolean) => void;
    /** demo/screenshot: show the listening state with a synthetic level */
    demoVoice?: boolean;
    /** dictation started / ended (the page hides the tab bar while you talk) */
    onlisteningchange?: (listening: boolean) => void;
    /** the page allows the one-time "Live voice" tip on the waveform button now (no other coach mark up) */
    voiceTip?: boolean;
  }
  let {
    text = $bindable(''),
    atts = $bindable([]),
    busy = false,
    disabled = false,
    commandMode = false,
    placeholder,
    capturing = null,
    onsend,
    onstop,
    onattach,
    oncommand,
    onimage,
    onvoicemode,
    onfocuschange,
    demoVoice = false,
    onlisteningchange,
    voiceTip = false,
  }: Props = $props();

  type Ctx = { type: 'processes' | 'events' | 'file' | 'clipboard'; summary: string; text: string };
  /** context attachments (running processes, event log, a PC file, PC clipboard) */
  const ctxOf = (a: Attachment) => (a as Attachment & { ctx?: Ctx }).ctx;
  const CTX_ICON: Record<Ctx['type'], IconName> = { processes: 'activity', events: 'warning', file: 'file', clipboard: 'clipboard' };
  const CTX_NAME: Record<Ctx['type'], string> = { processes: 'Running apps', events: 'Event log', file: 'File', clipboard: 'PC clipboard' };

  let root = $state<HTMLDivElement>();
  let field = $state<HTMLTextAreaElement>();
  let listening = $state(false);
  let settled = $state('');
  let interim = $state('');
  let startedAt = $state(0);
  let now = $state(0);
  let dictation: Dictation | null = null;
  let before = '';
  let demoT = 0;

  // press-and-hold on the mic
  let holdMode = $state(false);
  let armed = $state(false);
  let dx = $state(0);
  let press: { x: number; id: number } | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | 0 = 0;
  let sendOnEnd = false;
  const CANCEL_PX = 96;
  // "Slide to cancel" is spelled out for the first few press-and-hold uses, then it's learned
  const HINT_KEY = 'ao.assistant.slidehint';
  const HINT_USES = 4;
  let holdUses = $state(0);
  try {
    holdUses = Number(localStorage.getItem(HINT_KEY)) || 0;
  } catch {
    /* private mode */
  }
  const showSlideHint = $derived(holdUses < HINT_USES);
  function countHold() {
    holdUses++;
    try {
      localStorage.setItem(HINT_KEY, String(holdUses));
    } catch {
      /* private mode */
    }
  }

  const canSend = $derived(!disabled && !busy && (!!text.trim() || atts.length > 0) && !listening);
  const showVoiceMode = $derived(!!onvoicemode && !busy && !text.trim() && !atts.length);
  const hint = $derived(placeholder ?? (commandMode ? 'Tell your PC what to do' : 'Ask anything'));
  const elapsed = $derived(listening ? clock(now - startedAt) : '0:00');
  // soft limit: the clock turns amber at 0:50 and dictation stops itself at 1:00 (long silences
  // shouldn't keep the mic open), keeping what was heard in the field to edit or send
  const WARN_MS = 50_000;
  const LIMIT_MS = 60_000;
  const nearLimit = $derived(listening && !demoVoice && now - startedAt >= WARN_MS);
  $effect(() => {
    if (!listening || demoVoice || !dictation || now - startedAt < LIMIT_MS) return;
    untrack(() => {
      haptic('warning');
      sendOnEnd = false;
      dictation?.stop();
      toast.show('Stopped listening after a minute. Edit or send what was heard.', { icon: 'mic-off', duration: 3200 });
    });
  });
  let voiceBtn = $state<HTMLButtonElement>();
  const VOICE_TIP = 'assistant-live-voice';

  $effect(() => {
    const l = listening;
    onlisteningchange?.(l);
  });

  export function focus() {
    field?.focus({ preventScroll: true });
  }

  function grow() {
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = Math.min(field.scrollHeight, 168) + 'px';
  }
  $effect(() => {
    void text;
    void tick().then(grow);
  });

  // elapsed clock while listening
  $effect(() => {
    if (!listening) return;
    now = performance.now();
    const id = setInterval(() => (now = performance.now()), 250);
    return () => clearInterval(id);
  });

  const fine = typeof matchMedia !== 'undefined' && matchMedia('(pointer: fine)').matches;
  function keydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && fine) {
      e.preventDefault();
      if (canSend) send();
    }
  }

  function send() {
    if (!canSend) return;
    haptic('light');
    onsend();
  }

  // ------------------------------------------------------------ focus (lets the page hide the tab bar)
  let focused = false;
  /** the field has been focused and focus hasn't left the composer since (drives the expanded layout;
   *  tapping + or ⚡ never expands it, so the button can't move out from under the finger) */
  let active = $state(false);
  function focusIn(e: FocusEvent) {
    if (e.target === field) active = true;
    if (focused) return;
    focused = true;
    onfocuschange?.(true);
  }
  function focusOut(e: FocusEvent) {
    const next = e.relatedTarget as Node | null;
    if (next && root?.contains(next)) return;
    active = false;
    if (!focused) return;
    focused = false;
    onfocuschange?.(false);
  }

  // ------------------------------------------------------------ one-row (resting) ⇄ two-row (composing)
  let compact = $state(true);
  let measureCtx: CanvasRenderingContext2D | null = null;
  /** would this (single-line) text fit the one-row field? Measured off the expanded layout's metrics */
  function fitsOneRow(t: string): boolean {
    if (!field || !root) return t.length < 18;
    const cs = getComputedStyle(field);
    measureCtx ??= document.createElement('canvas').getContext('2d');
    if (!measureCtx) return t.length < 18;
    measureCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const w = measureCtx.measureText(t).width;
    const autoW = commandMode ? (root.querySelector<HTMLElement>('.auto')?.offsetWidth ?? 96) + 4 : 0;
    // composer padding 12 + [+] 44 + mic 44 + send 44 + gaps 12 + field padding 8
    const room = root.clientWidth - 164 - autoW;
    return w + 6 <= room;
  }

  const reduce = () => settings.reducedMotion || (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);

  /** FLIP: snapshot the controls, flip the layout, then glide them from where they were */
  let running: Animation[] = [];
  let primed = false;
  async function setCompact(next: boolean) {
    if (next === compact) return;
    if (!root || !primed || reduce()) {
      compact = next;
      await tick();
      grow();
      return;
    }
    // measured mid-flight too (rects include transforms), so an interrupted switch reverses smoothly
    const r0 = root.getBoundingClientRect();
    const els = [...root.querySelectorAll<HTMLElement>('[data-flip]')];
    const first = new Map(els.map((el) => [el, el.getBoundingClientRect()]));
    for (const a of running) a.cancel();
    running = [];
    compact = next;
    await tick();
    grow();
    const box = root;
    const r1 = box.getBoundingClientRect();
    const opts: KeyframeAnimationOptions = { duration: 360, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' };
    if (Math.abs(r1.height - r0.height) > 0.5) {
      box.style.overflow = 'clip';
      const h = box.animate({ height: [`${r0.height}px`, `${r1.height}px`] }, opts);
      h.onfinish = h.oncancel = () => (box.style.overflow = '');
      running.push(h);
    }
    for (const el of box.querySelectorAll<HTMLElement>('[data-flip]')) {
      const a = first.get(el);
      const b = el.getBoundingClientRect();
      if (!b.width) continue; // hidden in this layout
      if (!a || !a.width) {
        // appears in this layout (the ⚡ toggle): fade + scale up in place
        running.push(el.animate({ opacity: [0, 1], transform: ['scale(0.95)', 'none'] }, { ...opts, duration: 280, delay: 70, fill: 'backwards' }));
        continue;
      }
      // positions relative to the composer's left / bottom edge (it grows upward from the dock)
      const dx = a.left - r0.left - (b.left - r1.left);
      const dy = a.bottom - r0.bottom - (b.bottom - r1.bottom);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      running.push(el.animate({ transform: [`translate(${dx}px, ${dy}px)`, 'none'] }, opts));
    }
  }

  $effect(() => {
    const t = text;
    void commandMode;
    const want =
      !listening && !active && !atts.length && !capturing && !t.includes('\n') && (!t.trim() || untrack(() => fitsOneRow(t)));
    untrack(() => {
      void setCompact(want);
      primed = true; // the first layout (e.g. a restored draft) is set without animating
    });
  });

  // ------------------------------------------------------------ dictation
  async function startVoice() {
    if (disabled || listening) return;
    if (!canDictate()) {
      toast.show('Voice input isn’t available in this browser. Tap the mic on your keyboard to dictate.', { icon: 'mic-off', duration: 4200 });
      field?.focus();
      return;
    }
    haptic('medium');
    before = text.trim();
    settled = before;
    interim = '';
    dictation = new Dictation({
      onText: (t, _final, s, i) => {
        text = t;
        settled = s;
        interim = i;
      },
      onEnd: (t) => {
        listening = false;
        dictation = null;
        text = t;
        interim = '';
        if (sendOnEnd) {
          sendOnEnd = false;
          void tick().then(() => (canSend ? send() : field?.focus()));
        } else {
          haptic('light');
          void tick().then(() => field?.focus());
        }
      },
      onError: (msg) => {
        listening = false;
        sendOnEnd = false;
        dictation?.cancel();
        dictation = null;
        toast.error(msg);
      },
    });
    startedAt = performance.now();
    listening = await dictation.start(before);
  }

  function stopVoice(cancel = false) {
    if (demoVoice) {
      demoVoice = false;
      listening = false;
      return;
    }
    if (!dictation) return (listening = false);
    if (cancel) {
      dictation.cancel();
      dictation = null;
      listening = false;
      sendOnEnd = false;
      text = before;
      interim = '';
    } else dictation.stop();
  }

  // ------------------------------------------------------------ press-and-hold
  function micDown(e: PointerEvent) {
    if (disabled || listening || e.button > 0) return;
    press = { x: e.clientX, id: e.pointerId };
    holdMode = false;
    armed = false;
    dx = 0;
    // start right away (inside the gesture, which iOS requires); a quick release keeps it as tap-to-dictate
    void startVoice();
    holdTimer = setTimeout(() => {
      if (press && listening) holdMode = true;
    }, 320);
    addEventListener('pointermove', micMove, { passive: true });
    addEventListener('pointerup', micUp);
    addEventListener('pointercancel', micUp);
  }

  function micMove(e: PointerEvent) {
    if (!press || e.pointerId !== press.id) return;
    dx = Math.min(0, e.clientX - press.x);
    if (!holdMode && dx < -12) holdMode = true;
    const a = dx < -CANCEL_PX;
    if (a !== armed) {
      // a tick each time the cancel threshold is crossed, in either direction
      armed = a;
      haptic('tick');
    }
  }

  function micUp(e: PointerEvent) {
    if (!press || e.pointerId !== press.id) return;
    removeEventListener('pointermove', micMove);
    removeEventListener('pointerup', micUp);
    removeEventListener('pointercancel', micUp);
    if (holdTimer) clearTimeout(holdTimer);
    press = null;
    const held = holdMode;
    const cancel = armed || e.type === 'pointercancel';
    holdMode = false;
    armed = false;
    dx = 0;
    if (!held) return; // a tap: keep listening until Done / send / ×
    countHold();
    if (cancel) {
      haptic('warning');
      stopVoice(true);
    } else {
      sendOnEnd = true;
      stopVoice(false);
    }
  }

  /** stop dictating and send what was heard */
  function finishAndSend() {
    haptic('light');
    if (demoVoice || !dictation) {
      demoVoice = false;
      listening = false;
      void tick().then(() => (canSend ? send() : field?.focus()));
      return;
    }
    sendOnEnd = true;
    dictation.stop();
  }

  function micClick(e: MouseEvent) {
    // keyboard / switch control activation (pointer presses are handled on pointerdown)
    if (e.detail === 0) void startVoice();
  }

  onDestroy(() => {
    removeEventListener('pointermove', micMove);
    removeEventListener('pointerup', micUp);
    removeEventListener('pointercancel', micUp);
    if (holdTimer) clearTimeout(holdTimer);
    dictation?.cancel();
  });

  $effect(() => {
    if (demoVoice) {
      listening = true;
      startedAt = performance.now() - 7000;
      settled = 'Is it safe to install the Windows update tonight';
      interim = 'while the miner is running';
      text = `${settled} ${interim}`;
    }
  });

  const level = () => {
    if (dictation) return dictation.level;
    demoT += 1;
    return 0.18 + 0.62 * Math.abs(Math.sin(demoT / 9.1) * Math.sin(demoT / 4.3));
  };

  function voiceMode() {
    if (disabled) return;
    haptic('medium');
    markCoach(VOICE_TIP);
    primeSpeech(); // unlock speech output inside this tap (iOS)
    onvoicemode?.();
  }

  function removeAtt(id: string) {
    haptic('tick');
    atts = atts.filter((a) => a.id !== id);
  }

  const attLabel = (a: Attachment | string) => {
    const k = typeof a === 'string' ? a : a.kind;
    if (typeof a !== 'string') {
      const c = ctxOf(a);
      if (c) return a.name || CTX_NAME[c.type];
    }
    return k === 'screen' ? 'Screen' : k === 'camera' ? 'PC camera' : 'Photo';
  };
</script>

<div
  class="composer"
  class:listening
  class:cmd={commandMode && !listening}
  class:holding={holdMode}
  class:armed
  class:disabled
  class:compact
  bind:this={root}
  onfocusin={focusIn}
  onfocusout={focusOut}
>
  {#if listening}
    <div class="vhead" role="status" aria-live="polite">
      <span class="dot" aria-hidden="true"></span>
      <span class="state">{armed ? 'Release to cancel' : holdMode ? 'Release to send' : 'Listening…'}</span>
      <span class="sp"></span>
      {#if holdMode && !armed && showSlideHint}
        <span class="slide" style="transform:translateX({Math.max(-40, dx * 0.4)}px)"><Icon name="chevron-left" size={12} stroke={2.6} />Slide to cancel</span>
      {/if}
      <span class="time" class:warn={nearLimit} aria-label="Elapsed {elapsed}{nearLimit ? ', stops at 1:00' : ''}">{elapsed}{#if nearLimit}<span class="lim"> / 1:00</span>{/if}</span>
    </div>
  {/if}

  {#if atts.length || capturing}
    <div class="atts" role="list" aria-label="Attachments">
      {#each atts as a (a.id)}
        {@const c = ctxOf(a)}
        <div class="att" class:doc={!!c} role="listitem">
          {#if c}
            <span class="doc-card" title={c.summary}>
              <span class="doc-ic"><Icon name={CTX_ICON[c.type] ?? 'file'} size={17} stroke={2.1} /></span>
              <span class="doc-tx">
                <span class="doc-name">{attLabel(a)}</span>
                <span class="doc-sum">{c.summary}</span>
              </span>
            </span>
          {:else if a.thumb}
            <button class="att-img" onclick={() => onimage?.(a.data ?? a.thumb!)} aria-label="Preview {attLabel(a)}"><img src={a.thumb} alt="" /></button>
          {:else}
            <span class="att-img ph"><Icon name={a.kind === 'camera' ? 'camera' : a.kind === 'screen' ? 'screen' : 'image'} size={22} /></span>
          {/if}
          {#if !c && a.kind !== 'image'}<span class="att-tag">{attLabel(a)}</span>{/if}
          <button class="att-x" onclick={() => removeAtt(a.id)} aria-label="Remove {attLabel(a)}"><Icon name="close" size={12} stroke={3} /></button>
        </div>
      {/each}
      {#if capturing}
        <div class="att" role="listitem" aria-label="Capturing {attLabel(capturing)}">
          <span class="att-img ph loading"><Icon name={capturing === 'camera' ? 'camera' : capturing === 'screen' ? 'screen' : 'image'} size={22} /></span>
        </div>
      {/if}
    </div>
  {/if}

  {#if listening}
    <p class="transcript" aria-label="Dictated text">
      {#if settled || interim}
        {#if settled}<span class="fin">{settled}</span>{/if}
        {#if interim}<span class="int">{settled ? ' ' : ''}{interim}</span>{/if}
      {:else}
        <span class="int">Start talking…</span>
      {/if}
    </p>
  {/if}

  <div class="bar">
    {#if listening}
      {#if holdMode}
        <span class="ic bin" class:hot={armed} aria-hidden="true"><Icon name={armed ? 'trash' : 'close'} size={20} stroke={2.2} /></span>
      {:else}
        <button class="ic" onclick={() => { haptic('tick'); stopVoice(true); }} aria-label="Cancel dictation"><Icon name="close" size={20} stroke={2.2} /></button>
      {/if}
      <div class="wave"><Waveform {level} height={30} /></div>
      {#if holdMode}
        <span class="go held" aria-hidden="true"><Icon name="mic" size={20} stroke={2.4} /></span>
      {:else}
        <button class="ic halt" onclick={() => { haptic('tick'); stopVoice(false); }} aria-label="Stop and edit" title="Stop and edit"><Icon name="stop" size={20} /></button>
        <button class="go" onclick={finishAndSend} aria-label={commandMode ? 'Stop dictating and run' : 'Stop dictating and send'}><Icon name="arrow-up" size={20} stroke={2.8} /></button>
      {/if}
    {:else}
      <!-- one row: [+] [field] [mic] [send]; two rows: the field wraps above [+] [⚡] … [mic] [send] -->
      <textarea
        bind:this={field}
        bind:value={text}
        data-flip
        rows="1"
        placeholder={hint}
        aria-label={hint}
        enterkeyhint={fine ? 'send' : 'enter'}
        autocomplete="off"
        spellcheck="true"
        {disabled}
        onkeydown={keydown}
        oninput={grow}
      ></textarea>
      <button class="ic plus" data-flip onclick={() => { haptic('tick'); onattach(); }} disabled={disabled || atts.filter((a) => a.kind !== 'context').length >= 4} aria-label="Add attachment"><Icon name="plus" size={22} stroke={2.2} /></button>
      {#if oncommand}
        <button
          class="auto"
          class:on={commandMode}
          data-flip
          onclick={() => { haptic('select'); oncommand?.(!commandMode); }}
          aria-pressed={commandMode}
          aria-label="Auto-run safe actions without asking"
          title={commandMode ? 'Auto-run is on · dangerous actions still need hold to confirm' : 'Auto-run safe actions'}
          {disabled}
        >
          <span class="auto-pill"><Icon name="bolt" size={commandMode ? 15 : 20} stroke={2.3} />{#if commandMode}<span class="auto-label">Auto-run</span>{/if}</span>
        </button>
      {/if}
      <span class="sp"></span>
      <button
        class="ic mic"
        data-flip
        onpointerdown={micDown}
        onclick={micClick}
        oncontextmenu={(e) => e.preventDefault()}
        {disabled}
        aria-label="Dictate (hold to talk, release to send)"
      >
        <Icon name="mic" size={21} />
      </button>
      {#if busy}
        <button class="go stop" data-flip onclick={onstop} aria-label="Stop generating"><span class="sq"></span></button>
      {:else if showVoiceMode}
        <button class="go ready" data-flip bind:this={voiceBtn} onclick={voiceMode} {disabled} aria-label="Start a voice conversation"><Icon name="waveform" size={20} stroke={2.4} /></button>
        {#if voiceTip && !disabled && !coachSeen(VOICE_TIP)}
          <CoachMark id={VOICE_TIP} title="Talk it through" body="Tap for a hands-free Live conversation. Hold the mic to dictate one message." icon="waveform" anchor={voiceBtn} action="Try It" onaction={voiceMode} delay={1400} />
        {/if}
      {:else}
        <button class="go" data-flip class:ready={canSend} onclick={send} disabled={!canSend} aria-label={commandMode ? 'Run' : 'Send'}>
          <Icon name="arrow-up" size={20} stroke={2.8} />
        </button>
      {/if}
    {/if}
  </div>
</div>

<style>
  .composer {
    position: relative;
    display: flex;
    flex-direction: column;
    /* bottom-anchored content: while the height eases, the toolbar stays put and the top reveals */
    justify-content: flex-end;
    border-radius: 26px;
    border: 0.5px solid var(--separator);
    background: var(--material-thick);
    -webkit-backdrop-filter: blur(24px) saturate(1.8);
    backdrop-filter: blur(24px) saturate(1.8);
    box-shadow: 0 8px 30px oklch(0 0 0 / 0.18);
    transition:
      border-color var(--dur-ui) var(--ease-out),
      box-shadow var(--dur-ui) var(--ease-out);
  }
  .composer:focus-within {
    border-color: var(--fill);
  }
  .composer.cmd {
    border: 1px solid color-mix(in oklch, var(--accent) 70%, transparent);
    box-shadow:
      0 0 0 3px color-mix(in oklch, var(--accent) 14%, transparent),
      0 8px 30px oklch(0 0 0 / 0.18);
  }
  .composer.listening {
    border-color: color-mix(in oklch, var(--accent) 45%, transparent);
  }
  .composer.armed {
    border-color: color-mix(in oklch, var(--bad) 65%, transparent);
  }
  .composer.disabled {
    opacity: 0.7;
  }


  /* listening header: ● Listening…   0:07 */
  .vhead {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 11px 16px 0;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    overflow: hidden;
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--bad);
    animation: rec-pulse 1.6s var(--ease-in-out) infinite;
  }
  /* a gentle breath, not a blink */
  @keyframes rec-pulse {
    0%,
    100% {
      opacity: 1;
      transform: scale(1);
    }
    50% {
      opacity: 0.55;
      transform: scale(0.82);
    }
  }
  .armed .vhead,
  .armed .state {
    color: var(--bad);
  }
  .slide {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    color: var(--label-3);
    font-weight: var(--w-medium);
    white-space: nowrap;
  }
  .time {
    min-width: 34px;
    text-align: right;
    font-variant-numeric: tabular-nums;
    color: var(--label);
    transition: color var(--dur-ui) var(--ease-out);
  }
  .time.warn {
    color: var(--warn);
  }
  .lim {
    color: var(--label-3);
  }
  .transcript {
    margin: 0;
    min-height: 46px;
    max-height: 168px;
    overflow-y: auto;
    padding: 8px 16px 4px;
    font-size: var(--fs-body);
    line-height: 1.35;
    scrollbar-width: none;
  }
  .fin {
    color: var(--label);
  }
  .int {
    color: var(--label-3);
    transition: color var(--dur-ui) var(--ease-out);
  }

  textarea {
    display: block;
    flex: 1 0 100%;
    width: 100%;
    min-width: 0;
    min-height: 46px;
    max-height: 168px;
    padding: 13px 10px 4px;
    border: 0;
    outline: none;
    resize: none;
    background: transparent;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    line-height: 1.35;
    overflow-y: auto;
    scrollbar-width: none;
  }
  textarea::placeholder {
    color: var(--label-3);
  }
  /* the field wraps onto its own line above the toolbar (two rows) */
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    padding: 0 6px 6px;
    min-height: 52px;
  }
  .listening .bar {
    padding-top: 4px;
  }
  /* resting: one row, [+] [field] [mic] [send] */
  .compact .bar {
    flex-wrap: nowrap;
    padding: 6px;
  }
  .compact textarea {
    flex: 1 1 0;
    min-height: 44px;
    padding: 11px 4px 10px;
  }
  .compact textarea::placeholder {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .compact .plus,
  .compact .auto {
    order: -1;
  }
  .compact .sp,
  .compact .auto:not(.on) {
    display: none;
  }
  .sp {
    flex: 1;
  }
  .ic {
    display: grid;
    place-items: center;
    flex: none;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--label-2);
    transition:
      transform var(--dur-press) var(--ease-out),
      background-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }
  .ic:active:not(:disabled) {
    transform: scale(0.88);
    background: var(--fill-3);
  }
  .ic:disabled,
  .auto:disabled {
    opacity: 0.35;
  }
  .plus {
    color: var(--label);
  }
  .mic {
    touch-action: none;
    -webkit-touch-callout: none;
    user-select: none;
    -webkit-user-select: none;
  }
  .bin.hot {
    background: color-mix(in oklch, var(--bad) 16%, transparent);
    color: var(--bad);
    transform: scale(1.08);
  }
  /* Auto-run toggle: a 44pt ⚡ icon button; when on, a small tinted "Auto-run" capsule */
  .auto {
    display: grid;
    place-items: center;
    flex: none;
    min-width: 44px;
    height: 44px;
    color: var(--label-2);
    -webkit-tap-highlight-color: transparent;
  }
  .auto-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    height: 32px;
    min-width: 32px;
    border-radius: var(--r-pill);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    transition:
      background-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out),
      transform var(--dur-spring-press) var(--spring-press);
  }
  .auto:active:not(:disabled) .auto-pill {
    transform: scale(0.9);
  }
  .auto.on {
    color: var(--accent);
  }
  .auto.on .auto-pill {
    padding: 0 11px 0 9px;
    background: var(--accent-soft);
  }
  .auto-label {
    animation: ao-fade-in var(--dur-fast) var(--ease-out) both;
  }
  /* narrow dock (tab bar minimized beside it): the capsule goes icon-only */
  @container dock (max-width: 340px) {
    .auto-label {
      display: none;
    }
    .auto.on .auto-pill {
      padding: 0;
      width: 32px;
    }
  }
  /* dictation: ■ stops and keeps the words in the field to edit (secondary); the filled ↑ sends now */
  .halt {
    position: relative;
    color: var(--label);
  }
  .halt::before {
    content: '';
    position: absolute;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: var(--fill-2);
  }
  .halt :global(svg) {
    position: relative;
  }
  .go {
    display: grid;
    place-items: center;
    flex: none;
    width: 38px;
    height: 38px;
    margin: 3px;
    border-radius: 50%;
    background: var(--fill);
    color: var(--label-3);
    position: relative;
    transition:
      background-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out),
      transform var(--dur-spring-press) var(--spring-press);
  }
  .go::after {
    content: '';
    position: absolute;
    inset: -3px;
    border-radius: 50%;
  }
  .go.ready,
  .listening .go {
    background: var(--accent);
    color: var(--on-accent);
  }
  .go:active:not(:disabled) {
    transform: scale(0.86);
  }
  .go.held {
    transform: scale(1.12);
    box-shadow: 0 0 0 6px color-mix(in oklch, var(--accent) 22%, transparent);
  }
  .armed .go.held {
    background: var(--fill);
    color: var(--label-3);
    box-shadow: none;
    transform: scale(0.94);
  }
  .go.stop {
    background: var(--label);
    color: var(--bg);
  }
  .sq {
    width: 12px;
    height: 12px;
    border-radius: 3px;
    background: var(--bg);
  }
  .wave {
    flex: 1;
    min-width: 0;
    padding: 0 6px;
  }

  .atts {
    display: flex;
    gap: 8px;
    padding: 10px 10px 0;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .att {
    position: relative;
    flex: none;
    animation: ao-rise-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .att-img {
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: 14px;
    overflow: hidden;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .att-img img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .att-img.loading {
    animation: ao-pulse 1.2s var(--ease-in-out) infinite;
  }
  .att-tag {
    position: absolute;
    left: 4px;
    right: 4px;
    bottom: 4px;
    padding: 1px 0;
    border-radius: 6px;
    background: var(--material-thick);
    color: var(--label);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    text-align: center;
  }

  /* context doc chip: [icon] Name / summary */
  .doc-card {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 64px;
    width: 196px;
    padding: 0 14px 0 10px;
    border-radius: 14px;
    background: var(--fill-2);
  }
  .doc-ic {
    display: grid;
    place-items: center;
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 9px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .doc-tx {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 1px;
  }
  .doc-name {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .doc-sum {
    font-size: var(--fs-caption1);
    color: var(--label-2);
    line-height: 1.25;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .att-x {
    position: absolute;
    top: -6px;
    right: -6px;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--label);
    color: var(--bg);
    border: 2px solid var(--bg);
  }
  /* bigger hit target without a bigger dot */
  .att-x::after {
    content: '';
    position: absolute;
    inset: -11px;
  }

  :global([data-motion='reduce']) .dot,
  :global([data-motion='reduce']) .att-img.loading,
  :global([data-motion='reduce']) .auto-label {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .dot {
      animation: none;
    }
  }
</style>
