<!--
  Sound alerts: the PC watches its own microphone on-device for a few household sounds and pushes
  a notification to this phone (GET/PUT /mic/alerts). This runs on the agent whether or not anyone
  is listening; sounds heard while you listen also show up live (row badge + caption pill).
  Two inset groups: "Sound Alerts" (push to this phone) and "Listen For" (one switch per sound).
  A sound heard in the last day shows "Heard 27 min ago ▸" under its name; the whole subtitle
  line (44 pt tall, full width up to the switch) opens that moment on the camera — the motion clip
  if one was recorded, otherwise the footage scrubber at that time. One play.rectangle glyph either
  way. `footnote` (the page's "only while this page is open" note) joins the group footer so the
  page ends with a single, left-aligned footnote.
--><script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { ago } from '$lib/core/format';
  import { caps } from '$lib/core/session.svelte.js';
  import type { SoundAlerts, LiveCaptions } from './stores.svelte.js';
  import { SOUNDS, type SoundKind } from './types';
  import SoundGlyph from './SoundGlyph.svelte';
  import { PLAY_RECT } from './glyphs';
  import { findClip, openMoment } from './moment';

  interface Props {
    alerts: SoundAlerts;
    captions: LiveCaptions;
    /** extra page note appended to the group footer */
    footnote?: string;
  }
  let { alerts, captions, footnote = '' }: Props = $props();

  const privacy = 'Recognised on your PC — audio never leaves it and nothing is recorded. Works whether or not anyone is listening.';
  const foot = $derived(footnote ? `${privacy} ${footnote}` : privacy);

  const canCam = $derived(!caps.known || caps.has('camera'));

  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 15000);
    return () => clearInterval(t);
  });

  // badge the row of the sound that was just heard live
  let flash = $state<string | null>(null);
  $effect(() => {
    const s = captions.lastSound;
    if (!s) return;
    flash = s.kind;
    now = Date.now();
    const t = setTimeout(() => (flash = null), 6000);
    return () => clearTimeout(t);
  });

  const recentHit = (k: SoundKind) => {
    const l = alerts.last(k);
    return l && now - l.ts < 24 * 3600_000 ? l : null;
  };

  // which recent hits the camera recorded a clip of (so the link can say so)
  let clips = $state<Record<number, boolean>>({});
  $effect(() => {
    if (!canCam || alerts.status !== 'ok') return;
    const want = SOUNDS.map((s) => recentHit(s.kind)?.ts).filter((t): t is number => !!t && clips[t] === undefined);
    if (!want.length) return;
    const ctl = new AbortController();
    void Promise.all(want.map(async (ts) => [ts, !!(await findClip(ts, ctl.signal))] as const)).then((r) => {
      if (!ctl.signal.aborted) clips = { ...clips, ...Object.fromEntries(r) };
    });
    return () => ctl.abort();
  });

  let opening = $state<number | null>(null);
  async function open(ts: number) {
    if (opening) return;
    opening = ts;
    try {
      await openMoment(ts);
    } finally {
      opening = null;
    }
  }
</script>

<ListGroup header="Sound Alerts" class="tb-group" footer={alerts.status === 'error' ? footnote || undefined : undefined}>
  {#if alerts.status === 'loading'}
    <div class="sk" aria-hidden="true"><Skeleton w={30} h={30} r="8px" delay={0} /><span class="skt"><Skeleton w="46%" h={15} delay={0} /><Skeleton w="34%" h={12} delay={0} /></span><Skeleton w={51} h={31} r="16px" delay={0} /></div>
  {:else if alerts.status === 'error'}
    <div class="err">
      <span>Couldn't load your alert settings.</span>
      <Button size="sm" variant="gray" icon="refresh" onclick={() => alerts.load()}>Retry</Button>
    </div>
  {:else}
    <ListRow title="Notify This Phone" subtitle="Even when AlwaysOn is closed" icon="bell-ring" iconTint="bad">
      {#snippet accessory()}
        <Switch checked={alerts.push} label="Push notifications for sound alerts" tint="good" onchange={(c) => alerts.setPush(c)} />
      {/snippet}
    </ListRow>
  {/if}
</ListGroup>

{#if alerts.status !== 'error'}
  <ListGroup header="Listen For" footer={foot} class="tb-group">
    {#if alerts.status === 'loading'}
      {#each [0, 1, 2, 3] as i (i)}
        <div class="sk" aria-hidden="true"><Skeleton w={30} h={30} r="8px" delay={0} /><span class="skt"><Skeleton w="42%" h={15} delay={0} /><Skeleton w="30%" h={12} delay={0} /></span><Skeleton w={51} h={31} r="16px" delay={0} /></div>
      {/each}
    {:else}
      {#each SOUNDS as s (s.kind)}
        {@const hit = recentHit(s.kind)}
        {@const clip = hit ? clips[hit.ts] : false}
        <div class="srow">
          <span class="chip tint-{s.tint}"><SoundGlyph kind={s.kind} /></span>
          <span class="main">
            <span class="text">
              <span class="title">{s.label}</span>
              {#if hit && canCam}
                <Pressable
                  class="tb-heard"
                  feedback="none"
                  label="Heard {ago(hit.ts, now)} — {clip ? 'watch the camera clip' : 'see that moment on the camera'}"
                  disabled={opening === hit.ts}
                  onclick={() => open(hit.ts)}
                >
                  <span>Heard {ago(hit.ts, now)}</span><svg class="pr" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{@html PLAY_RECT}</svg>
                </Pressable>
              {:else}
                <span class="sub">{hit ? `Heard ${ago(hit.ts, now)}` : s.hint}</span>
              {/if}
            </span>
            {#if flash === s.kind}<span class="now">Just now</span>{/if}
            <Switch checked={alerts.on(s.kind)} label="Alert for {s.label.toLowerCase()}" tint="good" onchange={(c) => alerts.toggle(s.kind, c)} />
          </span>
        </div>
      {/each}
    {/if}
  </ListGroup>
{/if}

<style>
  /* the page column spaces its sections; drop the group's own bottom margin */
  :global(.group.tb-group) {
    margin: 0;
  }
  .sk {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: var(--row-h);
    padding: 8px var(--sp-4);
  }
  .skt {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .err {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: var(--row-h);
    padding: 8px var(--sp-4);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .err span {
    flex: 1;
  }

  /* a ListRow look-alike whose subtitle can be a link next to the switch */
  .srow {
    display: flex;
    align-items: center;
    min-height: var(--row-h);
    padding-left: var(--sp-4);
  }
  .chip {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    color: #fff;
  }
  .tint-accent { background: var(--accent); color: var(--on-accent); }
  .tint-good { background: oklch(0.68 0.16 150); }
  .tint-warn { background: oklch(0.74 0.15 70); }
  .tint-bad { background: oklch(0.63 0.2 25); }
  .tint-cool { background: oklch(0.64 0.13 235); }
  .tint-neutral { background: oklch(0.56 0.012 var(--hue)); }
  .main {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: var(--row-h);
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-left: var(--sp-3);
    padding: 10px var(--sp-4) 10px 0;
  }
  .srow + .srow .main::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .text {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
  }
  .title {
    max-width: 100%;
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sub {
    max-width: 100%;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .text :global(.tb-heard) {
    position: static;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    border-radius: 6px;
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium);
    white-space: nowrap;
    transition: opacity 120ms;
  }
  .text :global(.tb-heard span) {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pr {
    flex: none;
  }
  /* the whole subtitle line is the target: 44 pt tall (into the row's padding and over the title),
     the full width of the text column up to the badge / switch */
  .text :global(.tb-heard)::after {
    content: '';
    position: absolute;
    left: -6px;
    right: 0;
    bottom: -10px;
    height: 44px;
    border-radius: 8px;
  }
  .text :global(.tb-heard:active)::after {
    background: var(--fill-4, var(--fill-3));
  }
  .now {
    flex: none;
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 8px;
    border-radius: var(--r-pill);
    background: var(--warn-bg);
    color: var(--warn);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    animation: ao-pulse 1.2s ease-in-out 3;
  }
  @media (prefers-reduced-motion: reduce) {
    .now {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .now {
    animation: none;
  }
</style>
