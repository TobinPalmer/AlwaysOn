<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { sse } from '$lib/core/sse';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte';
  import { topic, on } from '$lib/core/live.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { nav } from '$lib/router/router.svelte';
  import {
    SHELLS,
    STATUS,
    dirLabel,
    isDangerous,
    isProcessRelated,
    isReadOnly,
    loadHistory,
    loadSaved,
    parseAiCommand,
    pushDir,
    pushHistory,
    savedLabel,
    shellMeta,
    statusText,
    storeSaved,
    duration,
    type Saved,
  } from './control/term';
  import { freshState, stripAnsi } from './control/terminal/ansi';
  import { toRow, toRows, type Job, type Row } from './control/terminal/model';
  import { FixPlan } from './control/terminal/plan.svelte';
  import Output from './control/terminal/Output.svelte';
  import HistoryRow from './control/terminal/HistoryRow.svelte';
  import CwdSheet from './control/terminal/CwdSheet.svelte';
  import PlanCard from './control/terminal/PlanCard.svelte';
  import type { ShellJob, ShellKind, ShellOutput, ShellTopic } from '$lib/types/extras';
  import type { PageProps } from '$lib/router/routes';
  import { ago } from '$lib/core/format';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const enabled = $derived(has('shell'));
  const aiOn = $derived(has('ai'));
  const filesOn = $derived(has('files'));
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const into = (el: HTMLElement | undefined) => el?.scrollIntoView({ behavior: reduce() ? 'auto' : 'smooth', block: 'start' });

  // ------------------------------------------------------------------ jobs (live topic + fetch fallback)
  const live = topic<ShellTopic>('shell');
  let fetched = $state<ShellJob[] | null>(null);
  let listErr = $state<string | null>(null);
  let hidden = $state<string[]>([]);
  const jobs = $derived((live.value?.jobs ?? fetched) as Job[] | null);
  const shown = $derived(jobs?.filter((j) => !hidden.includes(j.id)) ?? null);
  let now = $state(Date.now());

  async function loadJobs() {
    try {
      const r = await api.get<{ jobs: ShellJob[] }>('/shell/jobs', { timeoutMs: 8000 });
      fetched = r.jobs;
      listErr = null;
    } catch (e) {
      listErr = e instanceof ApiError ? e.message : 'Couldn’t load recent commands';
    }
  }

  // ------------------------------------------------------------------ composer
  let shell = $state<ShellKind>((localStorage.getItem('ao.terminal.shell') as ShellKind) || 'powershell');
  let command = $state('');
  let saved = $state<Saved[]>(loadSaved());
  let ta = $state<HTMLTextAreaElement>();
  let composerEl = $state<HTMLElement>();
  const cwdKey = (s: ShellKind) => `ao.terminal.cwd.${s}`;
  let cwd = $state<string | null>(null);
  let cwdOpen = $state(false);
  $effect(() => {
    localStorage.setItem('ao.terminal.shell', shell);
    cwd = localStorage.getItem(cwdKey(shell)) || null;
    histIdx = -1;
  });
  $effect(() => storeSaved($state.snapshot(saved)));

  const shellOpts = SHELLS.map((s) => ({ value: s.value, label: s.label }));
  const meta = $derived(shellMeta(shell));
  const trimmed = $derived(command.trim());
  const isSaved = $derived(saved.some((s) => s.command === trimmed && s.shell === shell));
  const danger = $derived(!!trimmed && isDangerous(trimmed));
  const readOnly = $derived(!!trimmed && isReadOnly(trimmed));

  function setCwd(d: string | null) {
    cwd = d;
    if (d) {
      localStorage.setItem(cwdKey(shell), d);
      pushDir(shell, d);
    } else localStorage.removeItem(cwdKey(shell));
  }

  function grow() {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 180) + 'px';
  }
  function setCommand(c: string, s?: ShellKind | null) {
    if (s && s !== shell) shell = s;
    command = c;
    tick().then(grow);
  }

  // per-shell history recall (↑/↓ chips, arrow keys, vertical swipe on the field)
  let histIdx = $state(-1);
  let draft = '';
  const history = $derived(enabled ? (void jobs, loadHistory(shell)) : []);
  function recall(dir: 1 | -1) {
    const list = loadHistory(shell);
    if (!list.length) {
      haptic('warning');
      return;
    }
    if (dir === 1) {
      if (histIdx === -1) draft = command;
      if (histIdx >= list.length - 1) return haptic('warning');
      histIdx++;
      setCommand(list[histIdx]);
    } else {
      if (histIdx < 0) return;
      histIdx--;
      setCommand(histIdx < 0 ? draft : list[histIdx]);
    }
    haptic('tick');
  }
  function onKey(e: KeyboardEvent) {
    if (!ta) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!trimmed) return;
      if (danger) {
        haptic('warning');
        toast.warning('This one changes things — hold Run to confirm');
      } else runComposer();
    } else if (e.key === 'ArrowUp' && !ta.value.slice(0, ta.selectionStart).includes('\n')) {
      e.preventDefault();
      recall(1);
    } else if (e.key === 'ArrowDown' && histIdx >= 0 && !ta.value.slice(ta.selectionEnd).includes('\n')) {
      e.preventDefault();
      recall(-1);
    }
  }
  let swY = 0;
  let swX = 0;
  let swT = 0;
  function edDown(e: PointerEvent) {
    swX = e.clientX;
    swY = e.clientY;
    swT = performance.now();
  }
  function edUp(e: PointerEvent) {
    const dy = e.clientY - swY;
    const dx = e.clientX - swX;
    if (performance.now() - swT < 500 && Math.abs(dy) > 24 && Math.abs(dy) > Math.abs(dx) * 1.5) recall(dy < 0 ? 1 : -1);
  }

  function toggleSave() {
    if (!trimmed) return;
    haptic('select');
    if (isSaved) {
      const before = saved;
      saved = saved.filter((s) => !(s.command === trimmed && s.shell === shell));
      toast.undo('Removed from saved', () => (saved = before));
    } else {
      saved = [{ id: Math.random().toString(36).slice(2, 9), shell, command: trimmed }, ...saved].slice(0, 24);
      toast.success('Saved command', { icon: 'star' });
    }
  }
  function savedMenu(s: Saved): MenuItem[] {
    const items: MenuItem[] = [
      { label: isDangerous(s.command) ? 'Run…' : 'Run', icon: 'play', run: () => runOrConfirm(s.shell, s.command, null, `Saved: ${savedLabel(s)}`) },
      { label: 'Edit Before Running', icon: 'edit', run: () => (setCommand(s.command, s.shell), ta?.focus()) },
      { label: 'Copy Command', icon: 'copy', run: () => copy(s.command, 'Command copied') },
    ];
    if (isProcessRelated(s.command)) items.push({ label: 'Open Processes', icon: 'activity', run: () => nav.push('processes') });
    items.push({
      label: 'Remove',
      icon: 'trash',
      destructive: true,
      run: () => {
        const before = saved;
        saved = saved.filter((x) => x.id !== s.id);
        toast.undo('Removed from saved', () => (saved = before));
      },
    });
    return items;
  }

  // ------------------------------------------------------------------ run
  let starting = $state(false);

  /** POST /shell/run (the app's confirmation is the tap / hold that got us here) → open the output. */
  async function start(s: ShellKind, c: string, dir: string | null): Promise<string | null> {
    starting = true;
    try {
      const r = await api.post<{ job: string }>('/shell/run', { shell: s, command: c, cwd: dir ?? undefined, confirm: true });
      haptic('success');
      pushHistory(s, c);
      if (dir) pushDir(s, dir);
      openJob({ id: r.job, shell: s, command: c, cwd: dir, status: 'running', code: null, started_ms: Date.now(), ended_ms: null, line_count: 0 }, false);
      loadJobs();
      return r.job;
    } catch (e) {
      haptic('error');
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t start the command');
      return null;
    } finally {
      starting = false;
    }
  }
  async function runComposer() {
    if (!trimmed || starting) return;
    const c = trimmed;
    haptic('medium');
    const id = await start(shell, c, cwd);
    if (id && command.trim() === c) {
      command = '';
      histIdx = -1;
      tick().then(grow);
    }
  }
  /** safe → run now; dangerous → the confirm sheet with Hold to Run */
  function runOrConfirm(s: ShellKind, c: string, dir: string | null, source?: string) {
    if (isDangerous(c)) openConfirm(s, c, dir, source);
    else {
      haptic('medium');
      start(s, c, dir);
    }
  }

  // ------------------------------------------------------------------ confirm sheet (hand-offs, dangerous re-runs)
  let confirmOpen = $state(false);
  let pending = $state<{ shell: ShellKind; command: string; cwd: string | null; source?: string } | null>(null);
  const pDanger = $derived(!!pending && isDangerous(pending.command));

  function openConfirm(s: ShellKind, c: string, dir: string | null = null, source?: string) {
    if (!c.trim()) return;
    pending = { shell: s, command: c.trim(), cwd: dir, source };
    confirmOpen = true;
    haptic('light');
  }
  async function confirmRun() {
    const p = pending;
    if (!p) return;
    const id = await start(p.shell, p.command, p.cwd);
    if (id) confirmOpen = false;
  }
  function confirmEdit() {
    const p = pending;
    if (!p) return;
    setCommand(p.command, p.shell);
    if (p.cwd) setCwd(p.cwd);
    confirmOpen = false;
    tick().then(() => (into(composerEl), ta?.focus()));
  }

  // ------------------------------------------------------------------ active job output
  let active = $state<Job | null>(null);
  let rows = $state.raw<Row[]>([]);
  let sgr = freshState();
  let buf: Row[] = [];
  let raf = 0;
  let loadingFor = $state<string | null>(null);
  let outCardEl = $state<HTMLElement>();
  let cancelling = $state(false);

  function flush() {
    raf = 0;
    if (!buf.length) return;
    let next = rows.concat(buf);
    buf = [];
    if (next.length > 2000) next = next.slice(-2000);
    rows = next;
  }
  function pushRow(r: Row) {
    buf.push(r);
    if (!raf) raf = requestAnimationFrame(flush);
  }

  async function openJob(j: Pick<ShellJob, 'id'> & Partial<Job>, fetchLines = true) {
    doctorClose();
    buf = [];
    sgr = freshState();
    rows = [];
    active = { shell: 'powershell', command: '', cwd: null, status: 'running', code: null, started_ms: Date.now(), ended_ms: null, line_count: 0, ...j } as Job;
    await tick();
    into(outCardEl);
    if (!fetchLines) return;
    loadingFor = j.id;
    try {
      const full = await api.get<Job>(`/shell/jobs/${encodeURIComponent(j.id)}`);
      if (active?.id !== j.id) return;
      const { lines: ls, ...rest } = full;
      const parsed = toRows(ls ?? []);
      active = rest;
      sgr = parsed.state;
      buf = [];
      rows = parsed.rows.slice(-2000);
    } catch (e) {
      if (active?.id === j.id) toast.error(e instanceof ApiError ? e.message : 'Couldn’t load the output');
    } finally {
      if (loadingFor === j.id) loadingFor = null;
    }
  }

  async function cancel() {
    if (!active) return;
    cancelling = true;
    try {
      await api.post(`/shell/jobs/${encodeURIComponent(active.id)}/cancel`);
      haptic('warning');
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t cancel');
    } finally {
      cancelling = false;
    }
  }

  async function copy(text: string, msg = 'Copied') {
    try {
      await navigator.clipboard.writeText(text);
      haptic('success');
      toast.success(msg, { icon: 'copy' });
    } catch {
      toast.error('This browser blocked clipboard access');
    }
  }

  const elapsed = $derived(active ? (active.ended_ms ?? now) - active.started_ms : 0);
  const isRunning = $derived(active?.status === 'running');
  const tone = (j: Pick<ShellJob, 'status'>) => STATUS[j.status].tone;
  const failedTone = (j: Pick<ShellJob, 'status'>) => tone(j) === 'bad' || tone(j) === 'warn';

  // keep the active job in sync with the live list (status/code/waiting when the done event was missed)
  $effect(() => {
    const a = active;
    if (!a || !jobs) return;
    const j = jobs.find((x) => x.id === a.id);
    if (j && (j.status !== a.status || j.ended_ms !== a.ended_ms || j.waiting !== a.waiting)) untrack(() => (active = { ...a, status: j.status, code: j.code, ended_ms: j.ended_ms, waiting: j.waiting }));
  });

  // ------------------------------------------------------------------ ticker: only while a job runs and the page is visible
  let visible = $state(document.visibilityState === 'visible');
  const anyRunning = $derived(isRunning || !!jobs?.some((j) => j.status === 'running' && !j.waiting));
  $effect(() => {
    if (!visible || !anyRunning) return;
    now = Date.now();
    const t = setInterval(() => (now = Date.now()), 250);
    return () => clearInterval(t);
  });
  // refresh relative times when the list changes even if nothing is running
  $effect(() => {
    void jobs;
    untrack(() => (now = Date.now()));
  });

  // ------------------------------------------------------------------ AI: describe → command
  let aiQ = $state('');
  let aiAsked = $state('');
  let aiErr = $state<string | null>(null);
  let aiCardEl = $state<HTMLElement>();
  const aiTw = new Typewriter();
  let aiCtl: AbortController | null = null;
  const aiParsed = $derived(aiTw.done ? parseAiCommand(aiTw.target) : null);
  const aiBusy = $derived(!!aiAsked && !aiErr && !aiTw.done);

  async function suggest() {
    const q = aiQ.trim();
    if (!q) return;
    aiCtl?.abort();
    const my = (aiCtl = new AbortController());
    aiAsked = q;
    aiErr = null;
    aiTw.reset();
    haptic('light');
    try {
      const prompt = `Write one ${shellMeta(shell).name} command for this request on my Windows PC: "${q}". Reply with the command in a fenced code block tagged with the shell (powershell, cmd or wsl), then one plain sentence explaining what it does. Prefer read-only commands.`;
      for await (const d of ask(prompt, { topic: 'shell.command', title: 'Terminal', data: { shell, cwd, request: q } }, my.signal)) {
        if (my !== aiCtl) return;
        aiTw.push(d);
      }
      if (my !== aiCtl) return;
      aiTw.end();
      if (!parseAiCommand(aiTw.target)) aiErr = 'The assistant didn’t return a command. Try describing it differently.';
    } catch (e) {
      if (my !== aiCtl || (e as Error).name === 'AbortError') return;
      aiTw.end();
      aiErr = (e as Error).message || 'The assistant ran into a problem';
    }
  }
  function discardAi() {
    aiCtl?.abort();
    aiCtl = null;
    aiAsked = '';
    aiErr = null;
    aiTw.reset();
  }
  function useAi(runIt: boolean) {
    const p = aiParsed;
    if (!p) return;
    if (runIt) runOrConfirm(p.shell ?? shell, p.command, cwd, 'Suggested by AI');
    else {
      setCommand(p.command, p.shell);
      haptic('select');
      tick().then(() => (into(composerEl), ta?.focus()));
    }
  }
  const aiPreview = $derived.by(() => {
    const m = aiTw.shown.match(/```[a-z0-9]*\s*\n?([\s\S]*?)(```|$)/i);
    return m ? m[1].trim() : '';
  });

  // ------------------------------------------------------------------ AI: log doctor (job detail)
  let docFor = $state<string | null>(null);
  let docErr = $state<string | null>(null);
  const docTw = new Typewriter();
  let docCtl: AbortController | null = null;
  const docBusy = $derived(!!docFor && !docErr && !docTw.done);

  async function diagnose() {
    if (!active) return;
    docCtl?.abort();
    const my = (docCtl = new AbortController());
    const job = active;
    docFor = job.id;
    docErr = null;
    docTw.reset();
    haptic('light');
    const body = {
      source: `${shellMeta(job.shell).name}: ${job.command} (${statusText(job)})`,
      lines: [...rows.filter((r) => r.stream !== 'stdin').map((r) => (r.stream === 'stderr' ? `[stderr] ${r.plain}` : r.plain)), `[exit] ${statusText(job)}`],
    };
    try {
      for await (const ev of sse('/ai/log-doctor', body, { signal: my.signal })) {
        if (my !== docCtl) return;
        const j = ev.json as { text?: string; error?: string; message?: string } | undefined;
        if (ev.event === 'delta' && j?.text) docTw.push(j.text);
        else if (ev.event === 'message' && !docTw.target) docTw.push(j?.text ?? ev.data);
        else if (ev.event === 'error') throw new Error(j?.error ?? j?.message ?? (ev.data || 'The assistant ran into a problem'));
        else if (ev.event === 'done') break;
      }
      if (my !== docCtl) return;
      docTw.end();
      if (!docTw.target.trim()) docErr = 'The assistant returned nothing.';
    } catch (e) {
      if (my !== docCtl || (e as Error).name === 'AbortError') return;
      docTw.end();
      docErr = (e as Error).message || 'The assistant ran into a problem';
    }
  }
  function doctorClose() {
    docCtl?.abort();
    docCtl = null;
    docFor = null;
    docErr = null;
    docTw.reset();
  }

  // ------------------------------------------------------------------ AI: Fix It plan
  let plan = $state<FixPlan | null>(null);
  let planEl = $state<HTMLElement>();
  const runner = (s: ShellKind, c: string, dir: string | null) => start(s, c, dir);
  function adopt(p: FixPlan) {
    plan?.stop();
    plan = p;
    tick().then(() => (p.activeJob ? null : into(planEl)));
  }
  function startPlan(j: Job) {
    doctorClose();
    const p = new FixPlan(
      { id: j.id, shell: j.shell, command: j.command, cwd: j.cwd, status: j.status, code: j.code, tail: j.id === active?.id ? rows.filter((r) => r.stream !== 'stdin').map((r) => (r.stream === 'stderr' ? '[stderr] ' : '') + r.plain).slice(-40) : [] },
      runner,
    );
    adopt(p);
    p.next();
  }
  $effect(() => {
    const p = plan;
    const js = jobs;
    if (p) untrack(() => p.sync(js));
  });

  // ------------------------------------------------------------------ history rows
  let openRow = $state<string | null>(null);
  async function jobText(id: string) {
    const full = await api.get<ShellJob>(`/shell/jobs/${encodeURIComponent(id)}`, { timeoutMs: 8000 });
    return (full.lines ?? []).map((l) => ((l.stream as string) === 'stdin' ? `› ${l.line}` : stripAnsi(l.line))).join('\n');
  }
  async function copyOutput(j: Job) {
    try {
      const t = await jobText(j.id);
      if (!t.trim()) return toast.show('That command printed nothing');
      await copy(t, 'Output copied');
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t copy the output');
    }
  }
  function remove(j: Job) {
    haptic('warning');
    hidden = [...hidden, j.id];
    if (active?.id === j.id) active = null;
    let undone = false;
    toast.undo(`Deleted “${j.command.length > 28 ? j.command.slice(0, 27) + '…' : j.command}”`, () => {
      undone = true;
      hidden = hidden.filter((x) => x !== j.id);
    });
    setTimeout(async () => {
      if (undone) return;
      try {
        await api.del(`/shell/jobs/${encodeURIComponent(j.id)}`);
        await loadJobs();
      } catch (e) {
        hidden = hidden.filter((x) => x !== j.id);
        toast.error(e instanceof ApiError ? e.message : 'Couldn’t delete it');
      }
    }, 5200);
  }
  function jobMenu(j: Job): MenuItem[] {
    const items: MenuItem[] = [
      { label: isDangerous(j.command) ? 'Run Again…' : 'Run Again', icon: 'restart', run: () => runOrConfirm(j.shell, j.command, j.cwd) },
      { label: 'Edit Before Running', icon: 'edit', run: () => (setCommand(j.command, j.shell), j.cwd && setCwd(j.cwd), tick().then(() => into(composerEl))) },
      { label: 'Copy Command', icon: 'copy', run: () => copy(j.command, 'Command copied') },
      { label: 'Copy Output', icon: 'copy', run: () => copyOutput(j) },
      { label: 'Save Command', icon: 'star', run: () => ((saved = [{ id: Math.random().toString(36).slice(2, 9), shell: j.shell, command: j.command }, ...saved.filter((s) => s.command !== j.command)]), toast.success('Saved command', { icon: 'star' })) },
    ];
    if (aiOn && failedTone(j)) items.push({ label: 'Fix It Step by Step', icon: 'wand', run: () => startPlan(j) });
    if (j.status !== 'running') items.push({ label: 'Delete', icon: 'trash', destructive: true, run: () => remove(j) });
    return items;
  }

  // ------------------------------------------------------------------ deep links: ?run= ?ai= ?cmd=&shell=&cwd= ?job=
  let handled = '';
  const SHELL_IDS = new Set(['powershell', 'pwsh', 'cmd', 'wsl', 'bash']);
  $effect(() => {
    const p = params ?? {};
    const key = JSON.stringify(p);
    if (!enabled || key === handled) return;
    handled = key;
    untrack(() => handoff(p));
  });
  function handoff(p: Record<string, string>) {
    const sh = p.shell && SHELL_IDS.has(p.shell) ? (p.shell as ShellKind) : null;
    const from = p.from ? `From ${p.from.charAt(0).toUpperCase()}${p.from.slice(1)}` : undefined;
    if (p.run) {
      const s = saved.find((x) => x.id === p.run) ?? saved.find((x) => (x.label ?? '').toLowerCase() === p.run.toLowerCase());
      if (s) openConfirm(s.shell, s.command, p.cwd || null, from ?? `Saved: ${savedLabel(s)}`);
      else toast.error('That saved command isn’t on this phone');
    } else if (p.cmd) {
      setCommand(p.cmd, sh);
      if (p.cwd) setCwd(p.cwd);
      openConfirm(sh ?? shell, p.cmd, p.cwd || null, from ?? 'Prepared for you');
    } else if (p.ai && aiOn) {
      if (sh) shell = sh;
      aiQ = p.ai;
      suggest();
      tick().then(() => into(aiCardEl));
    } else if (p.job) openJob({ id: p.job });
  }

  // ------------------------------------------------------------------ lifecycle
  onMount(() => {
    if (!enabled) return;
    loadJobs();
    const off = on<ShellOutput>('shell.output', (d) => {
      if (!active || d.job !== active.id || loadingFor === d.job) return;
      if ('done' in d) {
        flush();
        active = { ...active, status: d.status, code: d.code, ended_ms: Date.now(), waiting: false };
        haptic(d.status === 'success' ? 'success' : d.status === 'cancelled' ? 'light' : 'error');
      } else pushRow(toRow(d.stream, d.line, sgr));
    });
    const vis = () => {
      visible = document.visibilityState === 'visible';
      now = Date.now();
      if (visible) flush();
    };
    document.addEventListener('visibilitychange', vis);
    return () => {
      off();
      document.removeEventListener('visibilitychange', vis);
      if (raf) cancelAnimationFrame(raf);
      aiCtl?.abort();
      docCtl?.abort();
      plan?.stop();
    };
  });

  async function refresh() {
    await loadJobs();
    if (active) await openJob(active);
  }
</script>

<Page title="Terminal" onrefresh={refresh}>
  {#if !enabled}
    <EmptyState icon="terminal" title="Terminal unavailable" body="Shell access is turned off in the agent on this PC." />
  {:else}
    <div class="stack">
      <!-- composer -->
      <div bind:this={composerEl} class="anchor">
        <Card title="Command" icon="terminal" tint="accent">
          {#snippet accessory()}
            <Button variant="plain" size="sm" icon="star" round label={isSaved ? 'Remove from saved' : 'Save command'} disabled={!trimmed} onclick={toggleSave} />
          {/snippet}
          <Segmented options={shellOpts} bind:value={shell} label="Shell" size="sm" />
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <label class="editor" class:saved={isSaved} class:danger onpointerdown={edDown} onpointerup={edUp}>
            <span class="prompt mono" aria-hidden="true">{meta.prompt}</span>
            <textarea
              bind:this={ta}
              bind:value={command}
              oninput={() => ((histIdx = -1), grow())}
              onkeydown={onKey}
              rows="1"
              class="mono"
              placeholder={shell === 'wsl' ? 'uname -a' : shell === 'cmd' ? 'dir %USERPROFILE%' : 'Get-Date'}
              aria-label="Command for {meta.name}"
              autocapitalize="off"
              autocomplete="off"
              spellcheck="false"
              enterkeyhint="go"
            ></textarea>
            {#if command}
              <button type="button" class="clr" aria-label="Clear command" onclick={() => ((histIdx = -1), setCommand(''))}><Icon name="close" size={12} stroke={2.8} /></button>
            {/if}
          </label>
          <div class="tools">
            <button type="button" class="tool cwd" aria-label="Working folder: {cwd ?? 'default'}. Change" onclick={() => ((cwdOpen = true), haptic('select'))}>
              <Icon name="folder" size={14} />
              <span class="cwd-t mono">{cwd ? dirLabel(cwd) : '~'}</span>
              <Icon name="chevron-down" size={11} stroke={2.6} />
            </button>
            <button type="button" class="tool" aria-label="Previous command from history" disabled={!history.length || histIdx >= history.length - 1} onclick={() => recall(1)}>
              <Icon name="arrow-up" size={14} stroke={2.4} />
              {#if histIdx < 0}<span>History</span>{/if}
            </button>
            {#if histIdx >= 0}
              <button type="button" class="tool" aria-label="Next command from history" onclick={() => recall(-1)}><Icon name="arrow-down" size={14} stroke={2.4} /></button>
              <span class="h-pos num">{histIdx + 1} of {history.length}</span>
            {/if}
            <span class="sp"></span>
            {#if danger}
              <span class="tag bad"><Icon name="warning" size={12} /> Changes things</span>
            {:else if readOnly}
              <span class="tag good"><Icon name="eye" size={12} /> Read-only</span>
            {/if}
          </div>
          {#if saved.length}
            <div class="chips" role="list" aria-label="Saved commands">
              {#each saved as s (s.id)}
                <ContextMenu items={savedMenu(s)} title={s.command}>
                  <Pressable class="chip {s.command === trimmed && s.shell === shell ? 'on' : ''}" haptic="select" label="{savedLabel(s)}: {s.command}" onclick={() => setCommand(s.command, s.shell)}>
                    <span class="c-sh">{shellMeta(s.shell).short}</span>{savedLabel(s)}
                  </Pressable>
                </ContextMenu>
              {/each}
            </div>
          {/if}
          <div class="run-row">
            {#if danger}
              <p class="d-warn"><Icon name="warning" size={15} /> This can delete files, change system settings or turn off the PC.</p>
              <HoldButton label="Hold to Run" holdingLabel="Keep holding…" icon="play" tone="bad" full busy={starting} onconfirm={runComposer} />
            {:else}
              <Button variant="filled" size="lg" icon="play" full haptic={false} loading={starting} disabled={!trimmed} onclick={runComposer}>Run</Button>
            {/if}
          </div>
          <p class="hint">Runs on your PC as you{cwd ? ` in ${dirLabel(cwd)}` : ''}.{#if history.length} Swipe up on the command for history.{/if}</p>
        </Card>
      </div>

      <!-- output -->
      {#if active}
        {@const a = active}
        <div bind:this={outCardEl} class="anchor">
          <Card title={shellMeta(a.shell).name} icon="terminal" tint={a.status === 'running' && a.waiting ? 'warn' : tone(a) === 'neutral' ? 'neutral' : tone(a)} meta={isRunning ? duration(elapsed) : ago(a.started_ms, now)}>
            {#snippet accessory()}
              {#if isRunning}
                <Button variant="tinted" size="sm" loading={cancelling} onclick={cancel}>Stop</Button>
              {:else}
                <Button variant="plain" size="sm" icon="close" round label="Close output" onclick={() => ((active = null), doctorClose())} />
              {/if}
            {/snippet}
            <Output job={a} {rows} loading={loadingFor === a.id} {elapsed} />
            {#if !isRunning}
              <div class="acts">
                <Button variant="gray" size="sm" icon="restart" onclick={() => runOrConfirm(a.shell, a.command, a.cwd)}>{isDangerous(a.command) ? 'Run Again…' : 'Run Again'}</Button>
                <Button variant="gray" size="sm" icon="edit" onclick={() => (setCommand(a.command, a.shell), tick().then(() => (into(composerEl), ta?.focus())))}>Edit</Button>
                {#if aiOn && docFor !== a.id}
                  <Button variant={failedTone(a) ? 'tinted' : 'gray'} size="sm" icon="sparkle" onclick={diagnose}>{failedTone(a) ? 'Ask AI Why' : 'Explain'}</Button>
                {/if}
                {#if aiOn && failedTone(a) && plan?.failed.id !== a.id}
                  <Button variant="tinted" size="sm" icon="wand" onclick={() => startPlan(a)}>Fix It</Button>
                {/if}
              </div>
            {/if}
            {#if docFor === a.id}
              <section class="doc" aria-label="AI diagnosis">
                <header>
                  <span class="d-t"><Icon name="sparkle" size={15} /> {failedTone(a) ? 'Why It Failed' : 'Explanation'}</span>
                  {#if docBusy}<span class="d-m">Reading output…</span>{/if}
                  <Button variant="plain" size="sm" icon="close" round label="Dismiss diagnosis" onclick={doctorClose} />
                </header>
                {#if docErr}
                  <EmptyState compact tone="bad" icon="warning" title="Couldn’t finish" body={docErr}>
                    {#snippet action()}
                      <Button variant="tinted" size="sm" onclick={diagnose}>Try Again</Button>
                    {/snippet}
                  </EmptyState>
                {:else if !docTw.shown}
                  <Skeleton lines={3} />
                {:else}
                  <div class="md selectable" class:typing={!docTw.done}>{@html md(docTw.shown)}</div>
                  {#if docTw.done}
                    {#if failedTone(a) && plan?.failed.id !== a.id}
                      <div class="acts"><Button variant="filled" size="sm" icon="wand" onclick={() => startPlan(a)}>Fix It Step by Step</Button></div>
                    {/if}
                    <p class="fine">AI can make mistakes. Check commands before you run them.</p>
                  {/if}
                {/if}
              </section>
            {/if}
          </Card>
        </div>
      {/if}

      <!-- AI fix plan -->
      {#if plan}
        <div bind:this={planEl} class="anchor">
          <PlanCard {plan} {jobs} onopen={(id) => (active?.id === id ? into(outCardEl) : openJob({ id }))} onclose={() => (plan = null)} />
        </div>
      {/if}

      <!-- AI: describe it -->
      {#if aiOn}
        <div bind:this={aiCardEl} class="anchor">
          <Card title="Describe It" icon="sparkle" tint="cool">
            <form
              class="ask"
              onsubmit={(e) => {
                e.preventDefault();
                suggest();
              }}
            >
              <input bind:value={aiQ} placeholder="e.g. what’s using all my RAM?" aria-label="Describe what you want to do" enterkeyhint="send" autocomplete="off" />
              <Button variant="filled" size="sm" icon="arrow-up" round label="Suggest a command" disabled={!aiQ.trim()} loading={aiBusy} onclick={suggest} />
            </form>
            {#if aiAsked}
              <div class="sugg">
                {#if aiErr}
                  <EmptyState compact tone="bad" icon="warning" title="No command" body={aiErr}>
                    {#snippet action()}
                      <Button variant="tinted" size="sm" onclick={suggest}>Try Again</Button>
                    {/snippet}
                  </EmptyState>
                {:else if !aiPreview && !aiParsed}
                  <Skeleton lines={2} />
                {:else}
                  {@const sh = aiParsed?.shell ?? shell}
                  <div class="s-code mono selectable" class:typing={!aiTw.done}><span class="p">{shellMeta(sh).prompt}</span> {aiParsed?.command ?? aiPreview}</div>
                  {#if aiParsed}
                    {#if aiParsed.note}<p class="s-note">{aiParsed.note}</p>{/if}
                    {#if isDangerous(aiParsed.command)}
                      <p class="s-warn"><Icon name="warning" size={14} /> This command can change or delete things. You’ll hold to confirm.</p>
                    {:else if isReadOnly(aiParsed.command) || /Nothing is changed|read-only/i.test(aiParsed.note)}
                      <p class="s-ok"><Icon name="eye" size={14} /> Read-only — it only looks.</p>
                    {/if}
                    <div class="acts two">
                      <Button variant="gray" icon="edit" full onclick={() => useAi(false)}>Edit</Button>
                      <Button variant="filled" icon="play" full haptic={false} loading={starting} onclick={() => useAi(true)}>{isDangerous(aiParsed.command) ? 'Run…' : 'Run'}</Button>
                    </div>
                    <div class="s-foot">
                      {#if isProcessRelated(aiParsed.command)}
                        <Button variant="plain" size="sm" icon="activity" onclick={() => nav.push('processes', { sort: 'mem' })}>Open Processes</Button>
                      {/if}
                      <button type="button" class="link" onclick={discardAi}>Discard</button>
                    </div>
                  {/if}
                {/if}
              </div>
            {/if}
          </Card>
        </div>
      {/if}

      <!-- history -->
      {#if shown === null && !listErr}
        <div class="sk-list" aria-hidden="true">
          {#each [0, 1, 2] as i (i)}
            <div class="sk-row"><Skeleton w="62%" h="14px" /><Skeleton w="38%" h="11px" /><Skeleton w="80%" h="11px" /></div>
          {/each}
        </div>
      {:else if shown === null && listErr}
        <EmptyState compact tone="bad" icon="warning" title="Couldn’t load recent commands" body={listErr}>
          {#snippet action()}
            <Button variant="tinted" size="sm" onclick={loadJobs}>Try Again</Button>
          {/snippet}
        </EmptyState>
      {:else if shown && shown.length}
        <ListGroup header="Recent" footer="Swipe left to run again, copy or delete. Touch and hold for more.">
          {#each shown as j (j.id)}
            <HistoryRow
              job={j}
              {now}
              active={active?.id === j.id}
              open={openRow === j.id}
              {aiOn}
              menu={jobMenu(j)}
              {runner}
              onopenchange={(o) => (openRow = o ? j.id : null)}
              onselect={() => openJob(j)}
              onrunagain={() => runOrConfirm(j.shell, j.command, j.cwd)}
              oncopy={() => copyOutput(j)}
              ondelete={() => remove(j)}
              onadopt={adopt}
            />
          {/each}
        </ListGroup>
      {:else}
        <EmptyState compact icon="terminal" title="No commands yet" body="Commands you run show up here with their output." />
      {/if}
    </div>
  {/if}
</Page>

<CwdSheet bind:open={cwdOpen} {shell} value={cwd} canBrowse={filesOn} onpick={setCwd} />

<!-- confirm: hand-offs (?cmd= / ?run=), saved & AI commands that change things -->
<Sheet bind:open={confirmOpen} title="Run This Command?" subtitle={pending ? shellMeta(pending.shell).name : undefined}>
  {#if pending}
    <div class="confirm">
      {#if pending.source}<p class="c-src"><Icon name="sparkle" size={13} /> {pending.source}</p>{/if}
      <div class="c-code mono selectable"><span class="p">{shellMeta(pending.shell).prompt}</span> {pending.command}</div>
      {#if pending.cwd}<p class="c-cwd"><Icon name="folder" size={13} /> <span class="mono">{pending.cwd}</span></p>{/if}
      {#if pDanger}
        <p class="c-warn bad"><Icon name="warning" size={16} /> This looks like it can delete files, change system settings or turn off the PC. Only run it if you know what it does.</p>
        <HoldButton label="Hold to Run" holdingLabel="Keep holding…" icon="play" tone="bad" full busy={starting} onconfirm={confirmRun} />
      {:else}
        <p class="c-warn">{isReadOnly(pending.command) ? 'Read-only: it shows information and changes nothing.' : 'It runs on your PC with your account’s permissions.'}</p>
        <Button variant="filled" size="lg" icon="play" full haptic="medium" loading={starting} onclick={confirmRun}>Run</Button>
      {/if}
      <div class="c-row">
        <Button variant="gray" full icon="edit" onclick={confirmEdit}>Edit First</Button>
        <Button variant="plain" full onclick={() => (confirmOpen = false)}>Cancel</Button>
      </div>
    </div>
  {/if}
</Sheet>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
  }
  .stack :global(.group) {
    margin: 0;
  }
  .anchor {
    scroll-margin-top: calc(var(--nav-h) + var(--sp-3));
  }
  .mono {
    font-family: var(--font-mono);
  }

  /* composer */
  .editor {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-top: var(--sp-3);
    padding: 11px 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    transition: box-shadow var(--dur-ui) var(--ease-out);
    cursor: text;
    /* vertical swipes on the field recall history instead of scrolling the page */
    touch-action: pan-x;
  }
  .editor:focus-within {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .editor.danger:focus-within {
    box-shadow: inset 0 0 0 2px var(--bad);
  }
  .prompt {
    flex: none;
    font-size: max(16px, var(--fs-body));
    line-height: 1.4;
    font-weight: var(--w-semibold);
    color: var(--accent);
    user-select: none;
  }
  .editor.danger .prompt {
    color: var(--bad);
  }
  textarea {
    flex: 1;
    min-width: 0;
    min-height: 1.4em;
    padding: 0;
    padding-right: 24px;
    border: 0;
    resize: none;
    background: none;
    color: var(--label);
    /* ≥16px so iOS doesn't zoom on focus */
    font-size: max(16px, var(--fs-body));
    line-height: 1.4;
    outline: none;
    overflow-wrap: anywhere;
  }
  textarea::placeholder {
    color: var(--label-4);
  }
  .clr {
    position: absolute;
    top: 50%;
    right: 10px;
    translate: 0 -50%;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--label-4);
    color: var(--surface);
  }
  /* 44×44 hit area, same 20px look */
  .clr::before {
    content: '';
    position: absolute;
    inset: -12px;
  }
  .tools {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
    min-height: 44px;
  }
  .tool {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 32px;
    min-width: 32px;
    justify-content: center;
    padding: 0 10px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    transition:
      scale var(--dur-ui) var(--ease-out),
      opacity var(--dur-ui) var(--ease-out);
  }
  .tool::before {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    width: max(100%, 44px);
    height: 44px;
    translate: -50% -50%;
  }
  .tool:active:not(:disabled) {
    scale: 0.94;
  }
  .tool:disabled {
    opacity: 0.4;
  }
  .tool.cwd {
    max-width: 46%;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .cwd-t {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-footnote);
  }
  .h-pos {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .sp {
    flex: 1;
  }
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .tag.good {
    color: var(--good);
  }
  .tag.bad {
    color: var(--bad);
  }
  .chips {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: var(--sp-2) calc(-1 * var(--card-pad)) 0;
    padding: 2px var(--card-pad);
    scroll-padding-inline: var(--card-pad);
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chips :global(.chip) {
    flex: none;
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 12px 0 6px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .chips :global(.chip.on) {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .c-sh {
    padding: 2px 6px;
    border-radius: var(--r-pill);
    background: var(--surface);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .run-row {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin-top: var(--sp-4);
  }
  .d-warn {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    line-height: 1.4;
    color: var(--bad);
  }
  .d-warn :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .hint {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-align: center;
  }

  /* output extras */
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .acts.two > :global(*) {
    flex: 1;
  }
  .doc {
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .doc header {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
  }
  .d-t {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 1;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--cool);
  }
  .d-m {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .md {
    font-size: var(--fs-callout);
    line-height: 1.45;
    color: var(--label);
    overflow-wrap: anywhere;
  }
  .md :global(p) {
    margin: 0 0 var(--sp-2);
  }
  .md :global(ul),
  .md :global(ol) {
    margin: 0 0 var(--sp-2);
    padding-left: 1.2em;
  }
  .md :global(li) {
    margin: 2px 0;
  }
  .md :global(code) {
    font-family: var(--font-mono);
    font-size: 0.86em;
    padding: 1px 5px;
    border-radius: var(--r-xs);
    background: var(--fill-3);
  }
  .md :global(pre) {
    margin: 0 0 var(--sp-2);
    padding: 10px 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    overflow-x: auto;
  }
  .md :global(pre code) {
    padding: 0;
    background: none;
  }
  .typing::after {
    content: '';
    display: inline-block;
    width: 0.5em;
    height: 0.5em;
    margin-left: 4px;
    border-radius: 50%;
    background: var(--accent);
    vertical-align: middle;
    animation: ao-pulse 1s infinite;
  }
  .fine {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }

  /* AI describe */
  .ask {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 0 4px 0 14px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .ask:focus-within {
    box-shadow: inset 0 0 0 2px var(--cool);
  }
  .ask input {
    flex: 1;
    min-width: 0;
    height: 44px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    /* ≥16px so iOS doesn't zoom on focus */
    font-size: max(16px, var(--fs-body));
    outline: none;
  }
  .ask input::placeholder {
    color: var(--label-3);
  }
  .sugg {
    margin-top: var(--sp-3);
  }
  .s-code,
  .c-code {
    padding: 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    font-size: var(--fs-footnote);
    line-height: 1.5;
    color: var(--label);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .p {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .s-note {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label-2);
  }
  .s-warn,
  .s-ok,
  .c-warn {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--warn);
  }
  .s-ok {
    color: var(--good);
  }
  .s-warn :global(svg),
  .s-ok :global(svg),
  .c-warn :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .s-foot {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }
  .link {
    position: relative;
    padding: 6px 12px;
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .link::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: 44px;
    translate: 0 -50%;
  }

  /* confirm */
  .confirm {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
  .c-src,
  .c-cwd {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--cool);
  }
  .c-cwd {
    font-weight: normal;
    color: var(--label-2);
  }
  .c-code {
    font-size: var(--fs-subhead);
    max-height: 30dvh;
    overflow: auto;
  }
  .c-warn {
    margin: 0;
    color: var(--label-2);
  }
  .c-warn.bad {
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .c-row {
    display: flex;
    gap: var(--sp-2);
  }

  /* history */
  .sk-list {
    display: flex;
    flex-direction: column;
    gap: 1px;
    border-radius: var(--r-card);
    overflow: hidden;
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .sk-row {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px var(--card-pad);
  }

  :global([data-motion='reduce']) .typing::after {
    animation: none;
  }
</style>
