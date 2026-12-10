<!--
  Your PC: identity, OS, hardware, agent version/uptime, the addresses other devices can use, agent
  software update, and the capabilities it reports.
  Values are proportional with tabular figures; monospace is kept for hashes and paths only.
  Params (design review): ?update=run (starts the offered update right away)
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { copyValue, timedHealth } from './core/settings/util';
  import { hub, topic } from '$lib/core/live.svelte.js';
  import { session } from '$lib/core/session.svelte.js';
  import { bytes, duration } from '$lib/core/format';
  import { features, shortCpu, shortGpu } from './core/pair/capabilities';
  import Addresses from './core/agent/Addresses.svelte';
  import SoftwareUpdate from './core/agent/SoftwareUpdate.svelte';
  import type { SystemSample, SystemStatic } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const info = $derived(session.info);
  const sys = topic<SystemSample>('system');
  let st = $state<SystemStatic | null>(null);
  $effect(() => {
    api
      .get<SystemStatic>('/system/static')
      .then((r) => (st = r))
      .catch(() => {});
  });

  /** GET /agent/status — agent process details (optional: older agents return 404/501). */
  interface AgentStatus {
    pid: number | null;
    version?: string;
    started_ms: number;
    memory_bytes: number;
    cpu_pct: number;
    threads?: number;
    bind?: string;
    tls?: boolean;
    log_path?: string;
    config_path?: string;
    reboot_pending?: boolean;
    last_error?: string | null;
    restarting?: boolean;
  }
  let agent = $state<AgentStatus | null>(null);
  let restarting = $state(false);
  async function loadAgent() {
    try {
      agent = await api.get<AgentStatus>('/agent/status');
    } catch (e) {
      if (e instanceof ApiError && (e.unsupported || e.status === 404)) agent = null;
    }
  }
  $effect(() => {
    void loadAgent();
    const id = setInterval(() => {
      if (document.visibilityState === 'visible' && !restarting) void loadAgent();
    }, 5000);
    return () => clearInterval(id);
  });

  async function restartAgent() {
    restarting = true;
    try {
      const r = await api.post<{ ok: boolean; eta_s?: number }>('/agent/restart');
      // Wait for the old process to go away, then for /health to answer again.
      await new Promise((res) => setTimeout(res, 900));
      const deadline = Date.now() + Math.max(30, (r.eta_s ?? 5) * 6) * 1000;
      let back = false;
      while (Date.now() < deadline) {
        const h = await timedHealth('', 2500);
        if (h.ok) {
          back = true;
          break;
        }
        await new Promise((res) => setTimeout(res, 800));
      }
      if (back) {
        await loadAgent();
        toast.success('Agent restarted');
      } else {
        toast.warning('Agent hasn’t come back yet', { detail: 'It may still be starting. Check the PC if this persists.' });
      }
    } catch (e) {
      toast.error(e, { detail: 'Couldn’t restart the agent' });
    } finally {
      restarting = false;
    }
  }
  const startedAt = $derived(agent?.started_ms ?? info?.started);

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });

  const osName = $derived(
    st?.os.name ? `${st.os.name}${st.os.version ? ` ${st.os.version}` : ''}` : info?.os === 'windows' ? 'Windows' : info?.os === 'linux' ? 'Linux' : info?.os === 'macos' ? 'macOS' : (info?.os ?? '–'),
  );
  const status = $derived(
    hub.status === 'live'
      ? { tone: 'good' as const, label: 'Connected' }
      : hub.status === 'offline'
        ? { tone: 'bad' as const, label: 'Offline' }
        : { tone: 'warn' as const, label: 'Connecting' },
  );
  const caps = $derived(features(info?.caps ?? {}));
  const pcName = $derived(info?.name ?? 'your PC');
  /** port the agent listens on ("0.0.0.0:7777" → 7777) */
  const port = $derived(Number(agent?.bind?.split(':').pop()) || 7777);
  /** "Ubuntu-24.04" → "Ubuntu 24.04" (WSL distro ids use a hyphen before the version) */
  const distro = (d: string) => d.replace(/-(?=\d)/, ' ');
  const hw = $derived([shortCpu(st?.cpu.name), shortGpu(st?.gpus[0]?.name)].filter(Boolean).join(' · '));
  let showMissing = $state(false);
  /** process details (PID, threads, bind address) live behind a collapsed "Advanced" disclosure */
  let showAdvanced = $state(false);
</script>

<Page title="Your PC" large={false}>
  <div class="hero">
    <span class="chip"><Icon name="laptop" size={40} stroke={1.5} /></span>
    <h2>{info?.name ?? 'Your PC'}</h2>
    <p>{[st?.machine.vendor, st?.machine.model].filter(Boolean).join(' ') || osName}</p>
    {#if hw}<p class="hw">{hw}</p>{/if}
    <Badge tone={status.tone} live={status.tone === 'good'}>{status.label}</Badge>
  </div>

  <ListGroup header="System">
    <!-- non-breaking hyphens: Inter's tabular figures set would space out a plain hyphen in a name -->
    <ListRow title="Hostname" value={(st?.hostname ?? info?.hostname ?? '–').replace(/-/g, '\u2011')} onlongpress={() => copyValue('Hostname', st?.hostname ?? info?.hostname)} />
    <ListRow title="Software" value={osName} />
    {#if st?.os.build}<ListRow title="Build" value={st.os.build} />{/if}
    {#if st}<ListRow title="Processor" subtitle={st.cpu.name} value={`${st.cpu.cores != null ? `${st.cpu.cores} cores · ` : ''}${st.cpu.threads} threads`} />{/if}
    {#if st?.gpus.length}<ListRow title="Graphics" subtitle={st.gpus.map((g) => g.name).join(', ')} value={st.gpus[0].vram ? `${bytes(st.gpus[0].vram, 0)} VRAM` : undefined} />{/if}
    {#if st}<ListRow title="Memory" value={bytes(st.memory.total, 0)} />{/if}
    <ListRow title="Uptime" value={sys.value ? duration(sys.value.uptime_s) : st?.boot_time_ms ? duration((now - st.boot_time_ms) / 1000) : '–'} />
    {#if info?.wsl?.enabled}<ListRow title="WSL" value={info.wsl.distro ? distro(info.wsl.distro) : 'Enabled'} />{/if}
  </ListGroup>

  <ListGroup header="AlwaysOn Agent">
    <ListRow title="Version" value={agent?.version ?? info?.version ?? '–'} />
    <ListRow title="Running For" value={restarting ? 'Restarting…' : startedAt && startedAt <= now ? duration((now - startedAt) / 1000) : '–'} />
    {#if agent && !restarting}
      <ListRow title="Memory" value={bytes(agent.memory_bytes)} />
      <ListRow title="CPU" value={`${agent.cpu_pct.toFixed(1)}%`} />
      {#if agent.pid != null || agent.threads != null || agent.bind}
        <ListRow title="Advanced" onclick={() => (showAdvanced = !showAdvanced)} chevron={false} haptic="select">
          {#snippet accessory()}<span class="tw" class:open={showAdvanced} aria-hidden="true"><Icon name="chevron-right" size={14} stroke={2.4} /></span>{/snippet}
        </ListRow>
        {#if showAdvanced}
          {#if agent.pid != null}<ListRow title="Process ID" value={String(agent.pid)} onlongpress={() => copyValue('Process ID', String(agent?.pid ?? ''))} />{/if}
          {#if agent.threads != null}<ListRow title="Threads" value={String(agent.threads)} />{/if}
          {#if agent.bind}<ListRow title="Listening On" value={agent.bind} />{/if}
        {/if}
      {/if}
    {/if}
    {#if agent?.reboot_pending}
      <ListRow icon="restart" iconTint="warn" title="PC Restart Pending" subtitle="An update will finish when the PC restarts." />
    {/if}
    {#if agent?.last_error}
      <ListRow icon="warning" iconTint="bad" title="Last Error" subtitle={agent.last_error} to="settings/logs" params={{ level: 'error' }} chevron />
    {/if}
  </ListGroup>

  <Addresses {pcName} {port} caps={info?.caps ?? {}} />

  <SoftwareUpdate version={agent?.version ?? info?.version} {pcName} autostart={params.update === 'run'} onupdated={() => void loadAgent()} />

  <ListGroup>
    <ListRow icon="terminal" iconTint="neutral" title="Agent Logs" to="settings/logs" chevron />
  </ListGroup>
  {#if agent?.log_path}<p class="path">Saved on the PC at <span class="mono">{agent.log_path}</span></p>{/if}

  {#each caps.groups as g, gi (g.group)}
    <ListGroup
      header={g.group}
      footer={gi === caps.groups.length - 1 ? `${caps.count} features reported by ${pcName}. Anything it can’t do is hidden from the app.` : undefined}
    >
      {#each g.items as f (f.cap)}
        <ListRow icon={f.icon} iconTint={f.tint} title={f.label} subtitle={f.benefit} to={f.to} chevron={!!f.to} />
      {/each}
    </ListGroup>
  {/each}
  {#if caps.other.length || caps.missing.length}
    <ListGroup footer={caps.other.length ? `Also reported: ${caps.other.join(', ')}.` : undefined}>
      {#if caps.missing.length}
        <ListRow icon="info" iconTint="neutral" title="Not Available on This PC" value={String(caps.missing.length)} onclick={() => (showMissing = !showMissing)} chevron={false}>
          {#snippet accessory()}<span class="tw" class:open={showMissing}><Icon name="chevron-right" size={14} stroke={2.4} /></span>{/snippet}
        </ListRow>
        {#if showMissing}
          {#each caps.missing as f (f.cap)}
            <ListRow icon={f.icon} iconTint="neutral" title={f.label} subtitle="Not supported or turned off in the agent" />
          {/each}
        {/if}
      {/if}
    </ListGroup>
  {/if}

  <div class="restart">
    <HoldButton
      label="Hold to Restart Agent"
      holdingLabel="Keep holding…"
      icon="restart"
      tone="warn"
      full
      busy={restarting}
      disabled={restarting || hub.status === 'offline'}
      onconfirm={restartAgent}
    />
    <p class="note">The app reconnects by itself in a few seconds. Your PC keeps running.</p>
  </div>
</Page>

<style>
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 4px;
    padding: var(--sp-5) 0 var(--sp-7);
  }
  .chip {
    width: 84px;
    height: 84px;
    border-radius: 24px;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    margin-bottom: var(--sp-3);
  }
  h2 {
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
  }
  p {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    margin-bottom: var(--sp-2);
  }
  .restart {
    padding: 0 var(--sp-4) var(--sp-7);
  }
  .note {
    margin: var(--sp-2) 0 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .hw {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    margin-top: -2px;
  }
  .path {
    margin: calc(var(--sp-2) * -1 - 12px) var(--sp-4) var(--sp-6);
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-3);
    overflow-wrap: anywhere;
    text-align: left;
  }
  .tw {
    display: inline-grid;
    color: var(--label-3);
    transition: transform var(--dur-fast, 0.2s) var(--ease-out, ease);
  }
  .tw.open {
    transform: rotate(90deg);
  }
</style>
