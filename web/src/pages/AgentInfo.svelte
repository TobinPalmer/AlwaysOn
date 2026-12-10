<!--
  Your PC: identity, OS, hardware, agent version/uptime and the capabilities it reports.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { copyValue, timedHealth } from './core/settings/util';
  import { hub, topic } from '$lib/core/live.svelte';
  import { session } from '$lib/core/session.svelte';
  import { bytes, duration } from '$lib/core/format';
  import type { SystemSample, SystemStatic } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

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
  const caps = $derived(
    Object.entries(info?.caps ?? {})
      .filter(([, on]) => on)
      .map(([k]) => k)
      .sort(),
  );
  const LABELS: Record<string, string> = {
    ai: 'AI',
    gpu_mode: 'GPU mode',
    fan_curves: 'Fan curves',
    charge_limit: 'Charge limit',
    screen_stream: 'Screen stream',
    tts: 'Speech',
    usage: 'AI usage',
    vpn: 'VPN',
    airpods: 'AirPods',
    glazewm: 'GlazeWM',
  };
  const capLabel = (k: string) => LABELS[k] ?? k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' ');
</script>

<Page title="Your PC" large={false}>
  <div class="hero">
    <span class="chip"><Icon name="laptop" size={40} stroke={1.5} /></span>
    <h2>{info?.name ?? 'Your PC'}</h2>
    <p>{[st?.machine.vendor, st?.machine.model].filter(Boolean).join(' ') || osName}</p>
    <Badge tone={status.tone} live={status.tone === 'good'}>{status.label}</Badge>
  </div>

  <ListGroup header="System">
    <ListRow title="Hostname" value={st?.hostname ?? info?.hostname ?? '–'} mono />
    <ListRow title="Software" value={osName} />
    {#if st?.os.build}<ListRow title="Build" value={st.os.build} mono />{/if}
    {#if st}<ListRow title="Processor" subtitle={st.cpu.name} value={`${st.cpu.cores ?? '?'}C / ${st.cpu.threads}T`} />{/if}
    {#if st?.gpus.length}<ListRow title="Graphics" subtitle={st.gpus.map((g) => g.name).join(', ')} value={st.gpus[0].vram ? bytes(st.gpus[0].vram, 0) : undefined} />{/if}
    {#if st}<ListRow title="Memory" value={bytes(st.memory.total, 0)} />{/if}
    <ListRow title="Uptime" value={sys.value ? duration(sys.value.uptime_s) : st?.boot_time_ms ? duration((now - st.boot_time_ms) / 1000) : '–'} />
    {#if info?.wsl?.enabled}<ListRow title="WSL" value={info.wsl.distro ?? 'Enabled'} />{/if}
  </ListGroup>

  <ListGroup header="AlwaysOn Agent">
    <ListRow title="Version" value={agent?.version ?? info?.version ?? '–'} mono />
    <ListRow title="Running For" value={restarting ? 'Restarting…' : startedAt && startedAt <= now ? duration((now - startedAt) / 1000) : '–'} />
    {#if agent && !restarting}
      <ListRow title="Memory" value={bytes(agent.memory_bytes)} />
      <ListRow title="CPU" value={`${agent.cpu_pct.toFixed(1)}%`} />
      {#if agent.pid != null}<ListRow title="Process ID" value={String(agent.pid)} mono />{/if}
    {/if}
    <ListRow title="Address" value={location.host} mono onclick={() => copyValue('Address', location.host)} />
    {#if agent?.reboot_pending}
      <ListRow icon="restart" iconTint="warn" title="PC Restart Pending" subtitle="An update will finish when the PC restarts." />
    {/if}
    {#if agent?.last_error}
      <ListRow icon="warning" iconTint="bad" title="Last Error" subtitle={agent.last_error} to="settings/logs" params={{ level: 'error' }} chevron />
    {/if}
  </ListGroup>

  <ListGroup footer={agent?.log_path ? `Saved on the PC at ${agent.log_path}` : 'What the agent has been doing, live.'}>
    <ListRow icon="terminal" iconTint="neutral" title="Agent Logs" to="settings/logs" chevron />
  </ListGroup>

  {#if caps.length}
    <ListGroup header="Capabilities" footer="What this PC can do from your phone. Missing features are hidden from the app.">
      <div class="caps">
        {#each caps as c (c)}<span class="cap">{capLabel(c)}</span>{/each}
      </div>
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
  .caps {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: var(--sp-4);
  }
  .cap {
    padding: 4px 10px;
    border-radius: var(--r-pill);
    background: var(--fill);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
</style>
