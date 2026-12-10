<!--
  "What's using battery": each app's share of the energy drawn during the latest on-battery
  session (or the current one while unplugged), from GET /battery/apps (proposed). Hidden when the
  agent doesn't have the endpoint; a short empty state before the PC has ever run unplugged.
  Each app row opens it in Processes; the top drainer gets an inline "Efficiency mode" action
  (POST /processes/{pid}/efficiency for each of its processes, found with GET /processes?filter=).
  <AppsCard plugged={b.plugged} />
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Meter from '../Meter.svelte';
  import AppIcon from '../processes/AppIcon.svelte';
  import { friendlyName } from '../processes/signatures';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { hm, whenLabel, type AppDrain, type BatteryApps } from './analysis';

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
    if (top1) untrack(() => probeEco(top1.exe));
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

  /** the same short names as Processes ("Chrome", "VS Code"); the agent's name for unknown apps */
  const nameOf = (a: AppDrain) => friendlyName(a.exe, { short: true, description: a.name });

  const s = $derived(data?.session ?? null);
  const apps = $derived((data?.apps ?? []).filter((a) => a.share_pct >= 1).sort((a, b) => b.share_pct - a.share_pct).slice(0, 6));
  const other = $derived.by(() => {
    if (!data) return 0;
    const listed = apps.reduce((n, a) => n + a.share_pct, 0);
    return Math.max(0, Math.round(data.other_pct ?? 100 - listed));
  });
  const top = $derived(Math.max(1, ...apps.map((a) => a.share_pct), other));

  const meta = $derived(s ? (s.live ? 'Now' : hm(s.to_ms - s.from_ms)) : undefined);
  /** when + how far it fell + average draw; each piece wraps as a whole */
  const summary = $derived.by(() => {
    if (!s) return [] as string[];
    const when = whenLabel(s.from_ms);
    // the duration already sits in the card's meta
    const parts = [`Unplugged ${s.live ? when.replace(/^today /, '') : when}`];
    if (s.start_pct != null && s.end_pct != null) parts.push(`${Math.round(s.start_pct)}% → ${Math.round(s.end_pct)}%`);
    if (s.avg_w) parts.push(`${Math.round(s.avg_w)} W avg`);
    return parts;
  });
  const sub = (a: AppDrain) => {
    const parts: string[] = [];
    if (a.wh != null) parts.push(`${a.wh < 10 ? a.wh.toFixed(1) : Math.round(a.wh)} Wh`);
    if (a.fg_min) parts.push(`${hm(a.fg_min * 60e3)} on screen`);
    else if (a.fg_min === 0) parts.push('In the background');
    return parts.join(' · ');
  };
  const aiData = $derived(s ? { session: s, apps: apps.map((a) => ({ name: nameOf(a), share_pct: a.share_pct, wh: a.wh, fg_min: a.fg_min })), other_pct: other } : null);

  // ------------------------------------------------------------------ efficiency mode for the top drainer
  interface ProcRow {
    pid: number;
    name: string;
    efficiency?: boolean | null;
  }
  /** Windows itself and the agent: the agent refuses these, so no action is offered */
  const SYSTEM = /^(system|idle|dwm|csrss|wininit|winlogon|services|lsass|smss|svchost|explorer|alwayson-agent)(\.exe)?$/i;
  const lc = (n: string) => n.toLowerCase().replace(/\.exe$/, '');
  const top1 = $derived(apps[0] && !SYSTEM.test(apps[0].exe) ? apps[0] : null);
  /** the top app's running processes; null = not running (or unknown) → no action */
  let eco = $state<{ exe: string; pids: number[]; on: boolean } | null>(null);
  let ecoBusy = $state(false);
  /** the agent has no efficiency endpoint: hide the action for good */
  let ecoMissing = $state(false);

  async function probeEco(exe: string) {
    if (ecoMissing) return;
    try {
      const r = await api.get<{ processes?: ProcRow[] }>(`/processes?filter=${encodeURIComponent(exe)}`, { timeoutMs: 8000 });
      const mine = (r?.processes ?? []).filter((p) => lc(p.name) === lc(exe));
      eco = mine.length ? { exe, pids: mine.map((p) => p.pid), on: mine.every((p) => p.efficiency === true) } : null;
    } catch {
      eco = null;
    }
  }
  let probed: string | null = null;
  $effect(() => {
    const exe = top1?.exe ?? null;
    if (exe === probed) return;
    probed = exe;
    eco = null;
    if (exe) untrack(() => probeEco(exe));
  });

  const routeMissing = (e: unknown) => e instanceof ApiError && (e.unsupported || e.status === 404 || e.status === 405 || e.status === 501);
  async function setEco(on: boolean) {
    const e = eco;
    const a = top1;
    if (!e || !a || ecoBusy) return;
    const name = nameOf(a);
    ecoBusy = true;
    const res = await Promise.allSettled(e.pids.map((pid) => api.post<{ pid: number; efficiency: boolean }>(`/processes/${pid}/efficiency`, { on })));
    ecoBusy = false;
    const ok = res.filter((x) => x.status === 'fulfilled').length;
    if (!ok) {
      const err = (res[0] as PromiseRejectedResult | undefined)?.reason;
      haptic('error');
      if (routeMissing(err)) {
        ecoMissing = true;
        toast.warning("This PC's agent can't use efficiency mode yet.");
      } else toast.error(err);
      return;
    }
    if (eco?.exe === e.exe) eco = { ...e, on };
    haptic('success');
    if (on) toast.undo(`Efficiency mode on for ${name}`, () => setEco(false), { icon: 'leaf' });
    else toast.show(`Efficiency mode off for ${name}`, { icon: 'leaf' });
  }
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
      <p class="sum num">
        {#each summary as part, i (i)}<span class="part" class:t-tertiary={i === 2}>{i ? ' · ' : ''}{part}</span>{/each}
      </p>
      <ul class="list">
        {#each apps as a, i (a.exe)}
          {@const name = nameOf(a)}
          <li>
            <Pressable class="row" feedback="highlight" to="processes" params={{ name: a.exe }} label="{name}, {Math.round(a.share_pct)}% of the battery used. Show in Processes">
              <AppIcon name={a.exe} title={name} size={30} />
              <div class="mid">
                <div class="line">
                  <span class="name">{name}</span>
                  <span class="pct num">{Math.round(a.share_pct)}%</span>
                </div>
                <Meter value={a.share_pct / top} color="var(--warn)" height={5} label="{name}: {Math.round(a.share_pct)}% of the energy used" />
                {#if sub(a)}<span class="sub num">{sub(a)}</span>{/if}
              </div>
              <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={14} stroke={2.4} /></span>
            </Pressable>
            {#if i === 0 && top1 && eco && !ecoMissing}
              <div class="act">
                {#if eco.on}
                  <span class="done" role="status"><Icon name="check-circle" size={15} stroke={2.2} />Efficiency mode on</span>
                {:else}
                  <Button variant="tinted" size="sm" icon="leaf" haptic="medium" loading={ecoBusy} onclick={() => setEco(true)}>Efficiency mode</Button>
                {/if}
              </div>
            {/if}
          </li>
        {/each}
        {#if other > 0}
          <li>
            <div class="row static">
              <span class="oicon" aria-hidden="true"><Icon name="ellipsis" size={16} stroke={2.2} /></span>
              <div class="mid">
                <div class="line">
                  <span class="name">Screen, Wi-Fi &amp; Windows</span>
                  <span class="pct num">{other}%</span>
                </div>
                <Meter value={other / top} color="var(--label-3)" height={5} label="Screen, Wi-Fi and Windows: {other}%" />
              </div>
              <span class="chev" aria-hidden="true"></span>
            </div>
          </li>
        {/if}
      </ul>
    {/if}
  </Card>
{/if}

<style>
  .sum {
    margin: 0 0 var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .part {
    white-space: nowrap;
  }
  .empty {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.45;
  }
  .list {
    list-style: none;
    margin: 0 calc(-1 * var(--card-pad));
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  /* full-bleed rows so the press highlight reaches the card edges */
  .list :global(.row) {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    min-height: 44px;
    padding: 7px var(--card-pad);
    box-sizing: border-box;
    transition: background-color 0.15s;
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
  .chev {
    display: grid;
    place-items: center;
    align-self: center;
    width: 14px;
    flex-shrink: 0;
    color: var(--label-3);
  }
  /* the inline action sits under the top drainer's text column */
  .act {
    display: flex;
    align-items: center;
    min-height: 44px;
    padding: 0 var(--card-pad) 4px calc(var(--card-pad) + 30px + var(--sp-3));
  }
  .done {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--good);
    animation: done-in 0.25s ease-out;
  }
  @keyframes done-in {
    from {
      opacity: 0;
      transform: scale(0.96);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .done {
      animation: none;
    }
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
