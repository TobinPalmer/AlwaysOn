<!--
  One camera event: the keyframe, what was detected, when and for how long, and the AI summary.
  Ask AI hands the keyframe to the vision sheet; Save to Photos shares / downloads it.
    <EventSheet bind:open {ev} event={sel} onask={(blob, q) => …} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { timeOfDay, dayDate, clock } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte';
  import { shareImage } from '../stream.svelte';
  import KindIcon from './KindIcon.svelte';
  import type { CameraEvents } from './events.svelte';
  import type { CameraEvent } from './types';

  interface Props {
    open: boolean;
    ev: CameraEvents;
    event: CameraEvent | null;
    canAi: boolean;
    onask: (blob: Blob | null, prompt: string) => void;
  }
  let { open = $bindable(), ev, event, canAi, onask }: Props = $props();

  const KIND = { person: 'Person', pet: 'Pet', motion: 'Motion' } as const;
  const src = $derived(event ? (ev.thumb(event, 960) ?? ev.thumbs[`${event.id}@320`] ?? null) : null);
  let saving = $state(false);

  async function save() {
    if (!event) return;
    saving = true;
    const b = await ev.blob(event);
    saving = false;
    if (!b) return toast.error("Couldn't load this clip's picture");
    const d = new Date(event.ts);
    const name = `Camera ${d.toISOString().slice(0, 10)} ${timeOfDay(event.ts).replace(/[:\s]/g, '')}.jpg`;
    const r = await shareImage(b, name);
    if (r === 'downloaded') toast.success('Saved to Downloads', { icon: 'download' });
  }
  async function ask() {
    if (!event) return;
    const b = await ev.blob(event);
    onask(b, event.kind === 'person' ? `Who is this, and what were they doing at ${timeOfDay(event.ts)}?` : `What happened at ${timeOfDay(event.ts)}?`);
  }
</script>

<Sheet bind:open title={event?.label ?? (event ? KIND[event.kind] : 'Event')} subtitle={event ? `${dayDate(event.ts)} at ${timeOfDay(event.ts)}` : undefined}>
  {#if event}
    <div class="body">
      <div class="frame">
        {#if src}
          <img {src} alt="Keyframe: {event.summary}" />
        {:else}
          <Skeleton w="100%" h="100%" r="0" />
        {/if}
        <span class="dur num"><Icon name="video" size={12} stroke={2.4} />{clock(event.duration_s)}</span>
      </div>

      <div class="meta">
        <span class="kind k-{event.kind}"><KindIcon kind={event.kind} size={14} />{KIND[event.kind]}</span>
        <span class="sep" aria-hidden="true">·</span>
        <span class="num">{timeOfDay(event.ts)}</span>
        <span class="sep" aria-hidden="true">·</span>
        <span class="num">{event.duration_s < 60 ? `${event.duration_s} s` : `${Math.round(event.duration_s / 60)} min`}</span>
      </div>

      <section class="sum" aria-label="AI summary">
        <span class="sum-h"><Icon name="sparkle" size={13} stroke={2.2} />AI summary</span>
        <p>{event.summary}</p>
      </section>

      <div class="actions">
        <Button variant="filled" full icon="download" loading={saving} onclick={save}>Save to Photos</Button>
        {#if canAi}<Button variant="tinted" full icon="sparkle" onclick={ask}>Ask AI About This</Button>{/if}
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
  .frame {
    position: relative;
    aspect-ratio: 16 / 9;
    border-radius: var(--r-inner);
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: var(--shadow-card);
  }
  .frame img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .dur {
    position: absolute;
    right: 8px;
    bottom: 8px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding: 0 8px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.55);
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .sep {
    color: var(--label-4);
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
</style>
