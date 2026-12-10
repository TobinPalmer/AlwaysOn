<!--
  Card: the one surface. Never put a Card inside a Card — use ListGroup rows, dividers or spacing.
  <Card title="CPU" icon="cpu" to="system" ai={{ topic: 'system', data }}> ... </Card>
  <Card title="Battery" ai> ... </Card>   (ai={true}: the title is the topic)
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { AskContext } from '$lib/core/ai';
  import Pressable from './Pressable.svelte';
  import Icon from './Icon.svelte';
  import AIButton from './AIButton.svelte';
  import type { IconName } from './icons';

  interface Props {
    title?: string;
    icon?: IconName;
    /** colour of the header icon */
    tint?: 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral';
    /** small right-aligned text in the header (e.g. "2 min ago") */
    meta?: string;
    to?: string;
    params?: Record<string, string | number | undefined>;
    onclick?: (e: MouseEvent | KeyboardEvent) => void;
    onlongpress?: (e: PointerEvent) => void;
    /** shows the sparkle button that explains this card; `true` = use the title as the topic */
    ai?: AskContext | boolean;
    /** header accessory (buttons) */
    accessory?: Snippet;
    padding?: 'normal' | 'none' | 'tight';
    stale?: boolean;
    class?: string;
    style?: string;
    label?: string;
    children?: Snippet;
  }

  let {
    title,
    icon,
    tint = 'accent',
    meta,
    to,
    params,
    onclick,
    onlongpress,
    ai,
    accessory,
    padding = 'normal',
    stale = false,
    class: cls = '',
    style = '',
    label,
    children,
  }: Props = $props();

  const interactive = $derived(!!(to || onclick));
  const aiCtx = $derived<AskContext | null>(ai === true ? { title, topic: title?.toLowerCase() } : ai ? { title, ...ai } : null);
</script>

<section class="card surface pad-{padding} {cls}" class:interactive class:stale {style} aria-label={label ?? title}>
  {#if interactive || onlongpress}
    <Pressable class="card-hit" {to} {params} {onclick} {onlongpress} label={label ?? title} feedback="none">
      <span class="sr-only">{label ?? title}</span>
    </Pressable>
  {/if}
  {#if title || accessory || aiCtx}
    <header class="head">
      {#if icon}<span class="hicon tint-{tint}"><Icon name={icon} size={16} stroke={2} /></span>{/if}
      {#if title}<h3 class="htitle">{title}</h3>{/if}
      <span class="spacer"></span>
      {#if meta}<span class="meta num">{meta}</span>{/if}
      {#if accessory}<span class="acc">{@render accessory()}</span>{/if}
      {#if aiCtx}<span class="acc ai"><AIButton context={aiCtx} size={28} /></span>{/if}
      {#if interactive && !accessory && !aiCtx}<span class="chev"><Icon name="chevron-right" size={15} stroke={2.25} /></span>{/if}
    </header>
  {/if}
  {#if children}
    <div class="body">{@render children()}</div>
  {/if}
</section>

<style>
  .card {
    position: relative;
    isolation: isolate;
    display: flex;
    flex-direction: column;
    min-width: 0;
    transition:
      transform var(--dur-spring-press) var(--spring-press),
      opacity var(--dur-ui) var(--ease-out);
  }
  .card.interactive:has(> :global(.card-hit[data-pressed])) {
    transform: scale(var(--press-scale));
    transition: transform var(--dur-press) var(--ease-out);
  }
  .card.stale .body {
    opacity: 0.55;
    transition: opacity 600ms var(--ease-out);
  }
  .pad-normal {
    padding: var(--card-pad);
  }
  .pad-tight {
    padding: calc(var(--card-pad) - 4px);
  }
  .pad-none {
    padding: 0;
    overflow: hidden;
  }
  .pad-none .head {
    padding: var(--card-pad) var(--card-pad) 0;
  }
  :global(.card-hit) {
    position: absolute !important;
    inset: 0;
    z-index: 0;
    border-radius: inherit;
  }
  .head,
  .body {
    position: relative;
    z-index: 1;
    pointer-events: none;
  }
  .head :global(.acc),
  .body :global(.interactive-child),
  .body :global(.pressable),
  .body :global(button),
  .body :global(input),
  .body :global(a),
  .body :global(canvas[data-scrub]),
  .body :global(.slider) {
    pointer-events: auto;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 22px;
    margin-bottom: var(--sp-3);
  }
  .hicon {
    display: grid;
    place-items: center;
    color: var(--accent);
  }
  .tint-good { color: var(--good); }
  .tint-warn { color: var(--warn); }
  .tint-bad { color: var(--bad); }
  .tint-cool { color: var(--cool); }
  .tint-neutral { color: var(--label-2); }
  .htitle {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    letter-spacing: -0.006em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .spacer {
    flex: 1;
  }
  .meta {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  /* trailing content stays inside the card's content inset (no negative right margin), so
     badges / pills line up with the body's right edge; vertical bleed keeps 28–32px buttons
     from growing the header */
  .acc {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    margin: -6px 0;
  }
  /* sparkle: small glyph, 44pt hit pad via AIButton's ::after; doesn't grow the header */
  .acc.ai {
    margin: -3px -2px -3px 2px;
  }
  .chev {
    color: var(--label-4);
    margin-right: -2px;
  }
  .body {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }
</style>
