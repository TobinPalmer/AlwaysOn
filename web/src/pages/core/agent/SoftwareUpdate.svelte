<!--
  Software Update for the AlwaysOn agent (Your PC → Software Update).
  GET /agent/update → current/latest/notes; "Update Agent" → POST /agent/update, progress from the
  `agent.update` topic (downloading → verifying → installing → restarting), then /health is polled
  until the agent answers again on the new version. Agents without the endpoint (404/501) just show
  the version. Params (design review): autostart (starts an update as soon as one is offered).
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { on, hub } from '$lib/core/live.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { session } from '$lib/core/session.svelte.js';
  import { ago, bytes } from '$lib/core/format';
  import { timedHealth } from '../settings/util';

  interface Props {
    /** version the agent reports elsewhere (/agent/status or /info), shown when updates aren't supported */
    version?: string | null;
    pcName: string;
    autostart?: boolean;
    /** the agent is back on the new version */
    onupdated?: (version: string) => void;
  }
  let { version, pcName, autostart = false, onupdated }: Props = $props();

  interface UpdateInfo {
    current: string;
    latest: string;
    available: boolean;
    channel?: string;
    published_ms?: number | null;
    size_bytes?: number | null;
    notes?: string[];
    checked_ms?: number | null;
  }
  type Phase = 'idle' | 'starting' | 'downloading' | 'verifying' | 'installing' | 'restarting' | 'reconnecting' | 'done' | 'failed';
  interface Progress {
    phase: 'downloading' | 'verifying' | 'installing' | 'restarting' | 'failed';
    pct?: number;
    bytes?: number;
    total?: number;
    version?: string;
    error?: string;
  }

  let info = $state<UpdateInfo | null>(null);
  let load = $state<'loading' | 'ok' | 'error' | 'unsupported'>('loading');
  let loadError = $state('');
  let checking = $state(false);

  let phase = $state<Phase>('idle');
  let pct = $state(0);
  let got = $state(0);
  let total = $state(0);
  let target = $state('');
  let failure = $state('');
  let tookS = $state(0);
  let now = $state(Date.now());

  const busy = $derived(phase !== 'idle' && phase !== 'done' && phase !== 'failed');

  async function fetchInfo(check = false) {
    try {
      info = await api.get<UpdateInfo>(check ? '/agent/update?check=1' : '/agent/update', { timeoutMs: 15000, retries: 0 });
      load = 'ok';
      now = Date.now();
    } catch (e) {
      if (e instanceof ApiError && (e.unsupported || e.status === 404)) load = 'unsupported';
      else {
        load = 'error';
        loadError = e instanceof Error ? e.message : String(e);
      }
    }
  }

  let started = false;
  $effect(() => {
    if (started) return;
    started = true;
    void fetchInfo().then(() => {
      if (autostart && info?.available) void run(false);
    });
  });

  // asked before the connection was up (cold start / reconnect): ask again once the agent reports in
  let lastVersion: string | null | undefined;
  $effect(() => {
    const v = version;
    if (!v || v === lastVersion) return;
    lastVersion = v;
    untrack(() => {
      if ((load === 'unsupported' || load === 'error') && !busy) void fetchInfo();
    });
  });

  async function checkNow() {
    checking = true;
    await fetchInfo(true);
    checking = false;
    if (load === 'ok' && info) {
      haptic(info.available ? 'success' : 'light');
      if (!info.available) toast.show('AlwaysOn is up to date', { icon: 'check-circle', detail: `Version ${info.current}` });
    } else haptic('error');
  }

  // ------------------------------------------------------------------ update run
  let offProgress: (() => void) | null = null;
  let polling = false;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  let t0 = 0;
  let alive = true;
  onDestroy(() => {
    alive = false;
    offProgress?.();
    clearTimeout(fallback);
  });

  function onProgress(p: Progress) {
    if (!busy) return;
    if (p.version) target = p.version;
    if (p.phase === 'failed') return fail(p.error ?? 'The update didn’t install. Your current version is still running.');
    if (phase === 'reconnecting') return;
    phase = p.phase;
    if (typeof p.pct === 'number') pct = Math.max(pct, Math.min(100, p.pct));
    if (p.total) total = p.total;
    if (typeof p.bytes === 'number') got = p.bytes;
    if (p.phase === 'restarting') void waitForAgent();
  }

  async function run(fromTap = true) {
    if (!info?.available || busy) return;
    if (fromTap) haptic('medium');
    phase = 'starting';
    pct = 0;
    got = 0;
    total = info.size_bytes ?? 0;
    target = info.latest;
    failure = '';
    t0 = Date.now();
    offProgress?.();
    offProgress = on<Progress>('agent.update', onProgress);
    try {
      const r = await api.post<{ ok: boolean; version?: string; eta_s?: number }>('/agent/update', {}, { timeoutMs: 30000, retries: 0 });
      if (r.version) target = r.version;
      if (phase === 'starting') phase = 'downloading';
      // agents that don't publish progress: start watching for the restart after a moment
      fallback = setTimeout(() => {
        if (busy && pct === 0 && phase !== 'restarting') void waitForAgent();
      }, 6000);
    } catch (e) {
      fail(e instanceof ApiError && e.status === 409 ? e.message : e instanceof Error ? e.message : 'Couldn’t start the update.');
    }
  }

  function fail(msg: string) {
    offProgress?.();
    offProgress = null;
    clearTimeout(fallback);
    phase = 'failed';
    failure = msg;
    toast.error('Update didn’t finish', { detail: msg });
  }

  /** Poll /health until the agent answers on the new version (it restarts in between). */
  async function waitForAgent() {
    if (polling) return;
    polling = true;
    const deadline = Date.now() + 120_000;
    let wentAway = false;
    try {
      while (alive && Date.now() < deadline && busy) {
        const h = await timedHealth('', 2500);
        if (!h.ok) {
          wentAway = true;
          phase = 'reconnecting';
        } else if (h.version && h.version === target) {
          return finish();
        } else if (wentAway && h.version && h.version !== target) {
          // came back, but on the old version: the installer rolled back
          return fail(`${pcName} restarted on ${h.version}. The new version didn’t install.`);
        }
        await new Promise((r) => setTimeout(r, wentAway ? 700 : 1000));
      }
      if (alive && busy) fail(`${pcName} hasn’t come back yet. It may still be installing; check the PC if this persists.`);
    } finally {
      polling = false;
    }
  }

  async function finish() {
    offProgress?.();
    offProgress = null;
    clearTimeout(fallback);
    tookS = Math.max(1, Math.round((Date.now() - t0) / 1000));
    phase = 'done';
    if (info) info = { ...info, current: target, available: false, checked_ms: Date.now() };
    toast.success(`Updated to ${target}`, { icon: 'check-circle', detail: `${pcName} is back online.` });
    session.refresh().catch(() => {});
    onupdated?.(target);
  }

  const STEPS = ['Download', 'Verify', 'Install', 'Restart'] as const;
  const stepIndex = $derived(
    phase === 'starting' || phase === 'downloading' ? 0 : phase === 'verifying' ? 1 : phase === 'installing' ? 2 : phase === 'restarting' || phase === 'reconnecting' ? 3 : -1,
  );
  const label = $derived(
    phase === 'starting'
      ? 'Preparing…'
      : phase === 'downloading'
        ? 'Downloading…'
        : phase === 'verifying'
          ? 'Verifying…'
          : phase === 'installing'
            ? 'Installing…'
            : phase === 'restarting'
              ? 'Restarting the agent…'
              : 'Reconnecting…',
  );
  const detail = $derived(
    phase === 'downloading' && total
      ? `${bytes(got, 1)} of ${bytes(total, 1)}`
      : phase === 'verifying'
        ? 'Checking the signature'
        : phase === 'installing'
          ? 'Replacing the agent on the PC'
          : phase === 'restarting'
            ? 'About 5 seconds'
            : phase === 'reconnecting'
              ? `Waiting for ${pcName}`
              : '',
  );
  const indeterminate = $derived(phase === 'starting' || phase === 'restarting' || phase === 'reconnecting');
  const shownPct = $derived(phase === 'downloading' ? pct : phase === 'verifying' || phase === 'installing' ? 100 : 0);
  const released = $derived(info?.published_ms ? ago(info.published_ms, now) : null);
</script>

<ListGroup
  header="Software Update"
  footer={load === 'ok' && info?.available && phase !== 'done'
    ? `${released ? `Released ${released}. ` : ''}The agent restarts by itself and the app reconnects in about 15 seconds. ${pcName} keeps running.`
    : undefined}
>
  {#if load === 'loading'}
    <div class="head" aria-busy="true" aria-label="Checking for updates">
      <Skeleton w="44px" h="44px" r="12px" />
      <div class="sk"><Skeleton w="48%" h="15px" /><Skeleton w="64%" h="12px" /></div>
    </div>
  {:else if load === 'unsupported'}
    <div class="head">
      <span class="app neutral"><Icon name="package" size={22} stroke={2} /></span>
      <div class="htext">
        <strong>AlwaysOn {version ?? ''}</strong>
        <span>Update the agent on the PC to get new versions.</span>
      </div>
    </div>
  {:else if load === 'error'}
    <div class="head">
      <span class="app warn"><Icon name="warning" size={22} stroke={2} /></span>
      <div class="htext">
        <strong>Couldn’t Check for Updates</strong>
        <span>{loadError || 'The update server didn’t answer.'}</span>
      </div>
      <Button variant="plain" size="sm" loading={checking} onclick={checkNow}>Try Again</Button>
    </div>
  {:else if info && phase === 'done'}
    <div class="head">
      <span class="app good pop"><Icon name="check" size={24} stroke={2.6} /></span>
      <div class="htext">
        <strong>Updated to {info.current}</strong>
        <span>Back online after {tookS} s. Everything kept running.</span>
      </div>
    </div>
    {#if info.notes?.length}{@render notes(`What’s New in ${info.current}`, info.notes)}{/if}
  {:else if info && (info.available || busy || phase === 'failed')}
    <div class="head">
      <span class="app accent"><Icon name="download" size={22} stroke={2.2} /></span>
      <div class="htext">
        <strong>AlwaysOn {info.latest}</strong>
        <span>{[info.current ? `You have ${info.current}` : null, info.size_bytes ? bytes(info.size_bytes, 1) : null].filter(Boolean).join(' · ')}</span>
      </div>
      <Badge tone="accent">New</Badge>
    </div>
    {#if info.notes?.length}{@render notes('What’s New', info.notes)}{/if}
    <div class="act">
      {#if busy}
        <div class="prog" role="status" aria-live="polite">
          <div class="pline">
            <span class="plabel">
              {#if indeterminate}<Spinner size={14} />{/if}
              {label}
            </span>
            {#if phase === 'downloading'}<span class="ppct num">{Math.round(pct)}%</span>{/if}
          </div>
          <div class="track" class:ind={indeterminate}>
            <span class="fill" style="transform: scaleX({indeterminate ? 1 : shownPct / 100})"></span>
          </div>
          <div class="pfoot">
            <span class="num">{detail}</span>
            <ol class="steps" aria-label="Update steps">
              {#each STEPS as s, i (s)}
                <li class:done={i < stepIndex} class:now={i === stepIndex} aria-current={i === stepIndex ? 'step' : undefined}>{s}</li>
              {/each}
            </ol>
          </div>
        </div>
      {:else}
        {#if phase === 'failed'}<p class="err" role="alert">{failure}</p>{/if}
        <Button size="lg" full icon="download" disabled={hub.status === 'offline'} onclick={() => run()}>
          {phase === 'failed' ? 'Try Again' : 'Update Agent'}
        </Button>
      {/if}
    </div>
  {:else if info}
    <div class="head">
      <span class="app good"><Icon name="check" size={24} stroke={2.6} /></span>
      <div class="htext">
        <strong>AlwaysOn Is Up to Date</strong>
        <span class="num">Version {info.current}{info.checked_ms ? ` · Checked ${ago(info.checked_ms, now)}` : ''}</span>
      </div>
      <Button variant="plain" size="sm" loading={checking} onclick={checkNow}>Check Now</Button>
    </div>
  {/if}
</ListGroup>

{#snippet notes(title: string, list: string[])}
  <div class="notes">
    <h4>{title}</h4>
    <ul>
      {#each list as n, i (i)}<li>{n}</li>{/each}
    </ul>
  </div>
{/snippet}

<style>
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 72px;
    padding: var(--sp-3) var(--sp-4);
  }
  .sk {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .app {
    flex: none;
    width: 44px;
    height: 44px;
    border-radius: 12px;
    display: grid;
    place-items: center;
    color: #fff;
  }
  .app.accent {
    background: var(--accent);
    color: var(--on-accent);
  }
  .app.good {
    background: var(--good);
  }
  .app.warn {
    background: var(--warn);
  }
  .app.neutral {
    background: oklch(0.56 0.012 var(--hue));
  }
  .app.pop {
    animation: pop 520ms var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1)) both;
  }
  @keyframes pop {
    from {
      transform: scale(0.6);
      opacity: 0;
    }
  }
  .htext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .htext strong {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .htext span {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.35;
  }
  .notes {
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    border-top: 0.5px solid var(--separator, var(--hairline));
    margin-left: var(--sp-4);
    padding-left: 0;
  }
  .notes h4 {
    margin: 0 0 var(--sp-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .notes ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .notes li {
    position: relative;
    padding-left: 14px;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
  }
  .notes li::before {
    content: '';
    position: absolute;
    left: 2px;
    top: 0.6em;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--label-4, var(--label-3));
  }
  .act {
    padding: 0 var(--sp-4) var(--sp-4);
  }
  .err {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--bad);
  }
  .prog {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-1) 0 2px;
  }
  .pline {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  .plabel {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ppct {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .track {
    position: relative;
    height: 6px;
    border-radius: 3px;
    background: var(--fill-3);
    overflow: hidden;
  }
  .fill {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--accent);
    transform-origin: left center;
    transition: transform 260ms var(--ease-out, ease-out);
  }
  .track.ind .fill {
    animation: breathe 1.4s ease-in-out infinite;
  }
  @keyframes breathe {
    50% {
      opacity: 0.45;
    }
  }
  :global([data-motion='reduce']) .track.ind .fill {
    animation: none;
    opacity: 0.7;
  }
  .pfoot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    min-height: 18px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .steps {
    display: flex;
    gap: 10px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .steps li {
    color: var(--label-4, var(--label-3));
  }
  .steps li.done {
    color: var(--label-2);
  }
  .steps li.now {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
</style>
