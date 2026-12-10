<script lang="ts">
  import type { PageProps } from '$lib/router/routes';
  import type { PackageJob, PackageManagerStatus, PackagesTopic, PackageUpdate, UpgradeAllResponse, JobResponse } from '$lib/types/packages';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { ago } from '$lib/core/format';
  import { took } from './everyday/cal';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import AiChips from './everyday/AiChips.svelte';
  import AiAnswer from './everyday/AiAnswer.svelte';
  import JobLog from './everyday/JobLog.svelte';

  let { params: _params }: PageProps = $props();

  const pk = topic<PackagesTopic>('packages');
  const d = $derived(pk.value);
  const enabled = $derived(!caps.known || caps.has('packages'));

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(id);
  });

  // ---------------------------------------------------------------- derived
  const managers = $derived((d?.managers ?? []).filter((m) => m.available));
  const winHost = $derived(managers.some((m) => m.id === 'winget' || m.id === 'winupdate'));
  const withUpdates = $derived(managers.filter((m) => m.updates.length).sort((a, b) => Number(a.side === 'linux') - Number(b.side === 'linux')));
  const upToDate = $derived(managers.filter((m) => !m.updates.length));
  const total = $derived(d?.total_updates ?? 0);
  const running = $derived(d?.jobs.find((j) => j.status === 'running') ?? null);
  const allQueued = $derived(withUpdates.filter((m) => m.id !== 'winupdate'));
  const allCount = $derived(allQueued.reduce((n, m) => n + m.updates.filter((u) => !u.explicit).length, 0));
  const winUpd = $derived(withUpdates.find((m) => m.id === 'winupdate'));
  const nameOf = (id: string) => d?.managers.find((m) => m.id === id)?.name ?? id;
  const sideLabel = (m: PackageManagerStatus) => (m.side === 'linux' ? (winHost ? 'WSL' : 'Linux') : null);

  function updating(m: PackageManagerStatus, u: PackageUpdate) {
    const j = d?.jobs.find((x) => x.status === 'running' && x.manager === m.id);
    if (!j) return false;
    if (j.ids.length) return j.ids.includes(u.id);
    return !u.explicit;
  }
  const isCurrent = (u: PackageUpdate) => !!running && (running.current === u.name || running.current === u.id);

  // ---------------------------------------------------------------- history
  let history = $state<PackageJob[] | null>(null);
  async function loadHistory() {
    try {
      history = await api.get<PackageJob[]>('/packages/history', { query: { limit: 8 } });
    } catch {
      history ??= [];
    }
  }
  let lastStatus: string | undefined;
  $effect(() => {
    const s = d?.job ? `${d.job.id}:${d.job.status}` : '';
    if (!d || s === lastStatus) return;
    lastStatus = s;
    void loadHistory();
  });

  // ---------------------------------------------------------------- actions
  let busy = $state<Record<string, boolean>>({});
  async function check(manager?: string) {
    try {
      await api.post('/packages/check', manager ? { manager } : {});
      haptic('tick');
    } catch (e) {
      toast.error(e);
    }
  }
  async function upgrade(m: PackageManagerStatus, ids?: string[]) {
    const key = m.id + (ids?.join(',') ?? '*');
    busy[key] = true;
    try {
      await api.post<JobResponse>('/packages/upgrade', ids ? { manager: m.id, ids } : { manager: m.id });
      haptic('success');
      if (!ids) toast.show(`Updating ${m.name}…`, { icon: 'download' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy[key] = false;
    }
  }
  async function upgradeAll() {
    try {
      const r = await api.post<UpgradeAllResponse>('/packages/upgrade_all');
      haptic('success');
      toast.show(`Updating ${r.managers.length} package manager${r.managers.length === 1 ? '' : 's'}…`, { icon: 'download' });
    } catch (e) {
      toast.error(e);
    }
  }

  // ---------------------------------------------------------------- sheets
  let logOpen = $state(false);
  let logJob = $state<string | null>(null);
  function openLog(id: string) {
    logJob = id;
    logOpen = true;
  }
  let pkgOpen = $state(false);
  let sel = $state<{ m: PackageManagerStatus; u: PackageUpdate } | null>(null);
  let pkgAi = $state(0);
  function openPkg(m: PackageManagerStatus, u: PackageUpdate) {
    sel = { m, u };
    pkgAi = 0;
    pkgOpen = true;
  }
  // keep the open sheet's manager in sync with live data (updates disappear once installed)
  const selLive = $derived(sel ? (d?.managers.find((m) => m.id === sel!.m.id) ?? sel.m) : null);
  const selStillPending = $derived(!!sel && !!selLive?.updates.some((u) => u.id === sel!.u.id));

  // ---------------------------------------------------------------- AI
  const PROMPTS = [
    { label: 'Is it safe to update?', question: 'Look at my pending updates. Is it safe to install them all now? Call out anything risky (major versions, restarts, breaking changes).' },
    { label: 'What’s new?', question: 'Summarize what’s new in my pending updates, most interesting first.' },
    { label: 'Security fixes', question: 'Which of my pending updates contain security fixes I should install today?' },
  ];
  let aiQ = $state<{ label: string; question: string } | null>(null);
  let aiNonce = $state(0);
  const aiContext = $derived({
    topic: 'packages',
    title: 'Updates',
    data: { updates: withUpdates.flatMap((m) => m.updates.map((u) => ({ manager: m.name, name: u.name, id: u.id, from: u.current, to: u.latest, source: u.source, detail: u.detail }))) },
  });
  const pkgContext = $derived(sel ? { topic: 'packages', title: sel.u.name, data: { manager: sel.m.id, update: sel.u } } : { topic: 'packages' });

  // ---------------------------------------------------------------- display helpers
  const TONES = ['accent', 'good', 'warn', 'cool', 'bad'] as const;
  const tone = (s: string) => TONES[[...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % TONES.length];
  const mono = (name: string) =>
    (name.replace(/^(Microsoft|Google|Mozilla)\s+/i, '').replace(/[^\p{L}\p{N}]/gu, '')[0] ?? '?').toUpperCase();
  const hasPinned = $derived(allQueued.some((m) => m.updates.some((u) => u.explicit)));
  const heroNote = $derived([winUpd ? 'Windows Update installs separately' : '', hasPinned ? 'pinned apps update one by one' : ''].filter(Boolean).join(' · '));
  const major = (u: PackageUpdate) => {
    const a = u.current.replace(/^\d+:/, '').split(/[.-]/)[0];
    const b = u.latest.replace(/^\d+:/, '').split(/[.-]/)[0];
    return a !== b && /^\d+$/.test(a) && /^\d+$/.test(b);
  };
  const security = (u: PackageUpdate) => /security/i.test(u.source ?? '') || /security|defender/i.test(u.name);
  const STATUS = {
    running: { icon: 'download', tint: 'accent', label: 'In progress' },
    success: { icon: 'check-circle', tint: 'good', label: 'Updated' },
    partial: { icon: 'warning', tint: 'warn', label: 'Some failed' },
    failed: { icon: 'error', tint: 'bad', label: 'Failed' },
    cancelled: { icon: 'close', tint: 'neutral', label: 'Cancelled' },
  } as const;
  const jobTitle = (j: PackageJob) => {
    const n = j.results.length || j.ids.length || j.steps_total;
    return `${nameOf(j.manager)} · ${n} ${n === 1 ? 'package' : 'packages'}`;
  };
</script>

{#snippet checkBtn()}
  {#if d}
    <Button variant="plain" size="sm" icon="refresh" loading={d.checking} disabled={d.checking} label="Check for updates" onclick={() => check()}>Check</Button>
  {/if}
{/snippet}

<Page
  title="Updates"
  subtitle={d ? (d.checking ? 'Checking for updates…' : d.last_check_ms ? `Checked ${ago(d.last_check_ms, now)}` : 'Not checked yet') : undefined}
  actions={checkBtn}
  onrefresh={enabled ? () => check() : undefined}
>
  {#if !enabled}
    <EmptyState icon="package" title="Updates are off" body="Turn on the packages module in your PC’s AlwaysOn settings to manage app updates from here." />
  {:else if !d}
    <Skeleton w="100%" h={190} r="var(--r-card)" />
    <div style="height:var(--sp-6)"></div>
    <Skeleton w={120} h={14} r="7px" />
    <div style="height:10px"></div>
    <Skeleton w="100%" h={260} r="var(--r-card)" />
  {:else if !managers.length}
    <EmptyState icon="package" title="No package managers found" body="AlwaysOn couldn’t find winget, apt, npm, cargo or any other supported package manager on your PC." />
  {:else}
    <!-- hero -->
    <section class="hero surface" aria-label="Summary">
      {#if total}
        <div class="hrow">
          <span class="badge num">{total}</span>
          <div class="htxt">
            <h2>{total === 1 ? 'Update available' : 'Updates available'}</h2>
            <p>Across {withUpdates.length} {withUpdates.length === 1 ? 'source' : 'sources'}{d.checking ? ' · checking…' : ''}</p>
          </div>
        </div>
        <div class="hbtns">
          {#if d.upgrade_all_running}
            <Button full variant="gray" loading disabled>Updating everything…</Button>
          {:else}
            <HoldButton full icon="download" tone="accent" label={allCount ? `Update All (${allCount})` : 'Update All'} holdingLabel="Keep holding…" disabled={!allCount || !!running} onconfirm={upgradeAll} />
          {/if}
        </div>
        {#if heroNote}
          <p class="hnote">{heroNote.replace(/^./, (c) => c.toUpperCase())}</p>
        {/if}
      {:else}
        <div class="hrow">
          <span class="ok"><Icon name="check" size={26} stroke={2.6} /></span>
          <div class="htxt">
            <h2>{d.checking ? 'Checking for updates…' : 'You’re up to date'}</h2>
            <p>{managers.length} package {managers.length === 1 ? 'manager' : 'managers'}{d.last_check_ms ? ` · checked ${ago(d.last_check_ms, now)}` : ''}</p>
          </div>
        </div>
      {/if}
    </section>

    <!-- running job -->
    {#if running}
      <Card padding="normal" onclick={() => openLog(running!.id)} label="Show update progress" class="upd-run">
        <div class="rj">
          <Spinner size={22} />
          <div class="rjt">
            <p class="rjl">{running.current ? `Updating ${running.current}` : `Starting ${nameOf(running.manager)}…`}</p>
            <p class="rjs num">{nameOf(running.manager)} · {running.steps_done} of {running.steps_total}{d.upgrade_all_running ? ' · Update All' : ''}</p>
          </div>
          <span class="rjv">View log</span>
        </div>
        <span class="rjp" aria-hidden="true"><span style="transform:scaleX({Math.max(0.04, running.steps_done / Math.max(1, running.steps_total))})"></span></span>
      </Card>
    {/if}

    {#if total}
      <div class="chips"><AiChips prompts={PROMPTS} active={aiQ?.label} onpick={(p) => ((aiQ = p), (aiNonce = Date.now()))} /></div>
      {#if aiQ}
        <div class="ai"><AiAnswer context={aiContext} question={aiQ.question} title={aiQ.label} nonce={aiNonce} onclose={() => (aiQ = null)} /></div>
      {/if}
    {/if}

    <!-- managers with updates -->
    {#each withUpdates as m (m.id)}
      {@const mBusy = !!m.busy_job}
      <ListGroup class="pkg-g" footer={m.error ?? (m.id === 'winupdate' ? 'Installs through Windows Update. Some updates need a restart.' : !m.features.upgrade_selected ? `${m.name} updates everything at once.` : undefined)}>
        {#snippet action()}
          <div class="gh">
            <span class="gname">{m.name}</span>
            {#if sideLabel(m)}<span class="side">{sideLabel(m)}</span>{/if}
            <span class="gsp"></span>
            {#if mBusy}
              <Button variant="plain" size="sm" onclick={() => openLog(m.busy_job!)}>Progress</Button>
            {:else}
              <Button variant="plain" size="sm" loading={busy[m.id + '*']} disabled={!!running && running.manager === m.id} onclick={() => upgrade(m)}>
                {m.id === 'winupdate' ? 'Install' : 'Update'}{m.updates.length > 1 ? ' All' : ''}
              </Button>
            {/if}
          </div>
        {/snippet}
        {#each m.updates as u (u.id)}
          {@const up = updating(m, u)}
          {@const cur = up && isCurrent(u)}
          <ContextMenu
            title={u.name}
            items={[
              ...(m.features.upgrade_selected && !u.truncated ? [{ label: 'Update', icon: 'download' as const, disabled: up, run: () => upgrade(m, [u.id]) }] : []),
              ...(!caps.known || caps.has('ai') ? [{ label: 'Is it safe?', icon: 'sparkle' as const, run: () => (openPkg(m, u), (pkgAi = Date.now())) }] : []),
              { label: 'Copy ID', icon: 'copy' as const, run: () => navigator.clipboard?.writeText(u.id).then(() => toast.success('ID copied')) },
            ]}
          >
            <Pressable class="upk" feedback="highlight" onclick={() => openPkg(m, u)} label="{u.name}, {u.current} to {u.latest}">
              {#if m.id === 'winupdate'}
                <span class="pico {security(u) ? 'tone-bad' : 'tone-accent'}" aria-hidden="true"><Icon name={security(u) ? 'shield' : 'download'} size={21} stroke={2} /></span>
              {:else}
                <span class="pico tone-{tone(u.name)}" aria-hidden="true">{mono(u.name)}</span>
              {/if}
              <span class="pm">
                <span class="pn">{u.name}</span>
                <span class="pv">
                  {#if cur}
                    <span class="now">Installing…</span>
                  {:else if up}
                    <span class="q">Waiting…</span>
                  {:else}
                    <span class="vc">{u.current}</span><Icon name="chevron-right" size={11} stroke={2.4} /><span class="vl">{u.latest}</span>
                  {/if}
                </span>
                {#if !up && (u.explicit || u.truncated || major(u) || security(u) || u.source === 'msstore' || u.detail)}
                  <span class="tags">
                    {#if security(u)}<span class="tag bad">Security</span>{/if}
                    {#if major(u)}<span class="tag warn">Major</span>{/if}
                    {#if u.explicit}<span class="tag">Pinned</span>{/if}
                    {#if u.source === 'msstore'}<span class="tag">Microsoft Store</span>{/if}
                    {#if u.truncated}<span class="tag">ID truncated</span>{/if}
                    {#if u.detail && m.id === 'winupdate'}<span class="det">{u.detail.split(' · ').slice(1).join(' · ')}</span>{/if}
                  </span>
                {/if}
              </span>
              {#if cur}
                <span class="pa"><Spinner size={20} /></span>
              {:else if up}
                <span class="pa wait" aria-hidden="true"><Icon name="clock" size={18} stroke={2} /></span>
              {:else if m.features.upgrade_selected && !u.truncated}
                <span class="pa">
                  <Button variant="tinted" size="sm" loading={busy[m.id + u.id]} disabled={mBusy} onclick={(e) => (e.stopPropagation(), upgrade(m, [u.id]))}>Update</Button>
                </span>
              {/if}
            </Pressable>
          </ContextMenu>
        {/each}
      </ListGroup>
    {/each}

    <!-- up to date -->
    {#if upToDate.length}
      <ListGroup header={withUpdates.length ? 'Up to date' : 'Package managers'}>
        {#each upToDate as m (m.id)}
          <ListRow
            title={m.name}
            subtitle={m.error ?? [m.version ? `v${m.version}` : null, sideLabel(m), m.features.check ? null : 'updates itself'].filter(Boolean).join(' · ')}
            icon={m.error ? 'warning' : m.checking ? 'refresh' : 'check'}
            iconTint={m.error ? 'warn' : m.checking ? 'neutral' : 'good'}
          >
            {#snippet accessory()}
              {#if m.checking}
                <Spinner size={18} />
              {:else if m.busy_job}
                <Button variant="plain" size="sm" onclick={() => openLog(m.busy_job!)}>Progress</Button>
              {:else if !m.features.check}
                <Button variant="tinted" size="sm" loading={busy[m.id + '*']} onclick={() => upgrade(m)}>Update</Button>
              {:else if m.error}
                <Button variant="plain" size="sm" onclick={() => check(m.id)}>Retry</Button>
              {/if}
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/if}

    <!-- history -->
    <ListGroup header="Recent activity">
      {#if history === null}
        <div class="hsk"><Skeleton w="60%" h={14} r="7px" /><Skeleton w="35%" h={12} r="6px" /></div>
      {:else if !history.length}
        <ListRow title="No updates installed yet" icon="history" iconTint="neutral" />
      {:else}
        {#each history as j (j.id)}
          {@const s = STATUS[j.status]}
          <ListRow
            title={jobTitle(j)}
            subtitle="{s.label} · {ago(j.finished_ms ?? j.started_ms, now)}{j.finished_ms ? ` · ${took(j.finished_ms - j.started_ms)}` : ''}"
            icon={s.icon}
            iconTint={s.tint}
            onclick={() => openLog(j.id)}
            chevron
          />
        {/each}
      {/if}
    </ListGroup>
  {/if}
</Page>

<Sheet bind:open={pkgOpen} title={sel?.u.name ?? ''} subtitle={sel ? nameOf(sel.m.id) : undefined}>
  {#if sel && selLive}
    {@const u = sel.u}
    <div class="ph">
      {#if sel.m.id === 'winupdate'}
        <span class="pico lg {security(u) ? 'tone-bad' : 'tone-accent'}" aria-hidden="true"><Icon name={security(u) ? 'shield' : 'download'} size={30} stroke={2} /></span>
      {:else}
        <span class="pico lg tone-{tone(u.name)}" aria-hidden="true">{mono(u.name)}</span>
      {/if}
      <div class="phv">
        <span class="phc"><small>Installed</small><span>{u.current}</span></span>
        <span class="pha" aria-hidden="true"><Icon name="chevron-right" size={16} stroke={2.4} /></span>
        <span class="phc new"><small>{selStillPending ? 'Available' : 'Installed now'}</small><span>{u.latest}</span></span>
      </div>
    </div>
    {#if major(u) || security(u)}
      <p class="flag {security(u) ? 'bad' : 'warn'}">
        <Icon name={security(u) ? 'shield' : 'warning'} size={16} stroke={2} />
        {security(u) ? 'Includes security fixes — install soon.' : 'Major version — may include breaking changes.'}
      </p>
    {/if}
    <ListGroup>
      <ListRow title="Package ID" value={u.id} mono />
      {#if u.source}<ListRow title="Source" value={u.source === 'msstore' ? 'Microsoft Store' : u.source} />{/if}
      {#if u.detail}<ListRow title="Details" subtitle={u.detail} />{/if}
      <ListRow title="Updated by" value={`${selLive.name}${sideLabel(selLive) ? ` (${sideLabel(selLive)})` : ''}`} />
    </ListGroup>
    {#if u.explicit || u.truncated}
      <p class="note">
        {#if u.explicit}This app is pinned, so “Update All” skips it — update it here instead.{/if}
        {#if u.truncated}winget shortened this package’s ID, so it can only be updated with “Update All” for {selLive.name}.{/if}
      </p>
    {/if}
    {#if pkgAi}
      <div class="ai"><AiAnswer context={pkgContext} question="What changed in {u.name} {u.latest}, and is it safe to update from {u.current}?" title="What’s changed" nonce={pkgAi} onclose={() => (pkgAi = 0)} /></div>
    {/if}
    <div class="sbtns">
      {#if !selStillPending}
        <p class="done"><Icon name="check-circle" size={18} stroke={2} />Updated to {u.latest}</p>
      {:else if selLive.features.upgrade_selected && !u.truncated}
        <Button full size="lg" icon="download" loading={busy[selLive.id + u.id]} disabled={!!selLive.busy_job} onclick={() => upgrade(selLive!, [u.id])}>
          {selLive.busy_job ? 'Updating…' : `Update to ${u.latest}`}
        </Button>
      {:else if !selLive.busy_job}
        <Button full size="lg" icon="download" loading={busy[selLive.id + '*']} onclick={() => upgrade(selLive!)}>{selLive.id === 'winupdate' ? 'Install all Windows updates' : `Update all ${selLive.name}`}</Button>
      {/if}
      {#if !pkgAi && (!caps.known || caps.has('ai'))}
        <Button full variant="tinted" icon="sparkle" onclick={() => (pkgAi = Date.now())}>What changed? Is it safe?</Button>
      {/if}
      {#if selLive.busy_job}
        <Button full variant="gray" icon="terminal" onclick={() => ((pkgOpen = false), openLog(selLive!.busy_job!))}>View progress</Button>
      {/if}
    </div>
  {/if}
</Sheet>

<JobLog bind:open={logOpen} job={logJob} {nameOf} />

<style>
  .hero {
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    padding: var(--card-pad);
    margin-bottom: var(--sp-5);
  }
  .hrow {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .badge,
  .ok {
    flex: none;
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: 16px;
  }
  .badge {
    background: var(--accent);
    color: #fff;
    font-size: 28px;
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
  }
  .ok {
    background: color-mix(in oklch, var(--good) 16%, transparent);
    color: var(--good);
  }
  .htxt h2 {
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.01em;
  }
  .htxt p {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .hbtns {
    margin-top: 16px;
  }
  .hnote {
    margin-top: 10px;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  :global(.card.upd-run) {
    margin-bottom: var(--sp-5);
  }
  .rj {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .rjt {
    flex: 1;
    min-width: 0;
  }
  .rjl {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rjs {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .rjv {
    font-size: var(--fs-subhead);
    color: var(--accent);
    font-weight: var(--w-medium);
  }
  .rjp {
    display: block;
    height: 4px;
    margin-top: 12px;
    border-radius: 2px;
    background: var(--fill);
    overflow: hidden;
  }
  .rjp span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 600ms var(--ease-out);
  }
  .chips {
    margin-bottom: var(--sp-5);
  }
  .ai {
    margin-bottom: var(--sp-5);
  }

  .gh {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    margin: -6px 0;
  }
  .gname {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .side {
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--fill);
    font-size: var(--fs-caption2);
    font-weight: var(--w-bold);
    color: var(--label-2);
  }
  .gsp {
    flex: 1;
  }

  :global(.upk) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 64px;
    padding: 10px var(--card-pad) !important;
    position: relative;
    text-align: left;
  }
  :global(.upk)::after {
    content: '';
    position: absolute;
    left: calc(var(--card-pad) + 52px);
    right: 0;
    bottom: 0;
    border-bottom: 0.5px solid var(--separator);
  }
  :global(.rows > :last-child .upk)::after {
    display: none;
  }
  :global(.pkg-g > .gh > .ga) {
    flex: 1;
  }
  .pico {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 11px;
    font-family: var(--font-rounded);
    font-size: 19px;
    font-weight: var(--w-bold);
    background: color-mix(in srgb, var(--tone) 16%, var(--surface));
    color: var(--tone);
  }
  .pico.lg {
    width: 64px;
    height: 64px;
    border-radius: 16px;
    font-size: 30px;
  }
  .tone-accent { --tone: var(--accent); }
  .tone-good { --tone: var(--good); }
  .tone-warn { --tone: var(--warn); }
  .tone-cool { --tone: var(--cool); }
  .tone-bad { --tone: var(--bad); }
  .pm {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .pn {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pv {
    display: flex;
    align-items: center;
    gap: 3px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    min-width: 0;
    flex-wrap: wrap;
  }
  .vc {
    overflow-wrap: anywhere;
    color: var(--label-3);
  }
  .vl {
    overflow-wrap: anywhere;
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .now {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .q {
    color: var(--label-2);
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    margin-top: 3px;
  }
  .tag {
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--fill);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .tag.bad {
    background: color-mix(in oklch, var(--bad) 14%, transparent);
    color: var(--bad);
  }
  .tag.warn {
    background: color-mix(in oklch, var(--warn) 16%, transparent);
    color: color-mix(in srgb, var(--warn) 80%, var(--label));
  }
  .det {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .pa {
    flex: none;
    display: grid;
    place-items: center;
    min-width: 44px;
  }
  .pa.wait {
    color: var(--label-3);
  }
  .hsk {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px var(--card-pad);
  }

  .ph {
    display: flex;
    align-items: center;
    gap: 16px;
    margin: 0 4px 18px;
  }
  .phv {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .phc {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 1px;
  }
  .phc small {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-medium);
  }
  .phc span {
    font-size: var(--fs-headline);
    color: var(--label-2);
    overflow-wrap: anywhere;
  }
  .phc.new span {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .pha {
    color: var(--label-4);
    margin-top: 14px;
  }
  .flag {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: -4px 0 16px;
    padding: 10px 14px;
    border-radius: 12px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium);
  }
  .flag.bad {
    background: color-mix(in srgb, var(--bad) 12%, transparent);
    color: var(--bad);
  }
  .flag.warn {
    background: color-mix(in srgb, var(--warn) 14%, transparent);
    color: color-mix(in srgb, var(--warn) 75%, var(--label));
  }
  .note {
    margin: -8px 4px 16px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .sbtns {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .done {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 50px;
    color: var(--good);
    font-weight: var(--w-semibold);
  }
</style>
