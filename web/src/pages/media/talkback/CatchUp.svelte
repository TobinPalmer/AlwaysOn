<!--
  The streamed "What did I miss?" answer: an inset accent quote (not a nested card) with a
  label, a close button, markdown body and, optionally, follow-up chips below it.

  AI text is tidied before the shared md() renders it: `_em_` becomes `*em*` (md() only knows
  asterisks), an "(alerts off)" aside becomes a small grey tag, and — when `moments` are given —
  the first time in each bullet that matches a heard sound turns into a link to that moment on
  the camera (`onmoment(ts)`), like the Sound Alerts rows.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { md } from '$lib/core/md';
  import { haptic } from '$lib/core/haptics';
  import { PLAY_RECT } from './glyphs';

  interface Props {
    label: string;
    text: string;
    done: boolean;
    onclose: () => void;
    /** timestamps of the sounds the summary talks about (bullet times link to them) */
    moments?: number[];
    onmoment?: (ts: number) => void | Promise<void>;
    children?: Snippet;
  }
  let { label, text, done, onclose, moments = [], onmoment, children }: Props = $props();

  const TAG = '\u2063AOTAG\u2063';
  /** "(alerts off)" / "(alerts are off for this)", emphasised with * or _ or not at all */
  const ALERTS_OFF = /\s*[*_]{0,2}\(\s*alerts?\s+(?:are\s+|is\s+)?(?:off|disabled)[^)]*\)[*_]{0,2}/gi;
  /** `_x_` → `*x*` (word-bounded, so snake_case and URLs survive); `__x__` → `**x**` */
  const normalise = (s: string) =>
    s
      .replace(/(^|[^\w_])__(?=\S)([^_\n]+?)__(?![\w_])/g, '$1**$2**')
      .replace(/(^|[^\w_*])_(?=\S)([^_\n]+?)_(?![\w_])/g, '$1*$2*')
      .replace(ALERTS_OFF, TAG);

  const TIME = /(<strong>)?(\d{1,2}):(\d{2})(?:[\s\u00a0\u202f]?([AaPp])\.?[Mm]\.?)?(<\/strong>)?/;

  function minuteOf(h: number, m: number, ap?: string): number[] {
    if (ap) return [(((h % 12) + (/p/i.test(ap) ? 12 : 0)) * 60 + m) % 1440];
    return h <= 12 ? [h * 60 + m, ((h % 12) + 12) * 60 + m] : [h * 60 + m];
  }
  function findMoment(h: number, m: number, ap?: string): number | null {
    const want = minuteOf(h, m, ap);
    let best: number | null = null;
    for (const ts of moments) {
      const d = new Date(ts);
      if (want.includes(d.getHours() * 60 + d.getMinutes()) && (best == null || ts > best)) best = ts;
    }
    return best;
  }

  function linkTimes(html: string): string {
    if (!moments.length || !onmoment) return html;
    return html.replace(/<li>([\s\S]*?)<\/li>/g, (_, inner: string) => {
      const m = TIME.exec(inner);
      if (!m) return `<li>${inner}</li>`;
      const ts = findMoment(Number(m[2]), Number(m[3]), m[4]);
      if (ts == null) return `<li>${inner}</li>`;
      const shown = m[0].slice(m[1]?.length ?? 0, m[0].length - (m[5]?.length ?? 0));
      const btn = `<button type="button" class="mo" data-ts="${ts}" aria-label="${shown} — see this moment on the camera">${shown}<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PLAY_RECT}</svg></button>`;
      // keep a half-matched <strong> balanced
      const whole = m[1] && m[5] ? btn : `${m[1] ?? ''}${btn}${m[5] ?? ''}`;
      return `<li>${inner.slice(0, m.index)}${whole}${inner.slice(m.index + m[0].length)}</li>`;
    });
  }

  const html = $derived(
    linkTimes(md(normalise(text)))
      .replaceAll(TAG, '<span class="off">Alerts off</span>')
      // a tag left at the very end of a sentence shouldn't strand its full stop
      .replace(/<span class="off">Alerts off<\/span>\./g, '.<span class="off">Alerts off</span>'),
  );

  let opening = $state(false);
  async function onclick(e: MouseEvent) {
    const b = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button.mo');
    if (!b || !onmoment || opening) return;
    haptic('light');
    opening = true;
    try {
      await onmoment(Number(b.dataset.ts));
    } finally {
      opening = false;
    }
  }
</script>

<blockquote class="sum" aria-live="polite">
  <div class="sum-h">
    <Icon name="sparkle" size={13} stroke={2.2} />
    <span>{label}</span>
    <span class="sp"></span>
    <button class="x" aria-label="Close summary" onclick={onclose}><Icon name="close" size={14} stroke={2.4} /></button>
  </div>
  <!-- clicks are delegated to the time links inside the rendered summary (real buttons) -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="sum-t" class:pending={!done} class:opening role="presentation" {onclick}>
    {#if text}{@html html}{:else}<p><span class="caret" aria-hidden="true"></span></p>{/if}
  </div>
  {#if done && children}{@render children()}{/if}
</blockquote>

<style>
  .sum {
    margin: var(--sp-3) 0 0;
  }
  .sum:first-child {
    margin-top: 0;
  }
  .sum {
    padding: 2px 0 2px var(--sp-3);
    border-left: 3px solid var(--accent);
    animation: ao-fade-in 200ms var(--ease-out);
    pointer-events: auto;
  }
  .sum-h {
    display: flex;
    align-items: center;
    gap: 5px;
    min-height: 24px;
    color: var(--accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .sp {
    flex: 1;
  }
  .x {
    position: relative;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--label-2);
    cursor: pointer;
  }
  .x::after {
    content: '';
    position: absolute;
    inset: -9px;
  }
  .sum-t {
    margin-top: 4px;
    font-size: var(--fs-subhead);
    line-height: 1.42;
    color: var(--label);
  }
  .sum-t.pending {
    color: var(--label-2);
  }
  .sum-t :global(p),
  .sum-t :global(ul) {
    margin: 0 0 6px;
  }
  .sum-t :global(ul) {
    padding-left: 1.1em;
  }
  .sum-t :global(li + li) {
    margin-top: 8px;
  }
  .sum-t :global(:last-child) {
    margin-bottom: 0;
  }
  /* a bullet's time: opens that moment on the camera; 44 pt tall hit area without a taller line */
  .sum-t :global(.mo) {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    vertical-align: baseline;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: opacity 120ms;
  }
  .sum-t :global(.mo svg) {
    flex: none;
    align-self: center;
  }
  .sum-t :global(.mo)::after {
    content: '';
    position: absolute;
    inset: -12px -8px;
  }
  .sum-t :global(.mo:active),
  .sum-t.opening :global(.mo) {
    opacity: 0.5;
  }
  .sum-t :global(.mo:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 4px;
  }
  /* "(alerts off)" → a quiet tag */
  .sum-t :global(.off) {
    display: inline-flex;
    align-items: center;
    height: 18px;
    margin-left: 6px;
    padding: 0 6px;
    border-radius: 5px;
    background: var(--fill-3);
    color: var(--label-3);
    font-size: var(--fs-caption2, 11px);
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
    vertical-align: 1px;
    white-space: nowrap;
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1em;
    vertical-align: -0.12em;
    border-radius: 1px;
    background: var(--accent);
    animation: ao-pulse 1s ease-in-out infinite;
  }
  @media (prefers-reduced-motion: reduce) {
    .sum,
    .caret {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .sum,
  :global([data-motion='reduce']) .caret {
    animation: none;
  }
</style>
