<!--
  Now Playing assistant: one-tap, actionable prompts about what's playing and the PC's sound
  (queue similar music, build a playlist, rebalance the mixer in plain words, set up "pause on calls")
  plus a free-text field. Answers stream inline; any actions the model proposes appear as
  confirmable chips (ProposalChips via AiAnswer) — nothing changes until you tap one.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import type { IconName } from '$lib/ui/icons';
  import type { AskContext, ProposedAction } from '$lib/core/ai';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import AiAnswer from '../../everyday/AiAnswer.svelte';
  import type { NowPlaying, Session } from './types';

  interface Props {
    m: NowPlaying | null;
    sessions: Session[];
    output?: string | null;
  }
  let { m, sessions, output = null }: Props = $props();

  const mood = (() => {
    const h = new Date().getHours();
    if (h >= 21 || h < 4) return 'a late-night drive';
    if (h < 11) return 'a slow morning';
    if (h < 17) return 'deep focus';
    return 'winding down';
  })();
  const voice = $derived(sessions.find((s) => /discord|teams|zoom|slack/i.test(`${s.name} ${s.app ?? ''}`))?.name ?? sessions.find((s) => !/spotify|system/i.test(s.id))?.name ?? null);

  const prompts = $derived(
    [
      m?.active ? { icon: 'music' as IconName, q: 'Play something like this' } : null,
      { icon: 'sparkle' as IconName, q: `Make a playlist for ${mood}` },
      voice ? { icon: 'sliders' as IconName, q: `Turn down everything except ${voice}` } : null,
      { icon: 'phone' as IconName, q: 'Pause media when I start a call' },
    ].filter((p): p is { icon: IconName; q: string } => !!p),
  );

  let question = $state<string | null>(null);
  let nonce = $state(0);
  let draft = $state('');

  const context = $derived<AskContext>({
    topic: 'media.assist',
    title: 'Now Playing',
    data: {
      track: m?.active ? { title: m.title, artist: m.artist, album: m.album, app: m.app, playing: m.playing } : null,
      sessions: sessions.map(({ id, name, volume, muted }) => ({ id, name, volume, muted })),
      output,
    },
  });

  function go(q: string) {
    const t = q.trim();
    if (!t) return;
    haptic('light');
    question = t;
    nonce = Date.now();
    draft = '';
  }
  function ran(a: ProposedAction) {
    if (a.action === 'media.queue_add') toast.success('Added to Up Next', { icon: 'music' });
    else if (a.action === 'automations.create') toast.success('Automation created — review it in Automations', { icon: 'automation' });
  }
</script>

<section class="assist" aria-label="Ask about your music and sound">
  <h3 class="t-eyebrow hd">Ask</h3>
  <div class="chips">
    {#each prompts as p (p.q)}
      <Pressable class="chip" haptic={false} onclick={() => go(p.q)} label={p.q}>
        <Icon name={p.icon} size={15} stroke={2.1} />
        <span>{p.q}</span>
      </Pressable>
    {/each}
  </div>
  <form class="field" onsubmit={(e) => (e.preventDefault(), go(draft))}>
    <Icon name="sparkle" size={16} stroke={2} />
    <input bind:value={draft} placeholder="Ask about this song or your sound…" aria-label="Ask about this song or your sound" enterkeyhint="send" autocomplete="off" />
    {#if draft.trim()}
      <button class="send" type="submit" aria-label="Ask"><Icon name="arrow-up" size={16} stroke={2.6} /></button>
    {/if}
  </form>
  {#if question}
    <div class="answer">
      <AiAnswer {context} {question} {nonce} onclose={() => (question = null)} onran={ran} />
    </div>
  {/if}
</section>

<style>
  .assist {
    margin: 0 0 var(--sp-6);
  }
  .hd {
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .chips {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin));
    padding: 2px var(--margin) var(--sp-3);
    scroll-padding-inline: var(--margin);
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chips :global(.chip) {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 40px;
    padding: 0 14px;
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
</style>
