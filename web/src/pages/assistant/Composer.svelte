<!--
  Chat composer (ChatGPT/Gemini style): attachment thumbnails, auto-growing field, and a bottom row
  with [+] attach, Command-mode chip, mic (dictation with a live waveform) and send / stop.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { tick } from 'svelte';
  import Waveform from './Waveform.svelte';
  import { Dictation, canDictate } from './speech';
  import type { Attachment } from './store.svelte';

  interface Props {
    text?: string;
    atts?: Attachment[];
    busy?: boolean;
    disabled?: boolean;
    commandMode?: boolean;
    placeholder?: string;
    /** attachment kinds being captured right now (shows a spinner tile) */
    capturing?: string | null;
    onsend: () => void;
    onstop: () => void;
    onattach: () => void;
    oncommand?: (on: boolean) => void;
    onimage?: (src: string) => void;
    /** demo/screenshot: show the listening state with a synthetic level */
    demoVoice?: boolean;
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
    demoVoice = false,
  }: Props = $props();

  let field = $state<HTMLTextAreaElement>();
  let listening = $state(false);
  let dictation: Dictation | null = null;
  let before = '';
  let demoT = 0;

  const canSend = $derived(!disabled && !busy && (!!text.trim() || atts.length > 0) && !listening);
  const hint = $derived(placeholder ?? (commandMode ? 'Tell your PC what to do' : 'Ask anything'));

  export function focus() {
    field?.focus();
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

  async function startVoice() {
    if (disabled) return;
    if (!canDictate()) {
      toast.show('Voice input isn’t available in this browser. Tap the mic on your keyboard to dictate.', { icon: 'mic-off', duration: 4200 });
      field?.focus();
      return;
    }
    haptic('medium');
    before = text.trim();
    dictation = new Dictation({
      onText: (t) => (text = t),
      onEnd: (t) => {
        listening = false;
        dictation = null;
        text = t;
        haptic('tick');
        void tick().then(() => field?.focus());
      },
      onError: (msg) => {
        listening = false;
        dictation?.cancel();
        dictation = null;
        toast.error(msg);
      },
    });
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
      text = before;
      haptic('tick');
    } else dictation.stop();
  }

  $effect(() => {
    if (demoVoice) {
      listening = true;
      text = 'Is it safe to install the Windows update tonight while the miner';
    }
  });

  const level = () => {
    if (dictation) return dictation.level;
    demoT += 1;
    return 0.15 + 0.7 * Math.abs(Math.sin(demoT / 3.1) * Math.sin(demoT / 1.7));
  };

  function removeAtt(id: string) {
    haptic('tick');
    atts = atts.filter((a) => a.id !== id);
  }

  const attLabel = (k: string) => (k === 'screen' ? 'Screen' : k === 'camera' ? 'PC camera' : 'Photo');
</script>

<div class="composer material" class:listening class:cmd={commandMode} class:disabled>
  {#if atts.length || capturing}
    <div class="atts" role="list" aria-label="Attachments">
      {#each atts as a (a.id)}
        <div class="att" role="listitem">
          {#if a.thumb}
            <button class="att-img" onclick={() => onimage?.(a.data ?? a.thumb!)} aria-label="Preview {attLabel(a.kind)}"><img src={a.thumb} alt="" /></button>
          {:else}
            <span class="att-img ph"><Icon name={a.kind === 'camera' ? 'camera' : a.kind === 'screen' ? 'screen' : 'image'} size={22} /></span>
          {/if}
          {#if a.kind !== 'image'}<span class="att-tag">{attLabel(a.kind)}</span>{/if}
          <button class="att-x" onclick={() => removeAtt(a.id)} aria-label="Remove {attLabel(a.kind)}"><Icon name="close" size={12} stroke={3} /></button>
        </div>
      {/each}
      {#if capturing}
        <div class="att" role="listitem" aria-label="Capturing {attLabel(capturing)}">
          <span class="att-img ph loading"><Icon name={capturing === 'camera' ? 'camera' : capturing === 'screen' ? 'screen' : 'image'} size={22} /></span>
        </div>
      {/if}
    </div>
  {/if}

  <textarea
    bind:this={field}
    bind:value={text}
    rows="1"
    placeholder={listening ? 'Listening…' : hint}
    aria-label={hint}
    enterkeyhint={fine ? 'send' : 'enter'}
    autocomplete="off"
    spellcheck="true"
    {disabled}
    readonly={listening}
    onkeydown={keydown}
    oninput={grow}
  ></textarea>

  <div class="bar">
    {#if listening}
      <button class="ic" onclick={() => stopVoice(true)} aria-label="Cancel dictation"><Icon name="close" size={20} stroke={2.2} /></button>
      <div class="wave"><Waveform {level} /></div>
      <button class="go" onclick={() => stopVoice(false)} aria-label="Finish dictation"><Icon name="check" size={20} stroke={2.8} /></button>
    {:else}
      <button class="ic plus" onclick={() => { haptic('tick'); onattach(); }} disabled={disabled || atts.length >= 4} aria-label="Add attachment"><Icon name="plus" size={22} stroke={2.2} /></button>
      <button
        class="chip"
        class:on={commandMode}
        onclick={() => { haptic('select'); oncommand?.(!commandMode); }}
        aria-pressed={commandMode}
        {disabled}
      >
        <Icon name="command" size={15} stroke={2.2} />Command
      </button>
      <span class="sp"></span>
      <button class="ic" onclick={startVoice} {disabled} aria-label="Dictate"><Icon name="mic" size={21} /></button>
      {#if busy}
        <button class="go stop" onclick={onstop} aria-label="Stop generating"><span class="sq"></span></button>
      {:else}
        <button class="go" class:ready={canSend} onclick={send} disabled={!canSend} aria-label={commandMode ? 'Run command' : 'Send'}>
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
    border-radius: 26px;
    border: 0.5px solid var(--separator);
    box-shadow: 0 8px 30px oklch(0 0 0 / 0.18);
    transition:
      border-color var(--dur-ui) var(--ease-out),
      box-shadow var(--dur-ui) var(--ease-out);
  }
  .composer:focus-within {
    border-color: var(--fill);
  }
  .composer.cmd {
    border-color: color-mix(in oklch, var(--accent) 55%, transparent);
  }
  .composer.disabled {
    opacity: 0.7;
  }
  textarea {
    display: block;
    width: 100%;
    min-height: 46px;
    max-height: 168px;
    padding: 13px 16px 4px;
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
  .listening textarea {
    color: var(--label-2);
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 6px 6px;
    min-height: 52px;
  }
  .sp {
    flex: 1;
  }
  .ic {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--label-2);
    transition: transform var(--dur-press) var(--ease-out);
  }
  .ic:active:not(:disabled) {
    transform: scale(0.88);
    background: var(--fill-3);
  }
  .ic:disabled,
  .chip:disabled {
    opacity: 0.35;
  }
  .plus {
    color: var(--label);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    border: 0.5px solid var(--separator);
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    transition:
      background-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out),
      transform var(--dur-press) var(--ease-out);
  }
  .chip:active {
    transform: scale(0.94);
  }
  .chip.on {
    background: var(--accent-soft);
    border-color: transparent;
    color: var(--accent);
  }
  .go {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    margin: 3px;
    border-radius: 50%;
    background: var(--fill);
    color: var(--label-3);
    transition:
      background-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out),
      transform var(--dur-spring-press) var(--spring-press);
  }
  .go.ready,
  .listening .go {
    background: var(--accent);
    color: var(--on-accent);
  }
  .go:active:not(:disabled) {
    transform: scale(0.86);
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
    padding: 0 8px;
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
</style>
