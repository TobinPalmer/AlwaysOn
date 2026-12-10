<script lang="ts">
  // Output of one shell job: ANSI-coloured lines, search (highlight + next/prev), wrap, copy all,
  // share, and — while it runs — a stdin line with quick replies when the command is asking for
  // something ([Y/n], sudo password, PowerShell confirm, Read-Host).
  import { tick, untrack } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { STATUS, dirLabel, duration, isProcessRelated, shellMeta, statusText } from '../term';
  import { highlight, type Tok } from './ansi';
  import { detectPrompt } from './prompts';
  import { fadeEnd } from './fade';
  import type { Job, Row } from './model';

  interface Props {
    job: Job;
    rows: Row[];
    loading?: boolean;
    elapsed: number;
    /** set to Date.now() to focus the input line (Answer from the run pill or ?answer=1) */
    focusInput?: number;
  }
  let { job, rows, loading = false, elapsed, focusInput = 0 }: Props = $props();

  const running = $derived(job.status === 'running');
  const tone = $derived(STATUS[job.status].tone);
  const meta = $derived(shellMeta(job.shell));

  // State first: the effects below (and $effect.pre, which runs during init) read these, so they
  // must be declared before any effect is created (otherwise: "Cannot access … before initialization").
  let searchOpen = $state(false);
  let q = $state('');
  let cur = $state(0);
  let qEl = $state<HTMLInputElement>();
  let input = $state('');
  let reveal_ = $state(false);
  let sending = $state(false);
  /** rows.length when we last answered — a secret reply isn't echoed, so the prompt line stays last */
  let answered = $state(-1);
  let wrap = $state(localStorage.getItem('ao.terminal.wrap') === '1');
  let inEl = $state<HTMLInputElement>();

  // ------------------------------------------------------------------ scrolling
  let termEl = $state<HTMLElement>();
  let stick = true;
  let lastJob = '';
  function onScroll() {
    if (!termEl) return;
    stick = termEl.scrollHeight - termEl.scrollTop - termEl.clientHeight < 24;
  }
  // new job → reset search, stdin and scroll position
  $effect.pre(() => {
    const id = job.id;
    untrack(() => {
      if (id === lastJob) return;
      lastJob = id;
      stick = true;
      closeSearch();
      answered = -1;
      input = '';
    });
  });
  // follow new lines unless the user scrolled up or is searching
  $effect(() => {
    void rows.length;
    if (stick && !untrack(() => searchOpen)) tick().then(() => termEl && (termEl.scrollTop = termEl.scrollHeight));
  });

  // ------------------------------------------------------------------ wrap
  function toggleWrap() {
    wrap = !wrap;
    haptic('select');
    localStorage.setItem('ao.terminal.wrap', wrap ? '1' : '0');
  }

  // ------------------------------------------------------------------ search
  const ql = $derived(searchOpen ? q.trim().toLowerCase() : '');
  const view = $derived.by(() => {
    if (!ql) return { lines: rows.map((r) => r.toks), count: 0 };
    let n = 0;
    const lines: Tok[][] = rows.map((r) => {
      const h = highlight(r.toks, ql, n);
      n += h.count;
      return h.toks;
    });
    return { lines, count: n };
  });
  function openSearch() {
    searchOpen = true;
    haptic('select');
    tick().then(() => qEl?.focus());
  }
  function closeSearch() {
    searchOpen = false;
    q = '';
    cur = 0;
  }
  function jump(d: number) {
    const n = view.count;
    if (!n) return;
    cur = (cur + d + n) % n;
    haptic('tick');
    reveal();
  }
  function reveal() {
    tick().then(() => {
      const el = termEl?.querySelector<HTMLElement>(`[data-hit="${cur}"]`);
      if (!el || !termEl) return;
      const r = el.getBoundingClientRect();
      const t = termEl.getBoundingClientRect();
      stick = false;
      termEl.scrollTop += r.top - t.top - t.height / 2 + r.height / 2;
      if (!wrap) termEl.scrollLeft += r.left - t.left - t.width / 3;
    });
  }
  $effect(() => {
    if (!ql) return;
    cur = 0;
    reveal();
  });

  // ------------------------------------------------------------------ copy / share
  const plainText = $derived(rows.map((r) => (r.stream === 'stdin' ? `› ${r.plain}` : r.plain)).join('\n'));
  async function copyAll() {
    try {
      await navigator.clipboard.writeText(plainText);
      haptic('success');
      toast.success('Output copied', { icon: 'copy' });
    } catch {
      toast.error('This browser blocked clipboard access');
    }
  }
  async function share() {
    const text = `${meta.prompt} ${job.command}\n${plainText}`;
    if (navigator.share) {
      try {
        haptic('light');
        await navigator.share({ title: job.command, text });
        return;
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied command and output', { icon: 'copy' });
    } catch {
      toast.error('Sharing isn’t available here');
    }
  }

  // ------------------------------------------------------------------ stdin
  const prompt = $derived.by(() => {
    if (!running || rows.length === answered) return null;
    const last = rows[rows.length - 1];
    if (!last || last.stream === 'stdin') return null;
    return detectPrompt(rows.slice(-3).map((r) => r.plain), job.command);
  });
  const secret = $derived(!!prompt?.secret);
  const promptTitle = $derived(
    !prompt
      ? ''
      : prompt.kind === 'password'
        ? prompt.label === 'sudo password'
          ? 'sudo needs your password'
          : prompt.label
        : prompt.kind === 'choice'
          ? 'PowerShell is asking you to confirm'
          : prompt.kind === 'enter'
            ? 'Waiting for Enter'
            : prompt.kind === 'text'
              ? prompt.label
              : 'Waiting for your answer',
  );

  async function send(line: string, isSecret = secret) {
    if (sending) return;
    sending = true;
    haptic('medium');
    try {
      await api.post(`/shell/jobs/${encodeURIComponent(job.id)}/stdin`, { line, secret: isSecret || undefined });
      answered = rows.length;
      input = '';
      reveal_ = false;
    } catch (e) {
      haptic('error');
      const msg = e instanceof ApiError ? (e.status === 404 || e.status === 405 ? 'This agent can’t send input to a running command yet' : e.message) : 'Couldn’t send input';
      toast.error(msg);
    } finally {
      sending = false;
    }
  }

  // ------------------------------------------------------------------ processes affordance
  const processy = $derived(isProcessRelated(job.command, rows.slice(0, 3).map((r) => r.plain).join('\n')));

  // ------------------------------------------------------------------ Answer: bring the input line into view and focus it
  // `focusInput` is the time of the request: it waits for the input line to exist (the output may still be
  // loading), handles each request once, and a stale one doesn't refocus when the card mounts again later.
  let focused = 0;
  $effect(() => {
    const n = focusInput;
    const el = inEl;
    if (!n || !el || n === focused || Date.now() - n > 5000) return;
    focused = n;
    untrack(() =>
      tick().then(() => {
        el.focus({ preventScroll: true });
        el.closest('.stdin')?.scrollIntoView({ behavior: settings.reducedMotion ? 'auto' : 'smooth', block: 'center' });
      }),
    );
  });
</script>

<div class="out">
  <div class="bar">
    <span class="pill tone-{tone}">
      {#if running && prompt}<Icon name="keyboard" size={13} stroke={2.2} />{:else if running}<Spinner size={11} />{:else}<Icon name={job.status === 'success' ? 'check-circle' : job.status === 'cancelled' ? 'close' : job.status === 'timeout' ? 'clock' : 'error'} size={13} stroke={2.2} />{/if}
      {running && prompt ? 'Needs Input' : statusText(job)}
    </span>
    <span class="tools">
      <button type="button" class="tb" class:on={searchOpen} aria-label="Search output" aria-pressed={searchOpen} onclick={() => (searchOpen ? closeSearch() : openSearch())}><Icon name="search" size={16} stroke={2.2} /></button>
      <button type="button" class="wrap" class:on={wrap} aria-pressed={wrap} onclick={toggleWrap}>Wrap</button>
      <button type="button" class="tb" aria-label="Copy all output" disabled={!rows.length} onclick={copyAll}><Icon name="copy" size={16} stroke={2.1} /></button>
      <button type="button" class="tb" aria-label="Share output" disabled={!rows.length} onclick={share}><Icon name="share" size={16} stroke={2.1} /></button>
    </span>
  </div>

  {#if searchOpen}
    <form
      class="find"
      onsubmit={(e) => {
        e.preventDefault();
        jump(1);
      }}
    >
      <Icon name="search" size={15} />
      <input
        bind:this={qEl}
        bind:value={q}
        type="search"
        placeholder="Find in output"
        aria-label="Find in output"
        enterkeyhint="search"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        onkeydown={(e) => {
          if (e.key === 'Escape') closeSearch();
          else if (e.key === 'Enter' && e.shiftKey) {
            e.preventDefault();
            jump(-1);
          }
        }}
      />
      <span class="count num" aria-live="polite">{ql ? (view.count ? `${cur + 1} of ${view.count}` : 'No matches') : ''}</span>
      <button type="button" class="tb sm" aria-label="Previous match" disabled={!view.count} onclick={() => jump(-1)}><Icon name="chevron-up" size={16} stroke={2.4} /></button>
      <button type="button" class="tb sm" aria-label="Next match" disabled={!view.count} onclick={() => jump(1)}><Icon name="chevron-down" size={16} stroke={2.4} /></button>
    </form>
  {/if}

  <div class="tw">
    <div class="term" class:nowrap={!wrap} bind:this={termEl} use:fadeEnd onscroll={onScroll} role="log" aria-label="Command output" aria-live={running ? 'polite' : 'off'}>
      <div class="cmdline">
        {#if job.cwd}<span class="cwd">{dirLabel(job.cwd)}</span>{/if}<span class="p">{meta.prompt}</span>
        {job.command}
      </div>
      {#if loading && !rows.length}
        <div class="t-sk"><Skeleton lines={3} /></div>
      {:else}
        {#each view.lines as toks, i (i)}
          {@const r = rows[i]}
          <div class="ln" class:err={r?.stream === 'stderr'} class:in={r?.stream === 'stdin'}>
            {#if r?.stream === 'stdin'}<span class="in-mark" aria-label="You typed">›</span>{/if}{#each toks as t, k (k)}{#if t.hit != null}<mark class="hit {t.cls}" class:cur={t.hit === cur} style={t.style} data-hit={t.hit}>{t.text}</mark>{:else if t.style || t.cls}<span class={t.cls} style={t.style}>{t.text}</span>{:else}{t.text}{/if}{/each}{#if !toks.length}&nbsp;{/if}
          </div>
        {/each}
        {#if running && !prompt}
          <span class="cursor" aria-hidden="true"></span>
        {:else if !running && !rows.length}
          <div class="ln dim">(no output)</div>
        {/if}
      {/if}
    </div>
  </div>

  {#if running}
    <div class="stdin" class:asking={!!prompt}>
      {#if prompt}
        <div class="p-head">
          <Icon name={secret ? 'lock' : 'keyboard'} size={15} stroke={2.2} />
          <span>{promptTitle}</span>
        </div>
        {#if prompt.replies.length}
          <div class="replies" role="group" aria-label="Quick replies">
            {#each prompt.replies as r (r.label)}
              <Button variant={r.primary ? 'filled' : 'gray'} size="sm" haptic={false} disabled={sending} onclick={() => send(r.value, false)}>{r.label}</Button>
            {/each}
          </div>
        {/if}
      {/if}
      <form
        class="in-row"
        onsubmit={(e) => {
          e.preventDefault();
          if (secret && !input) return;
          send(input);
        }}
      >
        <span class="chev" aria-hidden="true">{secret ? '' : '›'}{#if secret}<Icon name="key" size={14} />{/if}</span>
        <input
          bind:this={inEl}
          bind:value={input}
          type={secret && !reveal_ ? 'password' : 'text'}
          class:mono={!secret || reveal_}
          placeholder={secret ? 'Password — sent once, never saved' : prompt?.kind === 'text' ? 'Type your answer' : 'Send input to the command'}
          aria-label={secret ? 'Password for the running command' : 'Input for the running command'}
          autocomplete={secret ? 'current-password' : 'off'}
          autocapitalize="off"
          spellcheck="false"
          enterkeyhint="send"
        />
        {#if secret}
          <button type="button" class="tb ghost" aria-label={reveal_ ? 'Hide password' : 'Show password'} aria-pressed={reveal_} onclick={() => (reveal_ = !reveal_)}><Icon name={reveal_ ? 'eye-off' : 'eye'} size={17} /></button>
        {/if}
        <Button variant="filled" size="sm" icon="arrow-up" round label={secret ? 'Send password' : input ? 'Send input' : 'Press Enter'} loading={sending} disabled={secret && !input} haptic={false} onclick={() => send(input)} />
      </form>
    </div>
  {/if}

  <div class="foot">
    <span class="s-meta num">{rows.length} line{rows.length === 1 ? '' : 's'}{running ? ` · ${duration(elapsed)}` : ` · took ${duration(elapsed)}`}</span>
    {#if processy}
      <Button variant="tinted" size="sm" icon="activity" onclick={() => nav.push('processes', { sort: 'mem' })}>Open Processes</Button>
    {/if}
  </div>
</div>

<style>
  .out {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    min-height: 44px;
  }
  .tools {
    display: inline-flex;
    align-items: center;
    gap: 10px;
  }
  /* 32px visible, 44×44 hit area */
  .tb,
  .wrap {
    position: relative;
    appearance: none;
    border: 0;
    font: inherit;
    -webkit-tap-highlight-color: transparent;
  }
  .tb::before,
  .wrap::before,
  .in-row .tb::before {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    width: max(100%, 44px);
    height: 44px;
    translate: -50% -50%;
  }
  .tb {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--label-2);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out),
      scale var(--dur-ui) var(--ease-out);
  }
  .tb:active:not(:disabled),
  .wrap:active {
    scale: 0.92;
  }
  .tb:disabled {
    opacity: 0.4;
  }
  .tb.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tb.sm {
    width: 30px;
    height: 30px;
    background: none;
  }
  .tb.ghost {
    background: none;
    color: var(--label-3);
  }
  .wrap {
    height: 28px;
    padding: 0 11px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out),
      scale var(--dur-ui) var(--ease-out);
  }
  .wrap.on {
    background: var(--accent-soft);
    color: var(--accent);
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px 4px 8px;
    border-radius: var(--r-pill);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .tone-good {
    color: var(--good);
    background: var(--good-bg);
  }
  .tone-bad {
    color: var(--bad);
    background: var(--bad-bg);
  }
  .tone-warn {
    color: var(--warn);
    background: var(--warn-bg);
  }
  .tone-accent {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .tone-neutral {
    color: var(--label-2);
    background: var(--fill-3);
  }

  /* find */
  .find {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 4px 0 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    color: var(--label-3);
    animation: drop var(--dur-ui) var(--ease-out);
  }
  .find:focus-within {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .find input {
    flex: 1;
    min-width: 0;
    height: 44px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: max(16px, var(--fs-body));
    outline: none;
  }
  .find input::-webkit-search-cancel-button {
    display: none;
  }
  .count {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
  }
  @keyframes drop {
    from {
      opacity: 0;
      translate: 0 -4px;
    }
  }

  /* terminal: the wrapper carries the background so the scroller's edge fade only fades text */
  .tw {
    border-radius: var(--r-inner);
    background: var(--fill-3);
    overflow: hidden;
  }
  .term {
    --term-bg: var(--surface);
    --ansi-0: var(--label-2);
    --ansi-1: var(--bad);
    --ansi-2: var(--good);
    --ansi-3: var(--warn);
    --ansi-4: oklch(0.72 0.14 258);
    --ansi-5: oklch(0.74 0.16 330);
    --ansi-6: var(--cool);
    --ansi-7: var(--label-2);
    --ansi-8: var(--label-3);
    --ansi-9: color-mix(in oklch, var(--bad) 78%, var(--label));
    --ansi-10: color-mix(in oklch, var(--good) 78%, var(--label));
    --ansi-11: color-mix(in oklch, var(--warn) 78%, var(--label));
    --ansi-12: color-mix(in oklch, var(--ansi-4) 78%, var(--label));
    --ansi-13: color-mix(in oklch, var(--ansi-5) 78%, var(--label));
    --ansi-14: color-mix(in oklch, var(--cool) 78%, var(--label));
    --ansi-15: var(--label);
    max-height: min(52dvh, 440px);
    min-height: 96px;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 12px;
    scroll-padding-inline-end: 28px;
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
    line-height: 1.5;
    color: var(--label);
    tab-size: 4;
    -webkit-user-select: text;
    user-select: text;
  }
  /* Wrap off: long lines scroll sideways; fade the right edge while there's more to see */
  .term.nowrap:global([data-more]) {
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  }
  :global([data-theme='light']) .term {
    --ansi-4: oklch(0.5 0.17 258);
    --ansi-5: oklch(0.52 0.2 330);
  }
  .cmdline {
    margin-bottom: 6px;
    color: var(--label-2);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .cwd {
    margin-right: 6px;
    color: var(--label-3);
  }
  .p {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .ln {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    min-height: 1.5em;
  }
  .term.nowrap .ln {
    white-space: pre;
    overflow-wrap: normal;
    width: max-content;
    min-width: 100%;
  }
  .ln.err {
    color: var(--bad);
  }
  .ln.in {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .in-mark {
    margin-right: 0.6em;
  }
  .ln.dim {
    color: var(--label-3);
  }
  .b {
    font-weight: var(--w-bold, 700);
  }
  .d {
    opacity: 0.62;
  }
  .i {
    font-style: italic;
  }
  .u {
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .s {
    text-decoration: line-through;
  }
  .u.s {
    text-decoration: underline line-through;
  }
  mark.hit {
    border-radius: 3px;
    background: color-mix(in oklch, var(--warn) 34%, transparent);
    color: inherit;
    box-shadow: 0 0 0 1px color-mix(in oklch, var(--warn) 34%, transparent);
  }
  mark.hit.cur {
    background: var(--warn);
    color: var(--bg, #000);
    box-shadow: 0 0 0 2px var(--warn);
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

  /* stdin */
  .stdin {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .stdin.asking {
    padding: 12px;
    border-radius: var(--r-inner);
    background: var(--warn-bg);
    animation: drop var(--dur-ui) var(--ease-out);
  }
  .p-head {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--warn);
  }
  .replies {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .replies :global(.btn) {
    min-width: 72px;
  }
  .in-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 4px 0 12px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
  }
  .stdin.asking .in-row {
    background: var(--surface);
  }
  .in-row:focus-within {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .chev {
    display: inline-flex;
    color: var(--accent);
    font-family: var(--font-mono);
    font-weight: var(--w-semibold);
  }
  .in-row input {
    flex: 1;
    min-width: 0;
    height: 44px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: max(16px, var(--fs-body));
    outline: none;
  }
  .in-row input.mono {
    font-family: var(--font-mono);
  }
  .in-row input::placeholder {
    color: var(--label-3);
    font-family: var(--font-sans, inherit);
  }

  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    min-height: 32px;
  }
  .s-meta {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }

  :global([data-motion='reduce']) .cursor,
  :global([data-motion='reduce']) .find,
  :global([data-motion='reduce']) .stdin.asking {
    animation: none;
  }
</style>
