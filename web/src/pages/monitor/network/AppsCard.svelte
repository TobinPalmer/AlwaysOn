<!--
  Bandwidth: today / this-month data totals (+ 30-day bars) and the apps using the network right
  now: apps moving data right now float to the top with plain tabular rates (↓ 4.2 Mb/s ↑ 120 kb/s,
  only the top consumer tinted; a Paused / Limited badge sits next to the name); idle apps sit below, dimmed, with today's total. Rows only swap
  when one beats the other by > 20 % for two polls in a row, and the order is frozen while a
  finger is on the list (+ 2 s after), so rows never jump under a tap. Each opens Pause / Limit controls in a sheet. Hidden when
  the agent has neither endpoint. Skeleton only while the first load is pending; a failed first
  load shows an error with Retry.
  Data: GET /network/usage, GET /network/apps (polled 3 s), actions network.app_pause /
  network.app_resume / network.app_limit (+ miner.pause for the miner).
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { flip } from 'svelte/animate';
  import { cubicOut } from 'svelte/easing';
  import { settings } from '$lib/core/settings.svelte.js';
  import { api } from '$lib/core/api';
  import { runAction } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { bytes } from '$lib/core/format';
  import AppIcon from '../processes/AppIcon.svelte';
  import { poll, procLabel } from '../util';
  import { bitrate, errText, isUnsupported, unsupported, type AppUsage, type UsageTotals } from './net';

  let apps = $state<AppUsage[] | null>(null);
  let usage = $state<UsageTotals | null>(null);
  let appsGone = $state(unsupported.has('apps'));
  let usageGone = $state(unsupported.has('usage'));
  let failed = $state(false);
  let retrying = $state(false);

  /** ≥ 50 kb/s counts as "using the network"; below that is keep-alive chatter. */
  const ACTIVE_BPS = 50_000;
  const rate = (a: AppUsage) => (a.rx_bps ?? 0) + (a.tx_bps ?? 0);
  const isActive = (a: AppUsage) => !a.paused && rate(a) >= ACTIVE_BPS;
  // active apps first (fastest first), then idle ones by today's total
  const order = (a: AppUsage, b: AppUsage) =>
    Number(isActive(b)) - Number(isActive(a)) || (isActive(a) ? rate(b) - rate(a) : (b.today_bytes ?? 0) - (a.today_bytes ?? 0));

  // ---------------------------------------------------------------- stable ordering (hysteresis)
  /** y clearly out-ranks x: it became active while x isn't, or leads it by more than 20 %. */
  function beats(y: AppUsage, x: AppUsage) {
    const ay = isActive(y);
    const ax = isActive(x);
    if (ay !== ax) return ay;
    const vy = ay ? rate(y) : (y.today_bytes ?? 0);
    const vx = ax ? rate(x) : (x.today_bytes ?? 0);
    return vy > vx * 1.2 && vy > 0;
  }
  /** consecutive polls each "x above y, but y beats x" pair has held for */
  let streak = new Map<string, number>();
  let touching = false;
  let holdUntil = 0;
  const frozen = () => touching || Date.now() < holdUntil;
  function touchStart() {
    touching = true;
  }
  $effect(() => {
    const up = () => {
      if (!touching) return;
      touching = false;
      holdUntil = Date.now() + 2000;
    };
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  });
  /** Lay out a fresh poll against the current row order. */
  function arrange(fresh: AppUsage[]): AppUsage[] {
    const prev = apps ?? [];
    if (!prev.length) {
      streak = new Map();
      return fresh.slice().sort(order);
    }
    const by = new Map(fresh.map((a) => [a.name, a]));
    const kept = prev.map((a) => by.get(a.name)).filter((a): a is AppUsage => !!a);
    const seen = new Set(kept.map((a) => a.name));
    const next = [...kept, ...fresh.filter((a) => !seen.has(a.name)).sort(order)];
    if (frozen()) return next; // hold every row; values still update in place
    const s = new Map<string, number>();
    for (let i = 0; i < next.length; i++)
      for (let j = i + 1; j < next.length; j++) {
        if (!beats(next[j], next[i])) continue;
        const k = `${next[i].name}|${next[j].name}`;
        s.set(k, (streak.get(k) ?? 0) + 1);
      }
    streak = s;
    // bubble only the pairs that have out-ranked for two polls in a row
    for (let pass = 0; pass < next.length; pass++) {
      let moved = false;
      for (let i = 0; i + 1 < next.length; i++) {
        if ((s.get(`${next[i].name}|${next[i + 1].name}`) ?? 0) >= 2) {
          [next[i], next[i + 1]] = [next[i + 1], next[i]];
          moved = true;
        }
      }
      if (!moved) break;
    }
    return next;
  }

  async function loadApps() {
    if (appsGone) return;
    try {
      const r = await api.get<{ apps: AppUsage[] } | AppUsage[]>('/network/apps');
      apps = arrange(Array.isArray(r) ? r : (r?.apps ?? []));
      failed = false;
    } catch (e) {
      if (isUnsupported(e)) {
        unsupported.add('apps');
        appsGone = true;
      } else failed = true;
    }
  }
  async function loadUsage() {
    if (usageGone) return;
    try {
      usage = await api.get<UsageTotals>('/network/usage');
    } catch (e) {
      if (isUnsupported(e)) {
        unsupported.add('usage');
        usageGone = true;
      }
    }
  }
  $effect(() => {
    loadUsage();
    // poll() only starts the interval; fetch right away so the list doesn't sit on a skeleton for 3 s
    void loadApps();
    return poll(loadApps, 3000);
  });
  export function refresh() {
    return Promise.all([loadApps(), loadUsage()]);
  }
  async function retry() {
    haptic('light');
    retrying = true;
    await loadApps();
    retrying = false;
    if (failed) haptic('error');
  }

  const NAMES: Record<string, string> = {
    steam: 'Steam',
    chrome: 'Chrome',
    msedge: 'Edge',
    'ms-teams': 'Teams',
    teams: 'Teams',
    firefox: 'Firefox',
    onedrive: 'OneDrive',
    svchost: 'Windows services',
    spotify: 'Spotify',
    discord: 'Discord',
    bzminer: 'BzMiner',
    'alwayson-agent': 'AlwaysOn',
  };
  const nice = (n: string) => NAMES[procLabel(n).toLowerCase()] ?? procLabel(n);
  const isMiner = (n: string) => /miner|nicehash|xmrig|t-rex/i.test(n);

  let all = $state(false);
  const activeCount = $derived((apps ?? []).filter(isActive).length);
  // always show every active app (even one still waiting to climb); idle ones fill up to 5 rows
  const lastActive = $derived((apps ?? []).findLastIndex(isActive));
  const shown = $derived((apps ?? []).slice(0, all ? 12 : Math.max(5, lastActive + 1)));
  /** the single app moving the most data right now: the only row whose rate is tinted */
  const top = $derived.by(() => {
    let best: AppUsage | null = null;
    for (const a of apps ?? []) if (isActive(a) && (!best || rate(a) > rate(best))) best = a;
    return best?.name ?? null;
  });
  const anim = $derived(settings.reducedMotion ? 0 : 1);
  const days = $derived(usage?.days?.slice(-30) ?? []);
  const dayMax = $derived(Math.max(1, ...days.map((d) => d.rx_bytes + d.tx_bytes)));

  // ------------------------------------------------------------------ controls
  let sel = $state<AppUsage | null>(null);
  let sheetOpen = $state(false);
  let busy = $state(false);
  const live = $derived(sel ? ((apps ?? []).find((a) => a.name === sel!.name) ?? sel) : null);
  const LIMITS = [
    { value: '0', label: 'None' },
    { value: '1000000', label: '1' },
    { value: '5000000', label: '5' },
    { value: '10000000', label: '10' },
    { value: '25000000', label: '25' },
  ];
  function open(a: AppUsage) {
    sel = a;
    sheetOpen = true;
  }
  async function act(id: string, args: Record<string, unknown>, done: string, patch: Partial<AppUsage>) {
    if (busy || !live) return;
    busy = true;
    const name = live.name;
    const before = apps;
    apps = (apps ?? []).map((a) => (a.name === name ? { ...a, ...patch } : a));
    try {
      await runAction(id, args, { silent: true });
      haptic('success');
      toast.show(done, { icon: 'check', duration: 1800 });
      loadApps();
    } catch (e) {
      apps = before;
      haptic('error');
      toast.error(isUnsupported(e) ? `${nice(name)}: not supported on this PC yet` : errText(e));
    } finally {
      busy = false;
    }
  }
  const pause = (a: AppUsage) => {
    sel = a;
    return act('network.app_pause', { name: a.name }, `Paused network for ${nice(a.name)}`, { paused: true, rx_bps: 0, tx_bps: 0 });
  };
  const resume = (a: AppUsage) => {
    sel = a;
    return act('network.app_resume', { name: a.name }, `${nice(a.name)} is back online`, { paused: false, limit_bps: null });
  };
  const limit = (a: AppUsage, bps: number | null) => {
    sel = a;
    return act('network.app_limit', { name: a.name, limit_bps: bps }, bps ? `${nice(a.name)} limited to ${bitrate(bps)}` : `Removed limit for ${nice(a.name)}`, { limit_bps: bps, paused: false });
  };
  const menu = (a: AppUsage): MenuItem[] => [
    a.paused ? { label: 'Resume', icon: 'play', run: () => resume(a) } : { label: 'Pause network', icon: 'pause', run: () => pause(a) },
    { label: 'Limit to 5 Mb/s', icon: 'gauge', run: () => limit(a, 5e6), checked: a.limit_bps === 5e6 },
    { label: 'Details', icon: 'info', run: () => open(a) },
  ];
</script>

{#if !(appsGone && usageGone)}
  <Card title="Bandwidth" icon="chart" tint="cool" meta={apps ? (activeCount ? `${activeCount} active` : 'Quiet') : undefined}>
    {#if !usageGone}
      <div class="totals">
        <div class="tcell">
          <span class="tl">Today</span>
          {#if usage}
            <span class="tv metric">{bytes(usage.today.rx_bytes + usage.today.tx_bytes)}</span>
            <span class="ts num">↓ {bytes(usage.today.rx_bytes)} · ↑ {bytes(usage.today.tx_bytes)}</span>
          {:else}<Skeleton w="70px" h="22px" />{/if}
        </div>
        <div class="tcell">
          <span class="tl">This month</span>
          {#if usage}
            <span class="tv metric">{bytes(usage.month.rx_bytes + usage.month.tx_bytes)}</span>
            <span class="ts num">{usage.cap_bytes ? `of ${bytes(usage.cap_bytes, 1)} cap` : `↑ ${bytes(usage.month.tx_bytes)} up`}</span>
          {:else}<Skeleton w="70px" h="22px" />{/if}
        </div>
        {#if days.length > 5}
          <div class="days" role="img" aria-label="Daily data use, last {days.length} days">
            {#each days as d, i (d.date)}
              <span class:today={i === days.length - 1} style="--h:{Math.max(0.06, (d.rx_bytes + d.tx_bytes) / dayMax)}; animation-delay:{i * 12}ms"></span>
            {/each}
          </div>
        {/if}
      </div>
      {#if usage?.cap_bytes}
        <div class="cap" aria-hidden="true"><span style="transform:scaleX({Math.min(1, (usage.month.rx_bytes + usage.month.tx_bytes) / usage.cap_bytes)})"></span></div>
      {/if}
    {/if}

    {#if !appsGone}
      <div class="apps" class:sep={!usageGone}>
        <div class="ah">
          <span>Apps on the network</span>
          <span>Now</span>
        </div>
        {#if failed && !apps}
          <div class="err">
            <EmptyState compact icon="warning" tone="warn" title="Couldn't read per-app traffic" body="The PC didn't answer. Totals above may still be current." action={{ label: retrying ? 'Retrying…' : 'Retry', icon: 'refresh', onclick: retry }} />
          </div>
        {:else if !apps}
          <div class="skel" aria-busy="true" aria-label="Loading apps">
            {#each [0, 1, 2] as k (k)}
              <div class="srow"><Skeleton w="34px" h="34px" r="9px" /><span class="sl"><Skeleton w="46%" h="13px" /><Skeleton w="28%" h="11px" /></span><Skeleton w="64px" h="22px" r="11px" /></div>
            {/each}
          </div>
        {:else if !apps.length}
          <p class="empty">No app has used the network today.</p>
        {:else}
          {#if !activeCount}<p class="quiet">Nothing is using the network right now.</p>{/if}
          <div class="alist" role="list" onpointerdown={touchStart}>
            {#each shown as a (a.name)}
              {@const on = isActive(a)}
              <div class="ai" role="listitem" animate:flip={{ duration: 300 * anim, easing: cubicOut }}>
                <ContextMenu items={menu(a)} title={nice(a.name)}>
                  <button
                    class="arow interactive-child"
                    class:paused={a.paused}
                    class:idle={!on && !a.paused}
                    onclick={() => open(a)}
                    aria-label="{nice(a.name)}, {on ? `down ${bitrate(a.rx_bps)}, up ${bitrate(a.tx_bps)}` : a.paused ? 'paused' : 'idle'}{a.limit_bps && !a.paused ? `, limited to ${bitrate(a.limit_bps)}` : ''}, {bytes(a.today_bytes)} today"
                  >
                    <span class="ic"><AppIcon name={a.name} title={nice(a.name)} size={34} /></span>
                    <span class="am">
                      <span class="an">
                        <span class="nm">{nice(a.name)}</span>
                        {#if a.paused}<span class="bdg"><Badge tone="warn">Paused</Badge></span>{:else if a.limit_bps}<span class="bdg"><Badge tone="accent">Limited · {bitrate(a.limit_bps)}</Badge></span>{/if}
                      </span>
                      <span class="ar num">{bytes(a.today_bytes)} today</span>
                    </span>
                    {#if a.paused}
                      <span class="idle-l">No traffic</span>
                    {:else if on}
                      <span class="rates num" class:top={a.name === top}>
                        <span><span class="arr">↓</span> {bitrate(a.rx_bps)}</span>
                        <span><span class="arr">↑</span> {bitrate(a.tx_bps)}</span>
                      </span>
                    {:else}
                      <span class="idle-l">Idle</span>
                    {/if}
                    <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={14} stroke={2.25} /></span>
                  </button>
                </ContextMenu>
              </div>
            {/each}
          </div>
          {#if apps.length > 5}
            <button class="more interactive-child" onclick={() => (all = !all)}>{all ? 'Show less' : `Show all ${apps.length}`}</button>
          {/if}
        {/if}
      </div>
    {/if}
  </Card>
{/if}

<Sheet bind:open={sheetOpen} title={live ? nice(live.name) : ''} subtitle={live?.pid ? `PID ${live.pid}` : undefined} closeButton detents={['medium']}>
  {#if live}
    {@const a = live}
    <div class="sheet">
      <div class="now">
        <div><span class="tl">Download</span><span class="tv metric num">{bitrate(a.rx_bps)}</span></div>
        <div><span class="tl">Upload</span><span class="tv metric num">{bitrate(a.tx_bps)}</span></div>
        <div><span class="tl">Today</span><span class="tv metric num">{bytes(a.today_bytes)}</span></div>
      </div>

      <div class="ctl">
        {#if a.paused}
          <Button variant="filled" full icon="play" loading={busy} onclick={() => resume(a)}>Resume network access</Button>
        {:else}
          <Button variant="tinted" full icon="pause" loading={busy} onclick={() => pause(a)}>Pause network access</Button>
        {/if}
        <p class="hint">{a.paused ? 'This app is blocked from the network until you resume it.' : 'Blocks this app from the network until you resume it. Nothing else is affected.'}</p>
      </div>

      <div class="ctl">
        <span class="cl">Limit bandwidth <small>Mb/s</small></span>
        <Segmented options={LIMITS} value={String(a.limit_bps ?? 0)} onchange={(v: string) => limit(a, Number(v) || null)} label="Bandwidth limit in megabits per second" />
        <p class="hint">Caps download and upload so big transfers don't slow everything else down.</p>
      </div>

      {#if isMiner(a.name)}
        <div class="ctl">
          <Button
            variant="gray"
            full
            icon="pickaxe"
            onclick={async () => {
              try {
                await runAction('miner.pause', {}, { silent: true });
                haptic('success');
                toast.success('Miner paused');
              } catch (e) {
                toast.error(e);
              }
            }}>Pause the miner instead</Button
          >
          <p class="hint">Stops mining (and its pool traffic) entirely; resume from the Miner tab.</p>
        </div>
      {/if}
    </div>
  {/if}
</Sheet>

<style>
  .totals {
    display: grid;
    grid-template-columns: auto auto 1fr;
    gap: var(--sp-4);
    align-items: end;
  }
  .tcell {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .tl {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .tv {
    font-size: var(--fs-title2);
    line-height: 1.15;
    white-space: nowrap;
  }
  .ts {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    white-space: nowrap;
  }
  .days {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 44px;
    min-width: 0;
  }
  .days span {
    flex: 1;
    height: 100%;
    border-radius: 2px;
    background: color-mix(in oklch, var(--cool) 35%, transparent);
    transform: scaleY(var(--h));
    transform-origin: bottom;
    animation: grow 500ms var(--spring-smooth) both;
  }
  .days span.today {
    background: var(--cool);
  }
  @keyframes grow {
    from {
      transform: scaleY(0);
    }
  }
  .cap {
    height: 4px;
    margin-top: var(--sp-3);
    border-radius: 2px;
    background: var(--track);
    overflow: hidden;
  }
  .cap span {
    display: block;
    height: 100%;
    background: var(--cool);
    transform-origin: left;
  }
  .apps.sep {
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .ah {
    display: flex;
    justify-content: space-between;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    padding-bottom: 4px;
  }
  .arow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 54px;
    padding: 6px 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    transition: opacity 200ms;
  }
  .arow:active {
    opacity: 0.55;
  }
  .ai + .ai {
    border-top: 0.5px solid var(--separator);
  }
  .arow.paused .ic,
  .arow.paused .nm,
  .arow.paused .ar {
    opacity: 0.55;
  }
  .bdg {
    display: inline-flex;
    flex-shrink: 0;
    font-size: var(--fs-caption1, 12px);
    font-weight: var(--w-semibold);
  }
  .bdg :global(.badge) {
    height: 20px;
    padding: 0 7px;
  }
  .chev {
    flex-shrink: 0;
    display: flex;
    margin-left: -4px;
    color: var(--label-4, var(--label-3));
  }
  .arow.idle .ic {
    opacity: 0.6;
  }
  .ic {
    display: flex;
    flex-shrink: 0;
  }
  .arow.idle .nm {
    color: var(--label-2);
  }
  .nm {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rates {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 1px;
    font-size: var(--fs-footnote);
    font-variant-numeric: tabular-nums;
    color: var(--label-2);
    text-align: right;
    white-space: nowrap;
  }
  .rates .arr {
    color: var(--label-3);
  }
  .rates.top {
    color: var(--cool);
    font-weight: var(--w-semibold);
  }
  .rates.top .arr {
    color: inherit;
    opacity: 0.7;
  }
  .idle-l {
    flex-shrink: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .quiet {
    margin: 2px 0 4px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .skel {
    display: flex;
    flex-direction: column;
  }
  .srow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 54px;
  }
  .sl {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .err {
    padding: var(--sp-2) 0 var(--sp-1);
  }
  .am {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .an {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-body);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .ar {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .more {
    width: 100%;
    min-height: 44px;
    border: 0;
    border-top: 0.5px solid var(--separator);
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .empty {
    margin: var(--sp-2) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }

  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5, 20px);
    padding-bottom: var(--sp-6);
  }
  .now {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .now > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .now .tv {
    font-size: var(--fs-title3);
  }
  .ctl {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .cl {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    padding-left: var(--sp-1);
  }
  .cl small {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .hint {
    margin: 0;
    padding: 0 var(--sp-1);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
</style>
