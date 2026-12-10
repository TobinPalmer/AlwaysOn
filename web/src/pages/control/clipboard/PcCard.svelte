<!--
  "On Your PC": the PC clipboard, rendered for what it is — a one-time code in big type, a link as a
  link, code/JSON monospaced, an address with a pin, an image with its size — and crossfading when
  the PC copies something new. Live via the `clipboard` topic (the parent passes `changedMs`).
-->
<script lang="ts">
  import { fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { ClipboardContent } from '$lib/types/desktop';
  import { jsonSummary, prettyJson, spaced, type Detected } from './detect';
  import { stats } from '../clip';
  import Glyph from './Glyph.svelte';

  interface Props {
    clip: ClipboardContent | null;
    detected: Detected | null;
    err: string | null;
    hidden: boolean;
    meta?: string;
    live: boolean;
    stale: boolean;
    refreshing: boolean;
    onrefresh: () => void;
    oncopy: () => void;
    onreveal: () => void;
  }
  let { clip, detected, err, hidden, meta, live, stale, refreshing, onrefresh, oncopy, onreveal }: Props = $props();

  let expanded = $state(false);
  const key = $derived(hidden ? 'private' : !clip ? (err ? 'err' : 'loading') : clip.kind === 'text' ? `t:${clip.text}` : clip.kind === 'image' ? `i:${clip.image.length}:${clip.image.slice(-24)}` : 'empty');
  $effect(() => {
    void key;
    expanded = false;
  });

  const dur = () => (settings.reducedMotion ? 0 : 260);
  const enter = (_node: Element) => {
    const d = dur();
    return { duration: d, easing: cubicOut, css: (t: number) => `opacity:${t};transform:translateY(${(1 - t) * 6}px) scale(${0.985 + t * 0.015})` };
  };

  const text = $derived(clip?.kind === 'text' ? clip.text : '');
  const long = $derived(text.length > 280 || text.split('\n').length > 6);
  const mono = $derived(detected?.kind === 'code' || detected?.kind === 'json');

  // ---- JSON: a pretty-printed, syntax-tinted preview (4 lines collapsed, the whole thing expanded)
  type Seg = { t: string; c?: 'k' | 's' | 'n' | 'p' };
  const TOKEN = /("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],])/g;
  function tokens(line: string): Seg[] {
    const out: Seg[] = [];
    let i = 0;
    for (const m of line.matchAll(TOKEN)) {
      if (m.index > i) out.push({ t: line.slice(i, m.index) });
      if (m[1]) {
        out.push({ t: m[1], c: m[2] ? 'k' : 's' });
        if (m[2]) out.push({ t: m[2], c: 'p' });
      } else out.push({ t: m[0], c: m[5] ? 'p' : 'n' });
      i = m.index + m[0].length;
    }
    if (i < line.length) out.push({ t: line.slice(i) });
    return out;
  }
  const json = $derived.by(() => {
    if (detected?.kind !== 'json') return null;
    const all = prettyJson(detected.json).split('\n');
    // collapsed: the object's own lines (outer braces dropped, one level dedented) so 4 lines = 4 keys
    const inner = all.length > 2 ? all.slice(1, -1).map((l) => l.replace(/^ {2}/, '')) : all;
    return { all, inner, summary: jsonSummary(detected.json, true), long: inner.length > 4 };
  });
  const jsonLines = $derived(json ? (expanded ? json.all : json.inner.slice(0, 4)) : []);
</script>

<Card title="On Your PC" icon="laptop" tint="accent" {meta} {stale}>
  {#snippet accessory()}
    {#if live}<span class="live" aria-label="Live"><span class="dot"></span></span>{/if}
    <Button variant="plain" size="sm" icon="refresh" round label="Refresh" loading={refreshing} onclick={onrefresh} />
  {/snippet}

  <div class="stage">
    {#if !hidden && !clip && !err}
      <!-- first paint: synchronous, no fade-in delay -->
      <div class="slot" aria-busy="true" aria-label="Loading the PC clipboard">
        <div class="sk"><Skeleton lines={3} delay={0} /></div>
        <div class="row"><Skeleton h={44} r="var(--r-pill)" delay={0} /></div>
      </div>
    {:else}
    {#key key}
      <div class="slot" in:enter out:fade={{ duration: dur() * 0.6 }}>
        {#if hidden}
          <div class="private">
            <span class="pv-ic"><Icon name="lock" size={22} /></span>
            <div class="pv-t">
              <strong>Hidden — password manager</strong>
              <span>The PC marked this copy as private, so it isn’t shown here or saved to history.</span>
            </div>
          </div>
          <div class="row">
            <Button variant="gray" size="sm" icon="eye" onclick={onreveal}>Show Once</Button>
          </div>
        {:else if !clip && !err}
          <div class="sk"><Skeleton lines={3} delay={0} /></div>
        {:else if !clip && err}
          <EmptyState compact tone="bad" icon="warning" title="Couldn’t read the clipboard" body={err} action={{ label: 'Try Again', onclick: onrefresh }} />
        {:else if clip?.kind === 'empty'}
          <EmptyState compact icon="clipboard" title="Nothing copied" body="Copy something on your PC and it appears here instantly." />
        {:else if clip?.kind === 'image'}
          <figure class="img">
            <img src={clip.image} alt="Copied on the PC" style:aspect-ratio="{clip.width} / {clip.height}" />
            <figcaption><Icon name="image" size={13} /> Image · {clip.width.toLocaleString()} × {clip.height.toLocaleString()}</figcaption>
          </figure>
          <div class="row">
            <Button variant="tinted" icon="copy" full onclick={oncopy}>Copy to Phone</Button>
          </div>
        {:else if clip?.kind === 'text' && detected}
          {#if detected.kind === 'otp' && detected.otp}
            <div class="otp">
              <span class="otp-l"><Icon name="key" size={13} /> One-time code</span>
              <span class="otp-c metric selectable" aria-label="Code {detected.otp.split('').join(' ')}">{spaced(detected.otp)}</span>
              {#if text.trim() !== detected.otp}<p class="otp-src">{text.trim()}</p>{/if}
            </div>
            <div class="row">
              <Button variant="filled" icon="copy" full size="lg" onclick={oncopy}>Copy Code</Button>
            </div>
          {:else if detected.kind === 'url' && detected.url}
            {@const u = detected.url}
            <div class="link">
              <span class="fav"><Icon name="globe" size={20} /></span>
              <span class="lk">
                <strong>{u.hostname.replace(/^www\./, '')}</strong>
                <span class="selectable">{decodeURIComponent(u.pathname + u.search).replace(/^\/$/, '') || u.href}</span>
              </span>
            </div>
            <div class="foot"><span class="kind"><Icon name="link" size={12} /> Link · {u.protocol === 'https:' ? 'Secure' : u.protocol.replace(':', '')}</span><span>{text.length.toLocaleString()} characters</span></div>
            <div class="row">
              <Button variant="tinted" icon="copy" full onclick={oncopy}>Copy to Phone</Button>
            </div>
          {:else}
            {#if detected.kind === 'address'}
              <div class="addr">
                <span class="pin"><Icon name="location" size={18} /></span>
                <div class="text selectable">{text.trim()}</div>
              </div>
            {:else if json}
              <div class="json selectable" class:fade={json.long && !expanded} class:open={expanded} aria-label="JSON, {json.summary}">
                {#each jsonLines as line, i (i)}
                  <div class="jl">{#each tokens(line) as s, j (j)}{#if s.c}<span class="j-{s.c}">{s.t}</span>{:else}{s.t}{/if}{/each}</div>
                {/each}
              </div>
            {:else}
              <div class="text selectable" class:mono class:clamp={long && !expanded}>{text}</div>
            {/if}
            <div class="foot">
              <span class="kind">
                {#if json}
                  <Glyph name="braces" size={12} stroke={2} /> JSON · {json.summary}{clip.truncated ? ' · truncated' : ''}
                {:else}
                  {#if detected.kind !== 'text'}<Glyph name={detected.icon} size={12} /> {detected.label} ·{/if}
                  {stats(text)}{clip.truncated ? ' · truncated' : ''}
                {/if}
              </span>
              {#if json ? json.long : long}
                <button type="button" class="more" onclick={() => (expanded = !expanded)}>{expanded ? 'Show Less' : 'Show All'}</button>
              {/if}
            </div>
            <div class="row">
              <Button variant="tinted" icon="copy" full onclick={oncopy}>Copy to Phone</Button>
            </div>
          {/if}
        {/if}
      </div>
    {/key}
    {/if}
  </div>
</Card>

<style>
  .live {
    display: inline-grid;
    place-items: center;
    width: 20px;
    height: 32px;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--good);
    box-shadow: 0 0 0 3px color-mix(in oklch, var(--good) 22%, transparent);
  }
  .stage {
    display: grid;
  }
  .slot {
    grid-area: 1 / 1;
    min-width: 0;
  }
  .sk {
    padding: var(--sp-1) 0 var(--sp-2);
  }
  .text {
    font-size: var(--fs-callout);
    line-height: 1.45;
    color: var(--label);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .text.mono {
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
    line-height: 1.5;
    padding: 10px 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    white-space: pre;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .text.mono.clamp {
    max-height: calc(1.5em * 8 + 20px);
  }
  .text.clamp {
    max-height: calc(1.45em * 6);
    overflow: hidden;
    mask-image: linear-gradient(to bottom, black 60%, transparent);
    -webkit-mask-image: linear-gradient(to bottom, black 60%, transparent);
  }

  /* JSON preview: one element per line so each long value ellipsizes instead of running off */
  .json {
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
    line-height: 1.55;
    padding: 10px 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    color: var(--label-2);
  }
  .jl {
    white-space: pre;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .json.open {
    max-height: 420px;
    overflow: auto;
    scrollbar-width: none;
  }
  .json.open .jl {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    padding-left: 2ch;
    text-indent: -2ch;
  }
  .json.fade .jl:last-child {
    mask-image: linear-gradient(to bottom, black 20%, transparent);
    -webkit-mask-image: linear-gradient(to bottom, black 20%, transparent);
  }
  .j-k {
    color: var(--accent);
  }
  .j-s {
    color: var(--good);
  }
  .j-n {
    color: var(--warn);
  }
  .j-p {
    color: var(--label-3);
  }
  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    margin-top: var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .kind {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
  }
  .more {
    appearance: none;
    border: 0;
    background: none;
    padding: 6px 0;
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
    white-space: nowrap;
  }
  .row {
    display: flex;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }

  /* one-time code */
  .otp {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: var(--sp-2) 0 var(--sp-1);
    text-align: center;
  }
  .otp-l {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .otp-c {
    font-family: var(--font-rounded);
    font-size: 52px;
    font-weight: var(--w-bold);
    letter-spacing: 0.08em;
    line-height: 1.05;
    color: var(--label);
    font-variant-numeric: tabular-nums;
  }
  .otp-src {
    margin: 2px 0 0;
    max-width: 30ch;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-3);
  }

  /* link */
  .link {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
  }
  .fav {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 10px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .lk {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .lk strong {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .lk span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  /* address */
  .addr {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
  }
  .pin {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: color-mix(in oklch, var(--bad) 16%, transparent);
    color: var(--bad);
  }

  /* private */
  .private {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
    padding: var(--sp-1) 0;
  }
  .pv-ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .pv-t {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .pv-t strong {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .pv-t span {
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-3);
  }

  .img {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .img img {
    display: block;
    width: 100%;
    max-height: 300px;
    object-fit: contain;
    border-radius: var(--r-inner);
    background: var(--fill-3);
  }
  .img figcaption {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
