<!--
  Recent Alerts: the latest warnings and errors from the timeline (GET /timeline?level=warning,error,
  then live `timeline` emits slide new ones in on top). Three newest with a tinted glyph, title,
  detail and relative time; "n in 24 h" in the header. Calm empty state when nothing needs you.
  Tap → Timeline. Error → inline Retry.
-->
<script lang="ts">
  import { fly } from 'svelte/transition';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { on } from '$lib/core/live.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { getTimeline, needsAttention, normLevel, type Severity } from '$lib/core/timeline';
  import { ago } from '$lib/core/format';
  import type { TimelineEntry } from '$lib/types/core';
  import type { IconName } from '$lib/ui/icons';
  import type { WidgetProps } from './index';

  let { params = {} }: WidgetProps = $props();

  type Entry = TimelineEntry & { level: Severity };
  let entries = $state<Entry[] | null>(null);
  let failed = $state(false);
  let loading = $state(false);

  async function load() {
    loading = true;
    try {
      const all = await getTimeline({ level: ['warning', 'error'], limit: 20 });
      entries = all.filter((e) => needsAttention(e.level)).sort((a, b) => b.ts - a.ts);
      failed = false;
    } catch {
      failed = true;
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void load();
  });

  // new warnings/errors arrive on the `timeline` emit topic
  $effect(() =>
    on<TimelineEntry>('timeline', (d) => {
      if (!d || !needsAttention(d.level) || !entries) return;
      const id = String(d.id);
      if (entries.some((e) => e.id === id)) return;
      entries = [{ ...d, id, level: normLevel(d.level) }, ...entries];
    }),
  );

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(id);
  });

  /** Where the alert came from: the glyph shows it (tinted by severity), so the detail line skips the prefix. */
  const SOURCE: Record<string, [label: string, icon: IconName]> = {
    miner: ['Miner', 'miner'],
    packages: ['Updates', 'package'],
    network: ['Network', 'network'],
    battery: ['Battery', 'battery'],
    power: ['Power', 'power'],
    auth: ['Security', 'shield'],
    camera: ['Camera', 'camera'],
    reliability: ['Reliability', 'activity'],
    ai: ['Assistant', 'sparkle'],
    perf: ['Performance', 'gauge'],
    system: ['System', 'cpu'],
    processes: ['Processes', 'activity'],
    automations: ['Automations', 'automation'],
    vpn: ['VPN', 'vpn'],
    files: ['Files', 'folder'],
    screen: ['Screen', 'screen'],
  };
  const src = (s: string) => SOURCE[s]?.[0] ?? s.charAt(0).toUpperCase() + s.slice(1);
  const glyph = (e: Entry): IconName => SOURCE[e.source]?.[1] ?? (e.level === 'error' ? 'error' : 'warning');
  /** "24m", "3h", "2d" — compact like iOS notifications, so titles keep their room */
  const short = (ts: number) => {
    const m = Math.max(0, Math.round((now - ts) / 60e3));
    if (m < 1) return 'now';
    if (m < 60) return `${m}m`;
    const h = Math.round(m / 60);
    return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`;
  };

  const shown = $derived((entries ?? []).slice(0, 3));
  const day = $derived((entries ?? []).filter((e) => e.ts >= now - 86_400_000).length);
  const errors = $derived(shown.some((e) => e.level === 'error'));
  const motion = $derived(!settings.reducedMotion && params.preview !== '1');
</script>

<Card
  title="Recent Alerts"
  icon="bell"
  tint={errors ? 'bad' : shown.length ? 'warn' : 'good'}
  to="timeline"
  meta={day ? `${day} in 24 h` : undefined}
>
  {#if entries}
    {#if shown.length}
      <ul class="list">
        {#each shown as e (e.id)}
          <li class="row" in:fly={{ y: -8, duration: motion ? 260 : 0 }}>
            <span class="glyph {e.level}" role="img" aria-label="{src(e.source)} {e.level === 'error' ? 'error' : 'warning'}" title={src(e.source)}>
              <Icon name={glyph(e)} size={15} stroke={2.1} />
            </span>
            <span class="txt">
              <span class="top"><span class="title">{e.title}</span><time class="when num" datetime={new Date(e.ts).toISOString()} title={ago(e.ts, now)}>{short(e.ts)}</time></span>
              {#if e.detail}<span class="detail">{e.detail}</span>{/if}
            </span>
          </li>
        {/each}
      </ul>
    {:else}
      <div class="calm">
        <span class="ok"><Icon name="check-circle" size={20} /></span>
        <span class="txt">
          <span class="title">No alerts</span>
          <span class="detail">Nothing on your PC needs attention.</span>
        </span>
      </div>
    {/if}
  {:else if failed}
    <div class="calm">
      <span class="err"><Icon name="warning" size={20} /></span>
      <span class="txt">
        <span class="title">Couldn’t load alerts</span>
        <span class="detail">Your PC didn’t answer.</span>
      </span>
      <Button size="sm" variant="gray" icon="refresh" disabled={loading} onclick={() => load()}>Retry</Button>
    </div>
  {:else}
    <ul class="list">
      {#each [0, 1, 2] as i (i)}
        <li class="row"><Skeleton w={28} h={28} r="50%" /><span class="txt"><Skeleton w="70%" h={13} /><Skeleton w="90%" h={11} /></span></li>
      {/each}
    </ul>
  {/if}
</Card>

<style>
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .row {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: 9px 0;
  }
  .row .glyph {
    margin-top: 1px;
  }
  .row:first-child {
    padding-top: 0;
  }
  .row:last-child {
    padding-bottom: 0;
  }
  .row + .row {
    border-top: 0.5px solid var(--separator);
  }
  .glyph,
  .ok,
  .err {
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    display: grid;
    place-items: center;
  }
  .glyph.warning,
  .err {
    color: var(--warn);
    background: color-mix(in oklch, var(--warn) 16%, transparent);
  }
  .glyph.error {
    color: var(--bad);
    background: color-mix(in oklch, var(--bad) 16%, transparent);
  }
  .ok {
    width: 32px;
    height: 32px;
    color: var(--good);
    background: color-mix(in oklch, var(--good) 16%, transparent);
  }
  .err {
    width: 32px;
    height: 32px;
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .title {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .detail {
    font-size: var(--fs-footnote);
    line-height: 1.3;
    color: var(--label-2);
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .list .detail {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .calm .detail {
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .top {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    min-width: 0;
  }
  .top .title {
    flex: 1;
    min-width: 0;
  }
  /* list rows: titles wrap (2 lines) instead of cutting off the useful end ("…: Galaxy S24") */
  .list .top .title {
    white-space: normal;
    line-height: 1.3;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .when {
    flex-shrink: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .calm {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
</style>
