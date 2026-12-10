<!-- Official weather warnings (WeatherTopic.alerts) for the shown location: a tinted card above the
     hourly strip with the most urgent one; tap for all of them. Heat warnings offer "Prepare my PC". -->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { haptic } from '$lib/core/haptics';
  import { dayKeyIn, shortTime, toWall, wallHour, weekday, type WeatherAlert } from '../wx';

  interface Props {
    alerts: WeatherAlert[];
    /** real epoch ms (alerts carry real epochs) */
    nowMs: number;
    /** the place's IANA zone, so times read in local time there */
    tz?: string | null;
    stale?: boolean;
    open?: boolean;
    /** offered on heat warnings (opens the heat-wave PC plan) */
    onprepare?: () => void;
  }
  let { alerts, nowMs, tz = null, stale = false, open = $bindable(false), onprepare }: Props = $props();

  const RANK = { extreme: 3, severe: 2, moderate: 1, minor: 0 } as const;
  const sorted = $derived(
    [...alerts].sort((a, b) => {
      const act = (x: WeatherAlert) => (x.onset_ms <= nowMs ? 1 : 0);
      return act(b) - act(a) || RANK[b.severity] - RANK[a.severity] || a.onset_ms - b.onset_ms;
    }),
  );
  const top = $derived(sorted[0]);
  const tone = (a: WeatherAlert) => (a.severity === 'minor' ? 'cool' : a.severity === 'moderate' ? 'warn' : 'bad');
  const isHeat = (a: WeatherAlert) => /heat/i.test(a.event);

  /** "Fri 11 Dec": a whole-day start, in the same short weekday style as the end time */
  function dateLabel(ms: number, z: string): string {
    const p: Record<string, string> = {};
    for (const x of new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: z }).formatToParts(ms)) p[x.type] = x.value;
    return `${weekday(ms, 'short', z)} ${p.day} ${p.month}`;
  }

  function when(a: WeatherAlert): string {
    const z = tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const sameDay = (x: number) => dayKeyIn(x, tz) === dayKeyIn(nowMs, tz);
    const at = (x: number) => (sameDay(x) ? shortTime(x, z) : `${weekday(x, 'short', z)} ${shortTime(x, z)}`);
    if (a.onset_ms <= nowMs) return `Until ${at(a.ends_ms)}`;
    const w = toWall(a.onset_ms, tz);
    const startsMidnight = wallHour(w) === 0 && new Date(w).getUTCMinutes() === 0;
    return `${startsMidnight ? dateLabel(a.onset_ms, z) : `From ${at(a.onset_ms)}`} – ${at(a.ends_ms)}`;
  }

  function show() {
    haptic('light');
    open = true;
  }
</script>

{#if top}
  <Card padding="none" {stale} onclick={show} label="{sorted.length > 1 ? `${sorted.length} weather warnings` : 'Weather warning'}: {top.event}. {when(top)}.">
    <div class="al" data-tone={tone(top)}>
      <span class="badge" aria-hidden="true"><Icon name="warning" size={17} stroke={2.2} /></span>
      <div class="txt">
        <p class="ev">{top.event}</p>
        <p class="meta">{top.onset_ms <= nowMs ? 'In effect · ' : ''}{when(top)}</p>
        <p class="hd">{top.headline}</p>
        {#if sorted.length > 1}<p class="more">+{sorted.length - 1} more {sorted.length === 2 ? 'warning' : 'warnings'}: {sorted.slice(1).map((x) => x.event).join(', ')}</p>{/if}
      </div>
      <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={16} stroke={2.4} /></span>
    </div>
  </Card>
{/if}

<Sheet bind:open title={sorted.length > 1 ? `${sorted.length} weather warnings` : 'Weather warning'} subtitle={top?.sender} detents={['large']}>
  <div class="list">
    {#each sorted as a (a.id)}
      <article class="it" data-tone={tone(a)}>
        <header>
          <span class="badge" aria-hidden="true"><Icon name="warning" size={17} stroke={2.2} /></span>
          <div>
            <h3>{a.event}</h3>
            <p class="meta">{a.onset_ms <= nowMs ? 'In effect · ' : ''}{when(a)}</p>
          </div>
        </header>
        <p class="hd">{a.headline}</p>
        <p class="desc">{a.description}</p>
        {#if a.instruction}
          <div class="ins">
            <p class="ins-h">What to do</p>
            <p>{a.instruction}</p>
          </div>
        {/if}
        <div class="acts">
          {#if isHeat(a) && onprepare}
            <Button
              variant="filled"
              icon="laptop"
              full
              onclick={() => {
                open = false;
                onprepare?.();
              }}>Prepare my PC for the heat</Button
            >
          {/if}
          {#if a.url}
            <Button variant="gray" icon="external" full onclick={() => window.open(a.url, '_blank', 'noopener')} label="Read the full warning from {a.sender}">Read Full Warning</Button>
          {/if}
        </div>
      </article>
    {/each}
  </div>
</Sheet>

<style>
  .al {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 14px 14px 14px var(--sp-5);
    background: color-mix(in oklch, var(--tone) 11%, transparent);
    border-radius: inherit;
  }
  [data-tone='bad'] {
    --tone: var(--bad);
  }
  [data-tone='warn'] {
    --tone: var(--warn);
  }
  [data-tone='cool'] {
    --tone: var(--cool);
  }
  .badge {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    display: grid;
    place-items: center;
    color: #fff;
    background: var(--tone);
  }
  .txt {
    flex: 1;
    min-width: 0;
  }
  .ev {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--tone);
    line-height: 1.25;
  }
  .meta {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .hd {
    margin-top: 4px;
    font-size: var(--fs-subhead);
    color: var(--label);
    text-wrap: pretty;
  }
  .more {
    margin-top: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .chev {
    flex: none;
    align-self: center;
    color: var(--label-3);
  }

  .list {
    display: flex;
    flex-direction: column;
    gap: var(--sp-6);
    padding-bottom: var(--sp-4);
  }
  .it header {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .it header > div {
    flex: 1;
    min-width: 0;
  }
  .it h3 {
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.01em;
    color: var(--tone);
  }
  .it .hd {
    margin-top: 12px;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .desc {
    margin-top: 6px;
    font-size: var(--fs-body);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .ins {
    margin-top: 12px;
    padding: 12px 14px;
    border-radius: 12px;
    background: var(--fill);
    font-size: var(--fs-subhead);
  }
  .ins-h {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.02em;
    margin-bottom: 2px;
  }
  .acts {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 14px;
  }
</style>
