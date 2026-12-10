<!--
  Processes: what's running on the PC, live (3 s poll while visible). Sort by CPU / memory / name,
  search, group by app. Swipe a row left and hold to end it; long-press for a menu (end, end all,
  open file location, ask AI); tap for details with a streamed AI "what is this?" that can
  propose ending it (confirmed by a hold). Protected system processes can't be ended.
  Data: GET /processes, POST /processes/{pid}/kill, POST /processes/kill-by-name, POST /ai/process-insight.
-->
<script lang="ts">
  import { flip } from 'svelte/animate';
  import { fade, slide } from 'svelte/transition';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import type { MenuItem } from '$lib/ui/ContextMenu.svelte';
  import ProcRow, { glyph, type Row } from './monitor/ProcRow.svelte';
  import AiAnswer from './monitor/AiAnswer.svelte';
  import { AiStream } from './monitor/stream.svelte';
  import { copyText, poll, pref, procLabel } from './monitor/util';
  import { topic } from '$lib/core/live.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte';
  import { ago, bytes, pct } from '$lib/core/format';
  import type { KillByNameResult, KillResult, ProcessList, SystemSample, SystemStatic } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const sys = topic<SystemSample>('system');

  type Sort = 'cpu' | 'mem' | 'name';
  const sortPref = pref<Sort>('processes.sort', 'cpu');
  const groupPref = pref<boolean>('processes.group', true);
  let sort = $state<Sort>(sortPref.get());
  let grouped = $state<boolean>(groupPref.get());
  let query = $state('');

  // mirrors ao-system's PROTECTED list (the agent refuses these anyway; this just explains it up front)
  const PROTECTED = new Set(['system', 'system idle process', 'registry', 'memory compression', 'secure system', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'lsaiso', 'fontdrvhost', 'dwm', 'svchost']);
  let agentPid = $state<number | null>(null);
  const protectedWhy = (pid: number, name: string): string | null =>
    pid <= 4
      ? 'System process'
      : pid === agentPid
        ? 'This is the AlwaysOn agent itself'
        : PROTECTED.has(procLabel(name).toLowerCase())
          ? 'Critical Windows process'
          : null;

  // ------------------------------------------------------------------ data
  let list = $state.raw<Row[]>([]);
  let total = $state(0);
  let loaded = $state(false);
  let error = $state<string | null>(null);
  let removing = $state<Set<string>>(new Set());
  let busyKeys = $state<Set<string>>(new Set());
  let inflight = false;

  async function fetchList() {
    if (inflight) return;
    inflight = true;
    try {
      const r = await api.get<ProcessList>('/processes', { query: { sort: sort === 'name' ? 'name' : sort, order: sort === 'name' ? 'asc' : 'desc', group: grouped, limit: 500 } });
      total = r.total;
      if (r.grouped) {
        list = r.groups.map((g) => ({
          key: `g:${g.name}`,
          name: g.name,
          label: procLabel(g.name),
          count: g.count,
          cpu: g.cpu,
          mem: g.mem,
          pids: g.pids,
          exe: g.exe,
          user: g.user,
          prot: g.pids.map((p) => protectedWhy(p, g.name)).find(Boolean) ?? null,
          start: null,
          status: null,
          parent: null,
        }));
      } else {
        list = r.processes.map((p) => ({
          key: `p:${p.pid}`,
          name: p.name,
          label: procLabel(p.name),
          count: 1,
          cpu: p.cpu,
          mem: p.mem,
          pids: [p.pid],
          exe: p.exe,
          user: p.user,
          prot: protectedWhy(p.pid, p.name),
          start: p.start_time_ms,
          status: p.status,
          parent: p.parent,
        }));
      }
      error = null;
    } catch (e) {
      error = e instanceof ApiError && e.offline ? "Couldn't reach your PC." : ((e as Error)?.message ?? 'Something went wrong.');
    } finally {
      loaded = true;
      inflight = false;
    }
  }

  $effect(() => {
    api
      .get<SystemStatic>('/system/static')
      .then((s) => (agentPid = s.agent_pid))
      .catch(() => {});
  });
  $effect(() => {
    void sort;
    void grouped;
    fetchList();
    return poll(fetchList, 3000);
  });

  const rows = $derived.by(() => {
    const q = query.trim().toLowerCase();
    let r = list.filter((x) => !removing.has(x.key));
    if (q) r = r.filter((x) => x.name.toLowerCase().includes(q) || (x.exe ?? '').toLowerCase().includes(q) || x.pids.some((p) => String(p) === q));
    const by =
      sort === 'name'
        ? (a: Row, b: Row) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
        : sort === 'mem'
          ? (a: Row, b: Row) => b.mem - a.mem
          : (a: Row, b: Row) => b.cpu - a.cpu || b.mem - a.mem;
    return r.slice().sort(by);
  });
  let showAll = $state(false);
  const LIMIT = 60;
  const visible = $derived(showAll || query ? rows : rows.slice(0, LIMIT));

  let openKey = $state<string | null>(null);

  function setSort(v: Sort) {
    sortPref.set(v);
    openKey = null;
  }
  function toggleGroup() {
    grouped = !grouped;
    groupPref.set(grouped);
    openKey = null;
    haptic('tick');
    toast.show(grouped ? 'Grouped by app' : 'Showing every process', { icon: grouped ? 'apps' : 'activity', duration: 1600 });
  }

  // ------------------------------------------------------------------ kill
  async function kill(row: Row, all = row.count > 1) {
    if (row.prot) {
      toast.warning(`${row.label} can't be ended — ${row.prot.toLowerCase()}.`);
      return;
    }
    busyKeys = new Set(busyKeys).add(row.key);
    try {
      let n = 0;
      if (all) {
        const r = await api.post<KillByNameResult>('/processes/kill-by-name', { name: row.name });
        n = r.killed;
        if (!n) throw new Error(r.results.find((x) => x.error)?.error ?? `Couldn't end ${row.label}`);
      } else {
        const r = await api.post<KillResult>(`/processes/${row.pids[0]}/kill`, {});
        if (!r.killed) throw new Error(r.error ?? `Couldn't end ${row.label}`);
        n = 1;
      }
      openKey = null;
      removing = new Set(removing).add(row.key);
      haptic('success');
      toast.show(n > 1 ? `Ended ${n} ${row.label} processes` : `Ended ${row.label}`, { icon: 'check-circle' });
      if (detail?.key === row.key) detailOpen = false;
      setTimeout(async () => {
        await fetchList();
        const s = new Set(removing);
        s.delete(row.key);
        removing = s;
      }, 900);
    } catch (e) {
      haptic('error');
      toast.error(e instanceof ApiError ? e.message : ((e as Error)?.message ?? `Couldn't end ${row.label}`));
    } finally {
      const s = new Set(busyKeys);
      s.delete(row.key);
      busyKeys = s;
    }
  }

  async function reveal(row: Row) {
    if (!row.exe) return;
    const dir = row.exe.replace(/[\\/][^\\/]*$/, '');
    try {
      await api.post('/files/open', { path: dir });
      haptic('success');
      toast.show('Opened on your PC', { icon: 'folder' });
    } catch (e) {
      toast.error(e);
    }
  }

  function menuFor(row: Row): MenuItem[] {
    const items: MenuItem[] = [
      { label: 'Details', icon: 'info', run: () => openDetail(row) },
      { label: 'What is this?', icon: 'sparkle', run: () => openDetail(row, true) },
    ];
    if (row.exe) items.push({ label: 'Open file location', icon: 'folder', run: () => reveal(row) });
    items.push({ label: 'Copy name', icon: 'copy', run: () => copy(row.name, 'Name') });
    items.push({ label: 'Change priority', icon: 'sliders', disabled: true, run: () => {} });
    if (!row.prot) {
      if (row.count > 1) items.push({ label: `End all ${row.count}`, icon: 'trash', destructive: true, run: () => askKill(row, true) });
      else items.push({ label: 'End process', icon: 'trash', destructive: true, run: () => askKill(row, false) });
    }
    return items;
  }

  // menu → kill still needs a hold: open the row's swipe action (or the detail sheet's hold button)
  function askKill(row: Row, all: boolean) {
    openDetail(row);
    killAll = all;
  }

  async function copy(v: string, what: string) {
    if (await copyText(v)) {
      haptic('success');
      toast.show(`${what} copied`, { icon: 'copy', duration: 1400 });
    }
  }

  // ------------------------------------------------------------------ detail sheet + AI
  let detailOpen = $state(false);
  let detailKey = $state<string | null>(null);
  let killAll = $state(true);
  let lastDetail = $state.raw<Row | null>(null);
  const detail = $derived(detailKey ? (list.find((r) => r.key === detailKey) ?? lastDetail) : null);
  const insight = new AiStream();

  function openDetail(row: Row, ai = false) {
    detailKey = row.key;
    lastDetail = row;
    killAll = row.count > 1;
    insight.reset();
    detailOpen = true;
    if (ai) askInsight(row);
  }
  function askInsight(row: Row) {
    haptic('light');
    insight.start('/ai/process-insight', { pid: row.pids[0], name: row.name });
  }
  $effect(() => {
    if (!detailOpen) insight.cancel();
  });

  // deep link: #/processes?pid=1234 or ?name=chrome.exe
  let linked = false;
  $effect(() => {
    if (linked || !loaded || !list.length) return;
    const pid = Number(params?.pid);
    const name = params?.name ? String(params.name).toLowerCase() : null;
    const hit = list.find((r) => (pid && r.pids.includes(pid)) || (name && (r.name.toLowerCase() === name || r.label.toLowerCase() === name)));
    linked = true;
    if (hit) openDetail(hit, params?.ai === '1');
  });

  // ------------------------------------------------------------------ summary
  const s = $derived(sys.value);
  const topCpu = $derived(rows.length && sort === 'cpu' && !query ? rows[0] : null);
  const aiData = $derived({
    total,
    cpu: s ? Math.round(s.cpu.usage) : null,
    mem_pct: s ? Math.round(s.mem.percent) : null,
    top_cpu: list.slice().sort((a, b) => b.cpu - a.cpu).slice(0, 5).map((r) => `${r.label} ${r.cpu.toFixed(1)}%`),
    top_mem: list.slice().sort((a, b) => b.mem - a.mem).slice(0, 5).map((r) => `${r.label} ${bytes(r.mem)}`),
  });

  const anim = $derived(settings.reducedMotion ? 0 : 1);
</script>

<Page title="Processes" subtitle={loaded && !error ? `${total} running` : undefined} onrefresh={fetchList}>
  {#snippet actions()}
    <Button variant="plain" round icon="apps" label={grouped ? 'Show every process' : 'Group by app'} onclick={toggleGroup} />
  {/snippet}
  {#snippet header()}
    <div class="hdr">
      <SearchField bind:value={query} placeholder="Search name, path or PID" />
      <Segmented
        options={[
          { value: 'cpu', label: 'CPU' },
          { value: 'mem', label: 'Memory' },
          { value: 'name', label: 'Name' },
        ]}
        bind:value={sort}
        onchange={(v) => setSort(v as Sort)}
        label="Sort by"
      />
    </div>
  {/snippet}

  <div class="stack">
    {#if !query}
      <Card title="Overview" icon="activity" stale={sys.stale} ai={{ topic: 'processes', title: 'Processes', data: aiData }}>
        <div class="ov">
          <div><span class="ovv metric">{s ? pct(s.cpu.usage) : '–'}</span><span class="ovl">CPU</span></div>
          <div><span class="ovv metric">{s ? bytes(s.mem.used) : '–'}</span><span class="ovl">Memory</span></div>
          <div><span class="ovv metric">{loaded && !error ? total : (s?.process_count ?? '–')}</span><span class="ovl">Processes</span></div>
        </div>
        {#if topCpu && topCpu.cpu >= 8}
          <p class="ovnote">
            <strong>{topCpu.label}</strong> is the busiest at <span class="num">{topCpu.cpu.toFixed(0)}%</span> CPU{topCpu.count > 1 ? ` across ${topCpu.count} processes` : ''}.
          </p>
        {/if}
      </Card>
    {/if}

    {#if !loaded}
      <ListGroup>
        {#each Array(8) as _, i (i)}
          <div class="skrow"><Skeleton w="34px" h="34px" r="9px" /><div class="sklines"><Skeleton w="{40 + ((i * 17) % 40)}%" h="14px" /><Skeleton w="30%" h="11px" /></div></div>
        {/each}
      </ListGroup>
    {:else if error && !list.length}
      <EmptyState icon="warning" tone="warn" title="Couldn't load processes" body={error}>
        {#snippet action()}<Button variant="tinted" icon="refresh" onclick={fetchList}>Try again</Button>{/snippet}
      </EmptyState>
    {:else if !rows.length}
      <EmptyState icon="search" title={query ? `No results for “${query}”` : 'Nothing running'} body={query ? 'Try part of the name, the .exe, or a PID.' : undefined} compact />
    {:else}
      <ListGroup
        header={query ? `${rows.length} match${rows.length === 1 ? '' : 'es'}` : grouped ? 'Apps' : 'All processes'}
        footer="Swipe left and hold to end. Long-press for more."
      >
        {#each visible as r (r.key)}
          <div class="pitem" animate:flip={{ duration: 320 * anim }} out:slide={{ duration: 260 * anim }}>
            <ProcRow
              row={r}
              {sort}
              open={openKey === r.key}
              busy={busyKeys.has(r.key)}
              menu={menuFor(r)}
              onopenchange={(o) => (openKey = o ? r.key : null)}
              onselect={() => openDetail(r)}
              onkill={() => kill(r)}
            />
          </div>
        {/each}
      </ListGroup>
      {#if !showAll && !query && rows.length > LIMIT}
        <div class="more" transition:fade>
          <Button variant="tinted" full onclick={() => (showAll = true)}>Show all {rows.length}</Button>
        </div>
      {/if}
    {/if}
  </div>
</Page>

<Sheet bind:open={detailOpen} detents={['medium', 'large']} closeButton title={detail?.label ?? ''} subtitle={detail ? (detail.count > 1 ? `${detail.count} processes` : `PID ${detail.pids[0]}`) : undefined}>
  {#if detail}
    {@const g = glyph(detail.name)}
    <div class="sheet">
      <div class="dhero">
        <span class="dchip tint-{g.tint}">
          {#if g.icon}<Icon name={g.icon} size={26} stroke={1.9} />{:else}<span class="dinitial">{detail.label.charAt(0).toUpperCase()}</span>{/if}
        </span>
        <div class="dstats">
          <div><span class="metric dv">{detail.cpu.toFixed(1)}<small>%</small></span><span class="dl">CPU</span></div>
          <div><span class="metric dv">{bytes(detail.mem)}</span><span class="dl">Memory</span></div>
          {#if detail.count > 1}
            <div><span class="metric dv">{detail.count}</span><span class="dl">Processes</span></div>
          {:else if detail.start}
            <div><span class="metric dv">{ago(detail.start).replace(' ago', '')}</span><span class="dl">Running</span></div>
          {/if}
        </div>
      </div>

      <section class="aiwrap" aria-label="What is this?">
        <div class="aihead">
          <span class="aititle"><Icon name="sparkle" size={15} stroke={2.2} /> What is this?</span>
          {#if insight.started && !insight.running}
            <Button variant="plain" size="sm" icon="refresh" onclick={() => askInsight(detail)}>Ask again</Button>
          {/if}
        </div>
        {#if insight.started}
          <AiAnswer stream={insight} onretry={() => askInsight(detail)} onexecuted={() => { detailOpen = false; fetchList(); }} />
        {:else}
          <p class="aihint">Find out what {detail.label} does, whether it's normal for it to use this much, and if it's safe to end.</p>
          <Button variant="tinted" icon="sparkle" onclick={() => askInsight(detail)}>Ask AI</Button>
        {/if}
      </section>

      <ListGroup>
        <ListRow title="Name" value={detail.name} mono onclick={() => copy(detail.name, 'Name')} chevron={false} />
        {#if detail.exe}<ListRow title="Location" subtitle={detail.exe} onclick={() => reveal(detail)} icon="folder" iconTint="none" />{/if}
        {#if detail.user}<ListRow title="User" value={detail.user} />{/if}
        <ListRow title={detail.count > 1 ? 'PIDs' : 'PID'} value={detail.pids.slice(0, 6).join(', ') + (detail.pids.length > 6 ? ` +${detail.pids.length - 6}` : '')} mono onclick={() => copy(detail.pids.join(' '), 'PIDs')} chevron={false} />
        {#if detail.parent}<ListRow title="Parent PID" value={detail.parent} mono />{/if}
        {#if detail.status}<ListRow title="Status" value={detail.status.charAt(0).toUpperCase() + detail.status.slice(1)} />{/if}
      </ListGroup>

      {#if detail.prot}
        <p class="protnote"><Icon name="lock" size={14} stroke={2.2} /> {detail.prot}. Windows needs it to keep running, so it can't be ended from here.</p>
      {:else}
        <div class="killzone">
          {#if detail.count > 1}
            <Segmented
              options={[
                { value: 'all', label: `All ${detail.count}` },
                { value: 'one', label: 'Main process only' },
              ]}
              value={killAll ? 'all' : 'one'}
              onchange={(v) => (killAll = v === 'all')}
              size="sm"
              label="What to end"
            />
          {/if}
          <HoldButton
            full
            tone="bad"
            icon="trash"
            label={detail.count > 1 && killAll ? `Hold to end all ${detail.count}` : `Hold to end ${detail.label}`}
            holdingLabel="Keep holding…"
            busy={busyKeys.has(detail.key)}
            onconfirm={() => kill(detail, killAll && detail.count > 1)}
          />
          <p class="killnote">Unsaved work in {detail.label} will be lost.</p>
        </div>
      {/if}
    </div>
  {/if}
</Sheet>

<style>
  .hdr {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
  }
  .stack > :global(.group) {
    margin-bottom: 0;
    margin-top: var(--sp-2);
  }
  .pitem {
    position: relative;
  }

  .ov {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .ov > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .ovv {
    font-size: var(--fs-title3);
    white-space: nowrap;
  }
  .ovl {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .ovnote {
    margin: var(--sp-3) 0 0;
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .ovnote strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }

  .skrow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 14px var(--sp-4);
  }
  .sklines {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .more {
    padding: 0 var(--sp-2);
  }

  /* sheet */
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
  }
  .sheet :global(.group) {
    margin: 0;
  }
  .dhero {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  .dchip {
    width: 56px;
    height: 56px;
    border-radius: 14px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }
  .dinitial {
    font-family: var(--font-rounded);
    font-weight: var(--w-bold);
    font-size: var(--fs-title2);
  }
  .tint-accent {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tint-good {
    background: color-mix(in oklch, var(--good) 18%, transparent);
    color: var(--good);
  }
  .tint-warn {
    background: color-mix(in oklch, var(--warn) 18%, transparent);
    color: var(--warn);
  }
  .tint-bad {
    background: color-mix(in oklch, var(--bad) 18%, transparent);
    color: var(--bad);
  }
  .tint-cool {
    background: color-mix(in oklch, var(--cool) 18%, transparent);
    color: var(--cool);
  }
  .tint-neutral {
    background: var(--fill);
    color: var(--label-2);
  }
  .dstats {
    flex: 1;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .dstats > div {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .dv {
    font-size: var(--fs-title3);
    white-space: nowrap;
  }
  .dv small {
    font-size: 0.7em;
    margin-left: 1px;
    opacity: 0.75;
  }
  .dl {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .aiwrap {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--accent-softer);
  }
  .aiwrap :global(.btn) {
    align-self: flex-start;
  }
  .aihead {
    display: flex;
    justify-content: space-between;
    align-items: center;
    min-height: 28px;
  }
  .aititle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .aihint {
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.4;
  }
  .protnote {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin: 0 var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
  .protnote :global(svg) {
    flex-shrink: 0;
    margin-top: 2px;
  }
  .killzone {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .killnote {
    margin: 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
