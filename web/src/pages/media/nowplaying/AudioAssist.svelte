<!--
  "Ask About This Song": a few chips picked for what's playing right now (more like it, the story
  behind it, and one sound fix that fits the moment — no sound, a voice app to keep up, a sleep
  timer late at night) plus a free-text field that also takes requests ("Play lo-fi on Spotify").
  Answers stream inline. Proposed actions are previewed as resolved changes against the current
  state ("Discord 70% → 40%", "Spotify → AirPods") above confirmable chips — nothing changes until
  you tap one. Chips track state: once a sleep timer runs, its chip reads "Sleep timer on · 23 min
  left" with a ✕ that cancels it, instead of offering to set another.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import type { IconName } from '$lib/ui/icons';
  import type { AskContext, ProposedAction } from '$lib/core/ai';
  import { toast } from '$lib/core/toast.svelte.js';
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
    /** minutes left on a running sleep timer (null = off) */
    sleepLeft?: number | null;
    /** cancel (null) or start a sleep timer */
    onsleep?: (minutes: number | null) => void;
  }
  let { m, sessions, output = null, master = null, devices = [], sleepLeft = null, onsleep }: Props = $props();

  const active = $derived(!!m?.active && !!m.title);
  const late = (() => {
    const h = new Date().getHours();
    return h >= 22 || h < 5;
  })();
  const music = $derived(sessions.find((s) => /spotify|music/i.test(`${s.name} ${s.app ?? ''}`)) ?? null);
  const silent = $derived(!!master?.muted || (master != null && master.volume < 0.05) || (!!music && (music.muted || music.volume < 0.05)));
  const voice = $derived(sessions.find((s) => /discord|teams|zoom|slack/i.test(`${s.name} ${s.app ?? ''}`) && !s.muted) ?? null);
  const short = (s: string, n = 14) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

  type Chip = { icon: IconName; label: string; q: string; state?: 'sleep' };
  /** two about the song + one sound helper that fits right now */
  const chips = $derived.by<Chip[]>(() => {
    const sound: Chip =
      sleepLeft != null
        ? { icon: 'moon', label: `Sleep timer on · ${sleepLeft} min left`, q: 'sleep-state', state: 'sleep' }
        : silent
      ? { icon: 'volume-mute', label: 'Fix no sound', q: "I can't hear anything — fix my sound" }
      : voice
        ? { icon: 'sliders', label: `Keep ${short(voice.name, 12)} up`, q: `Turn down everything except ${voice.name}` }
        : late
          ? { icon: 'moon', label: 'Sleep timer · 30 min', q: 'Set a sleep timer for 30 minutes' }
          : { icon: 'phone', label: 'Pause during calls', q: 'Pause media when I start a call' };
    if (!active || !m) return [{ icon: 'play', label: 'Play lo-fi on Spotify', q: 'Play lo-fi on Spotify' }, sound, { icon: 'music', label: 'A playlist for focus', q: 'Make a playlist for deep focus' }];
    return [
      { icon: 'music', label: `More like “${short(m.title ?? '', 20)}”`, q: `Play more like “${m.title}” by ${m.artist}` },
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

  // one horizontally scrolling chip row (Screen's AI rail): the edge fades only on the side that has more
  let chipRow = $state<HTMLDivElement>();
  let chipL = $state(false);
  let chipR = $state(false);
  function chipEdges() {
    if (!chipRow) return;
    chipL = chipRow.scrollLeft > 4;
    chipR = chipRow.scrollLeft + chipRow.clientWidth < chipRow.scrollWidth - 4;
  }
  $effect(() => {
    void chips.map((c) => c.label).join();
    if (!chipRow) return;
    requestAnimationFrame(chipEdges);
    const ro = new ResizeObserver(chipEdges);
    ro.observe(chipRow);
    return () => ro.disconnect();
  });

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

  // ---------------------------------------------------------------- resolved preview
  // Each proposal resolved against what's true right now: subject, from → to.
  const pct = (v: unknown) => `${Math.round(Number(v) * 100)}%`;
  const dev = (id: unknown) => devices.find((d) => d.id === id);
  const devName = (id: unknown) => {
    const d = dev(id);
    return d ? d.name.replace(/\s*\(.*\)$/, '') : 'System default';
  };
  type Diff = { subject: string; from?: string; to: string };
  function diffOf(a: ProposedAction): Diff | null {
    const g = (a.args ?? {}) as Record<string, unknown>;
    const s = sessions.find((x) => x.id === g.id);
    switch (a.action) {
      case 'audio.set_app_volume': {
        if (!s) return null;
        const to = g.muted === true ? 'Muted' : g.volume != null ? pct(g.volume) : s.muted && g.muted === false ? pct(s.volume) : null;
        return to ? { subject: s.name, from: s.muted ? 'Muted' : pct(s.volume), to } : null;
      }
      case 'audio.route_app':
        return s ? { subject: s.name, from: devName((s as { output?: string | null }).output ?? devices.find((d) => d.default)?.id), to: g.device_id ? devName(g.device_id) : 'System default' } : null;
      case 'audio.set_device':
        return { subject: 'Output', from: output ?? undefined, to: devName(g.id) };
      case 'audio.set_volume':
        return { subject: 'Volume', from: master ? (master.muted ? 'Muted' : pct(master.volume)) : undefined, to: pct(g.value) };
      case 'audio.mute':
        return { subject: 'Volume', from: master ? pct(master.volume) : undefined, to: g.muted === false ? 'On' : 'Muted' };
      case 'media.sleep_timer':
        return { subject: 'Sleep timer', from: sleepLeft != null ? `${sleepLeft} min left` : 'Off', to: g.minutes ? `${g.minutes} min` : 'Off' };
      default:
        return null;
    }
  }
  const diffs = $derived(proposed.map((a) => ({ a, d: diffOf(a) })));
  /** "Discord → 40% · Spotify → AirPods": the whole request at a glance */
  const summary = $derived(
    diffs
      .filter((x) => x.d && status[x.a.id] !== 'ok')
      .map((x) => `${x.d!.subject} → ${x.d!.to}`)
      .join(' · '),
  );
</script>

<section class="assist" bind:this={section} aria-labelledby="np-ask-hd">
  <h3 class="hd t-eyebrow" id="np-ask-hd">{active ? 'Ask About This Song' : 'Ask About Your Sound'}</h3>
  <div class="chips" role="list" aria-label="Suggestions" bind:this={chipRow} onscroll={chipEdges} style:--fl={chipL ? '28px' : '0px'} style:--fr={chipR ? '32px' : '0px'}>
    {#each chips as c (c.q)}
      <div role="listitem" class="snap">
        {#if c.state === 'sleep'}
          <!-- live state, not a suggestion: the ✕ turns the running timer off -->
          <div class="chip state">
            <Icon name={c.icon} size={15} stroke={2.1} />
            <span class="num">{c.label}</span>
            <Pressable class="chip-x" label="Turn off sleep timer" haptic="tick" onclick={() => onsleep?.(null)}>
              <span class="xd"><Icon name="close" size={10} stroke={2.8} /></span>
            </Pressable>
          </div>
        {:else}
          <Pressable class="chip" haptic={false} onclick={() => go(c.q)} label={c.q}>
            <Icon name={c.icon} size={15} stroke={2.1} />
            <span>{c.label}</span>
          </Pressable>
        {/if}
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
              {#if summary}<p class="pv-sum">{summary}</p>{/if}
              {#each diffs as { a, d } (a.id)}
                <div class="pv" class:done={status[a.id] === 'ok'}>
                  <span class="pv-i"><Icon name={status[a.id] === 'ok' ? 'check' : iconFor(a.action)} size={14} stroke={2.3} /></span>
                  <span class="pv-t">
                    {#if d}
                      <span class="pv-title">
                        <span class="pv-sub">{d.subject}</span>
                        <span class="pv-diff num">
                          {#if d.from && d.from !== d.to}<span class="pv-from">{d.from}</span><Icon name="chevron-right" size={11} stroke={2.6} />{/if}
                          <span class="pv-to">{d.to}</span>
                        </span>
                      </span>
                    {:else}
                      <span class="pv-title">{a.title}</span>
                    {/if}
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
    margin: 0 0 var(--sp-6);
  }
  /* same header type as the mixer's ListGroup sections above (Sound Profiles, Apps) */
  .hd {
    margin: 0;
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  /* one scrolling row (same rail as Screen's AI chips): bleeds into the side margins and fades out
     at whichever edge still has more */
  .chips {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin)) var(--sp-3);
    padding: 0 var(--margin);
    scroll-padding-inline: var(--margin);
    --fl: 0px;
    --fr: 0px;
    -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
    mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .snap {
    flex: none;
  }
  .chips :global(.chip) {
    display: inline-flex !important;
    align-items: center;
    gap: 7px;
    max-width: 100%;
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
  /* a running state rather than a suggestion: tinted, with its own ✕ (44pt target, 22pt disc) */
  .chip.state {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 0 0 0 14px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    white-space: nowrap;
  }
  .chip.state > :global(svg) {
    color: var(--accent);
  }
  .chip.state :global(.chip-x) {
    display: grid !important;
    place-items: center;
    width: 40px;
    height: 44px;
    margin-left: -4px;
    border-radius: 50%;
  }
  .xd {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--accent) 22%, transparent);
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
  .pv-sum {
    margin: 0 0 4px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .pv-title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .pv-diff {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 1px 7px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--label) 8%, transparent);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .pv-from {
    color: var(--label-3);
  }
  .pv-to {
    color: var(--label);
  }
  .pv.done .pv-from,
  .pv.done .pv-diff :global(svg) {
    display: none;
  }
  .pv-why {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  :global([data-motion='reduce']) .send {
    animation: none;
  }
</style>
