<!--
  "Ask About This Song": a few chips picked for what's playing right now (more like it, the story
  behind it, and one sound fix that fits the moment — no sound, a voice app to keep up, a sleep
  timer late at night) plus a free-text field that also takes requests ("Play lo-fi on Spotify").
  Answers stream inline. Proposed actions are previewed (what changes and why) above confirmable
  chips — nothing changes until you tap one.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import type { IconName } from '$lib/ui/icons';
  import type { AskContext, ProposedAction } from '$lib/core/ai';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import type { AudioDevice } from '$lib/types/desktop';
  import AiAnswer from '../../everyday/AiAnswer.svelte';
  import type { NowPlaying, Session } from './types';

  interface Props {
    m: NowPlaying | null;
    sessions: Session[];
    output?: string | null;
    master?: { volume: number; muted: boolean } | null;
    devices?: AudioDevice[];
  }
  let { m, sessions, output = null, master = null, devices = [] }: Props = $props();

  const active = $derived(!!m?.active && !!m.title);
  const late = (() => {
    const h = new Date().getHours();
    return h >= 22 || h < 5;
  })();
  const music = $derived(sessions.find((s) => /spotify|music/i.test(`${s.name} ${s.app ?? ''}`)) ?? null);
  const silent = $derived(!!master?.muted || (master != null && master.volume < 0.05) || (!!music && (music.muted || music.volume < 0.05)));
  const voice = $derived(sessions.find((s) => /discord|teams|zoom|slack/i.test(`${s.name} ${s.app ?? ''}`) && !s.muted) ?? null);
  const short = (s: string) => (s.length > 22 ? s.slice(0, 20).trimEnd() + '…' : s);

  type Chip = { icon: IconName; label: string; q: string };
  /** two about the song + one sound helper that fits right now */
  const chips = $derived.by<Chip[]>(() => {
    const sound: Chip = silent
      ? { icon: 'volume-mute', label: 'Fix no sound', q: "I can't hear anything — fix my sound" }
      : voice
        ? { icon: 'sliders', label: `Keep ${voice.name} up`, q: `Turn down everything except ${voice.name}` }
        : late
          ? { icon: 'moon', label: 'Sleep timer · 30 min', q: 'Set a sleep timer for 30 minutes' }
          : { icon: 'phone', label: 'Pause during calls', q: 'Pause media when I start a call' };
    if (!active || !m) return [{ icon: 'play', label: 'Play lo-fi on Spotify', q: 'Play lo-fi on Spotify' }, sound, { icon: 'music', label: 'A playlist for focus', q: 'Make a playlist for deep focus' }];
    return [
      { icon: 'music', label: `More like “${short(m.title ?? '')}”`, q: `Play more like “${m.title}” by ${m.artist}` },
      { icon: 'sparkle', label: 'The story behind it', q: `What's the story behind “${m.title}” by ${m.artist}?` },
      sound,
    ];
  });

  let question = $state<string | null>(null);
  let nonce = $state(0);
  let draft = $state('');
  let proposed = $state<ProposedAction[]>([]);
  let status = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  let input = $state<HTMLInputElement>();
  let section = $state<HTMLElement>();

  const context = $derived<AskContext>({
    topic: 'media.assist',
    title: active ? 'Ask About This Song' : 'Ask About Your Sound',
    data: {
      track: active && m ? { title: m.title, artist: m.artist, album: m.album, app: m.app, playing: m.playing } : null,
      sessions: sessions.map(({ id, name, app, volume, muted }) => ({ id, name, app, volume, muted })),
      master,
      output,
      devices: devices.map(({ id, name, default: d }) => ({ id, name, default: d })),
    },
  });

  export function go(q: string) {
    const t = q.trim();
    if (!t) return;
    haptic('light');
    proposed = [];
    status = {};
    question = t;
    nonce = Date.now();
    draft = '';
    input?.blur();
  }
  /** header sparkle: bring the section into view and start typing */
  export function focus() {
    section?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    setTimeout(() => input?.focus({ preventScroll: true }), 320);
  }

  const ICON: [RegExp, IconName][] = [
    [/^media\.queue/, 'plus'],
    [/^media\.play/, 'play'],
    [/^media\.sleep/, 'moon'],
    [/^media\./, 'music'],
    [/^audio\.set_device|^audio\.auto_switch|^audio\.route/, 'airplay'],
    [/^audio\.mute|^audio\.set_volume/, 'speaker-wave'],
    [/^audio\./, 'sliders'],
    [/^automations\./, 'automation'],
  ];
  const iconFor = (a: string): IconName => ICON.find(([re]) => re.test(a))?.[1] ?? 'wand';

  function ran(a: ProposedAction) {
    haptic('success');
    const msg: Record<string, string> = {
      'media.queue_add': 'Added to Up Next',
      'media.play_search': 'Queued to play next',
      'media.sleep_timer': 'Sleep timer set',
      'audio.auto_switch': 'Auto-switch turned on',
      'automations.create': 'Automation created — review it in Automations',
    };
    toast.success(msg[a.action] ?? a.title, { icon: iconFor(a.action) });
  }
  const pending = $derived(proposed.filter((a) => status[a.id] !== 'ok').length);
</script>

<section class="assist" bind:this={section} aria-labelledby="np-ask-hd">
  <h3 class="hd" id="np-ask-hd">
    <span class="hi"><Icon name="sparkle" size={16} stroke={2.2} /></span>
    {active ? 'Ask About This Song' : 'Ask About Your Sound'}
  </h3>
  <div class="chips" role="list">
    {#each chips as c (c.q)}
      <div role="listitem" class="snap">
        <Pressable class="chip" haptic={false} onclick={() => go(c.q)} label={c.q}>
          <Icon name={c.icon} size={15} stroke={2.1} />
          <span>{c.label}</span>
        </Pressable>
      </div>
    {/each}
  </div>
  <form class="field" onsubmit={(e) => (e.preventDefault(), go(draft))}>
    <Icon name="search" size={16} stroke={2.2} />
    <input bind:this={input} bind:value={draft} placeholder={active ? 'Ask, or “Play lo-fi on Spotify”' : 'Play something, or ask about your sound'} aria-label="Ask about this song, or ask to play something" enterkeyhint="send" autocomplete="off" />
    {#if draft.trim()}
      <button class="send" type="submit" aria-label="Ask"><Icon name="arrow-up" size={16} stroke={2.6} /></button>
    {/if}
  </form>
  {#if question}
    <div class="answer">
      <AiAnswer {context} {question} {nonce} onclose={() => ((question = null), (proposed = []))} onactions={(a) => (proposed = a)} onran={ran}>
        {#snippet footer()}
          {#if proposed.length}
            <div class="preview" aria-label="Proposed changes">
              <p class="pv-hd">{pending ? `${pending} change${pending === 1 ? '' : 's'} ready · nothing happens until you tap` : 'Done'}</p>
              {#each proposed as a (a.id)}
                <div class="pv" class:done={status[a.id] === 'ok'}>
                  <span class="pv-i"><Icon name={status[a.id] === 'ok' ? 'check' : iconFor(a.action)} size={14} stroke={2.3} /></span>
                  <span class="pv-t">
                    <span class="pv-title">{a.title}</span>
                    {#if a.reason}<span class="pv-why">{a.reason}</span>{/if}
                  </span>
                </div>
              {/each}
            </div>
            <ProposalChips actions={proposed} bind:status onran={ran} />
          {/if}
        {/snippet}
      </AiAnswer>
    </div>
  {/if}
</section>

<style>
  .assist {
    margin: var(--sp-2) 0 var(--sp-6);
  }
  .hd {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 var(--sp-3);
    padding: 0 var(--sp-1);
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.015em;
    color: var(--label);
  }
  .hi {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 8px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  /* overflow is intentional: chips snap, and the row fades out at the trailing edge */
  .chips {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin));
    padding: 2px var(--margin) var(--sp-3);
    scroll-padding-inline: var(--margin);
    scroll-snap-type: x mandatory;
    overscroll-behavior-x: contain;
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 40px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 40px), transparent);
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .snap {
    flex: none;
    scroll-snap-align: start;
  }
  .snap:last-child {
    margin-right: 28px;
  }
  .chips :global(.chip) {
    display: inline-flex !important;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 0 16px 0 14px;
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow: inset 0 0 0 0.5px var(--separator);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    white-space: nowrap;
  }
  .chips :global(.chip) :global(svg) {
    color: var(--accent);
  }
  .field {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    padding: 0 6px 0 14px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-3);
  }
  .field input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    outline: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    height: 44px;
  }
  .field input::placeholder {
    color: var(--label-3);
  }
  .send {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: 0;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
    animation: ao-fade-in 160ms var(--ease-out) both;
  }
  .answer {
    margin-top: var(--sp-3);
  }
  .preview {
    margin: var(--sp-3) 0 var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    border-radius: 12px;
    background: var(--fill-3);
  }
  .pv-hd {
    margin: 2px 0 6px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .pv {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 6px 0;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .pv + .pv {
    border-top: 0.5px solid var(--separator);
  }
  .pv.done {
    opacity: 0.55;
  }
  .pv-i {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    margin-top: 1px;
    border-radius: 7px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .pv.done .pv-i {
    background: color-mix(in srgb, var(--good) 18%, transparent);
    color: var(--good);
  }
  .pv-t {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .pv-title {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .pv-why {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  :global([data-motion='reduce']) .send {
    animation: none;
  }
</style>
