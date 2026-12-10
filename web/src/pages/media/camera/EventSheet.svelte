<!--
  One camera event: inline clip playback (play / pause / scrub), what was detected, when and for how long,
  and the AI summary. Toolbar: Share (the clip when the PC has it as a file, else the keyframe) and
  Delete (confirm, then a 5 s Undo). "Show on Timeline" jumps the live view's scrubber to this moment.
    <EventSheet bind:open {ev} {footage} event={sel} canAi onask={(blob, q) => …} onjump={(ts) => …} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api } from '$lib/core/api';
  import { timeOfDay, dayDate } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { shareImage } from '../stream.svelte.js';
  import KindIcon from './KindIcon.svelte';
  import ClipPlayer from './ClipPlayer.svelte';
  import type { CameraEvents } from './events.svelte.js';
  import type { Footage } from './footage.svelte.js';
  import type { CameraEvent } from './types';

  interface Props {
    open: boolean;
    ev: CameraEvents;
    footage: Footage;
    event: CameraEvent | null;
    canAi: boolean;
    onask: (blob: Blob | null, prompt: string) => void;
    /** scrub the live view to this moment */
    onjump?: (ts: number) => void;
  }
  let { open = $bindable(), ev, footage, event, canAi, onask, onjump }: Props = $props();

  const KIND = { person: 'Person', pet: 'Pet', motion: 'Motion' } as const;
  const src = $derived(event ? (ev.thumb(event, 960) ?? ev.thumbs[`${event.id}@320`] ?? null) : null);
  let sharing = $state(false);
  let confirming = $state(false);

  $effect(() => {
    void event;
    confirming = false;
  });

  const fileBase = (e: CameraEvent) => `Camera ${new Date(e.ts).toISOString().slice(0, 10)} ${timeOfDay(e.ts).replace(/[:\s]/g, '')}`;

  async function share() {
    if (!event || sharing) return;
    haptic('light');
    sharing = true;
    try {
      let blob: Blob | null = null;
      let name = `${fileBase(event)}.jpg`;
      if (event.clip_url) {
        blob = await api
          .get<Response>(event.clip_url, { raw: true, retries: 0 })
          .then((r) => r.blob())
          .catch(() => null);
        if (blob) name = `${fileBase(event)}.mp4`;
      }
      blob ??= await ev.blob(event);
      if (!blob) return toast.error("Couldn't load this clip");
      const r = await shareImage(blob, name);
      if (r === 'downloaded') toast.success('Saved to Downloads', { icon: 'download' });
    } finally {
      sharing = false;
    }
  }
  function del() {
    if (!event) return;
    const e = event;
    confirming = false;
    open = false;
    ev.remove(e);
  }
  async function ask() {
    if (!event) return;
    const b = await ev.blob(event);
    onask(b, event.kind === 'person' ? `Who is this, and what were they doing at ${timeOfDay(event.ts)}?` : `What happened at ${timeOfDay(event.ts)}?`);
  }
  function jump() {
    if (!event || !onjump) return;
    haptic('light');
    open = false;
    onjump(event.ts);
  }
  const lasted = (s: number) => (s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
</script>

<Sheet bind:open title={event?.label ?? (event ? KIND[event.kind] : 'Event')} subtitle={event ? `${dayDate(event.ts)} at ${timeOfDay(event.ts)}` : undefined}>
  {#snippet trailing()}
    {#if event}
      <Button round size="sm" variant="gray" icon="share" label={event.clip_url ? 'Share clip' : 'Share keyframe'} loading={sharing} onclick={share} />
      <Button round size="sm" variant="gray" icon="trash" label="Delete clip" class="tb-del" haptic="warning" onclick={() => (confirming = !confirming)} />
    {/if}
  {/snippet}
  {#if event}
    <div class="body">
      {#if confirming}
        <div class="confirm" role="alertdialog" aria-label="Delete this clip?">
          <p><strong>Delete this clip?</strong> It's removed from your PC's recordings. You can undo for a few seconds.</p>
          <div class="c-btns">
            <Button variant="gray" full onclick={() => (confirming = false)}>Cancel</Button>
            <Button variant="destructive" full icon="trash" onclick={del}>Delete Clip</Button>
          </div>
        </div>
      {/if}

      <ClipPlayer {footage} {event} poster={src} active={open} />

      <div class="meta">
        <span class="kind k-{event.kind}"><KindIcon kind={event.kind} size={14} />{KIND[event.kind]}</span>
        <span class="line">
          <span class="sep" aria-hidden="true">·</span>
          {#if event.where}<span class="where">{event.where.charAt(0).toUpperCase() + event.where.slice(1)}</span><span class="sep" aria-hidden="true">·</span>{/if}
          <span class="num">{timeOfDay(event.ts)}</span>
          <span class="sep" aria-hidden="true">·</span>
          <span class="num">{lasted(event.duration_s)}</span>
        </span>
      </div>

      <section class="sum" aria-label="AI summary">
        <span class="sum-h"><Icon name="sparkle" size={13} stroke={2.2} />AI summary</span>
        <p>{event.summary}</p>
      </section>

      <div class="actions">
        {#if canAi}<Button variant="tinted" full icon="sparkle" onclick={ask}>Ask AI About This</Button>{/if}
        {#if onjump && footage.has(event.ts)}<Button variant="gray" full icon="timeline" onclick={jump}>Show on Timeline</Button>{/if}
      </div>
    </div>
  {/if}
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding: 0 var(--sp-4) var(--sp-4);
  }
  :global(.tb-del) {
    color: var(--bad) !important;
  }
  .confirm {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-control);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    animation: drop 260ms var(--spring-snappy, var(--ease-out)) both;
  }
  @keyframes drop {
    from {
      transform: translateY(-8px);
      opacity: 0;
    }
  }
  .confirm p {
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.35;
  }
  .confirm strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .c-btns {
    display: grid;
    grid-template-columns: 1fr 1.4fr;
    gap: var(--sp-2);
  }
  /* one line: [Pet] On the sofa · 10:29 PM · 38s — a long zone truncates instead of wrapping */
  .meta {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .line {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    white-space: nowrap;
  }
  .line .num {
    flex: none;
  }
  .sep {
    flex: none;
    color: var(--label-4);
  }
  .where {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--label);
    font-weight: var(--w-medium, 500);
  }
  .kind {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 10px;
    border-radius: var(--r-pill);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    background: var(--fill-3);
    color: var(--label);
    flex: none;
  }
  .k-person {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .k-pet {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .sum {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-control);
    background: var(--surface);
  }
  .sum-h {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .sum p {
    margin: 0;
    font-size: var(--fs-body);
    color: var(--label);
    line-height: 1.35;
  }
  .actions {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .actions:empty {
    display: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .confirm {
      animation: none;
    }
  }
</style>
