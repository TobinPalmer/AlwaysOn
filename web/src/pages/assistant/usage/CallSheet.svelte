<!--
  One AI request in detail: what it was (prompt summary + feature), how long it took (time to
  first word vs total as a small bar, with the cold-start share called out), tokens in/out, model,
  warm/cold session and the error for failures (with "Ask the assistant why").
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { ago } from '$lib/core/format';
  import type { AiRecentCall } from '$lib/types/ai';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import { tok } from '../models';
  import { estCost, feature, fmtMs, fmtUsd, isBackground, poolLabel, poolOfModel } from '../usage';

  type Call = AiRecentCall & { summary?: string };
  interface Props {
    open?: boolean;
    call: Call | null;
    modelName: (id: string) => string;
    now?: number;
    onask?: (c: Call) => void;
  }
  let { open = $bindable(false), call, modelName, now = Date.now(), onask }: Props = $props();

  const when = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const f = $derived(call ? feature(call.feature) : null);
  // total bar: first word share vs the rest; failures show the time until it gave up
  const firstShare = $derived(call?.ok && call.first_delta_ms != null && call.latency_ms > 0 ? Math.min(1, call.first_delta_ms / call.latency_ms) : null);
  const COLD_MS = 6000;
</script>

<Sheet bind:open title={f?.label ?? 'Request'} subtitle={call ? `${when.format(call.ts)} · ${ago(call.ts, now)}` : undefined}>
  {#snippet leading()}
    {#if f && call}
      <span class="hicon tint-{call.ok ? f.tint : 'bad'}"><Icon name={call.ok ? f.icon : 'warning'} size={18} /></span>
    {/if}
  {/snippet}
  {#if call && f}
    <div class="body">
      <div class="card">
        <p class="prompt">{call.summary ?? `${f.label} request`}</p>
        <div class="badges">
          {#if call.ok}<Badge tone="good">Answered</Badge>{:else}<Badge tone="bad">Failed</Badge>{/if}
          {#if call.warm}<Badge tone="neutral">Warm session</Badge>{:else}<Badge tone="warn">Cold start</Badge>{/if}
          {#if isBackground(call.feature)}<Badge tone="cool">Automatic</Badge>{/if}
        </div>
      </div>

      <div class="card">
        <div class="timehead">
          <span class="tl">{call.ok ? 'Reply time' : 'Gave up after'}</span>
          <span class="tv metric"><NumberRoll value={call.latency_ms} format={fmtMs} /></span>
        </div>
        <div class="tbar" class:err={!call.ok} role="img" aria-label={firstShare != null ? `First word after ${fmtMs(call.first_delta_ms)}, finished after ${fmtMs(call.latency_ms)}` : `${fmtMs(call.latency_ms)} total`}>
          {#if firstShare != null}
            <span class="first" style="transform:scaleX({firstShare})"></span>
            <span class="tick" style="left:{firstShare * 100}%"></span>
          {/if}
        </div>
        <div class="tlegend num">
          {#if firstShare != null}
            <span><i class="k first"></i>First word {fmtMs(call.first_delta_ms)}</span>
            <span><i class="k rest"></i>Writing {fmtMs(call.latency_ms - (call.first_delta_ms ?? 0))}</span>
          {:else if call.ok}
            <span>No streamed reply (commands answer all at once)</span>
          {:else}
            <span class="bad">No reply</span>
          {/if}
        </div>
        {#if !call.warm && call.ok}
          <p class="note">About {fmtMs(Math.min(call.latency_ms, COLD_MS))} of this went to starting a new session. Turn on Instant replies to keep one ready.</p>
        {/if}
      </div>

      {#if !call.ok}
        <div class="card errcard" role="alert">
          <span class="errt"><Icon name="warning" size={15} />{call.error ?? 'The request failed'}</span>
          {#if onask}
            <Button variant="tinted" size="sm" icon="sparkle" onclick={() => onask(call)}>Ask the assistant why</Button>
          {/if}
        </div>
      {/if}

      <ListGroup>
        <ListRow title="Model" value={modelName(call.model)} icon="sparkle" iconTint="accent" haptic={false} />
        <ListRow title="Quota pool" value={poolLabel(poolOfModel(call.model))} icon="gauge" iconTint="neutral" haptic={false} />
        <ListRow title="Tokens in" value={tok(call.input_tokens)} icon="arrow-down" iconTint="cool" haptic={false} />
        <ListRow title="Tokens out" value={call.ok ? tok(call.output_tokens) : '–'} icon="arrow-up" iconTint="good" haptic={false} />
        {#if call.input_tokens || call.output_tokens}
          <ListRow title="Est. API cost" subtitle="At public list prices, not billed" value={fmtUsd(estCost(call.model, call.input_tokens, call.output_tokens))} icon="dollar" iconTint="neutral" haptic={false} />
        {/if}
      </ListGroup>
    </div>
  {/if}
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-4);
  }
  .body > :global(.group) {
    margin: 0;
  }
  .hicon {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--r-sm);
    background: var(--fill);
    color: var(--label-2);
    flex: none;
  }
  .tint-accent {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tint-cool {
    background: color-mix(in srgb, var(--cool) 16%, transparent);
    color: var(--cool);
  }
  .tint-warn {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .tint-bad {
    background: var(--bad-bg, color-mix(in srgb, var(--bad) 16%, transparent));
    color: var(--bad);
  }
  .card {
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .prompt {
    margin: 0;
    font-size: var(--fs-title3, 1.25rem);
    font-weight: var(--w-semibold);
    line-height: 1.3;
    text-wrap: pretty;
  }
  .badges {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: var(--sp-3);
  }
  .timehead {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: var(--sp-2);
  }
  .tl {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .tv {
    font-size: var(--fs-title2);
  }
  .tbar {
    position: relative;
    height: 10px;
    border-radius: var(--r-pill);
    background: color-mix(in oklab, var(--accent) 34%, var(--fill));
    overflow: hidden;
  }
  .tbar.err {
    background: repeating-linear-gradient(-45deg, var(--bad) 0 4px, color-mix(in oklab, var(--bad) 55%, var(--surface)) 4px 7px);
  }
  .tbar .first {
    position: absolute;
    inset: 0;
    background: var(--accent);
    transform-origin: left;
  }
  .tbar .tick {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    background: var(--surface);
  }
  .tlegend {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2) var(--sp-4);
    margin-top: var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .tlegend span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .k {
    width: 8px;
    height: 8px;
    border-radius: 2px;
  }
  .k.first {
    background: var(--accent);
  }
  .k.rest {
    background: color-mix(in oklab, var(--accent) 34%, var(--fill));
  }
  .note {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .errcard {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-3);
  }
  .errt {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--bad);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .bad {
    color: var(--bad);
  }
</style>
