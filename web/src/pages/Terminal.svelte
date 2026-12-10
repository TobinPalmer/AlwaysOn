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
  import Spinner from '$lib/ui/Spinner.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { sse } from '$lib/core/sse';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { topic, on } from '$lib/core/live.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { hrefFor, nav } from '$lib/router/router.svelte.js';
  import { ago } from '$lib/core/format';
  import {
    STATUS,
    dangerInfo,
    dirLabel,
    duration,
    isDangerous,
    isLinuxShell,
    isProcessRelated,
    isReadOnly,
    loadHistory,
    loadSaved,
    paramsOf,
    parseAiCommand,
    pushDir,
    pushHistory,
    savedLabel,
    shellFamily,
    shellMeta,
    statusText,
    storeSaved,
    type Saved,
  } from './control/term';
  import { freshState, stripAnsi } from './control/terminal/ansi';
  import { toRow, toRows, type Job, type Row } from './control/terminal/model';
  import { FixPlan } from './control/terminal/plan.svelte.js';
  import { Sessions, type Session } from './control/terminal/sessions.svelte.js';
  import { JobWatcher } from './control/terminal/notify';
  import Output from './control/terminal/Output.svelte';
  import HistoryRow from './control/terminal/HistoryRow.svelte';
  import CwdSheet from './control/terminal/CwdSheet.svelte';
  import PlanCard from './control/terminal/PlanCard.svelte';
  import SessionTabs from './control/terminal/SessionTabs.svelte';
  import DangerNote from './control/terminal/DangerNote.svelte';
  import Parts from './control/terminal/Parts.svelte';
  import Tip from './control/terminal/Tip.svelte';
  import ParamSheet from './control/terminal/ParamSheet.svelte';
  import SavedSheet from './control/terminal/SavedSheet.svelte';
  import RunPill from './control/terminal/RunPill.svelte';
  import { fadeEnd, softBreaks } from './control/terminal/fade';
  import type { ShellJob, ShellKind, ShellOutput, ShellTopic } from '$lib/types/extras';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const enabled = $derived(has('shell'));
  const aiOn = $derived(has('ai'));
  const filesOn = $derived(has('files'));
  const reduce = () => settings.reducedMotion;
  const into = (el: HTMLElement | undefined) => el?.scrollIntoView({ behavior: reduce() ? 'auto' : 'smooth', block: 'start' });
  const uid = () => Math.random().toString(36).slice(2, 9);

  // ================================================================== state (all declared before any effect)
  // jobs: live topic + fetch fallback
  const live = topic<ShellTopic & { sessions?: Session[] }>('shell');
  let fetched = $state<ShellJob[] | null>(null);
  let listErr = $state<string | null>(null);
  let hidden = $state<string[]>([]);
  let now = $state(Date.now());
  let visible = $state(document.visibilityState === 'visible');

  // sessions (tabs): each has its shell and working folder
  const sessions = new Sessions();

  // composer
  let mode = $state<'command' | 'describe'>('command');
  let command = $state('');
  let saved = $state<Saved[]>(loadSaved());
  let ta = $state<HTMLTextAreaElement>();
  let composerEl = $state<HTMLElement>();
  let cwdOpen = $state(false);
  let histIdx = $state(-1);
  let draft = '';
  let starting = $state(false);

  // saved command sheets
  let paramOpen = $state(false);
  let paramFor = $state<{ shell: ShellKind; command: string; title?: string; cwd: string | null }>({ shell: 'powershell', command: '', cwd: null });
  let savedOpen = $state(false);
  let savedItem = $state<Saved | null>(null);

  // upload to cwd
  let fileEl = $state<HTMLInputElement>();
  let uploading = $state(false);

  // confirm sheet
  let confirmOpen = $state(false);
  let pending = $state<{ shell: ShellKind; command: string; cwd: string | null; source?: string } | null>(null);

  // active job output
  let active = $state<Job | null>(null);
  let rows = $state.raw<Row[]>([]);
  let sgr = freshState();
  let buf: Row[] = [];
  let raf = 0;
  let loadingFor = $state<string | null>(null);
  let outCardEl = $state<HTMLElement>();
  let outVisible = $state(false);
  let cancelling = $state(false);
  /** a ?job= that the PC no longer has */
  let missing = $state<{ id: string; shell: ShellKind; command: string | null; cwd: string | null } | null>(null);
  let missingEl = $state<HTMLElement>();

  // AI: describe → command (inline in the composer)
  let aiQ = $state('');
  let aiAsked = $state('');
  let aiErr = $state<string | null>(null);
  const aiTw = new Typewriter();
  let aiCtl: AbortController | null = null;

  // AI: log doctor
  let docFor = $state<string | null>(null);
  let docErr = $state<string | null>(null);
  const docTw = new Typewriter();
  let docCtl: AbortController | null = null;

  // AI: Fix It plan
  let plan = $state<FixPlan | null>(null);
  let planEl = $state<HTMLElement>();

  // recent list
  let openRow = $state<string | null>(null);
  let allTabs = $state(false);
  let listEl = $state<HTMLElement>();
  /** ids of recent rows currently on screen (the pill hides for a run whose row you can see) */
  let rowsOnScreen = $state<string[]>([]);

  // ================================================================== derived
  const jobs = $derived((live.value?.jobs ?? fetched) as Job[] | null);
  const shown = $derived(jobs?.filter((j) => !hidden.includes(j.id)) ?? null);
  const sess = $derived(sessions.active);
  const shell = $derived<ShellKind>(sess?.shell ?? 'powershell');
  const cwd = $derived(sess?.cwd ?? null);
  const meta = $derived(shellMeta(shell));
  /** saved chips for this tab's shell (PowerShell 5/7 and WSL/Bash share commands); the rest are in the Saved sheet */
  const chips = $derived(saved.filter((s) => shellFamily(s.shell) === shellFamily(shell)));
  /** Answer: the time the run pill asked to focus the output's input line */
  let answerAt = $state(0);
  const trimmed = $derived(command.trim());
  const isSaved = $derived(saved.some((s) => s.command === trimmed && s.shell === shell));
  const dInfo = $derived(trimmed ? dangerInfo(trimmed) : null);
  const danger = $derived(!!dInfo);
  const readOnly = $derived(!!trimmed && isReadOnly(trimmed));
  /** this tab's earlier commands, newest first: its runs on the PC (so it works on first open), then what this phone remembers */
  const history = $derived.by(() => {
    if (!enabled) return [];
    const runs = (shown ?? [])
      .filter((j) => sessions.of(j) === sess?.id || j.shell === shell)
      .sort((a, b) => b.started_ms - a.started_ms)
      .map((j) => j.command.trim())
      .filter(Boolean);
    return [...new Set([...runs, ...loadHistory(shell)])];
  });
  const pDanger = $derived(!!pending && isDangerous(pending.command));
  const elapsed = $derived(active ? (active.ended_ms ?? now) - active.started_ms : 0);
  const isRunning = $derived(active?.status === 'running');
  const anyRunning = $derived(isRunning || !!jobs?.some((j) => j.status === 'running' && !j.waiting));
  const aiParsed = $derived(aiTw.done ? parseAiCommand(aiTw.target) : null);
  const aiBusy = $derived(!!aiAsked && !aiErr && !aiTw.done);
  const aiPreview = $derived.by(() => {
    const m = aiTw.shown.match(/```[a-z0-9]*\s*\n?([\s\S]*?)(```|$)/i);
    return m ? m[1].trim() : '';
  });
  const docBusy = $derived(!!docFor && !docErr && !docTw.done);
  const inTab = $derived(shown?.filter((j) => sessions.of(j) === sess?.id) ?? null);
  const listed = $derived(allTabs ? shown : inTab);
  const elsewhere = $derived((shown?.length ?? 0) - (inTab?.length ?? 0));
  const runningBy = $derived.by(() => {
    const m: Record<string, number> = {};
    for (const j of jobs ?? []) {
      if (j.status !== 'running') continue;
      const k = sessions.of(j);
      if (k) m[k] = (m[k] ?? 0) + 1;
    }
    return m;
  });
  /** runs in progress for the floating pill (the one on screen in the output card doesn't count) */
  const pillRuns = $derived.by(() => {
    const list = (jobs ?? []).filter((j) => j.status === 'running').map((j) => (active?.id === j.id ? { ...j, ...active } : j));
    if (active?.status === 'running' && !list.some((j) => j.id === active!.id)) list.unshift(active);
    return list.filter((j) => !(active?.id === j.id && outVisible));
  });
  /** …nor one whose row in Recent is on screen */
  const pill = $derived.by(() => {
    const off = pillRuns.filter((j) => !rowsOnScreen.includes(j.id));
    return off.length ? { job: off[0], more: off.length - 1 } : null;
  });
  const suggestions = ['What’s using all my RAM?', 'Free space on each drive', 'Which app is using port 8080?'];

  // ================================================================== jobs
  async function loadJobs() {
    try {
      const r = await api.get<{ jobs: ShellJob[] }>('/shell/jobs', { timeoutMs: 8000 });
      fetched = r.jobs;
      listErr = null;
    } catch (e) {
      listErr = e instanceof ApiError ? e.message : 'Couldn’t load recent commands';
    }
  }

  /** this phone remembers what each run was, so a link to a run the PC forgot can still offer Run Again */
  const JKEY = 'ao.terminal.jobcmd';
  type Known = { shell: ShellKind; command: string; cwd: string | null };
  function knownJobs(): Record<string, Known> {
    try {
      return JSON.parse(localStorage.getItem(JKEY) ?? '{}') ?? {};
    } catch {
      return {};
    }
  }
  function rememberJob(id: string, k: Known) {
    const m = { ...knownJobs(), [id]: k };
    const keys = Object.keys(m);
    for (const x of keys.slice(0, Math.max(0, keys.length - 150))) delete m[x];
    localStorage.setItem(JKEY, JSON.stringify(m));
  }

  // ================================================================== composer
  function setCwd(d: string | null) {
    if (!sess) return;
    if (d) pushDir(shell, d);
    sessions.setCwd(sess.id, d).catch((e) => toast.error(e instanceof ApiError ? e.message : 'Couldn’t change the folder'));
  }
  function grow() {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 180) + 'px';
  }
  /** put a command in the field (switching to a tab with its shell when needed) */
  function setCommand(c: string, s?: ShellKind | null) {
    if (s && s !== shell) void sessions.target(s);
    mode = 'command';
    command = c;
    tick().then(grow);
  }
  function editIn(c: string, s?: ShellKind | null, dir?: string | null) {
    setCommand(c, s);
    if (dir) tick().then(() => setCwd(dir));
    haptic('select');
    tick().then(() => (into(composerEl), ta?.focus()));
  }

  function recall(dir: 1 | -1) {
    const list = history;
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
      if (mode === 'describe') return void suggest();
      if (!trimmed) return;
      if (danger) {
        haptic('warning');
        toast.warning('This one changes things. Hold Run to confirm.');
      } else runComposer();
    } else if (mode === 'command' && e.key === 'ArrowUp' && !ta.value.slice(0, ta.selectionStart).includes('\n')) {
      e.preventDefault();
      recall(1);
    } else if (mode === 'command' && e.key === 'ArrowDown' && histIdx >= 0 && !ta.value.slice(ta.selectionEnd).includes('\n')) {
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
    if (mode !== 'command') return;
    const dy = e.clientY - swY;
    const dx = e.clientX - swX;
    if (performance.now() - swT < 500 && Math.abs(dy) > 24 && Math.abs(dy) > Math.abs(dx) * 1.5) recall(dy < 0 ? 1 : -1);
  }

  function clearField() {
    histIdx = -1;
    if (mode === 'describe') {
      aiQ = '';
      discardAi();
    } else command = '';
    tick().then(() => (grow(), ta?.focus()));
  }

  // ------------------------------------------------------------------ saved commands
  function toggleSave() {
    if (!trimmed) return;
    haptic('select');
    if (isSaved) {
      const before = saved;
      saved = saved.filter((s) => !(s.command === trimmed && s.shell === shell));
      toast.undo('Removed from saved', () => (saved = before));
    } else {
      const s: Saved = { id: uid(), shell, command: trimmed, cwd: cwd ?? undefined };
      saved = [s, ...saved].slice(0, 24);
      toast.success(paramsOf(trimmed).length ? 'Saved. It asks for the values each run.' : 'Saved command', { icon: 'star', action: { label: 'Edit', run: () => openSaved(s) } });
    }
  }
  function useSaved(s: Saved) {
    if (paramsOf(s.command).length) {
      paramFor = { shell: s.shell, command: s.command, title: savedLabel(s), cwd: s.cwd ?? null };
      paramOpen = true;
    } else setCommand(s.command, s.shell);
  }
  function runSaved(s: Saved) {
    if (paramsOf(s.command).length) useSaved(s);
    else runOrConfirm(s.shell, s.command, s.cwd ?? null, `Saved: ${savedLabel(s)}`);
  }
  function openSaved(s: Saved) {
    savedItem = s;
    savedOpen = true;
  }
  function removeSaved(s: Saved) {
    const before = saved;
    saved = saved.filter((x) => x.id !== s.id);
    toast.undo('Removed from saved', () => (saved = before));
  }
  function savedLink(s: Saved) {
    return location.origin + location.pathname + hrefFor('terminal', { command: s.command, shell: s.shell, cwd: s.cwd ?? undefined, from: 'shortcuts' });
  }
  function savedMenu(s: Saved): MenuItem[] {
    const asks = paramsOf(s.command).length > 0;
    const items: MenuItem[] = [
      { label: asks || isDangerous(s.command) ? 'Run…' : 'Run', icon: 'play', run: () => runSaved(s) },
      { label: 'Edit Before Running', icon: 'edit', run: () => editIn(s.command, s.shell, s.cwd) },
      { label: 'Schedule, Shortcut & Settings…', icon: 'calendar', run: () => openSaved(s) },
      { label: 'Copy Link', icon: 'link', run: () => copy(savedLink(s), 'Link copied') },
    ];
    if (isProcessRelated(s.command)) items.push({ label: 'Open Processes', icon: 'activity', run: () => nav.push('processes') });
    items.push({ label: 'Remove', icon: 'trash', destructive: true, run: () => removeSaved(s) });
    return items;
  }

  // ------------------------------------------------------------------ upload to the working folder (POST /files/upload)
  type Roots = { home?: string; other?: { kind?: string; path: string | null }[] };
  let roots: Roots | null = null;
  async function filesDir(): Promise<string | null> {
    const d = cwd;
    if (d && !d.startsWith('/') && !d.startsWith('~')) return d;
    roots ??= await api.get<Roots>('/files/roots', { timeoutMs: 8000 }).catch(() => ({}) as Roots);
    const wslHome = roots.other?.find((r) => r.kind === 'wsl' && r.path)?.path ?? null;
    if (!d || d === '~') return isLinuxShell(shell) ? wslHome : (roots.home ?? null);
    const mnt = /^\/mnt\/([a-z])(\/.*)?$/i.exec(d);
    if (mnt) return `${mnt[1].toUpperCase()}:\\${(mnt[2] ?? '').slice(1).replace(/\//g, '\\')}`;
    const distro = wslHome ? /^(\\\\wsl(?:\.localhost|\$)\\[^\\]+)/i.exec(wslHome)?.[1] : null;
    return (distro ?? '\\\\wsl.localhost\\Ubuntu') + d.replace(/^~/, '/home/' + (wslHome?.split('\\').pop() ?? 'tobin')).replace(/\//g, '\\');
  }
  async function upload(files: FileList | null | undefined) {
    if (!files?.length) return;
    const list = [...files];
    uploading = true;
    haptic('light');
    try {
      const dir = await filesDir();
      if (!dir) throw new Error('Couldn’t find that folder on the PC');
      const fd = new FormData();
      for (const f of list) fd.append('file', f, f.name);
      const r = await api.post<{ uploaded: { name: string | null; path: string; size: number }[] }>('/files/upload', fd, { query: { dir }, timeoutMs: 0 });
      const n = r.uploaded?.length ?? list.length;
      haptic('success');
      const lsCmd = shell === 'cmd' ? 'dir /o-d' : isLinuxShell(shell) ? 'ls -lt | head -n 12' : 'Get-ChildItem | Sort-Object LastWriteTime -Descending | Select-Object -First 10';
      toast.success(n === 1 ? `Uploaded “${r.uploaded?.[0]?.name ?? list[0].name}” to ${dirLabel(cwd)}` : `Uploaded ${n} files to ${dirLabel(cwd)}`, {
        icon: 'upload',
        action: { label: 'List', run: () => start(shell, lsCmd, null) },
      });
    } catch (e) {
      haptic('error');
      toast.error(e instanceof ApiError || e instanceof Error ? e.message : 'Couldn’t upload', { detail: `To ${cwd ?? 'your home folder'}` });
    } finally {
      uploading = false;
      if (fileEl) fileEl.value = '';
    }
  }

  // ================================================================== run
  /** Start in the right session (the active tab, or one with that shell), then open the output. */
  async function start(s: ShellKind, c: string, dir: string | null): Promise<string | null> {
    starting = true;
    try {
      const target = await sessions.target(s);
      const id = await sessions.run(target, c, dir);
      haptic('success');
      pushHistory(target.shell, c);
      const where = dir ?? target.cwd ?? null;
      if (dir) pushDir(target.shell, dir);
      rememberJob(id, { shell: target.shell, command: c, cwd: where });
      missing = null;
      openJob({ id, shell: target.shell, command: c, cwd: where, status: 'running', code: null, started_ms: Date.now(), ended_ms: null, line_count: 0 }, false);
      loadJobs();
      return id;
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
    const id = await start(shell, c, null);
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
    confirmOpen = false;
    editIn(p.command, p.shell, p.cwd);
  }

  // ================================================================== active job output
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

  async function openJob(j: Pick<ShellJob, 'id'> & Partial<Job>, fetchLines = true, known?: Partial<Known>) {
    doctorClose();
    buf = [];
    sgr = freshState();
    rows = [];
    missing = null;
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
      const tab = sessions.of(rest);
      if (tab && tab !== sess?.id) sessions.select(tab);
    } catch (e) {
      if (active?.id !== j.id) return;
      if (e instanceof ApiError && e.status === 404) {
        const k = knownJobs()[j.id];
        const cmd = known?.command || k?.command || null;
        missing = { id: j.id, shell: known?.shell ?? k?.shell ?? shell, command: cmd, cwd: known?.cwd ?? k?.cwd ?? null };
        active = null;
        await tick();
        into(missingEl);
      } else toast.error(e instanceof ApiError ? e.message : 'Couldn’t load the output');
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

  const tone = (j: Pick<ShellJob, 'status'>) => STATUS[j.status].tone;
  const failedTone = (j: Pick<ShellJob, 'status'>) => tone(j) === 'bad' || tone(j) === 'warn';

  // long runs: notify when they end while you're away or looking elsewhere
  const watcher = new JobWatcher(
    (id) => (active?.id === id ? into(outCardEl) : openJob({ id })),
    (id) => active?.id === id && outVisible && visible,
  );

  // ================================================================== AI: describe → command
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
      const prompt =
        `Write one ${shellMeta(shell).name} command for this request on my Windows PC: "${q}". ` +
        'Reply with the command in a fenced code block tagged with the shell (powershell, cmd or wsl), then one plain sentence explaining what it does, ' +
        'then one line per flag or part, exactly like "- `part`: what it does" (at most 6). Prefer read-only commands.';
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
    if (runIt) runOrConfirm(p.shell ?? shell, p.command, null, 'Suggested by AI');
    else editIn(p.command, p.shell);
  }

  // ================================================================== AI: log doctor (job detail)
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

  // ================================================================== AI: Fix It plan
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

  // ================================================================== history rows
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
      { label: 'Edit Before Running', icon: 'edit', run: () => editIn(j.command, j.shell, j.cwd) },
      { label: 'Copy Command', icon: 'copy', run: () => copy(j.command, 'Command copied') },
      { label: 'Copy Output', icon: 'copy', run: () => copyOutput(j) },
      {
        label: 'Save Command',
        icon: 'star',
        run: () => ((saved = [{ id: uid(), shell: j.shell, command: j.command, cwd: j.cwd ?? undefined }, ...saved.filter((s) => s.command !== j.command)]), toast.success('Saved command', { icon: 'star' })),
      },
    ];
    if (aiOn && failedTone(j)) items.push({ label: 'Fix It Step by Step', icon: 'wand', run: () => startPlan(j) });
    if (j.status !== 'running') items.push({ label: 'Delete', icon: 'trash', destructive: true, run: () => remove(j) });
    return items;
  }

  // ================================================================== deep links
  // ?command=&shell=&cwd=&from= (confirm first; `cmd` is the global command bar's), ?run=<saved id|label>,
  // ?ai=<request>, ?job=<id>[&command=][&fix=1]
  let handled = '';
  const SHELL_IDS = new Set(['powershell', 'pwsh', 'cmd', 'wsl', 'bash']);
  function handoff(p: Record<string, string>) {
    const sh = p.shell && SHELL_IDS.has(p.shell) ? (p.shell as ShellKind) : null;
    const from = p.from ? `From ${p.from.charAt(0).toUpperCase()}${p.from.slice(1)}` : undefined;
    if (p.job) {
      openJob({ id: p.job }, true, { command: p.command, shell: sh ?? undefined, cwd: p.cwd || null }).then(() => {
        const a = active;
        if (p.fix && aiOn && a?.id === p.job && failedTone(a)) startPlan(a);
        else if (p.answer && a?.id === p.job && a.waiting) answerAt = Date.now();
      });
    } else if (p.run) {
      const s = saved.find((x) => x.id === p.run) ?? saved.find((x) => (x.label ?? '').toLowerCase() === p.run.toLowerCase());
      if (s) runSaved(s);
      else toast.error('That saved command isn’t on this phone');
    } else if (p.command) {
      if (paramsOf(p.command).length) {
        paramFor = { shell: sh ?? shell, command: p.command, title: from ?? 'Fill In and Run', cwd: p.cwd || null };
        paramOpen = true;
      } else openConfirm(sh ?? shell, p.command, p.cwd || null, from ?? 'Prepared for you');
    } else if (p.ai && aiOn) {
      if (sh) void sessions.target(sh);
      mode = 'describe';
      aiQ = p.ai;
      suggest();
      tick().then(() => into(composerEl));
    } else if (sh) void sessions.target(sh);
  }

  /** the run pill's Answer: open that run's output and focus its input line */
  async function answer(j: Job) {
    if (active?.id !== j.id) await openJob(j);
    answerAt = Date.now();
  }

  // ================================================================== lifecycle
  onMount(() => {
    if (!enabled) return;
    sessions.load();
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
      if (visible) {
        flush();
        watcher.flush();
      }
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
    await Promise.all([loadJobs(), sessions.load()]);
    if (active) await openJob(active);
  }

  // ================================================================== effects (after every declaration they read)
  $effect(() => storeSaved($state.snapshot(saved)));
  // sessions from the live topic (agents with the session API)
  $effect(() => {
    const l = live.value?.sessions;
    if (l) untrack(() => sessions.sync(l));
  });
  // switching tabs resets history recall
  $effect(() => {
    void sessions.activeId;
    untrack(() => (histIdx = -1));
  });
  // keep the active job in sync with the live list (status/code/waiting when the done event was missed)
  $effect(() => {
    const a = active;
    if (!a || !jobs) return;
    const j = jobs.find((x) => x.id === a.id);
    if (j && (j.status !== a.status || j.ended_ms !== a.ended_ms || j.waiting !== a.waiting)) untrack(() => (active = { ...a, status: j.status, code: j.code, ended_ms: j.ended_ms, waiting: j.waiting }));
  });
  // long-run notices
  $effect(() => {
    const js = jobs;
    untrack(() => watcher.update(js));
  });
  // ticker: only while a job runs and the page is visible
  $effect(() => {
    if (!visible || !(anyRunning || pill)) return;
    now = Date.now();
    const t = setInterval(() => (now = Date.now()), 250);
    return () => clearInterval(t);
  });
  // refresh relative times when the list changes even if nothing is running
  $effect(() => {
    void jobs;
    untrack(() => (now = Date.now()));
  });
  // is the output card on screen? (else the running pill floats above the tab bar)
  $effect(() => {
    const el = outCardEl;
    if (!el) {
      outVisible = false;
      return;
    }
    const io = new IntersectionObserver(([e]) => (outVisible = e.isIntersecting), { threshold: 0.08 });
    io.observe(el);
    return () => io.disconnect();
  });
  // which recent rows are on screen (above the tab bar)? A running job's pill hides while its row shows.
  $effect(() => {
    const root = listEl;
    void listed;
    if (!root) {
      rowsOnScreen = [];
      return;
    }
    // the tab bar covers the bottom of the viewport: a row behind it isn't "visible"
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;height:var(--tabbar-inset)';
    document.body.append(probe);
    const bottom = Math.round(probe.getBoundingClientRect().height) || 0;
    probe.remove();
    const seen = new Set<string>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.job;
          if (!id) continue;
          const on = e.isIntersecting && e.intersectionRect.height >= Math.min(44, e.boundingClientRect.height * 0.5);
          if (on) seen.add(id);
          else seen.delete(id);
        }
        rowsOnScreen = [...seen];
      },
      { rootMargin: `0px 0px -${bottom}px 0px`, threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    tick().then(() => root.querySelectorAll<HTMLElement>('[data-job]').forEach((r) => io.observe(r)));
    return () => io.disconnect();
  });
  $effect(() => {
    const p = plan;
    const js = jobs;
    if (p) untrack(() => p.sync(js));
  });
  // deep links, once the tabs are loaded (so a run lands in the right session)
  $effect(() => {
    const p = params ?? {};
    const key = JSON.stringify(p);
    if (!enabled || sessions.remote === null || key === handled) return;
    handled = key;
    untrack(() => handoff(p));
  });
  // re-measure the field when switching modes
  $effect(() => {
    void mode;
    untrack(() => tick().then(grow));
  });
</script>

<Page title="Terminal" onrefresh={refresh}>
  {#if !enabled}
    <EmptyState icon="terminal" title="Terminal unavailable" body="Shell access is turned off in the agent on this PC." />
  {:else}
    <div class="stack" class:pilled={pillRuns.length > 0}>
      {#if sessions.list.length}
        <SessionTabs {sessions} running={runningBy} />
      {/if}

      <!-- composer: one field, two modes (type a command, or describe it and let AI write it) -->
      <div bind:this={composerEl} class="anchor">
        <Card>
          <div class="c-top">
            {#if aiOn}
              <div class="modes">
                <Segmented
                  options={[
                    { value: 'command', label: 'Command', icon: 'terminal' },
                    { value: 'describe', label: 'Describe', icon: 'sparkle' },
                  ]}
                  bind:value={mode}
                  label="Type a command or describe it"
                  size="sm"
                />
              </div>
            {:else}
              <span class="c-t"><Icon name="terminal" size={15} /> {meta.name}</span>
            {/if}
            <span class="sp"></span>
            {#if mode === 'command'}
              <button type="button" class="star" class:on={isSaved} aria-label={isSaved ? 'Remove from saved' : 'Save command'} aria-pressed={isSaved} disabled={!trimmed} onclick={toggleSave}>
                <Icon name="star" size={18} />
              </button>
            {/if}
          </div>

          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <label class="editor" class:ai={mode === 'describe'} class:danger={mode === 'command' && danger} onpointerdown={edDown} onpointerup={edUp}>
            {#if mode === 'command'}
              <span class="prompt mono" aria-hidden="true">{meta.prompt}</span>
            {:else}
              <span class="prompt ai-p" aria-hidden="true"><Icon name="sparkle" size={16} /></span>
            {/if}
            <textarea
              bind:this={ta}
              bind:value={() => (mode === 'command' ? command : aiQ), (v) => (mode === 'command' ? (command = v) : (aiQ = v))}
              oninput={() => ((histIdx = -1), grow())}
              onkeydown={onKey}
              rows="1"
              class:mono={mode === 'command'}
              placeholder={mode === 'describe' ? 'Describe what you want to do' : shell === 'wsl' || shell === 'bash' ? 'uname -a' : shell === 'cmd' ? 'dir %USERPROFILE%' : 'Get-Date'}
              aria-label={mode === 'describe' ? 'Describe what you want to do' : `Command for ${meta.name}`}
              autocapitalize="off"
              autocomplete="off"
              spellcheck={mode === 'describe'}
              enterkeyhint={mode === 'describe' ? 'send' : 'go'}
            ></textarea>
            {#if mode === 'command' ? command : aiQ}
              <button type="button" class="clr" aria-label="Clear" onclick={clearField}><Icon name="close" size={11} stroke={2.8} /></button>
            {/if}
            {#if mode === 'command' && trimmed && !danger}
              <button type="button" class="go" aria-label="Run" disabled={starting} onclick={runComposer}>
                {#if starting}<Spinner size={14} />{:else}<Icon name="play" size={15} />{/if}
              </button>
            {:else if mode === 'describe' && aiQ.trim()}
              <button type="button" class="go ai" aria-label="Suggest a command" disabled={aiBusy} onclick={suggest}>
                {#if aiBusy}<Spinner size={14} />{:else}<Icon name="arrow-up" size={16} stroke={2.6} />{/if}
              </button>
            {/if}
          </label>

          {#if mode === 'command'}
            {#if danger}
              <div class="d-row">
                <DangerNote command={trimmed} showCommand={false} />
                <HoldButton label="Hold to Run" holdingLabel="Keep holding…" icon="play" tone="bad" full busy={starting} onconfirm={runComposer} />
              </div>
            {/if}
            <div class="tools">
              <button type="button" class="tool cwd" aria-label="Working folder: {cwd ?? 'home'}. Change" onclick={() => ((cwdOpen = true), haptic('select'))}>
                <Icon name="folder" size={14} />
                <span class="cwd-t mono">{dirLabel(cwd)}</span>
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
              {#if filesOn}
                <button type="button" class="tool" aria-label="Upload files to {dirLabel(cwd)}" disabled={uploading} onclick={() => fileEl?.click()}>
                  {#if uploading}<Spinner size={13} />{:else}<Icon name="upload" size={14} stroke={2.2} />{/if}
                </button>
                <input bind:this={fileEl} type="file" multiple hidden onchange={(e) => upload((e.currentTarget as HTMLInputElement).files)} />
              {/if}
              <span class="sp"></span>
              {#if danger}
                <span class="tag bad"><Icon name="warning" size={12} /> Changes things</span>
              {:else if readOnly}
                <span class="tag good"><Icon name="eye" size={12} /> Read-only</span>
              {/if}
            </div>
            {#if chips.length}
              <div class="chips" role="list" aria-label="Saved {meta.name} commands" use:fadeEnd>
                {#each chips as s (s.id)}
                  {@const asks = paramsOf(s.command).length > 0}
                  <ContextMenu items={savedMenu(s)} title={s.command}>
                    <Pressable class="chip {s.command === trimmed && s.shell === shell ? 'on' : ''}" haptic="select" label="{savedLabel(s)}{asks ? ', asks for values' : ''}: {s.command}" onclick={() => useSaved(s)}>
                      {#if s.shell !== shell}<span class="c-sh">{shellMeta(s.shell).short}</span>{/if}{savedLabel(s)}{asks ? '…' : ''}
                    </Pressable>
                  </ContextMenu>
                {/each}
              </div>
            {/if}
          {:else if aiAsked}
            <!-- describe → command, right under the field -->
            <div class="sugg" aria-live="polite">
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
                {@const cmd = aiParsed?.command ?? aiPreview}
                <div class="s-code mono selectable" class:typing={!aiTw.done}><span class="p">{shellMeta(sh).prompt}</span> {#each softBreaks(cmd) as seg, i (i)}{seg}<wbr />{/each}</div>
                {#if aiParsed}
                  {#if aiParsed.note}<p class="s-note">{aiParsed.note}</p>{/if}
                  <Parts command={aiParsed.command} shell={sh} ai={aiParsed.parts} />
                  {#if isDangerous(aiParsed.command)}
                    <div class="s-danger"><DangerNote command={aiParsed.command} showCommand={false} /></div>
                  {:else if isReadOnly(aiParsed.command) || /Nothing is changed|read-only/i.test(aiParsed.note)}
                    <p class="s-ok"><Icon name="eye" size={14} /> Read-only: it only looks.</p>
                  {/if}
                  <div class="acts two">
                    <Button variant="gray" icon="edit" full onclick={() => useAi(false)}>Edit</Button>
                    <Button variant="filled" icon="play" full haptic={false} loading={starting} onclick={() => useAi(true)}>{isDangerous(aiParsed.command) ? 'Review…' : 'Run'}</Button>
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
          {:else}
            <div class="ideas" role="list" aria-label="Ideas" use:fadeEnd>
              {#each suggestions as s (s)}
                <Pressable class="idea" haptic="select" label={s} onclick={() => ((aiQ = s), suggest())}>{s}</Pressable>
              {/each}
            </div>
            <p class="hint">AI writes a {meta.name} command and explains each part. Nothing runs until you tap Run.</p>
          {/if}
        </Card>
      </div>

      <!-- a link to a run the PC no longer has -->
      {#if missing && !active}
        {@const m = missing}
        <div bind:this={missingEl} class="anchor missing">
          <EmptyState
            icon="history"
            title="This run is no longer available"
            body={m.command ? `The PC no longer has the output of “${m.command}”. It may have been cleared, or the agent restarted.` : 'The PC no longer has this run. Its output may have been cleared, or the agent restarted.'}
          >
            {#snippet action()}
              <div class="m-acts">
                {#if m.command}
                  <Button variant="filled" icon="restart" loading={starting} onclick={() => runOrConfirm(m.shell, m.command!, m.cwd)}>{isDangerous(m.command) ? 'Run Again…' : 'Run Again'}</Button>
                {/if}
                <Button variant="gray" onclick={() => ((missing = null), haptic('light'))}>Dismiss</Button>
              </div>
            {/snippet}
          </EmptyState>
        </div>
      {/if}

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
                <Button variant="gray" size="sm" icon="edit" onclick={() => editIn(a.command, a.shell)}>Edit</Button>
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

      <!-- history (this tab's runs) -->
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
      {:else if listed && listed.length}
        <!-- one line, once; out of the way while a run's output or a Fix It plan is open -->
        <Tip id="terminal-swipe" icon="hand" text="Swipe left on a run for quick actions" hidden={!!active || !!plan} />
        <div class="recent" bind:this={listEl}>
          <ListGroup header={allTabs ? 'Recent in All Tabs' : `Recent in ${sess?.name ?? meta.label}`}>
            {#snippet action()}
              {#if elsewhere > 0 || allTabs}
                <button type="button" class="hdr-btn" onclick={() => ((allTabs = !allTabs), haptic('select'))}>{allTabs ? 'This Tab' : `All Tabs (${shown?.length ?? 0})`}</button>
              {/if}
            {/snippet}
            {#each listed as j (j.id)}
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
                showShell={allTabs}
              />
            {/each}
          </ListGroup>
        </div>
      {:else}
        <EmptyState compact icon="terminal" title="No commands in this tab yet" body={elsewhere > 0 ? `Runs here show up with their output. ${elsewhere} earlier run${elsewhere === 1 ? ' is' : 's are'} in other tabs.` : 'Commands you run show up here with their output.'}>
          {#snippet action()}
            {#if elsewhere > 0}<Button variant="tinted" size="sm" onclick={() => (allTabs = true)}>Show All Tabs</Button>{/if}
          {/snippet}
        </EmptyState>
      {/if}
    </div>
  {/if}
</Page>

{#if pill}
  {@const pj = pill.job}
  <RunPill job={pj} more={pill.more} {now} onopen={() => (active?.id === pj.id ? into(outCardEl) : openJob(pj))} onanswer={() => answer(pj)} />
{/if}

<CwdSheet bind:open={cwdOpen} {shell} value={cwd} canBrowse={filesOn} onpick={setCwd} />

<ParamSheet
  bind:open={paramOpen}
  shell={paramFor.shell}
  command={paramFor.command}
  title={paramFor.title}
  busy={starting}
  onrun={async (c) => {
    const id = await start(paramFor.shell, c, paramFor.cwd);
    if (id) paramOpen = false;
  }}
  oninsert={(c) => {
    paramOpen = false;
    editIn(c, paramFor.shell, paramFor.cwd);
  }}
/>

<SavedSheet
  bind:open={savedOpen}
  item={savedItem}
  canSchedule={has('automations')}
  canShortcut={has('shortcuts')}
  onsave={(s) => (saved = saved.map((x) => (x.id === s.id ? s : x)))}
  ondelete={removeSaved}
/>

<!-- confirm: hand-offs (?command= / ?run=), saved & AI commands that change things -->
<Sheet bind:open={confirmOpen} title="Run This Command?" subtitle={pending ? shellMeta(pending.shell).name : undefined}>
  {#if pending}
    <div class="confirm">
      {#if pending.source}<p class="c-src"><Icon name="sparkle" size={13} /> {pending.source}</p>{/if}
      {#if pDanger}
        <DangerNote command={pending.command} shell={pending.shell} />
      {:else}
        <div class="c-code mono selectable"><span class="p">{shellMeta(pending.shell).prompt}</span> {#each softBreaks(pending.command) as seg, i (i)}{seg}<wbr />{/each}</div>
      {/if}
      {#if pending.cwd}<p class="c-cwd"><Icon name="folder" size={13} /> <span class="mono">{pending.cwd}</span></p>{/if}
      <Parts command={pending.command} shell={pending.shell} max={4} />
      {#if pDanger}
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
  /* Page already pads the bottom by --tabbar-space; add the floating run pill (52px) and a gap so the
     last recent rows can scroll clear of pill + tab bar */
  .stack.pilled {
    padding-bottom: calc(52px + var(--sp-3));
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
  .sp {
    flex: 1;
  }

  /* composer */
  .c-top {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 36px;
  }
  .modes {
    flex: 0 1 252px;
    min-width: 0;
  }
  .c-t {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .star {
    position: relative;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    margin-right: -6px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--label-3);
    transition:
      color var(--dur-ui) var(--ease-out),
      scale var(--dur-ui) var(--ease-out);
  }
  .star::before {
    content: '';
    position: absolute;
    inset: -4px;
  }
  .star:active:not(:disabled) {
    scale: 0.9;
  }
  .star:disabled {
    opacity: 0.35;
  }
  .star.on {
    color: var(--warn);
  }
  .star.on :global(svg) {
    fill: currentColor;
  }
  .editor {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    min-height: 48px;
    margin-top: var(--sp-3);
    padding: 6px 6px 6px 12px;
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
  .editor.ai {
    touch-action: auto;
  }
  .editor.ai:focus-within {
    box-shadow: inset 0 0 0 2px var(--cool);
  }
  .editor.danger:focus-within {
    box-shadow: inset 0 0 0 2px var(--bad);
  }
  .prompt {
    flex: none;
    margin-top: 7px;
    font-size: max(16px, var(--fs-body));
    line-height: 1.4;
    font-weight: var(--w-semibold);
    color: var(--accent);
    user-select: none;
  }
  .ai-p {
    display: grid;
    place-items: center;
    height: 1.4em;
    color: var(--cool);
  }
  .editor.danger .prompt {
    color: var(--bad);
  }
  textarea {
    flex: 1;
    min-width: 0;
    min-height: calc(1.4em + 14px);
    padding: 7px 0;
    border: 0;
    resize: none;
    background: none;
    color: var(--label);
    font: inherit;
    /* ≥16px so iOS doesn't zoom on focus */
    font-size: max(16px, var(--fs-body));
    line-height: 1.4;
    outline: none;
    overflow-wrap: anywhere;
  }
  textarea.mono {
    font-family: var(--font-mono);
  }
  textarea::placeholder {
    color: var(--label-4);
  }
  .clr {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    margin: 8px 4px 0 0;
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
  .go {
    flex: none;
    align-self: flex-end;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--accent);
    color: #fff;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.12);
    animation: pop var(--dur-ui) var(--ease-out);
    transition: scale var(--dur-ui) var(--ease-out);
  }
  .go:active:not(:disabled) {
    scale: 0.9;
  }
  .go.ai {
    background: var(--cool);
  }
  @keyframes pop {
    from {
      scale: 0.6;
      opacity: 0;
    }
  }
  .d-row {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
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
    max-width: 42%;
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
  .chips,
  .ideas {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: var(--sp-2) calc(-1 * var(--card-pad)) 0;
    padding: 2px var(--card-pad);
    scroll-padding-inline: var(--card-pad);
  }
  .chips::-webkit-scrollbar,
  .ideas::-webkit-scrollbar {
    display: none;
  }
  .chips,
  .ideas {
    scroll-padding-inline: var(--card-pad) calc(var(--card-pad) + 28px);
  }
  /* more chips off to the right: fade the edge instead of hard-clipping one */
  .chips:global([data-more]),
  .ideas:global([data-more]) {
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  }
  .chips :global(.chip),
  .ideas :global(.idea) {
    flex: none;
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 12px;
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
  .ideas {
    margin-top: var(--sp-3);
  }
  .ideas :global(.idea) {
    color: var(--cool);
    background: color-mix(in srgb, var(--cool) 12%, transparent);
  }
  .chips :global(.chip.on) {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .c-sh {
    margin-left: -6px;
    padding: 2px 6px;
    border-radius: var(--r-pill);
    background: var(--surface);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .hint {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-caption1);
    line-height: 1.4;
    color: var(--label-3);
  }

  /* describe result */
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
    /* wrap at spaces and after / ; | , (the <wbr>s), never mid-word */
    overflow-wrap: normal;
    word-break: keep-all;
  }
  .s-code {
    overflow-x: auto;
    scrollbar-width: none;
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
  .s-danger {
    margin-top: var(--sp-3);
  }
  .s-ok,
  .c-warn {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--good);
  }
  .s-ok :global(svg) {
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

  /* missing run */
  .missing {
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .m-acts {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--sp-2);
  }

  /* recent */
  /* keep the swipe-action layers inside the rounded card (own stacking context + clip) */
  .recent :global(.rows) {
    overflow: hidden;
    isolation: isolate;
  }
  .hdr-btn {
    position: relative;
    padding: 4px 0;
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .hdr-btn::before {
    content: '';
    position: absolute;
    inset: -10px -8px;
  }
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

  /* confirm */
  .confirm {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
  .confirm :global(.parts) {
    margin-top: 0;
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
  .c-row {
    display: flex;
    gap: var(--sp-2);
  }

  :global([data-motion='reduce']) .typing::after,
  :global([data-motion='reduce']) .go {
    animation: none;
  }
</style>
