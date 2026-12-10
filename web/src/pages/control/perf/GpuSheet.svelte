<!--
  GPU mode switch sheet. Three flows:
   • Eco / Standard: hold to confirm. If Eco is blocked (409 lists the processes holding the dGPU),
     each app gets a one-tap "Close" (and "Close All and Switch"), "Switch When These Close" queues
     a deferred switch the agent performs when the last one exits; forcing stays a secondary hold.
   • Ultimate (or leaving it): the MUX flip needs a restart — "Switch Now and Restart" (hold; queues
     the switch then POST /power/restart {delay_s}) / "Switch at Next Restart" / "Cancel".
   • A switch already queued for the next restart: Restart Now / Cancel Switch.
  Deep-linkable from Performance via ?sheet=gpu&mode=eco|standard|ultimate.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { GpuMode } from '$lib/types/system';
  import type { IconName } from '$lib/ui/icons';
  import type { DgpuApp, PerfStateX } from './types';
  import AppIcon from './AppIcon.svelte';

  interface Props {
    open?: boolean;
    target: GpuMode | null;
    state: PerfStateX | null;
    onstate: (s: PerfStateX) => void;
  }
  let { open = $bindable(false), target, state: ps, onstate }: Props = $props();

  const GPU_LABEL: Record<GpuMode, string> = { eco: 'Eco', standard: 'Standard', ultimate: 'Ultimate' };
  const RESTART_DELAY = 30;

  const current = $derived(ps?.gpu_mode ?? null);
  const pending = $derived(ps?.gpu_mode_pending ?? null);
  const needsRestart = $derived(!!target && (target === 'ultimate' || current === 'ultimate'));
  const queued = $derived(!!target && pending === target);

  let busy = $state<string | null>(null);
  let apps = $state<DgpuApp[] | null>(null);
  let closing = $state<Set<string>>(new Set());

  // fresh state each time it opens / retargets; restart flows warn up front
  let preflight = $state(false);
  $effect(() => {
    if (!open) return;
    const t = target;
    apps = null;
    closing = new Set();
    busy = null;
    if (needsRestart && !queued) haptic('warning');
    // Eco: ask up front who holds the dGPU so the list shows before anything is attempted
    // (GET /perf/dgpu-apps; agents without it 404 → we fall back to the 409 on switch)
    if (t === 'eco' && current !== 'eco') {
      preflight = true;
      api
        .get<{ apps: DgpuApp[] }>('/perf/dgpu-apps')
        .then((r) => {
          if (open && target === t && apps == null && r?.apps?.length) apps = r.apps;
        })
        .catch(() => {})
        .finally(() => (preflight = false));
    }
  });

  const title = $derived(
    !target ? '' : queued ? `${GPU_LABEL[target]} After Restart` : needsRestart ? `${GPU_LABEL[target]} Needs a Restart` : apps ? 'Close Apps Using the GPU' : `Switch to ${GPU_LABEL[target]}?`,
  );

  function done(r: PerfStateX | null, msg: string, icon: IconName = 'gpu') {
    if (r?.modes) onstate(r);
    haptic('success');
    toast.success(msg, { icon });
    open = false;
  }

  /** Parse a 409 into the apps holding the dGPU (structured `apps` when the agent sends it). */
  function conflictApps(e: ApiError): DgpuApp[] {
    const body = e.body as { apps?: DgpuApp[] } | undefined;
    if (Array.isArray(body?.apps)) return body.apps;
    const m = /\(([^)]+)\)/.exec(e.message);
    return m ? m[1].split(/,\s*/).map((name) => ({ name })) : [];
  }

  async function post(body: Record<string, unknown>) {
    return api.post<PerfStateX>('/perf/gpu-mode', body, { timeoutMs: 30000 });
  }

  async function switchMode(opts: { force?: boolean; close?: string[] } = {}): Promise<boolean> {
    if (!target) return false;
    try {
      const r = await post({ mode: target, force: opts.force || undefined, close: opts.close?.length ? opts.close : undefined });
      done(r, target === 'eco' ? 'Discrete GPU turned off' : 'Discrete GPU available again');
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const list = conflictApps(e);
        if (!apps) haptic('warning');
        apps = list;
      } else {
        haptic('error');
        toast.error(e);
      }
      return false;
    }
  }

  /** Agents without `close[]` support: end the process ourselves, then retry. */
  async function killDirect(names: string[]) {
    await Promise.allSettled(names.map((n) => (/^bzminer/i.test(n) ? api.post('/miner/stop', {}) : api.post('/processes/kill-by-name', { name: n }))));
  }

  async function closeAndSwitch(names: string[]) {
    if (!names.length || busy) return;
    haptic('medium');
    busy = names.length > 1 ? 'all' : names[0];
    closing = new Set([...closing, ...names]);
    try {
      if (await switchMode({ close: names })) return;
      const stuck = names.filter((n) => apps?.some((a) => a.name === n));
      if (stuck.length) {
        await killDirect(stuck);
        await switchMode();
      }
    } finally {
      busy = null;
      closing = new Set();
    }
  }

  async function confirm() {
    busy = 'switch';
    await switchMode();
    busy = null;
  }
  async function force() {
    busy = 'force';
    await switchMode({ force: true });
    busy = null;
  }

  /** Deferred switch: the agent watches the listed processes and switches when the last exits. */
  async function defer() {
    if (!target || !apps?.length) return;
    busy = 'defer';
    haptic('medium');
    const names = apps.map((a) => a.name);
    try {
      const r = await post({ mode: target, when_free: true, wait_for: names });
      if (r?.modes) onstate(r);
      haptic('success');
      const what = apps.length === 1 ? appLabel(apps[0]) : `these ${apps.length} apps`;
      toast.undo(`${GPU_LABEL[target]} turns on when ${what} close${apps.length === 1 ? 's' : ''}`, () => void cancelDeferred(), { icon: 'clock', duration: 6000 });
      open = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  async function cancelDeferred() {
    if (!current) return;
    try {
      const r = await post({ mode: current, cancel_deferred: true });
      if (r?.modes) onstate(r);
      toast.show('Waiting switch cancelled', { icon: 'check' });
    } catch (e) {
      toast.error(e);
    }
  }

  async function queue(now: boolean) {
    if (!target || !current) return;
    const from = current;
    const to = target;
    busy = now ? 'now' : 'later';
    try {
      const r = await post({ mode: to, on_restart: true });
      if (r?.modes) onstate(r);
      if (now) {
        await api.post('/power/restart', { delay_s: RESTART_DELAY });
        haptic('success');
        toast.undo(`Restarting in ${RESTART_DELAY} s to turn on ${GPU_LABEL[to]}`, () => cancelRestart(from), { icon: 'restart', duration: 8000 });
      } else {
        haptic('success');
        toast.undo(`${GPU_LABEL[to]} turns on at the next restart`, () => cancelQueued(from), { icon: 'gpu' });
      }
      open = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  async function restartNow() {
    busy = 'now';
    try {
      await api.post('/power/restart', { delay_s: RESTART_DELAY });
      haptic('success');
      toast.undo(`Restarting in ${RESTART_DELAY} s`, () => void api.post('/power/cancel', {}).catch(toast.error), { icon: 'restart', duration: 8000 });
      open = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  async function cancelRestart(from: GpuMode) {
    try {
      await api.post('/power/cancel', {});
      await cancelQueued(from, false);
      toast.show('Restart cancelled', { icon: 'check' });
    } catch (e) {
      toast.error(e);
    }
  }
  async function cancelQueued(from: GpuMode, say = true) {
    try {
      const r = await post({ mode: from });
      if (r?.modes) onstate(r);
      if (say) toast.show('GPU switch cancelled', { icon: 'check' });
    } catch (e) {
      toast.error(e);
    }
  }
  async function cancelPending() {
    if (!current) return;
    busy = 'cancel';
    haptic('light');
    await cancelQueued(current);
    busy = null;
    open = false;
  }

  const kindIcon = (a: DgpuApp): IconName => (a.kind === 'miner' || /miner/i.test(a.name) ? 'pickaxe' : a.kind === 'game' ? 'gamepad' : 'apps');
  const appLabel = (a: DgpuApp) => a.label ?? a.name.replace(/\.exe$/i, '');
</script>

<Sheet bind:open {title} subtitle={current ? `Currently ${GPU_LABEL[current]}` : undefined}>
  {#if target}
    <div class="gpu">
      {#if queued}
        <div class="hero">
          <span class="h-ic warn"><Icon name="restart" size={22} stroke={2.1} /></span>
          <p>{GPU_LABEL[target]} is queued and turns on the next time this PC restarts. Until then you stay on {current ? GPU_LABEL[current] : 'the current mode'}.</p>
        </div>
        <HoldButton label="Hold to Restart Now" holdingLabel="Keep holding…" icon="restart" tone="warn" full busy={busy === 'now'} onconfirm={restartNow} />
        <Button variant="gray" full loading={busy === 'cancel'} onclick={cancelPending}>Cancel Switch</Button>
      {:else if needsRestart}
        <div class="hero">
          <span class="h-ic warn"><Icon name="restart" size={22} stroke={2.1} /></span>
          <p>
            {target === 'ultimate'
              ? 'Ultimate wires the display straight to the discrete GPU for the lowest latency and highest frame rates. The switch happens in firmware, so Windows has to restart.'
              : `Leaving Ultimate hands the display back to the integrated GPU. The switch happens in firmware, so Windows has to restart.`}
          </p>
        </div>
        <ul class="facts">
          <li><Icon name="clock" size={15} stroke={2.1} />Restarts {RESTART_DELAY} s after you confirm — you can undo until then</li>
          <li><Icon name="warning" size={15} stroke={2.1} />Unsaved work in open apps will be lost</li>
          {#if target === 'ultimate'}<li><Icon name="battery" size={15} stroke={2.1} />Battery life drops noticeably while it’s on</li>{/if}
        </ul>
        <div class="col">
          <HoldButton label="Switch Now and Restart" holdingLabel="Keep holding…" icon="restart" tone="warn" full busy={busy === 'now'} disabled={!!busy && busy !== 'now'} onconfirm={() => queue(true)} />
          <Button variant="gray" size="lg" full loading={busy === 'later'} disabled={!!busy && busy !== 'later'} onclick={() => queue(false)}>Switch at Next Restart</Button>
          <Button variant="plain" full haptic="light" onclick={() => (open = false)}>Cancel</Button>
        </div>
      {:else if apps}
        <p class="lead">
          {apps.length
            ? `Eco powers the discrete GPU off, but ${apps.length === 1 ? 'this app is' : `these ${apps.length} apps are`} still using it.`
            : 'Something is still using the discrete GPU.'}
        </p>
        {#if apps.length}
          <ul class="apps" aria-label="Apps using the discrete GPU">
            {#each apps as a (a.name)}
              <li class="app" class:leaving={closing.has(a.name)}>
                {#if a.icon_url}
                  <AppIcon src={a.icon_url} name={appLabel(a)} size={32} fallback={kindIcon(a)} />
                {:else}
                  <span class="a-ic {a.kind === 'miner' || /miner/i.test(a.name) ? 'miner' : ''}"><Icon name={kindIcon(a)} size={18} stroke={2} /></span>
                {/if}
                <span class="a-t">
                  <b>{appLabel(a)}</b>
                  <small>{a.hint ?? a.name}{a.pid ? ` · PID ${a.pid}` : ''}</small>
                </span>
                <Button size="sm" variant="tinted" loading={busy === a.name} disabled={!!busy && busy !== a.name} onclick={() => closeAndSwitch([a.name])} label="Close {appLabel(a)}{apps.length === 1 ? ' and switch' : ''}">
                  {apps.length === 1 ? 'Close & Switch' : 'Close'}
                </Button>
              </li>
            {/each}
          </ul>
        {/if}
        <div class="col">
          {#if apps.length > 1}
            <Button variant="filled" size="lg" full icon="close" loading={busy === 'all'} disabled={!!busy && busy !== 'all'} onclick={() => closeAndSwitch(apps!.map((a) => a.name))}>
              Close All and Switch
            </Button>
          {:else if !apps.length}
            <Button variant="filled" size="lg" full icon="refresh" loading={busy === 'switch'} onclick={confirm}>Try Again</Button>
          {/if}
          {#if apps.length}
            <Button variant="gray" size="lg" full icon="clock" loading={busy === 'defer'} disabled={!!busy && busy !== 'defer'} onclick={defer}>
              Switch When {apps.length === 1 ? 'It Closes' : 'These Close'}
            </Button>
          {/if}
          <HoldButton label="Force Switch" holdingLabel="Apps may crash…" icon="bolt" tone="bad" full busy={busy === 'force'} disabled={!!busy && busy !== 'force'} onconfirm={force} />
          <p class="fine">Closing asks each app to quit. Waiting switches the moment the last one exits. Forcing leaves them running — they may crash and lose unsaved work.</p>
        </div>
        {#if busy && busy !== 'force'}
          <p class="status" role="status"><Spinner size={14} />Closing and switching…</p>
        {/if}
      {:else}
        <div class="hero">
          <span class="h-ic {target === 'eco' ? 'good' : 'accent'}"><Icon name={target === 'eco' ? 'battery' : 'gpu'} size={22} stroke={2.1} /></span>
          <p>
            {target === 'eco'
              ? 'The discrete GPU powers off for the longest battery life. Games, the miner and GPU-accelerated apps stop using it.'
              : 'The discrete GPU becomes available again and wakes up automatically for apps that need it.'}
          </p>
        </div>
        <HoldButton
          label={target === 'eco' ? 'Hold to Switch to Eco' : 'Hold to Switch to Standard'}
          holdingLabel="Keep holding…"
          icon="gpu"
          tone={target === 'eco' ? 'warn' : 'accent'}
          full
          busy={busy === 'switch'}
          disabled={preflight}
          onconfirm={confirm}
        />
      {/if}
    </div>
  {/if}
</Sheet>

<style>
  .gpu {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .hero {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
  }
  .hero p,
  .lead {
    margin: 0;
    color: var(--label-2);
    font-size: var(--fs-callout);
    line-height: 1.4;
  }
  .h-ic {
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    display: grid;
    place-items: center;
  }
  .h-ic.warn {
    color: var(--warn);
    background: var(--warn-bg);
  }
  .h-ic.good {
    color: var(--good);
    background: var(--good-bg);
  }
  .h-ic.accent {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .facts {
    list-style: none;
    margin: 0;
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-control);
    background: var(--fill-3);
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .facts li {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .facts :global(svg) {
    flex: none;
    color: var(--label-3);
  }
  .col {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .apps {
    list-style: none;
    margin: 0;
    padding: 0;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    overflow: hidden;
  }
  .app {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 60px;
    padding: 8px var(--sp-4);
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform var(--dur-ui) var(--ease-out);
  }
  .app + .app {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .app.leaving {
    opacity: 0.45;
    transform: translateX(6px);
  }
  .a-ic {
    flex: none;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .a-ic.miner {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .a-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .a-t b {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .a-t small {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    line-height: 1.3;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }
  .fine {
    margin: 2px var(--sp-2) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
  }
  .status {
    display: flex;
    gap: 8px;
    align-items: center;
    justify-content: center;
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
</style>
