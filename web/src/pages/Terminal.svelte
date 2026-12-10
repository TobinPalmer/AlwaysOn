<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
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
  import { ago } from '$lib/core/format';
  import { SHELLS, STATUS, duration, isDangerous, loadSaved, parseAiCommand, savedLabel, shellMeta, statusText, storeSaved, type Saved } from './control/term';
  import type { ShellJob, ShellKind, ShellOutput, ShellTopic } from '$lib/types/extras';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const enabled = $derived(has('shell'));
  const aiOn = $derived(has('ai'));

  type Line = { stream: 'stdout' | 'stderr'; line: string };

  // ------------------------------------------------------------------ jobs (live topic + fetch fallback)
  const live = topic<ShellTopic>('shell');
  let fetched = $state<ShellJob[] | null>(null);
  let listErr = $state<string | null>(null);
  const jobs = $derived(live.value?.jobs ?? fetched);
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
  $effect(() => localStorage.setItem('ao.terminal.shell', shell));
  $effect(() => storeSaved($state.snapshot(saved)));

  const shellOpts = SHELLS.map((s) => ({ value: s.value, label: s.label }));
  const meta = $derived(shellMeta(shell));
  const isSaved = $derived(saved.some((s) => s.command === command.trim() && s.shell === shell));

  function grow() {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 180) + 'px';
  }
  function setCommand(c: string, s?: ShellKind | null) {
    command = c;
    if (s) shell = s;
    tick().then(grow);
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (command.trim()) openConfirm(shell, command.trim());
    }
  }

  function toggleSave() {
    const c = command.trim();
    if (!c) return;
    haptic('select');
    if (isSaved) {
      const before = saved;
      saved = saved.filter((s) => !(s.command === c && s.shell === shell));
      toast.undo('Removed from saved', () => (saved = before));
    } else {
      saved = [{ id: Math.random().toString(36).slice(2, 9), shell, command: c }, ...saved].slice(0, 24);
      toast.success('Saved command', { icon: 'star' });
    }
  }
  function savedMenu(s: Saved): MenuItem[] {
    return [
      { label: 'Run…', icon: 'play', run: () => openConfirm(s.shell, s.command) },
      { label: 'Edit Before Running', icon: 'edit', run: () => (setCommand(s.command, s.shell), ta?.focus()) },
      { label: 'Copy Command', icon: 'copy', run: () => copy(s.command, 'Command copied') },
      {
        label: 'Remove',
        icon: 'trash',
        destructive: true,
        run: () => {
          const before = saved;
          saved = saved.filter((x) => x.id !== s.id);
          toast.undo('Removed from saved', () => (saved = before));
        },
      },
    ];
  }

  // ------------------------------------------------------------------ confirm + run
  let confirmOpen = $state(false);
  let pending = $state<{ shell: ShellKind; command: string } | null>(null);
  let running = $state(false);
  const danger = $derived(!!pending && isDangerous(pending.command));

  function openConfirm(s: ShellKind, c: string) {
    if (!c.trim()) return;
    pending = { shell: s, command: c.trim() };
    confirmOpen = true;
    haptic('light');
  }

  async function run() {
    if (!pending) return;
    const p = pending;
    running = true;
    try {
      const r = await api.post<{ job: string }>('/shell/run', { shell: p.shell, command: p.command, confirm: true });
      haptic('success');
      confirmOpen = false;
      openJob({ id: r.job, shell: p.shell, command: p.command, cwd: null, status: 'running', code: null, started_ms: Date.now(), ended_ms: null, line_count: 0 }, false);
      if (p.command === command.trim()) command = '';
      tick().then(grow);
      loadJobs();
    } catch (e) {
      haptic('error');
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t start the command');
    } finally {
      running = false;
    }
  }

  // ------------------------------------------------------------------ active job output
  let active = $state<ShellJob | null>(null);
  let lines = $state<Line[]>([]);
  let loadingLines = $state(false);
  let outEl = $state<HTMLElement>();
  let outCardEl = $state<HTMLElement>();
  let stick = true;
  let cancelling = $state(false);
  let wrap = $state(localStorage.getItem('ao.terminal.wrap') === '1');

  async function openJob(j: ShellJob, fetchLines = true) {
    doctorClose();
    active = { ...j };
    lines = j.lines ? [...j.lines] : [];
    stick = true;
    await tick();
    outCardEl?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    if (!fetchLines) return;
    loadingLines = true;
    try {
      const full = await api.get<ShellJob>(`/shell/jobs/${encodeURIComponent(j.id)}`);
      if (active?.id !== j.id) return;
      active = { ...full, lines: undefined };
      lines = full.lines ?? [];
      scrollOut();
    } catch (e) {
      if (active?.id === j.id) toast.error(e instanceof ApiError ? e.message : 'Couldn’t load the output');
    } finally {
      loadingLines = false;
    }
  }

  function scrollOut() {
    if (!stick) return;
    tick().then(() => outEl && (outEl.scrollTop = outEl.scrollHeight));
  }
  function onOutScroll() {
    if (!outEl) return;
    stick = outEl.scrollHeight - outEl.scrollTop - outEl.clientHeight < 24;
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
  const outText = $derived(lines.map((l) => l.line).join('\n'));

  // keep the active job in sync with the live list (status/code when the done event was missed)
  $effect(() => {
    const a = active;
    if (!a || !jobs) return;
    const j = jobs.find((x) => x.id === a.id);
    if (j && (j.status !== a.status || j.ended_ms !== a.ended_ms)) active = { ...a, status: j.status, code: j.code, ended_ms: j.ended_ms };
  });

  // ------------------------------------------------------------------ AI: describe → command
  let aiQ = $state('');
  let aiAsked = $state('');
  let aiErr = $state<string | null>(null);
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
      for await (const d of ask(prompt, { topic: 'shell.command', title: 'Terminal', data: { shell, request: q } }, my.signal)) {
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
    setCommand(p.command, p.shell);
    if (runIt) openConfirm(p.shell ?? shell, p.command);
    else {
      haptic('select');
      composerEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
  // streamed preview: show only what's inside the code fence while typing
  const aiPreview = $derived.by(() => {
    const t = aiTw.shown;
    const m = t.match(/```[a-z0-9]*\s*\n?([\s\S]*?)(```|$)/i);
    return m ? m[1].trim() : '';
  });

  // ------------------------------------------------------------------ AI: log doctor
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
      lines: [...lines.map((l) => (l.stream === 'stderr' ? `[stderr] ${l.line}` : l.line)), `[exit] ${statusText(job)}`],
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

  // ------------------------------------------------------------------ history
  function jobMenu(j: ShellJob): MenuItem[] {
    return [
      { label: 'Run Again…', icon: 'restart', run: () => openConfirm(j.shell, j.command) },
      { label: 'Edit Before Running', icon: 'edit', run: () => (setCommand(j.command, j.shell), composerEl?.scrollIntoView({ behavior: 'smooth', block: 'start' })) },
      { label: 'Copy Command', icon: 'copy', run: () => copy(j.command, 'Command copied') },
      { label: 'Save Command', icon: 'star', run: () => ((saved = [{ id: Math.random().toString(36).slice(2, 9), shell: j.shell, command: j.command }, ...saved.filter((s) => s.command !== j.command)]), toast.success('Saved command', { icon: 'star' })) },
    ];
  }
  const tone = (j: ShellJob) => STATUS[j.status].tone;

  // ------------------------------------------------------------------ lifecycle
  onMount(() => {
    if (!enabled) return;
    loadJobs();
    const off = on<ShellOutput>('shell.output', (d) => {
      if (!active || d.job !== active.id) return;
      if ('done' in d) {
        active = { ...active, status: d.status, code: d.code, ended_ms: Date.now() };
        haptic(d.status === 'success' ? 'success' : d.status === 'cancelled' ? 'light' : 'error');
      } else {
        lines.push({ stream: d.stream, line: d.line });
        if (lines.length > 2000) lines.splice(0, lines.length - 2000);
        scrollOut();
      }
    });
    const t = setInterval(() => (now = Date.now()), 250);
    return () => {
      off();
      clearInterval(t);
      aiCtl?.abort();
      docCtl?.abort();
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
            <Button variant="plain" size="sm" icon="star" round label={isSaved ? 'Remove from saved' : 'Save command'} disabled={!command.trim()} onclick={toggleSave} />
          {/snippet}
          <Segmented options={shellOpts} bind:value={shell} label="Shell" size="sm" />
          <label class="editor" class:saved={isSaved}>
            <span class="prompt mono" aria-hidden="true">{meta.prompt}</span>
            <textarea
              bind:this={ta}
              bind:value={command}
              oninput={grow}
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
              <button type="button" class="clr" aria-label="Clear command" onclick={() => setCommand('')}><Icon name="close" size={13} stroke={2.6} /></button>
            {/if}
          </label>
          {#if saved.length}
            <div class="chips" role="list" aria-label="Saved commands">
              {#each saved as s (s.id)}
                <ContextMenu items={savedMenu(s)} title={s.command}>
                  <Pressable class="chip {s.command === command.trim() && s.shell === shell ? 'on' : ''}" haptic="select" label="{savedLabel(s)}: {s.command}" onclick={() => setCommand(s.command, s.shell)}>
                    <span class="c-sh">{shellMeta(s.shell).short}</span>{savedLabel(s)}
                  </Pressable>
                </ContextMenu>
              {/each}
            </div>
          {/if}
          <div class="run-row">
            <Button variant="filled" size="lg" icon="play" full disabled={!command.trim()} onclick={() => openConfirm(shell, command)}>Run…</Button>
          </div>
          <p class="hint">Runs on your PC as you, after you confirm.</p>
        </Card>
      </div>

      <!-- output -->
      {#if active}
        {@const a = active}
        <div bind:this={outCardEl} class="anchor">
          <Card title={shellMeta(a.shell).name} icon="terminal" tint={tone(a) === 'bad' ? 'bad' : tone(a) === 'good' ? 'good' : tone(a) === 'warn' ? 'warn' : 'accent'} meta={isRunning ? duration(elapsed) : ago(a.started_ms, now)}>
            {#snippet accessory()}
              {#if isRunning}
                <Button variant="tinted" size="sm" loading={cancelling} onclick={cancel}>Cancel</Button>
              {:else}
                <Button variant="plain" size="sm" icon="close" round label="Close output" onclick={() => ((active = null), doctorClose())} />
              {/if}
            {/snippet}
            <div class="term" class:nowrap={!wrap} class:live={isRunning} bind:this={outEl} onscroll={onOutScroll} role="log" aria-label="Command output" aria-live={isRunning ? 'polite' : 'off'}>
              <div class="cmdline"><span class="p">{shellMeta(a.shell).prompt}</span> {a.command}</div>
              {#if loadingLines && !lines.length}
                <div class="t-sk"><Skeleton lines={3} /></div>
              {:else}
                {#each lines as l, i (i)}
                  <div class="ln" class:err={l.stream === 'stderr'}>{l.line || ' '}</div>
                {/each}
                {#if isRunning}
                  <span class="cursor" aria-hidden="true"></span>
                {:else if !lines.length}
                  <div class="ln dim">(no output)</div>
                {/if}
              {/if}
            </div>
            <div class="status">
              <span class="pill tone-{tone(a)}">
                {#if isRunning}<Spinner size={11} />{:else}<Icon name={a.status === 'success' ? 'check-circle' : a.status === 'cancelled' ? 'close' : a.status === 'timeout' ? 'clock' : 'error'} size={13} stroke={2.2} />{/if}
                {statusText(a)}
              </span>
              <span class="s-right">
                <span class="s-meta num">{lines.length} line{lines.length === 1 ? '' : 's'}{isRunning ? '' : ` · ${duration(elapsed)}`}</span>
                <button type="button" class="wrap" class:on={wrap} aria-pressed={wrap} onclick={() => ((wrap = !wrap), haptic('select'), localStorage.setItem('ao.terminal.wrap', wrap ? '1' : '0'))}>Wrap</button>
              </span>
            </div>
            {#if !isRunning}
              <div class="acts">
                <Button variant="gray" size="sm" icon="copy" disabled={!lines.length} onclick={() => copy(outText, 'Output copied')}>Copy</Button>
                <Button variant="gray" size="sm" icon="restart" onclick={() => openConfirm(a.shell, a.command)}>Run Again</Button>
                {#if aiOn && docFor !== a.id}
                  <Button variant={tone(a) === 'bad' || tone(a) === 'warn' ? 'tinted' : 'gray'} size="sm" icon="sparkle" onclick={diagnose}>{tone(a) === 'bad' || tone(a) === 'warn' ? 'Ask AI Why' : 'Explain'}</Button>
                {/if}
              </div>
            {/if}
            {#if docFor === a.id}
              <section class="doc" aria-label="AI diagnosis">
                <header>
                  <span class="d-t"><Icon name="sparkle" size={15} /> {tone(a) === 'bad' || tone(a) === 'warn' ? 'Why It Failed' : 'Explanation'}</span>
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
                  {#if docTw.done}<p class="fine">AI can make mistakes. Check commands before you run them.</p>{/if}
                {/if}
              </section>
            {/if}
          </Card>
        </div>
      {/if}

      <!-- AI: describe it -->
      {#if aiOn}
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
                    <p class="s-warn"><Icon name="warning" size={14} /> This command can change or delete things. Read it carefully.</p>
                  {/if}
                  <div class="acts two">
                    <Button variant="gray" icon="edit" full onclick={() => useAi(false)}>Edit</Button>
                    <Button variant="filled" icon="play" full onclick={() => useAi(true)}>Run…</Button>
                  </div>
                  <button type="button" class="link" onclick={discardAi}>Discard</button>
                {/if}
              {/if}
            </div>
          {/if}
        </Card>
      {/if}

      <!-- history -->
      {#if jobs === null && !listErr}
        <div class="sk-list" aria-hidden="true">
          {#each [0, 1, 2] as i (i)}
            <div class="sk-row"><Skeleton w="62%" h="14px" /><Skeleton w="38%" h="11px" /></div>
          {/each}
        </div>
      {:else if jobs === null && listErr}
        <EmptyState compact tone="bad" icon="warning" title="Couldn’t load recent commands" body={listErr}>
          {#snippet action()}
            <Button variant="tinted" size="sm" onclick={loadJobs}>Try Again</Button>
          {/snippet}
        </EmptyState>
      {:else if jobs && jobs.length}
        <div class="hist">
          <ListGroup header="Recent" footer="Commands run from AlwaysOn. Touch and hold for more.">
            {#each jobs as j (j.id)}
              <ContextMenu items={jobMenu(j)} title={j.command}>
                <ListRow title={j.command} subtitle="{shellMeta(j.shell).label} · {ago(j.started_ms, now)} · {j.line_count} line{j.line_count === 1 ? '' : 's'}" haptic="light" onclick={() => openJob(j)}>
                  {#snippet leading()}
                    <span class="h-ic tone-{tone(j)}" class:on={active?.id === j.id}>
                      {#if j.status === 'running'}<Spinner size={13} />{:else}<Icon name={j.status === 'success' ? 'check' : j.status === 'cancelled' ? 'minus' : j.status === 'timeout' ? 'clock' : 'close'} size={14} stroke={2.6} />{/if}
                    </span>
                  {/snippet}
                  {#snippet accessory()}
                    <span class="h-st tone-{tone(j)} num">{statusText(j)}</span>
                  {/snippet}
                </ListRow>
              </ContextMenu>
            {/each}
          </ListGroup>
        </div>
      {:else}
        <EmptyState compact icon="terminal" title="No commands yet" body="Commands you run show up here with their output." />
      {/if}
    </div>
  {/if}
</Page>

<!-- confirm -->
<Sheet bind:open={confirmOpen} title="Run This Command?" subtitle={pending ? shellMeta(pending.shell).name : undefined}>
  {#if pending}
    <div class="confirm">
      <div class="c-code mono selectable"><span class="p">{shellMeta(pending.shell).prompt}</span> {pending.command}</div>
      {#if danger}
        <p class="c-warn bad"><Icon name="warning" size={16} /> This looks like it can delete files, change system settings or turn off the PC. Only run it if you know what it does.</p>
      {:else}
        <p class="c-warn">It runs on your PC with your account’s permissions and can’t be undone.</p>
      {/if}
      <HoldButton label="Hold to Run" holdingLabel="Keep holding…" icon="play" tone={danger ? 'bad' : 'warn'} full busy={running} onconfirm={run} />
      <Button variant="plain" full onclick={() => (confirmOpen = false)}>Cancel</Button>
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
  }
  .editor:focus-within {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .prompt {
    flex: none;
    font-size: var(--fs-subhead);
    line-height: 1.45;
    font-weight: var(--w-semibold);
    color: var(--accent);
    user-select: none;
  }
  textarea {
    flex: 1;
    min-width: 0;
    min-height: calc(1.45em);
    padding: 0;
    padding-right: 22px;
    border: 0;
    resize: none;
    background: none;
    color: var(--label);
    font-size: var(--fs-subhead);
    line-height: 1.45;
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
  .chips {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: var(--sp-3) calc(-1 * var(--card-pad)) 0;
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
    min-height: 32px;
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
    margin-top: var(--sp-4);
  }
  .hint {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-align: center;
  }

  /* output */
  .term {
    max-height: min(52dvh, 420px);
    min-height: 88px;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    font-family: var(--font-mono);
    font-size: var(--fs-caption1);
    line-height: 1.55;
    color: var(--label);
    -webkit-user-select: text;
    user-select: text;
  }
  .cmdline {
    margin-bottom: 6px;
    color: var(--label-2);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .p {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .ln {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    min-height: 1.55em;
  }
  .term.nowrap .ln {
    white-space: pre;
    overflow-wrap: normal;
  }
  .wrap {
    appearance: none;
    border: 0;
    background: var(--fill-3);
    padding: 3px 10px;
    border-radius: var(--r-pill);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .wrap.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .s-right {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .ln.err {
    color: var(--bad);
  }
  .ln.dim {
    color: var(--label-3);
  }
  .t-sk {
    padding-top: 4px;
  }
  .cursor {
    display: inline-block;
    width: 0.6em;
    height: 1.1em;
    vertical-align: text-bottom;
    background: var(--accent);
    animation: blink 1s steps(1) infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0;
    }
  }
  .status {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 10px 3px 8px;
    border-radius: var(--r-pill);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .tone-good {
    color: var(--good);
  }
  .tone-bad {
    color: var(--bad);
  }
  .tone-warn {
    color: var(--warn);
  }
  .tone-accent {
    color: var(--accent);
  }
  .tone-neutral {
    color: var(--label-2);
  }
  .pill.tone-good {
    background: var(--good-bg);
  }
  .pill.tone-bad {
    background: var(--bad-bg);
  }
  .pill.tone-warn {
    background: var(--warn-bg);
  }
  .pill.tone-accent {
    background: var(--accent-soft);
  }
  .pill.tone-neutral {
    background: var(--fill-3);
  }
  .s-meta {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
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
    padding: 4px 4px 4px 14px;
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
    height: 36px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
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
  .s-note {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label-2);
  }
  .s-warn,
  .c-warn {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--warn);
  }
  .s-warn :global(svg),
  .c-warn :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .link {
    display: block;
    margin: var(--sp-2) auto 0;
    padding: 6px 12px;
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }

  /* confirm */
  .confirm {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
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

  /* history */
  .hist :global(.lrow .title) {
    font-family: var(--font-mono);
    font-size: var(--fs-subhead);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .h-ic {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--fill-3);
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .h-ic.tone-good {
    background: var(--good-bg);
  }
  .h-ic.tone-bad {
    background: var(--bad-bg);
  }
  .h-ic.tone-warn {
    background: var(--warn-bg);
  }
  .h-ic.tone-accent {
    background: var(--accent-soft);
  }
  .h-ic.on {
    box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px var(--accent);
  }
  .h-st {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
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

  :global([data-motion='reduce']) .cursor,
  :global([data-motion='reduce']) .typing::after {
    animation: none;
  }
</style>
