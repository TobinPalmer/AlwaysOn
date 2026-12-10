<!--
  Spotlight-style command bar (mounted once in App; open with overlays.openCommand(), pull down on a
  tab root's large title, or long-press the tab bar).
  Type to jump anywhere (fuzzy match over every page, deep links and quick actions; ↑/↓ + return);
  return on the "Ask" row sends natural language to /ai/command, which runs safe actions and
  proposes the rest as chips (dangerous ones need a hold). "Open in Assistant" continues in chat.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import { overlays } from '$lib/core/overlays.svelte';
  import { command, type ProposedAction } from '$lib/core/ai';
  import { listActions, runAction } from '$lib/core/actions';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { portal } from '$lib/core/motion';
  import { md } from '$lib/core/md';
  import { rank, highlight } from '$lib/core/fuzzy';
  import { ROUTES, GROUPS, type RouteDef } from '$lib/router/routes';
  import { nav } from '$lib/router/router.svelte';
  import type { ActionSpec } from '$lib/types/core';
  import type { IconName } from './icons';
  import Icon from './Icon.svelte';
  import Spinner from './Spinner.svelte';
  import HoldButton from './HoldButton.svelte';
  import ProposalChips from './ProposalChips.svelte';

  const RECENTS_KEY = 'ao.cmd-recents';
  const SUGGESTIONS = ["What's using my CPU?", 'Lock my PC', 'Pause the miner', 'Turn the volume down', 'Any updates pending?'];

  /** deep links into pages (tab roots take params too) */
  interface Jump {
    title: string;
    icon: IconName;
    path: string;
    params?: Record<string, string>;
    keywords?: string;
    cap?: string;
  }
  const JUMPS: Jump[] = [
    { title: 'Choose Mining Coins', icon: 'coin', path: 'miner', params: { sheet: 'coins' }, keywords: 'coin pearl monero ergo switch', cap: 'miner' },
    { title: 'Chat History', icon: 'history', path: 'assistant', params: { threads: '1' }, keywords: 'threads conversations' },
    { title: 'Choose AI Model', icon: 'sparkle', path: 'assistant', params: { sheet: 'model' }, keywords: 'gemini claude model' },
  ];

  type Item =
    | { kind: 'ask' }
    | { kind: 'chat' }
    | { kind: 'page'; r: RouteDef; hits: number[] }
    | { kind: 'jump'; j: Jump; hits: number[] }
    | { kind: 'action'; a: ActionSpec; hits: number[] };

  let q = $state('');
  let input = $state<HTMLInputElement>();
  let list = $state<HTMLElement>();
  let specs = $state<ActionSpec[]>([]);
  let busy = $state(false);
  let reply = $state<string | null>(null);
  let proposed = $state<ProposedAction[]>([]);
  let chipState = $state<Record<string, 'ok' | 'err' | 'run'>>({});
  let actState = $state<Record<string, 'ok' | 'err' | 'run'>>({});
  let confirmAct = $state<ActionSpec | null>(null);
  let error = $state<string | null>(null);
  let recents = $state<string[]>(load());
  let sel = $state(0);
  let ctrl: AbortController | null = null;
  let closing = $state(false);

  function load(): string[] {
    try {
      return JSON.parse(localStorage.getItem(RECENTS_KEY) || '[]');
    } catch {
      return [];
    }
  }

  const isOpen = $derived(overlays.command.open);
  $effect(() => {
    if (isOpen) {
      closing = false;
      q = overlays.command.query;
      reply = null;
      proposed = [];
      error = null;
      chipState = {};
      actState = {};
      confirmAct = null;
      sel = 0;
      tick().then(() => input?.focus());
      listActions()
        .then((a) => (specs = [...new Map(a.map((s) => [s.id, s])).values()]))
        .catch(() => {});
    }
  });

  function close() {
    ctrl?.abort();
    closing = true;
    input?.blur();
    setTimeout(() => {
      overlays.closeCommand();
      closing = false;
    }, 180);
  }

  const allowed = (cap?: string) => !cap || !caps.known || caps.has(cap);
  const groupTitle = (g?: string) => GROUPS.find((x) => x.id === g)?.title;

  const items = $derived.by((): Item[] => {
    const n = q.trim();
    if (!n) return [];
    const pages = rank(
      ROUTES.filter((r) => !r.public && r.path !== '404' && allowed(r.cap)),
      n,
      (r) => [r.title, r.summary, r.path.replace(/\//g, ' '), groupTitle(r.group)],
      6,
    );
    const jumps = rank(JUMPS.filter((j) => allowed(j.cap)), n, (j) => [j.title, j.keywords], 2);
    const acts = rank(
      specs.filter((a) => !a.args || Object.keys(a.args).length === 0),
      n,
      (a) => [a.title, a.id.replace(/[._]/g, ' ')],
      4,
    );
    // pages and deep links interleave by score; actions after
    const navItems = [...pages.map((p) => ({ s: p.score, it: { kind: 'page', r: p.item, hits: p.hits } as Item })), ...jumps.map((j) => ({ s: j.score, it: { kind: 'jump', j: j.item, hits: j.hits } as Item }))]
      .sort((a, b) => b.s - a.s)
      .map((x) => x.it);
    const strong = navItems.length > 0 && (pages[0]?.score ?? 0) >= 85;
    const ask: Item[] = [{ kind: 'ask' }, { kind: 'chat' }];
    const actItems = acts.map((a) => ({ kind: 'action', a: a.item, hits: a.hits }) as Item);
    // a strong page match ("proc", "sett") goes first so return jumps straight there
    return strong ? [...navItems, ...actItems, ...ask] : [...ask, ...navItems, ...actItems];
  });

  // keep the selection on the first row as the query changes
  $effect(() => {
    void q;
    sel = 0;
  });

  async function submit(text = q) {
    const t = text.trim();
    if (!t || busy) return;
    q = t;
    haptic('tick');
    recents = [t, ...recents.filter((r) => r !== t)].slice(0, 5);
    try {
      localStorage.setItem(RECENTS_KEY, JSON.stringify(recents));
    } catch {
      /* ignore */
    }
    busy = true;
    reply = null;
    proposed = [];
    chipState = {};
    error = null;
    ctrl?.abort();
    ctrl = new AbortController();
    try {
      const r = await command(t, ctrl.signal);
      reply = r.reply ?? null;
      // already-executed safe actions show as completed chips ahead of the ones needing a tap
      proposed = [...r.ran.map((x) => ({ id: x.id, action: '', title: x.title ?? 'Done', proposal_id: x.id })), ...r.actions];
      for (const ran of r.ran) chipState[ran.id] = ran.ok ? 'ok' : 'err';
      haptic(r.actions.length ? 'light' : 'success');
    } catch (e) {
      if (!ctrl.signal.aborted) error = (e as Error).message || 'The assistant is unavailable.';
    } finally {
      busy = false;
    }
  }

  async function runSpec(a: ActionSpec, confirmed = false) {
    if (a.dangerous && !confirmed) {
      confirmAct = confirmAct?.id === a.id ? null : a;
      haptic(confirmAct ? 'warning' : 'tick');
      return;
    }
    actState[a.id] = 'run';
    try {
      await runAction(a.id, {}, { silent: true });
      actState[a.id] = 'ok';
      confirmAct = null;
      haptic('success');
    } catch (e) {
      actState[a.id] = 'err';
      haptic('error');
      error = (e as Error).message;
    }
  }

  function go(path: string, params?: Record<string, string>) {
    haptic('tick');
    close();
    setTimeout(() => nav.push(path, params), 120);
  }

  function openChat(text = q) {
    const t = text.trim();
    if (!t) return;
    go('assistant', { ask: t });
  }

  function activate(it: Item) {
    if (it.kind === 'ask') void submit();
    else if (it.kind === 'chat') openChat();
    else if (it.kind === 'page') go(it.r.path);
    else if (it.kind === 'jump') go(it.j.path, it.j.params);
    else void runSpec(it.a);
  }

  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (!items.length || reply || busy) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      haptic('select');
      tick().then(() => list?.querySelector<HTMLElement>('.row.sel')?.scrollIntoView({ block: 'nearest' }));
    }
  }

  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    const it = items[sel];
    if (it && !reply && !busy) activate(it);
    else void submit();
  }

  const kindLabel = (it: Item) => (it.kind === 'page' ? (it.r.tab ? 'Tab' : (groupTitle(it.r.group) ?? 'Page')) : it.kind === 'jump' ? 'Go' : 'Action');
</script>

{#snippet hl(text: string, hits: number[])}
  {#each highlight(text, hits) as run, i (i)}{#if run.on}<b>{run.t}</b>{:else}{run.t}{/if}{/each}
{/snippet}

{#if isOpen}
  <div class="cmd" class:closing use:portal role="dialog" aria-modal="true" aria-label="Command" tabindex="-1" onkeydown={key}>
    <button class="scrim" aria-label="Close" onclick={close}></button>
    <div class="panel">
      <form class="bar material" onsubmit={onSubmit}>
        <span class="lead">
          {#if busy}<Spinner size={18} />{:else}<Icon name="sparkle" size={20} stroke={2} />{/if}
        </span>
        <input
          bind:this={input}
          bind:value={q}
          placeholder="Ask, search or jump anywhere"
          enterkeyhint="go"
          autocomplete="off"
          autocapitalize="sentences"
          spellcheck="false"
          aria-label="Command"
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls="cmd-results"
          aria-activedescendant={items.length && !reply ? `cmd-opt-${sel}` : undefined}
        />
        {#if q}
          <button type="button" class="clr" aria-label="Clear" onclick={() => { q = ''; reply = null; proposed = []; error = null; input?.focus(); }}>
            <Icon name="close" size={11} stroke={3} />
          </button>
        {/if}
      </form>
      <button class="cancel" onclick={close}>Cancel</button>

      <div class="results" id="cmd-results">
        {#if reply || proposed.length || error || busy}
          <section class="card material ai">
            {#if busy && !reply}
              <div class="think"><span></span><span></span><span></span></div>
            {/if}
            {#if reply}<div class="reply">{@html md(reply)}</div>{/if}
            {#if error}<p class="err"><Icon name="warning" size={15} stroke={2.2} />{error}</p>{/if}
            <ProposalChips actions={proposed} bind:status={chipState} />
            {#if reply && !busy}
              <button class="more-chat" onclick={() => openChat()}>
                <Icon name="assistant" size={15} stroke={2} /> Continue in Assistant
              </button>
            {/if}
          </section>
        {/if}

        {#if items.length && !reply && !busy}
          <div class="card material list" role="listbox" tabindex="-1" bind:this={list} aria-label="Results">
            {#each items as it, i (it.kind === 'page' ? 'p:' + it.r.path : it.kind === 'jump' ? 'j:' + it.j.title : it.kind === 'action' ? 'a:' + it.a.id : it.kind)}
              <button
                class="row"
                class:sel={i === sel}
                id="cmd-opt-{i}"
                role="option"
                aria-selected={i === sel}
                style="animation-delay:{Math.min(i, 8) * 22}ms"
                onclick={() => activate(it)}
                onpointerenter={(e) => e.pointerType === 'mouse' && (sel = i)}
              >
                {#if it.kind === 'ask'}
                  <span class="ric accent"><Icon name="sparkle" size={17} stroke={2} /></span>
                  <span class="rt">Ask “{q.trim()}”</span>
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
        {:else if !q.trim()}
          <section class="sugg">
            <h3 class="t-eyebrow">{recents.length ? 'Recent' : 'Try'}</h3>
            <div class="chips">
              {#each recents.length ? recents : SUGGESTIONS as s (s)}
                <button class="chip ghost" onclick={() => submit(s)}>{s}</button>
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
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 12px;
    padding: calc(var(--safe-top) + 10px) var(--margin-r) 0 var(--margin);
    max-width: 640px;
    margin: 0 auto;
    animation: drop var(--dur-spring-snappy) var(--spring-snappy) both;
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
    gap: 8px;
    height: 50px;
    padding: 0 10px 0 14px;
    border-radius: 16px;
    box-shadow: var(--shadow-float);
  }
  .lead {
    display: grid;
    place-items: center;
    color: var(--accent);
    width: 22px;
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
  }
  .bar input::placeholder {
    color: var(--label-3);
  }
  .clr {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--label-3);
    color: var(--bg);
  }
  .cancel {
    color: var(--accent);
    font-size: var(--fs-body);
    height: 44px;
  }
  .results {
    grid-column: 1 / -1;
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-height: calc(100dvh - var(--safe-top) - 90px);
    overflow-y: auto;
    padding-bottom: 24px;
  }
  .card {
    border-radius: 18px;
    box-shadow: var(--shadow-float);
    overflow: hidden;
    animation: ao-rise-in 360ms var(--ease-out) both;
  }
  .ai {
    padding: 14px 16px;
  }
  .reply {
    font-size: var(--fs-body);
    line-height: 1.45;
  }
  .reply :global(p + p) {
    margin-top: 0.6em;
  }
  .reply :global(strong) {
    font-weight: var(--w-semibold);
  }
  .think {
    display: flex;
    gap: 5px;
    padding: 6px 0;
  }
  .think span {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--label-3);
    animation: ao-pulse 1.1s var(--ease-in-out) infinite;
  }
  .think span:nth-child(2) { animation-delay: 0.15s; }
  .think span:nth-child(3) { animation-delay: 0.3s; }
  .err {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--warn);
    font-size: var(--fs-subhead);
    margin-top: 6px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 12px;
  }
  .sugg .chips {
    margin-top: 8px;
  }
  .sugg {
    padding: 10px 2px;
    animation: ao-fade-in 300ms var(--ease-out) 80ms both;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    transition: transform var(--dur-spring-press) var(--spring-press), background-color var(--dur-ui) var(--ease-out);
  }
  .chip:active {
    transform: scale(0.95);
  }
  .chip.ghost {
    background: var(--material-solid);
    color: var(--label);
    font-weight: var(--w-regular);
    box-shadow: inset 0 0 0 0.5px var(--hairline);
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
  .rt {
    flex: 1;
    min-width: 0;
    color: var(--label);
    font-size: var(--fs-body);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rk {
    font-size: var(--fs-footnote);
  }
  .more-chat {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 12px;
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    min-height: 32px;
  }
  .row {
    animation: ao-rise-in 260ms var(--ease-out) both;
  }
  .row.sel {
    background: var(--fill-2);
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
  .ric.bad {
    background: var(--bad-bg);
    color: var(--bad);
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
