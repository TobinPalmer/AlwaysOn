<!--
  Your PC: identity, OS, hardware, agent version/uptime and the capabilities it reports.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import { api } from '$lib/core/api';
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
    <Badge tone={status.tone} dot live={status.tone === 'good'}>{status.label}</Badge>
  </div>

  <ListGroup header="System">
    <ListRow title="Hostname" value={st?.hostname ?? info?.hostname ?? '–'} mono />
    <ListRow title="Operating System" value={osName} />
    {#if st?.os.build}<ListRow title="Build" value={st.os.build} mono />{/if}
    {#if st}<ListRow title="Processor" subtitle={st.cpu.name} value={`${st.cpu.cores ?? '?'}C / ${st.cpu.threads}T`} />{/if}
    {#if st?.gpus.length}<ListRow title="Graphics" subtitle={st.gpus.map((g) => g.name).join(', ')} value={st.gpus[0].vram ? bytes(st.gpus[0].vram, 0) : undefined} />{/if}
    {#if st}<ListRow title="Memory" value={bytes(st.memory.total, 0)} />{/if}
    <ListRow title="Uptime" value={sys.value ? duration(sys.value.uptime_s) : st?.boot_time_ms ? duration((now - st.boot_time_ms) / 1000) : '–'} />
    {#if info?.wsl?.enabled}<ListRow title="WSL" value={info.wsl.distro ?? 'Enabled'} />{/if}
  </ListGroup>

  <ListGroup header="AlwaysOn Agent">
    <ListRow title="Version" value={info?.version ?? '–'} mono />
    <ListRow title="Running For" value={info?.started ? duration((now - info.started) / 1000) : '–'} />
    <ListRow title="Address" value={location.host} mono />
  </ListGroup>

  {#if caps.length}
    <ListGroup header="Capabilities" footer="What this PC can do from your phone. Missing features are hidden from the app.">
      <div class="caps">
        {#each caps as c (c)}<span class="cap">{capLabel(c)}</span>{/each}
      </div>
    </ListGroup>
  {/if}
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
