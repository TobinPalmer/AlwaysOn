<!--
  "What's using battery": each app's share of the energy drawn during the latest on-battery
  session (or the current one while unplugged), from GET /battery/apps (proposed). Hidden when the
  agent doesn't have the endpoint; a short empty state before the PC has ever run unplugged.
  <AppsCard plugged={b.plugged} />
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Meter from '../Meter.svelte';
  import AppIcon from '../processes/AppIcon.svelte';
  import { api } from '$lib/core/api';
  import { hm, whenLabel, type BatteryApps } from './analysis';

  interface Props {
    /** reloads when the PC is plugged in or unplugged */
    plugged: boolean | undefined;
  }
  let { plugged }: Props = $props();

  /** undefined = loading, null = the agent doesn't track it */
  let data = $state<BatteryApps | null | undefined>(undefined);
  async function load() {
    try {
      const r = await api.get<BatteryApps>('/battery/apps', { timeoutMs: 10000 });
      data = r && Array.isArray(r.apps) ? r : null;
    } catch {
      data = null;
    }
  }
  export function reload() {
    if (data !== null) load();
  }

  let lastPlugged: boolean | undefined | null = null;
  $effect(() => {
    const p = plugged;
    if (p === lastPlugged) return;
    lastPlugged = p;
    untrack(load);
  });
  // while unplugged the session is still growing
  $effect(() => {
    if (plugged !== false) return;
    const t = setInterval(load, 60e3);
    return () => clearInterval(t);
  });

  const s = $derived(data?.session ?? null);
  const apps = $derived((data?.apps ?? []).filter((a) => a.share_pct >= 1).sort((a, b) => b.share_pct - a.share_pct).slice(0, 6));
  const other = $derived.by(() => {
    if (!data) return 0;
    const listed = apps.reduce((n, a) => n + a.share_pct, 0);
    return Math.max(0, Math.round(data.other_pct ?? 100 - listed));
  });
  const top = $derived(Math.max(1, ...apps.map((a) => a.share_pct), other));

  const meta = $derived(s ? (s.live ? 'Now' : hm(s.to_ms - s.from_ms)) : undefined);
  const summary = $derived.by(() => {
    if (!s) return '';
    const when = whenLabel(s.from_ms);
    // the duration already sits in the card's meta, so the summary carries when + how far it fell
    const lead = `Unplugged ${s.live ? when.replace(/^today /, '') : when}`;
    const pct = s.start_pct != null && s.end_pct != null ? ` · ${Math.round(s.start_pct)}% → ${Math.round(s.end_pct)}%` : '';
    return lead + pct;
  });
  const sub = (a: BatteryApps['apps'][number]) => {
    const parts: string[] = [];
    if (a.wh != null) parts.push(`${a.wh < 10 ? a.wh.toFixed(1) : Math.round(a.wh)} Wh`);
    if (a.fg_min) parts.push(`${hm(a.fg_min * 60e3)} on screen`);
    else if (a.fg_min === 0) parts.push('In the background');
    return parts.join(' · ');
  };
  const aiData = $derived(s ? { session: s, apps: apps.map((a) => ({ name: a.name, share_pct: a.share_pct, wh: a.wh, fg_min: a.fg_min })), other_pct: other } : null);
</script>

{#if data !== null}
  <Card title="What's using battery" icon="apps" tint="warn" {meta} ai={aiData ? { topic: 'battery.apps', title: "What's using battery", data: aiData } : undefined}>
    {#if data === undefined}
      <div class="sk">
        {#each { length: 4 } as _, i (i)}
          <div class="skrow"><Skeleton w="30px" h="30px" r="8px" /><div class="skt"><Skeleton w="{70 - i * 10}%" h="13px" /><Skeleton h="5px" r="3px" /></div></div>
        {/each}
      </div>
    {:else if !s || apps.length === 0}
      <p class="empty">Nothing yet. After your PC next runs unplugged, you'll see which apps used the most battery.</p>
    {:else}
      <p class="sum num">{summary}{#if s.avg_w}<span class="t-tertiary">{' · '}{Math.round(s.avg_w)} W average</span>{/if}</p>
      <ul class="list">
        {#each apps as a (a.exe)}
          <li>
            <AppIcon name={a.exe} title={a.name} size={30} />
            <div class="mid">
              <div class="line">
                <span class="name">{a.name}</span>
                <span class="pct num">{Math.round(a.share_pct)}%</span>
              </div>
              <Meter value={a.share_pct / top} color="var(--warn)" height={5} label="{a.name}: {Math.round(a.share_pct)}% of the energy used" />
              {#if sub(a)}<span class="sub num">{sub(a)}</span>{/if}
            </div>
          </li>
        {/each}
        {#if other > 0}
          <li>
            <span class="oicon" aria-hidden="true"><Icon name="ellipsis" size={16} stroke={2.2} /></span>
            <div class="mid">
              <div class="line">
                <span class="name">Screen, Wi-Fi & Windows</span>
                <span class="pct num">{other}%</span>
              </div>
              <Meter value={other / top} color="var(--label-3)" height={5} label="Screen, Wi-Fi and Windows: {other}%" />
            </div>
          </li>
        {/if}
      </ul>
    {/if}
  </Card>
{/if}

<style>
  .sum {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .empty {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.45;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  li {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    min-height: 44px;
  }
  .mid {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .line {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  .name {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pct {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    flex-shrink: 0;
  }
  .sub {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: 500;
  }
  .oicon {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--fill);
    color: var(--label-2);
    flex-shrink: 0;
  }
  .sk {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .skrow {
    display: flex;
    gap: var(--sp-3);
    align-items: center;
  }
  .skt {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
</style>
