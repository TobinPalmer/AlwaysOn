<!--
  Spotlight-style command bar (mounted once in App; open with overlays.openCommand(), the sparkle
  buttons in Home/More, pull down on a tab root's large title, or long-press the tab bar).

  • Type to jump anywhere: the shared search index (lib/core/search.ts — pages, deep links, quick
    actions) ranked fuzzily; ↑/↓ + return. Rows animate in once per open, not on every keystroke.
  • Ask: the reply streams in token by token (with a caret) from /ai/ask; Stop cancels. Follow-ups
    continue the same conversation in place; actions the assistant proposes arrive as confirmable
    chips (dangerous ones need a hold). Falls back to /ai/command if streaming is unavailable.
  • Empty field (Spotlight-style): Recent — the last 3 pages / actions opened from here (topped
    up with recently visited pages), then Recent Questions (fill the field, editable — the
    trailing arrow sends one straight away), then Try Asking chips derived from live state: "Pause
    the miner" only while it's mining, "Why is my fan loud?" only when fans/temps run high,
    "Install updates" only with updates pending, over a generic fallback set.
  • Screen readers: the answer card is aria-busy while streaming (no per-token chatter); the
    finished answer is announced once from a separate visually-hidden live region.
  • Voice: Web Speech mic in the field (hidden where unsupported).
  • A real modal: Tab is trapped inside, the rest of the app is inert, focus returns to the invoker.
  • Deep links for testing/screenshots: `#/<page>?cmd=<query>` opens it (`cmd=1` → empty),
    `?cmdask=<question>` opens and asks.
-->
<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { ask, command, liveFacts, CAUSAL_INSTRUCTIONS, type ProposedAction } from '$lib/core/ai';
  import { runAction } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { portal } from '$lib/core/motion';
  import { md } from '$lib/core/md';
  import { highlight } from '$lib/core/fuzzy';
  import { search, loadActions, cachedActions, groupTitle, hitKey, allowed, type Hit } from '$lib/core/search';
  import { topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { findRoute } from '$lib/router/routes';
  import type { SystemSample } from '$lib/types/system';
  import type { MinerStatus } from '$lib/types/miner';
  import type { PackagesTopic } from '$lib/types/packages';
  import type { IconName } from './icons';
  import { settings } from '$lib/core/settings.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import type { ActionSpec } from '$lib/types/core';
  import Icon from './Icon.svelte';
  import Spinner from './Spinner.svelte';
  import HoldButton from './HoldButton.svelte';
  import ProposalChips from './ProposalChips.svelte';

  const RECENTS_KEY = 'ao.cmd-recents';
  const RECENT_ITEMS_KEY = 'ao.cmd-recent-items';
  /** always-sensible asks, after the live-state ones */
  const GENERIC = ["How's my PC doing?", "What's using my CPU?", 'Lock my PC', 'Turn the volume down'];

  type RecentItem =
    | { kind: 'page'; path: string; params?: Record<string, string>; title: string; icon: IconName }
    | { kind: 'action'; id: string; title: string; dangerous?: boolean };

  type St = 'ok' | 'err' | 'run';
  type Item = { kind: 'ask' } | { kind: 'chat' } | Hit;
  interface Turn {
    id: number;
    q: string;
    text: string;
    actions: ProposedAction[];
    chip: Record<string, St>;
    status: 'stream' | 'done' | 'stopped' | 'error';
    error?: string;
  }

  // ---------------------------------------------------------------- speech (Web Speech API)
  interface SpeechResultList {
    length: number;
    [i: number]: { isFinal: boolean; 0: { transcript: string } };
  }
  interface Recognizer {
    lang: string;
    interimResults: boolean;
    continuous: boolean;
    start(): void;
    stop(): void;
    abort(): void;
    onresult: ((e: { resultIndex: number; results: SpeechResultList }) => void) | null;
    onend: (() => void) | null;
    onerror: ((e: { error: string }) => void) | null;
  }
  const w = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : {};
  const SR = (w.SpeechRecognition ?? w.webkitSpeechRecognition) as (new () => Recognizer) | undefined;

  let q = $state('');
  let input = $state<HTMLInputElement>();
  let list = $state<HTMLElement>();
  let root = $state<HTMLElement>();
  let scroller = $state<HTMLElement>();
  let specs = $state<ActionSpec[]>(cachedActions());
  let turns = $state<Turn[]>([]);
  let actState = $state<Record<string, St>>({});
  let confirmAct = $state<ActionSpec | null>(null);
  let actError = $state<string | null>(null);
  let recents = $state<string[]>(loadRecents());
  let recentItems = $state<RecentItem[]>(loadRecentItems());
  /** final answer text for the visually-hidden live region (set once per finished turn) */
  let announce = $state('');
  let sel = $state(0);
  let closing = $state(false);
  let listening = $state(false);
  let ctrl: AbortController | null = null;
  let rec: Recognizer | null = null;
  let turnSeq = 0;
  let invoker: HTMLElement | null = null;
  let inerted: Element[] = [];
  let wasOpen = false;

  function loadRecents(): string[] {
    try {
      return JSON.parse(localStorage.getItem(RECENTS_KEY) || '[]');
    } catch {
      return [];
    }
  }
  function saveRecents() {
    try {
      localStorage.setItem(RECENTS_KEY, JSON.stringify(recents));
    } catch {
      /* private mode */
    }
  }
  function loadRecentItems(): RecentItem[] {
    try {
      const v = JSON.parse(localStorage.getItem(RECENT_ITEMS_KEY) || '[]');
      return Array.isArray(v) ? v.filter((r) => r && (r.kind === 'page' ? typeof r.path === 'string' : r.kind === 'action' && typeof r.id === 'string')) : [];
    } catch {
      return [];
    }
  }
  const recentKey = (r: RecentItem) => (r.kind === 'page' ? `p:${r.path}?${new URLSearchParams(r.params ?? {})}` : `a:${r.id}`);
  function rememberItem(r: RecentItem) {
    const k = recentKey(r);
    recentItems = [r, ...recentItems.filter((x) => recentKey(x) !== k)].slice(0, 3);
    try {
      localStorage.setItem(RECENT_ITEMS_KEY, JSON.stringify(recentItems));
    } catch {
      /* private mode */
    }
  }
  /** last 3 pages/actions run from here, topped up with recently visited pages (router history) */
  const recentRows = $derived.by((): RecentItem[] => {
    const out: RecentItem[] = recentItems.filter((r) => r.kind === 'action' || (findRoute(r.path) && allowed(findRoute(r.path)?.cap)));
    for (const path of settings.current.recents ?? []) {
      if (out.length >= 3) break;
      const r = findRoute(path);
      if (!r || r.public || !allowed(r.cap) || out.some((x) => x.kind === 'page' && x.path === r.path && !x.params)) continue;
      out.push({ kind: 'page', path: r.path, title: r.title, icon: r.icon });
    }
    return out.slice(0, 3);
  });

  const isOpen = $derived(overlays.command.open);
  const last = $derived(turns[turns.length - 1]);
  const busy = $derived(last?.status === 'stream');
  const conversing = $derived(turns.length > 0);

  // ---------------------------------------------------------------- live suggestions
  // Topics are only read while the bar is open, so they subscribe lazily and drop on close.
  const sysT = topic<SystemSample>('system');
  const minerT = topic<MinerStatus>('miner');
  const pkgT = topic<PackagesTopic>('packages');
  const suggestions = $derived.by((): string[] => {
    if (!isOpen) return GENERIC;
    const live: string[] = [];
    const sys = sysT.value;
    if (sys) {
      const g = sys.gpu?.[0];
      const rpm = Math.max(0, ...(sys.fans ?? []).map((f) => f.rpm || 0));
      const loud = rpm >= 3500 || (g?.fan_pct ?? 0) >= 60 || (sys.cpu?.temp_c ?? 0) >= 80 || (g?.temp_c ?? 0) >= 78;
      if (loud) live.push('Why is my fan loud?');
    }
    if (!caps.known || caps.has('miner')) {
      const st = minerT.value?.state;
      if (st === 'mining') live.push('Pause the miner');
      else if (st === 'paused') live.push('Resume the miner');
    }
    if (!caps.known || caps.has('packages')) {
      if ((pkgT.value?.total_updates ?? 0) > 0) live.push('Install updates');
    }
    return [...live, ...GENERIC.filter((g) => !live.includes(g))];
  });

  // every openCommand() call (fresh object, bumped seq) re-initialises the bar
  $effect(() => {
    const c = overlays.command;
    untrack(() => {
      if (c.open) onOpen(c.query, c.submit);
      else if (wasOpen) teardown();
    });
  });

  function onOpen(query: string, submitNow: boolean) {
    if (!wasOpen) {
      const a = document.activeElement;
      invoker = a instanceof HTMLElement && a !== document.body ? a : null;
    }
    wasOpen = true;
    closing = false;
    stop();
    stopListening();
    turns = [];
    q = query;
    actState = {};
    confirmAct = null;
    actError = null;
    announce = '';
    sel = 0;
    seen.clear();
    tick().then(() => {
      setInert(true);
      input?.focus({ preventScroll: true });
    });
    loadActions()
      .then((a) => (specs = a))
      .catch(() => {});
    if (submitNow) void submit(query);
  }

  function teardown() {
    wasOpen = false;
    setInert(false);
    const el = invoker;
    invoker = null;
    if (el?.isConnected) el.focus({ preventScroll: true });
  }

  function close() {
    if (closing) return;
    stop();
    stopListening();
    closing = true;
    input?.blur();
    setTimeout(
      () => {
        overlays.closeCommand();
        closing = false;
      },
      settings.reducedMotion ? 0 : 180,
    );
  }

  /** Make everything outside the bar inert (no taps, no focus, hidden from AT) while it's open. */
  function setInert(on: boolean) {
    if (on) {
      if (!root) return;
      inerted = [...document.body.children].filter((el) => el !== root && !el.hasAttribute('inert') && el.tagName !== 'SCRIPT');
      for (const el of inerted) el.setAttribute('inert', '');
    } else {
      for (const el of inerted) el.removeAttribute('inert');
      inerted = [];
    }
  }

  /** Keep Tab / Shift-Tab inside the dialog. */
  function trapTab(e: KeyboardEvent) {
    if (!root) return;
    const f = [...root.querySelectorAll<HTMLElement>('button:not([disabled]), input, textarea, [href], [tabindex]:not([tabindex="-1"])')].filter(
      (el) => el.tabIndex >= 0 && el.getClientRects().length > 0,
    );
    if (!f.length) return;
    const first = f[0];
    const lastEl = f[f.length - 1];
    const a = document.activeElement;
    if (e.shiftKey && (a === first || !root.contains(a))) {
      e.preventDefault();
      lastEl.focus();
    } else if (!e.shiftKey && (a === lastEl || !root.contains(a))) {
      e.preventDefault();
      first.focus();
    }
  }

  // ---------------------------------------------------------------- search
  const items = $derived.by((): Item[] => {
    if (conversing || !q.trim()) return [];
    const r = search(q, specs);
    const askRows: Item[] = [{ kind: 'ask' }, { kind: 'chat' }];
    // a strong page match ("proc", "sett") goes first so return jumps straight there
    return r.strong ? [...r.nav, ...r.actions, ...askRows] : [...askRows, ...r.nav, ...r.actions];
  });
  const itemKey = (it: Item) => (it.kind === 'ask' || it.kind === 'chat' ? it.kind : hitKey(it));

  // keep the selection on the first row as the query changes
  $effect(() => {
    void q;
    sel = 0;
  });

  // Rows rise in once per open — on first paint and when a new row is inserted — never again on
  // later keystrokes (keyed rows persist, and keys already seen this open don't replay).
  const seen = new Set<string>();
  let batch = 0;
  let batchQueued = false;
  function riseOnce(node: HTMLElement, key: string) {
    if (seen.has(key)) return;
    seen.add(key);
    node.style.animationDelay = `${Math.min(batch++, 8) * 22}ms`;
    if (!batchQueued) {
      batchQueued = true;
      queueMicrotask(() => {
        batch = 0;
        batchQueued = false;
      });
    }
    node.classList.add('rise');
    const end = (e: AnimationEvent) => {
      if (e.target !== node) return;
      node.classList.remove('rise');
      node.style.animationDelay = '';
      node.removeEventListener('animationend', end);
    };
    node.addEventListener('animationend', end);
  }

  // ---------------------------------------------------------------- ask (streaming)
  function remember(t: string) {
    recents = [t, ...recents.filter((r) => r !== t)].slice(0, 6);
    saveRecents();
  }

  function nearBottom() {
    return !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 96;
  }
  function follow(force = false) {
    const stick = force || nearBottom();
    if (stick) tick().then(() => scroller?.scrollTo({ top: scroller.scrollHeight }));
  }

  async function submit(text = q) {
    const t = text.trim();
    if (!t) return;
    stop();
    stopListening();
    haptic('tick');
    remember(t);
    announce = '';
    const history = turns
      .filter((x) => x.text)
      .slice(-4)
      .map((x) => ({ q: x.q, a: x.text.slice(0, 800) }));
    turns.push({ id: ++turnSeq, q: t, text: '', actions: [], chip: {}, status: 'stream' });
    const turn = turns[turns.length - 1];
    q = '';
    follow(true);
    const c = (ctrl = new AbortController());
    try {
      // live process/miner/GPU/fan facts + a causal brief, so "why is my fan loud" names the cause
      const facts = await liveFacts();
      if (c.signal.aborted) return;
      const ctx = {
        topic: 'command',
        title: 'Command bar',
        data: { page: nav.current.route.title, history, facts, instructions: CAUSAL_INSTRUCTIONS },
      };
      for await (const piece of ask(t, ctx, c.signal, { onActions: (a) => (turn.actions = a) })) {
        if (c.signal.aborted) return;
        turn.text += piece;
        follow();
      }
      if (c.signal.aborted) return;
      turn.status = 'done';
      announce = spoken(turn.text);
      haptic(turn.actions.length ? 'light' : 'success');
      follow();
    } catch (e) {
      if (c.signal.aborted) return;
      if (turn.text) {
        turn.status = 'error';
        turn.error = (e as Error).message || 'The reply was cut off.';
        announce = `${spoken(turn.text)} ${turn.error}`;
        return;
      }
      // streaming unavailable → one-shot /ai/command (runs safe actions, proposes the rest)
      try {
        const r = await command(t, c.signal);
        if (c.signal.aborted) return;
        turn.text = r.reply ?? '';
        turn.actions = [...r.ran.map((x) => ({ id: x.id, action: '', title: x.title ?? 'Done', proposal_id: x.id })), ...r.actions];
        for (const ran of r.ran) turn.chip[ran.id] = ran.ok ? 'ok' : 'err';
        turn.status = 'done';
        announce = spoken(turn.text);
        haptic(r.actions.length ? 'light' : 'success');
      } catch (e2) {
        if (c.signal.aborted) return;
        turn.status = 'error';
        turn.error = (e2 as Error).message || 'The assistant is unavailable.';
        announce = turn.error;
        haptic('error');
      }
    } finally {
      if (ctrl === c) ctrl = null;
    }
  }

  /** Plain text of a markdown answer, for the one-shot screen-reader announcement. */
  function spoken(text: string): string {
    const d = document.createElement('div');
    d.innerHTML = md(text);
    return (d.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  function stop() {
    if (!ctrl) return;
    ctrl.abort();
    ctrl = null;
    const t = turns[turns.length - 1];
    if (t?.status === 'stream') {
      t.status = 'stopped';
      haptic('tick');
    }
  }

  function newQuestion() {
    stop();
    turns = [];
    q = '';
    haptic('tick');
    tick().then(() => input?.focus());
  }

  // ---------------------------------------------------------------- voice
  function toggleMic() {
    if (listening) return stopListening();
    if (!SR) return;
    try {
      rec = new SR();
      rec.lang = navigator.language || 'en-US';
      rec.interimResults = true;
      rec.continuous = false;
      let finalText = '';
      rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) finalText += r[0].transcript;
          else interim += r[0].transcript;
        }
        q = (finalText + interim).trimStart();
      };
      rec.onerror = (e) => {
        if (e.error !== 'aborted' && e.error !== 'no-speech') actError = e.error === 'not-allowed' ? 'Microphone access is blocked.' : 'Voice input stopped.';
      };
      rec.onend = () => {
        listening = false;
        rec = null;
        if (finalText.trim()) void submit(finalText);
      };
      rec.start();
      listening = true;
      actError = null;
      haptic('light');
    } catch {
      listening = false;
      rec = null;
    }
  }
  function stopListening() {
    if (!rec) return;
    try {
      rec.stop();
    } catch {
      /* already stopped */
    }
  }

  // ---------------------------------------------------------------- rows
  async function runSpec(a: ActionSpec, confirmed = false) {
    if (a.dangerous && !confirmed) {
      confirmAct = confirmAct?.id === a.id ? null : a;
      haptic(confirmAct ? 'warning' : 'tick');
      return;
    }
    actState[a.id] = 'run';
    actError = null;
    try {
      await runAction(a.id, {}, { silent: true });
      actState[a.id] = 'ok';
      confirmAct = null;
      rememberItem({ kind: 'action', id: a.id, title: a.title, dangerous: a.dangerous || undefined });
      haptic('success');
    } catch (e) {
      actState[a.id] = 'err';
      haptic('error');
      actError = (e as Error).message;
    }
  }

  function go(path: string, params?: Record<string, string>) {
    haptic('tick');
    close();
    setTimeout(() => nav.push(path, params), 120);
  }

  function openChat(text = q) {
    const t = text.trim();
    if (t) go('assistant', { ask: t });
  }

  function activate(it: Item) {
    if (it.kind === 'ask') void submit();
    else if (it.kind === 'chat') openChat();
    else if (it.kind === 'page') openPage({ kind: 'page', path: it.r.path, title: it.r.title, icon: it.r.icon });
    else if (it.kind === 'jump') openPage({ kind: 'page', path: it.j.path, params: it.j.params, title: it.j.title, icon: it.j.icon });
    else void runSpec(it.a);
  }

  function openPage(r: Extract<RecentItem, { kind: 'page' }>) {
    rememberItem(r);
    go(r.path, r.params);
  }
  /** a recent action row runs the live spec when known (dangerous ones still need the hold) */
  const specFor = (r: Extract<RecentItem, { kind: 'action' }>): ActionSpec =>
    specs.find((s) => s.id === r.id) ?? ({ id: r.id, title: r.title, dangerous: r.dangerous ?? false } as ActionSpec);

  /** Recent query: fill the field so it can be edited (the field's arrow sends it). */
  function fillRecent(s: string) {
    q = s;
    haptic('select');
    tick().then(() => {
      input?.focus();
      input?.setSelectionRange(s.length, s.length);
    });
  }
  function clearRecents() {
    recents = [];
    saveRecents();
    haptic('tick');
  }

  function key(e: KeyboardEvent) {
    if (e.key === 'Tab') return trapTab(e);
    if (e.key === 'Escape') {
      e.preventDefault();
      if (listening) stopListening();
      else if (busy) stop();
      else close();
      return;
    }
    if (!items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      haptic('select');
      tick().then(() => list?.querySelector<HTMLElement>('.row.sel')?.scrollIntoView({ block: 'nearest' }));
    }
  }

  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (busy && !q.trim()) return;
    const it = items[sel];
    if (it) activate(it);
    else void submit();
  }

  const kindLabel = (it: Hit) => (it.kind === 'page' ? (it.r.tab ? 'Tab' : (groupTitle(it.r.group) ?? 'Page')) : it.kind === 'jump' ? 'Go' : 'Action');

  // ---------------------------------------------------------------- deep-link params
  function fromHash() {
    const h = location.hash;
    const i = h.indexOf('?');
    if (i < 0) return;
    const sp = new URLSearchParams(h.slice(i + 1));
    const cmd = sp.get('cmd');
    const askQ = sp.get('cmdask');
    if (cmd === null && askQ === null) return;
    sp.delete('cmd');
    sp.delete('cmdask');
    const rest = sp.toString();
    history.replaceState(history.state, '', h.slice(0, i) + (rest ? `?${rest}` : ''));
    if (askQ) overlays.openCommand(askQ, { submit: true });
    else overlays.openCommand(cmd === '1' ? '' : (cmd ?? ''));
  }
  onMount(() => {
    fromHash();
    addEventListener('hashchange', fromHash);
    return () => {
      removeEventListener('hashchange', fromHash);
      setInert(false);
    };
  });
</script>

{#snippet hl(text: string, hits: number[])}
  {#each highlight(text, hits) as run, i (i)}{#if run.on}<b>{run.t}</b>{:else}{run.t}{/if}{/each}
{/snippet}

{#if isOpen}
  <div class="cmd" class:closing use:portal bind:this={root} role="dialog" aria-modal="true" aria-label="Ask, search or jump" tabindex="-1" onkeydown={key}>
    <button class="scrim" aria-label="Close" tabindex="-1" onclick={close}></button>
    <div class="panel">
      <form class="bar material" class:listening onsubmit={onSubmit}>
        <span class="lead" class:busy aria-hidden="true">
          {#if listening}<Icon name="waveform" size={20} stroke={2} />{:else}<Icon name="sparkle" size={20} stroke={2} />{/if}
        </span>
        <input
          bind:this={input}
          bind:value={q}
          placeholder={listening ? 'Listening…' : conversing ? 'Ask a follow-up' : 'Ask or search'}
          enterkeyhint={conversing ? 'send' : 'go'}
          autocomplete="off"
          autocapitalize="sentences"
          spellcheck="false"
          aria-label={conversing ? 'Follow-up question' : 'Ask, search or jump'}
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls="cmd-results"
          aria-activedescendant={items.length ? `cmd-opt-${sel}` : undefined}
        />
        {#if q}
          <button
            type="button"
            class="clr"
            aria-label="Clear text"
            onclick={() => {
              q = '';
              input?.focus();
            }}
          >
            <span class="clr-dot"><Icon name="close" size={11} stroke={3} /></span>
          </button>
        {/if}
        {#if busy && !q.trim()}
          <button type="button" class="fbtn stop" aria-label="Stop generating" onclick={stop}>
            <span class="stop-dot"><Icon name="stop" size={12} /></span>
          </button>
        {:else if q.trim()}
          <button type="submit" class="fbtn send" aria-label={conversing ? 'Send follow-up' : 'Ask'}>
            <Icon name="arrow-up-circle" size={28} stroke={1.8} />
          </button>
        {:else if SR}
          <button type="button" class="fbtn mic" class:on={listening} aria-label={listening ? 'Stop listening' : 'Speak'} aria-pressed={listening} onclick={toggleMic}>
            <Icon name="mic" size={20} stroke={2} />
          </button>
        {/if}
      </form>
      <button class="cancel" onclick={close}>Cancel</button>

      <!-- the finished answer, announced once (the streaming card itself is not a live region) -->
      <p class="sr" role="status" aria-live="polite" aria-atomic="true">{announce}</p>
      <div class="results" id="cmd-results" bind:this={scroller}>
        {#if conversing}
          <section class="card material ai" use:riseOnce={'conv'} aria-busy={busy}>
            {#each turns as t (t.id)}
              <article class="turn" aria-busy={t.status === 'stream'}>
                <p class="you">{t.q}</p>
                <div class="reply" class:streaming={t.status === 'stream'}>
                  {#if t.text}{@html md(t.text)}{:else if t.status === 'stream'}<p><span class="sr">Answering…</span></p>{/if}
                </div>
                {#if t.status === 'stopped'}<p class="note"><Icon name="stop" size={11} /> Stopped</p>{/if}
                {#if t.error}<p class="err"><Icon name="warning" size={15} stroke={2.2} />{t.error}</p>{/if}
                {#if t.actions.length}<ProposalChips actions={t.actions} bind:status={t.chip} />{/if}
              </article>
            {/each}
            <footer class="ai-foot">
              {#if busy}
                <button class="pillbtn stop" onclick={stop}><Icon name="stop" size={12} /> Stop</button>
              {:else}
                <button class="pillbtn" onclick={() => openChat(last?.q ?? '')}><Icon name="assistant" size={15} stroke={2} /> Continue in Assistant</button>
                <button class="pillbtn ghost" onclick={newQuestion}><Icon name="plus" size={14} stroke={2.2} /> New</button>
              {/if}
            </footer>
          </section>
        {/if}

        {#if actError}<p class="err solo"><Icon name="warning" size={15} stroke={2.2} />{actError}</p>{/if}

        {#if items.length}
          <div class="card material list" role="listbox" tabindex="-1" bind:this={list} aria-label="Results" use:riseOnce={'list'}>
            {#each items as it, i (itemKey(it))}
              <button
                class="row"
                class:sel={i === sel}
                id="cmd-opt-{i}"
                role="option"
                aria-selected={i === sel}
                use:riseOnce={itemKey(it)}
                onclick={() => activate(it)}
                onpointerenter={(e) => e.pointerType === 'mouse' && (sel = i)}
              >
                {#if it.kind === 'ask'}
                  <span class="ric accent"><Icon name="sparkle" size={17} stroke={2} /></span>
                  <span class="rt">Ask Gemini “{q.trim()}”</span>
                  <Icon name="arrow-up-circle" size={20} stroke={1.8} />
                {:else if it.kind === 'chat'}
                  <span class="ric"><Icon name="assistant" size={17} stroke={2} /></span>
                  <span class="rt">Open in Assistant</span>
                  <span class="rk">Chat</span>
                {:else if it.kind === 'page'}
                  <span class="ric"><Icon name={it.r.icon} size={17} stroke={2} /></span>
                  <span class="rt">{@render hl(it.r.title, it.hits)}{#if it.r.summary}<small>{it.r.summary}</small>{/if}</span>
                  <span class="rk">{kindLabel(it)}</span>
                {:else if it.kind === 'jump'}
                  <span class="ric"><Icon name={it.j.icon} size={17} stroke={2} /></span>
                  <span class="rt">{@render hl(it.j.title, it.hits)}</span>
                  <span class="rk">Go</span>
                {:else}
                  {@const st = actState[it.a.id]}
                  <span class="ric" class:bad={it.a.dangerous}>
                    {#if st === 'run'}<Spinner size={15} />{:else if st === 'ok'}<Icon name="check" size={17} stroke={2.4} />{:else}<Icon
                        name={it.a.dangerous ? 'warning' : 'bolt'}
                        size={17}
                        stroke={2}
                      />{/if}
                  </span>
                  <span class="rt">{@render hl(it.a.title, it.hits)}</span>
                  <span class="rk">{st === 'ok' ? 'Done' : st === 'err' ? 'Failed' : 'Action'}</span>
                {/if}
              </button>
              {#if it.kind === 'action' && confirmAct?.id === it.a.id}
                {@const c = confirmAct}
                <div class="row-confirm">
                  <HoldButton label="Hold to {c.title}" icon="warning" busy={actState[c.id] === 'run'} onconfirm={() => runSpec(c, true)} />
                </div>
              {/if}
            {/each}
          </div>
          <p class="hint" aria-hidden="true">Return {items[sel]?.kind === 'ask' ? 'asks' : items[sel]?.kind === 'action' ? 'runs' : 'opens'} the highlighted row</p>
        {:else if !q.trim() && !conversing}
          {#if recentRows.length}
            <section class="sugg" use:riseOnce={'recent-items'}>
              <h3 class="t-eyebrow">Recent</h3>
              <div class="card material list">
                {#each recentRows as r (recentKey(r))}
                  {#if r.kind === 'page'}
                    <button class="row" onclick={() => openPage(r)}>
                      <span class="ric"><Icon name={r.icon} size={17} stroke={2} /></span>
                      <span class="rt">{r.title}</span>
                      <span class="rk">{r.params ? 'Go' : 'Page'}</span>
                    </button>
                  {:else}
                    {@const a = specFor(r)}
                    {@const st = actState[a.id]}
                    <button class="row" onclick={() => runSpec(a)}>
                      <span class="ric" class:bad={a.dangerous}>
                        {#if st === 'run'}<Spinner size={15} />{:else if st === 'ok'}<Icon name="check" size={17} stroke={2.4} />{:else}<Icon
                            name={a.dangerous ? 'warning' : 'bolt'}
                            size={17}
                            stroke={2}
                          />{/if}
                      </span>
                      <span class="rt">{a.title}</span>
                      <span class="rk">{st === 'ok' ? 'Done' : st === 'err' ? 'Failed' : 'Action'}</span>
                    </button>
                    {#if confirmAct?.id === a.id}
                      {@const c = confirmAct}
                      <div class="row-confirm">
                        <HoldButton label="Hold to {c.title}" icon="warning" busy={actState[c.id] === 'run'} onconfirm={() => runSpec(c, true)} />
                      </div>
                    {/if}
                  {/if}
                {/each}
              </div>
            </section>
          {/if}
          {#if recents.length}
            <section class="sugg" use:riseOnce={'recents'}>
              <header class="sh">
                <h3 class="t-eyebrow">Recent Questions</h3>
                <button class="sh-btn" onclick={clearRecents}>Clear</button>
              </header>
              <div class="card material recents">
                {#each recents as s (s)}
                  <div class="rrow">
                    <button class="rfill" onclick={() => fillRecent(s)} aria-label="Edit “{s}”">
                      <Icon name="history" size={17} stroke={1.9} />
                      <span class="rt">{s}</span>
                    </button>
                    <button class="rsend" onclick={() => submit(s)} aria-label="Ask “{s}” now">
                      <Icon name="arrow-up-circle" size={22} stroke={1.8} />
                    </button>
                  </div>
                {/each}
              </div>
            </section>
          {/if}
          <section class="sugg" use:riseOnce={'try'}>
            <h3 class="t-eyebrow">Try asking</h3>
            <div class="chips">
              {#each suggestions.filter((s) => !recents.includes(s)).slice(0, recents.length || recentRows.length ? 4 : 5) as s (s)}
                <button class="chip ghost" onclick={() => submit(s)}><Icon name="sparkle" size={13} stroke={2} />{s}</button>
              {/each}
            </div>
          </section>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .cmd {
    position: fixed;
    inset: 0;
    z-index: var(--z-command);
  }
  .scrim {
    position: absolute;
    inset: 0;
    width: 100%;
    background: var(--scrim);
    -webkit-backdrop-filter: blur(18px) saturate(1.4);
    backdrop-filter: blur(18px) saturate(1.4);
    animation: ao-fade-in var(--dur-ui) var(--ease-out);
  }
  .panel {
    position: relative;
    display: grid;
    /* minmax(0,…) so a long answer can't widen the track and push Cancel off-screen */
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    width: 100%;
    box-sizing: border-box;
    padding: calc(var(--safe-top) + 10px) var(--margin-r) 0 var(--margin);
    max-width: 640px;
    margin: 0 auto;
    animation: drop var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  :global(html[data-iphone]) .scrim,
  :global(html[data-iphone]) .material {
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
    background: var(--surface-2);
  }
  :global(html[data-iphone]) .scrim {
    background: var(--bg-grouped);
  }
  :global(html[data-iphone]) .panel {
    animation-name: ao-fade-in;
  }
  :global(html[data-iphone]) .closing .panel {
    animation-name: fade-out;
  }
  .closing .panel {
    animation: lift-out 180ms var(--ease-exit) both;
  }
  .closing .scrim {
    animation: fade-out 180ms var(--ease-exit) both;
  }
  @keyframes drop {
    from {
      opacity: 0;
      transform: translateY(calc(-24px * var(--dur-move))) scale(calc(1 - 0.03 * var(--dur-move)));
    }
  }
  @keyframes lift-out {
    to {
      opacity: 0;
      transform: translateY(calc(-12px * var(--dur-move)));
    }
  }
  @keyframes fade-out {
    to {
      opacity: 0;
    }
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    height: 52px;
    padding: 0 4px 0 14px;
    border-radius: 16px;
    box-shadow: var(--shadow-float);
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .bar.listening {
    box-shadow:
      var(--shadow-float),
      0 0 0 2px var(--accent);
  }
  .lead {
    display: grid;
    place-items: center;
    color: var(--accent);
    width: 22px;
    margin-right: 6px;
  }
  .lead.busy {
    animation: ao-pulse 1.2s var(--ease-in-out) infinite;
  }
  .bar input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    outline: 0;
    background: none;
    color: var(--label);
    font-size: 18px;
    text-overflow: ellipsis;
  }
  .bar input::placeholder {
    color: var(--label-3);
  }
  /* 44×44 hit area around a 20px glyph */
  .clr {
    width: 44px;
    height: 44px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
  }
  .clr-dot {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--label-3);
    color: var(--bg);
  }
  .clr:active .clr-dot {
    background: var(--label-2);
  }
  .fbtn {
    width: 44px;
    height: 44px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--label-2);
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .fbtn:active {
    transform: scale(0.9);
  }
  .fbtn.send {
    color: var(--accent);
  }
  .stop-dot {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--label);
    color: var(--bg);
  }
  .fbtn.mic.on {
    color: var(--on-accent);
  }
  .fbtn.mic.on :global(svg) {
    padding: 6px;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: var(--accent);
    animation: ao-pulse 1.2s var(--ease-in-out) infinite;
  }
  .cancel {
    flex-shrink: 0;
    white-space: nowrap;
    color: var(--accent);
    font-size: var(--fs-body);
    height: 44px;
  }
  .results {
    grid-column: 1 / -1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-height: calc(100dvh - var(--safe-top) - 90px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding-bottom: 24px;
  }
  .card {
    border-radius: 18px;
    box-shadow: var(--shadow-float);
    overflow: hidden;
    flex-shrink: 0;
    min-width: 0;
  }
  :global(.rise) {
    animation: ao-rise-in 300ms var(--ease-out) both;
  }
  .ai {
    padding: 14px 16px 10px;
  }
  .turn + .turn {
    margin-top: 14px;
    padding-top: 14px;
    border-top: 0.5px solid var(--separator);
  }
  .you {
    display: inline-block;
    max-width: 100%;
    margin-bottom: 8px;
    padding: 5px 12px;
    border-radius: 14px;
    background: var(--fill);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    overflow-wrap: anywhere;
  }
  .reply {
    font-size: var(--fs-body);
    line-height: 1.45;
    color: var(--label);
    min-height: 1.45em;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .reply :global(pre),
  .reply :global(code) {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .reply :global(p + p),
  .reply :global(ul),
  .reply :global(ol) {
    margin-top: 0.6em;
  }
  .reply :global(strong) {
    font-weight: var(--w-semibold);
  }
  /* blinking caret at the end of the text while tokens arrive */
  .reply.streaming > :global(:last-child)::after {
    content: '';
    display: inline-block;
    width: 0.5em;
    height: 1.05em;
    margin-left: 3px;
    vertical-align: -0.15em;
    border-radius: 2px;
    background: var(--accent);
    animation: caret 1s steps(2, jump-none) infinite;
  }
  @keyframes caret {
    50% {
      opacity: 0.15;
    }
  }
  :global([data-motion='reduce']) .reply.streaming > :global(:last-child)::after {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .reply.streaming > :global(:last-child)::after {
      animation: none;
    }
    .lead.busy,
    .fbtn.mic.on :global(svg) {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .lead.busy,
  :global([data-motion='reduce']) .fbtn.mic.on :global(svg) {
    animation: none;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .note {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-top: 6px;
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }
  .err {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--warn);
    font-size: var(--fs-subhead);
    margin-top: 6px;
  }
  .err.solo {
    margin: 0 4px;
  }
  .ai-foot {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 12px;
  }
  .pillbtn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .pillbtn:active {
    transform: scale(0.95);
  }
  .pillbtn.ghost {
    background: var(--fill);
    color: var(--label);
  }
  .pillbtn.stop {
    background: var(--fill);
    color: var(--label);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }
  .sugg {
    padding: 6px 2px 0;
  }
  .sh {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .sh-btn {
    min-height: 44px;
    padding: 0 4px;
    margin: -10px 0;
    color: var(--accent);
    font-size: var(--fs-subhead);
  }
  .recents {
    margin-top: 6px;
  }
  .rrow {
    display: flex;
    align-items: center;
  }
  .rrow + .rrow {
    border-top: 0.5px solid var(--separator);
  }
  .rfill {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 48px;
    padding: 0 4px 0 16px;
    text-align: left;
    color: var(--label-3);
  }
  .rfill:active,
  .rsend:active {
    background: var(--fill);
  }
  .rsend {
    width: 48px;
    height: 48px;
    display: grid;
    place-items: center;
    color: var(--accent);
    flex-shrink: 0;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    font-size: var(--fs-subhead);
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .chip:active {
    transform: scale(0.95);
  }
  .chip.ghost {
    background: var(--material-solid);
    color: var(--label);
    box-shadow: inset 0 0 0 0.5px var(--hairline);
  }
  .chip.ghost :global(svg) {
    color: var(--accent);
  }
  .row {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 50px;
    padding: 0 16px;
    text-align: left;
    color: var(--label-3);
  }
  .row + .row {
    border-top: 0.5px solid var(--separator);
  }
  .row:active {
    background: var(--fill);
  }
  .row.sel {
    background: var(--fill-2);
  }
  .ric {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label-2);
    flex-shrink: 0;
  }
  .ric.accent {
    background: var(--accent);
    color: var(--on-accent);
  }
  .ric.bad {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .rt {
    flex: 1;
    min-width: 0;
    color: var(--label);
    font-size: var(--fs-body);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rt small {
    display: block;
    color: var(--label-3);
    font-size: var(--fs-footnote);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rt :global(b) {
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .rk {
    font-size: var(--fs-footnote);
  }
  .row-confirm {
    padding: 4px 16px 14px;
    animation: ao-rise-in 260ms var(--ease-out) both;
  }
  .hint {
    padding: 0 6px;
    color: var(--label-3);
    font-size: var(--fs-caption);
    text-align: center;
  }
  @media (hover: none) {
    .hint {
      display: none;
    }
  }
</style>
