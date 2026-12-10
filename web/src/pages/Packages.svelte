<script lang="ts">
  import { untrack } from 'svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { PackageJob, UpgradeAllResponse, JobResponse } from '$lib/types/packages';
  import type { PowerState } from '$lib/types/system';
  import type { MinerStatus } from '$lib/types/miner';
  import type { AskContext } from '$lib/core/ai';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import { took } from './everyday/cal';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import AiChips from './everyday/AiChips.svelte';
  import AiAnswer from './everyday/AiAnswer.svelte';
  import JobLog from './everyday/JobLog.svelte';
  import AppIcon from './everyday/packages/AppIcon.svelte';
  import PkgRow from './everyday/packages/PkgRow.svelte';
  import PkgSheet from './everyday/packages/PkgSheet.svelte';
  import PlanSheet from './everyday/packages/PlanSheet.svelte';
  import TonightSheet from './everyday/packages/TonightSheet.svelte';
  import RestartBanner from './everyday/packages/RestartBanner.svelte';
  import RunningCard from './everyday/packages/RunningCard.svelte';
  import { buildPlan, clock, hourLabel, KIND_LABEL, notesUrl, requestsFor, secondsUntil, type Ignored, type Maintenance, type MgrX, type PkgX, type PlanItem, type TopicX } from './everyday/packages/model';

  let { params }: PageProps = $props();

  const pk = topic<TopicX>('packages');
  const pw = topic<PowerState>('power');
  const mn = topic<MinerStatus>('miner');
  const d = $derived(pk.value);
  const enabled = $derived(!caps.known || caps.has('packages'));
  const canPower = $derived(!caps.known || caps.has('power'));
  const aiOk = $derived(!caps.known || caps.has('ai'));
  const mining = $derived(mn.value?.state === 'mining');

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(id);
  });

  // ---------------------------------------------------------------- derived
  const managers = $derived((d?.managers ?? []).filter((m) => m.available));
  const winHost = $derived(managers.some((m) => m.id === 'winget' || m.id === 'winupdate'));
  const total = $derived(d?.total_updates ?? 0);
  const runningJobs = $derived(d?.jobs.filter((j) => j.status === 'running') ?? []);
  const allQueued = $derived(managers.filter((m) => m.updates.length && m.id !== 'winupdate'));
  const allCount = $derived(allQueued.reduce((n, m) => n + m.updates.filter((u) => !u.explicit).length, 0));
  const winUpd = $derived(managers.find((m) => m.id === 'winupdate' && m.updates.length));
  const plan = $derived(buildPlan(managers));
  const nameOf = (id: string) => d?.managers.find((m) => m.id === id)?.name ?? id;
  const sideLabel = (m: MgrX) => (m.side === 'linux' ? (winHost ? 'WSL' : 'Linux') : null);
  const hasPinned = $derived(allQueued.some((m) => m.updates.some((u) => u.explicit)));
  const heroNote = $derived([winUpd ? 'Windows Update installs separately' : '', hasPinned ? 'pinned apps update one by one' : ''].filter(Boolean).join(' · '));
  const minerPaused = $derived(
    runningJobs.some((j) => {
      const m = managers.find((x) => x.id === j.manager);
      return !!m?.updates.some((u) => u.stops_miner && (j.ids.length ? j.ids.includes(u.id) : !u.explicit));
    }),
  );
  const hasMiner = $derived(!!mn.value || managers.some((m) => m.kind === 'miner'));

  function rowState(m: MgrX, u: PkgX): 'idle' | 'current' | 'waiting' {
    const j = runningJobs.find((x) => x.manager === m.id);
    if (!j || !(j.ids.length ? j.ids.includes(u.id) : !u.explicit)) return 'idle';
    return j.current === u.name || j.current === u.id ? 'current' : 'waiting';
  }

  // ---------------------------------------------------------------- just updated (kept for a few minutes)
  // An installed update disappears from the topic; keep it in its group as "Updated to …" so the change is visible.
  const RECENT_MS = 4 * 60_000;
  let recent = $state<Record<string, { u: PkgX; ts: number }[]>>({});
  const prev = new Map<string, PkgX[]>();
  $effect(() => {
    if (!d) return;
    const ok = new Map<string, Set<string>>();
    for (const j of d.jobs) for (const r of j.results) if (r.ok) for (const p of r.pkgs) ok.set(j.manager, (ok.get(j.manager) ?? new Set()).add(p));
    const mgrs = d.managers;
    untrack(() => {
      let next: typeof recent | null = null;
      for (const m of mgrs) {
        for (const x of prev.get(m.id) ?? []) {
          if (m.updates.some((y) => y.id === x.id) || !ok.get(m.id)?.has(x.id)) continue;
          next ??= { ...recent };
          next[m.id] = [...(next[m.id] ?? []).filter((r) => r.u.id !== x.id), { u: x, ts: Date.now() }];
        }
        prev.set(m.id, m.updates);
      }
      if (next) recent = next;
    });
  });
  $effect(() => {
    const t = now;
    untrack(() => {
      if (!Object.values(recent).some((l) => l.some((r) => t - r.ts > RECENT_MS))) return;
      recent = Object.fromEntries(Object.entries(recent).map(([k, l]) => [k, l.filter((r) => t - r.ts <= RECENT_MS)]));
    });
  });
  const doneOf = (m: MgrX) => recent[m.id] ?? [];
  const groups = $derived(managers.filter((m) => m.updates.length || doneOf(m).length));
  const withUpd = $derived(managers.filter((m) => m.updates.length).length);
  const upToDate = $derived(managers.filter((m) => !m.updates.length && !doneOf(m).length));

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
  async function upgrade(m: MgrX, ids?: string[]) {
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
  /** install the plan's safe updates: one job per manager */
  async function runPlan(items: PlanItem[]) {
    let started = 0;
    for (const r of requestsFor(items)) {
      try {
        await api.post<JobResponse>('/packages/upgrade', r.ids ? { manager: r.manager, ids: r.ids } : { manager: r.manager });
        started += r.ids?.length ?? r.m.updates.length;
      } catch (e) {
        toast.error(e);
      }
    }
    if (started) {
      haptic('success');
      toast.show(`Installing ${started} safe ${started === 1 ? 'update' : 'updates'}…`, { icon: 'download' });
    }
  }
  let stopping = $state(false);
  $effect(() => {
    if (!runningJobs.length) stopping = false;
  });
  async function stop() {
    stopping = true;
    // a stopped job ends Update All too; `upgrade_all/cancel` (backend gap) makes that explicit
    if (d?.upgrade_all_running) await api.post('/packages/upgrade_all/cancel').catch(() => {});
    const res = await Promise.allSettled(runningJobs.map((j) => api.post(`/packages/jobs/${encodeURIComponent(j.id)}/cancel`)));
    const bad = res.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    if (bad) {
      stopping = false;
      toast.error(bad.reason);
    } else toast.show('Stopping after the current package…', { icon: 'stop' });
  }

  // skip a version / never update (backend gap: POST /packages/ignore, DELETE /packages/ignore/{manager}/{id})
  async function ignore(m: MgrX, u: PkgX, version: string | null) {
    try {
      await api.post('/packages/ignore', { manager: m.id, id: u.id, version });
      haptic('success');
      pkgOpen = false;
      toast.show(version ? `Skipping ${u.name} ${version}` : `${u.name} won’t be updated`, {
        icon: 'eye-off',
        action: { label: 'Undo', run: () => void unignore({ manager: m.id, id: u.id, name: u.name, version, since_ms: Date.now() }, true) },
      });
    } catch (e) {
      toast.error(e);
    }
  }
  async function unignore(g: Ignored, quiet = false) {
    busy['ig' + g.manager + g.id] = true;
    try {
      await api.del(`/packages/ignore/${encodeURIComponent(g.manager)}/${encodeURIComponent(g.id)}`);
      haptic('tick');
      if (!quiet) toast.show(`${g.name} is back in your updates`, { icon: 'download' });
    } catch (e) {
      toast.error(e);
    } finally {
      busy['ig' + g.manager + g.id] = false;
    }
  }

  // overnight window (backend gap: PUT /packages/maintenance)
  async function saveMaint(p: Partial<Maintenance>) {
    try {
      await api.put<Maintenance>('/packages/maintenance', p);
      haptic('tick');
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  // restart to finish (real: POST /power/restart {delay_s?}, POST /power/cancel)
  // idle → restarting (agent goes away) → back (agent reconnects) → dismissed
  let restartPhase = $state<'idle' | 'restarting' | 'back'>('idle');
  let wentDown = false;
  $effect(() => {
    if (restartPhase !== 'restarting') return;
    const stale = pk.stale;
    if (stale) wentDown = true;
    else if (wentDown || (d && !d.restart_required)) {
      untrack(() => {
        restartPhase = 'back';
        haptic('success');
      });
    }
  });
  // "Tonight at …" uses the overnight window's time (default 03:00)
  const nightAt = $derived(d?.maintenance?.at || '03:00');
  function nightDelay() {
    const [hh, mm] = nightAt.split(':').map(Number);
    return secondsUntil(Number.isFinite(hh) ? hh : 3, Number.isFinite(mm) ? mm : 0);
  }
  async function restartNow() {
    try {
      await api.post('/power/restart', {});
      wentDown = false;
      restartPhase = 'restarting';
      haptic('warning');
    } catch (e) {
      toast.error(e);
    }
  }
  async function restartTonight() {
    try {
      const delay = nightDelay();
      const r = await api.post<PowerState & { ok: boolean }>('/power/restart', { delay_s: delay });
      haptic('success');
      toast.success(`Your PC restarts at ${clock(r.scheduled?.at_ms ?? Date.now() + delay * 1000)}`, { icon: 'moon' });
    } catch (e) {
      toast.error(e);
    }
  }
  async function cancelRestart() {
    try {
      await api.post('/power/cancel');
      haptic('tick');
      toast.show('Restart cancelled');
    } catch (e) {
      toast.error(e);
    }
  }

  // ---------------------------------------------------------------- sheets
  let logOpen = $state(false);
  let logJob = $state<string | null>(null);
  function openLog(id: string) {
    pkgOpen = false;
    logJob = id;
    logOpen = true;
  }
  let pkgOpen = $state(false);
  let sel = $state<{ m: MgrX; u: PkgX } | null>(null);
  let pkgAi = $state(0);
  function openPkg(m: MgrX, u: PkgX, ai = false) {
    sel = { m, u };
    pkgAi = ai ? Date.now() : 0;
    pkgOpen = true;
  }
  // keep the open sheet's manager in sync with live data (updates disappear once installed)
  const selLive = $derived(sel ? (managers.find((m) => m.id === sel!.m.id) ?? sel.m) : null);
  let planOpen = $state(false);
  let tonightOpen = $state(false);

  // deep links for screenshots / notifications: ?sheet=plan | tonight | pkg&id=… | log&job=…
  let linked = false;
  $effect(() => {
    if (linked || !d) return;
    linked = true;
    untrack(() => {
      const s = params.sheet;
      if (s === 'plan') planOpen = true;
      else if (s === 'tonight' && d.maintenance) tonightOpen = true;
      else if (s === 'log' && params.job) openLog(params.job);
      else if (s === 'pkg') {
        for (const m of managers) {
          const u = m.updates.find((x) => x.id === params.id || x.id.toLowerCase() === params.id?.toLowerCase());
          if (u) {
            openPkg(m, u, params.ai === '1');
            break;
          }
        }
      }
    });
  });

  // ---------------------------------------------------------------- AI
  const PROMPTS = [
    { label: 'What’s new?', question: 'Summarize what’s new in my pending updates, most interesting first.' },
    { label: 'Security fixes', question: 'Which of my pending updates contain security fixes I should install today?' },
  ];
  let aiQ = $state<{ label: string; question: string } | null>(null);
  let aiNonce = $state(0);
  let aiContext = $state<AskContext>({ topic: 'packages' });
  function pickAi(p: { label: string; question: string }) {
    // snapshot: AiAnswer re-asks whenever its context changes, and the topic changes every few seconds
    aiContext = {
      topic: 'packages',
      title: 'Updates',
      data: { updates: managers.flatMap((m) => m.updates.map((u) => ({ manager: m.name, name: u.name, id: u.id, from: u.current, to: u.latest, source: u.source, detail: u.detail, security: u.security || undefined }))) },
    };
    aiQ = p;
    aiNonce = Date.now();
  }

  // ---------------------------------------------------------------- display helpers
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
  const groupFooter = (m: MgrX) =>
    m.error ??
    (m.id === 'winupdate'
      ? 'Installs through Windows Update. Some updates need a restart.'
      : [m.blurb, !m.features.upgrade_selected && m.updates.length > 1 ? `${m.name} updates everything at once.` : null].filter(Boolean).join('. ') || undefined);
  const maint = $derived(d?.maintenance ?? null);
  const menuFor = (m: MgrX, u: PkgX) => {
    const notes = notesUrl(m, u);
    const canSingle = (m.features.upgrade_selected || m.updates.length === 1) && !u.truncated && !u.firmware;
    return [
      ...(canSingle ? [{ label: m.id === 'winupdate' ? 'Install' : 'Update', icon: 'download' as const, disabled: !!m.busy_job, run: () => void upgrade(m, [u.id]) }] : []),
      ...(aiOk ? [{ label: 'What changed?', icon: 'sparkle' as const, run: () => openPkg(m, u, true) }] : []),
      ...(notes ? [{ label: 'Release notes', icon: 'external' as const, run: () => void window.open(notes, '_blank', 'noopener') }] : []),
      ...(m.id !== 'winupdate' ? [{ label: `Skip ${u.latest}`, icon: 'eye-off' as const, run: () => void ignore(m, u, u.latest) }] : []),
      { label: 'Copy ID', icon: 'copy' as const, run: () => void navigator.clipboard?.writeText(u.id).then(() => toast.success('ID copied')) },
    ];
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
    {#if d.restart_required || restartPhase !== 'idle'}
      <RestartBanner
        rr={d.restart_required ?? null}
        scheduled={pw.value?.scheduled ?? null}
        {canPower}
        {mining}
        {now}
        phase={restartPhase}
        at={nightAt}
        stale={pk.stale && restartPhase === 'idle'}
        onrestart={restartNow}
        ontonight={restartTonight}
        oncancel={cancelRestart}
        ondismiss={() => (restartPhase = 'idle')}
      />
    {/if}

    <!-- hero -->
    <section class="hero surface" aria-label="Summary">
      {#if total}
        <div class="hrow">
          <span class="badge num">{total}</span>
          <div class="htxt">
            <h2>{total === 1 ? 'Update available' : 'Updates available'}</h2>
            <p>Across {withUpd} {withUpd === 1 ? 'source' : 'sources'}{d.checking ? ' · checking…' : ''}</p>
          </div>
        </div>
        <div class="hbtns">
          {#if d.upgrade_all_running}
            <Button full variant="gray" loading disabled>Updating everything…</Button>
          {:else}
            <HoldButton full icon="download" tone="accent" label={allCount ? `Update All (${allCount})` : 'Update All'} holdingLabel="Keep holding…" disabled={!allCount || runningJobs.length > 0} onconfirm={upgradeAll} />
          {/if}
          {#if plan.run.length && (plan.hold.length || plan.later.length)}
            <Button full variant="plain" icon="shield" disabled={runningJobs.length > 0} onclick={() => (planOpen = true)}>Only the safe ones ({plan.run.length})</Button>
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

    {#if runningJobs.length}
      <RunningCard jobs={runningJobs} {nameOf} all={d.upgrade_all_running} {minerPaused} {stopping} onlog={openLog} onstop={stop} />
    {/if}

    {#if maint}
      <ListGroup>
        <ListRow
          title="Overnight updates"
          subtitle={maint.enabled && maint.next_ms ? `${clock(maint.next_ms)} · ${maint.count ?? 0} low-risk ${maint.count === 1 ? 'update' : 'updates'}` : `Off · install while you sleep, after ${hourLabel(maint.at)}`}
          icon="moon"
          iconTint="cool"
          value={maint.enabled ? 'On' : undefined}
          chevron
          onclick={() => (tonightOpen = true)}
        />
      </ListGroup>
    {/if}

    {#if total}
      <div class="chips"><AiChips prompts={PROMPTS} active={aiQ?.label} onpick={pickAi} /></div>
      {#if aiQ}
        <div class="ai"><AiAnswer context={aiContext} question={aiQ.question} title={aiQ.label} nonce={aiNonce} onclose={() => (aiQ = null)} /></div>
      {/if}
    {/if}

    <!-- managers with updates -->
    {#each groups as m (m.id)}
      {@const mBusy = !!m.busy_job}
      {@const side = sideLabel(m)}
      <ListGroup class="pkg-g" footer={groupFooter(m)}>
        {#snippet action()}
          <div class="gh">
            <span class="gname">{m.name}</span>
            {#if side}<span class="side">{side}</span>{/if}
            {#if m.kind && m.kind !== 'apps' && m.kind !== 'dev' && m.kind !== 'system'}<span class="side">{KIND_LABEL[m.kind]}</span>{/if}
            <span class="gsp"></span>
            {#if mBusy}
              <Button variant="plain" size="sm" onclick={() => openLog(m.busy_job!)}>Progress</Button>
            {:else if m.updates.length > 1 || (m.updates.length === 1 && !m.updates[0].firmware && !m.updates[0].explicit)}
              <Button variant="plain" size="sm" loading={busy[m.id + '*']} onclick={() => upgrade(m)}>
                {m.id === 'winupdate' ? 'Install' : 'Update'}{m.updates.length > 1 ? ' All' : ''}
              </Button>
            {/if}
          </div>
        {/snippet}
        {#each m.updates as u (u.id)}
          <PkgRow {m} {u} state={rowState(m, u)} busy={busy[m.id + u.id]} locked={mBusy} menu={menuFor(m, u)} onopen={() => openPkg(m, u)} onupdate={() => upgrade(m, [u.id])} />
        {/each}
        {#each doneOf(m) as r (r.u.id)}
          <PkgRow {m} u={r.u} state="done" menu={[{ label: 'Copy ID', icon: 'copy', run: () => void navigator.clipboard?.writeText(r.u.id) }]} onopen={() => openPkg(m, r.u)} onupdate={() => {}} />
        {/each}
      </ListGroup>
    {/each}

    <!-- skipped -->
    {#if d.ignored?.length}
      <ListGroup header="Skipped" footer="Skipped versions come back when a newer one is out.">
        {#each d.ignored as g (g.manager + g.id)}
          <ListRow title={g.name} subtitle="{g.version ? `Skipping ${g.version}` : 'Never updated'} · {nameOf(g.manager)} · {ago(g.since_ms, now)}">
            {#snippet leading()}<AppIcon manager={g.manager} id={g.id} name={g.name} size={30} />{/snippet}
            {#snippet accessory()}
              <Button variant="plain" size="sm" loading={busy['ig' + g.manager + g.id]} onclick={() => unignore(g)}>Undo</Button>
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/if}

    <!-- up to date -->
    {#if upToDate.length}
      <ListGroup header={groups.length ? 'Up to date' : 'Package managers'}>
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

<PkgSheet
  bind:open={pkgOpen}
  bind:aiNonce={pkgAi}
  m={selLive}
  u={sel?.u ?? null}
  side={selLive ? sideLabel(selLive) : null}
  busy={!!sel && busy[sel.m.id + sel.u.id]}
  busyAll={!!sel && busy[sel.m.id + '*']}
  {mining}
  onupdate={() => (selLive && sel ? upgrade(selLive, [sel.u.id]) : undefined)}
  onupdateall={() => (selLive ? upgrade(selLive) : undefined)}
  onlog={openLog}
  onignore={(v) => (selLive && sel ? ignore(selLive, sel.u, v) : undefined)}
/>

<PlanSheet
  bind:open={planOpen}
  {managers}
  maintenance={maint}
  running={runningJobs.length > 0}
  onrun={runPlan}
  onopen={(it) => ((planOpen = false), openPkg(it.m, it.u))}
  ontonight={() => ((planOpen = false), (tonightOpen = true))}
/>

{#if maint}
  <TonightSheet bind:open={tonightOpen} mt={maint} {hasMiner} {now} onsave={saveMaint} />
{/if}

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
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 16px;
  }
  .hnote {
    margin-top: 10px;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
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
    gap: 6px;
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
  :global(.pkg-g > .gh > .ga) {
    flex: 1;
  }
  .hsk {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px var(--card-pad);
  }
</style>
