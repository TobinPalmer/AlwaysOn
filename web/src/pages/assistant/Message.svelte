<!--
  One chat turn.
  You: a bubble on the right (long-press for Copy / Edit / Share). Edit turns the bubble into an inline
  editor (Cancel / Send) and re-asks from there; edited bubbles say "Edited".
  Assistant: streamed tool steps ("Reading sensors ✓ · Checking miner…", folding into one line once the
  text starts), Markdown with in-app entity links and comparison deltas, proposed actions (one card,
  or a PlanCard for multi-step replies), Command-mode results with Undo, a "Sources" footer, an action
  row (‹ 2/3 › versions, copy, speak, regenerate, share, model · time) and follow-up chips.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import BubbleMenu from './BubbleMenu.svelte';
  import ReplyWidget from './ReplyWidget.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import type { TabId } from '$lib/router/routes';
  import { renderMarkdown, plainText } from './md';
  import { chat, type Msg, type Attachment } from './store.svelte.js';
  import ProposalCard, { undoClock, undoLeft } from './ProposalCard.svelte';
  import UndoPill from './UndoPill.svelte';
  import PlanCard from './PlanCard.svelte';
  import Steps from './Steps.svelte';
  import { nickname, secs, tok } from './models';
  import { poolLabel, poolOfModel } from './usage';
  import { tick } from 'svelte';

  interface Props {
    m: Msg;
    /** last assistant message in the thread (gets Regenerate + follow-ups) */
    last?: boolean;
    modelName?: (id: string | undefined) => string;
    /** @deprecated Edit now happens in place (chat.editMessage); kept so older callers still type-check */
    onedit?: (m: Msg) => void;
    /** open an attachment in the viewer */
    onimage?: (src: string, name?: string) => void;
    /** a follow-up chip was tapped ("Schedule Silent at night", "Undo") */
    onfollowup?: (text: string) => void;
    /** "Used N memories" was tapped: open the memory sheet filtered to these ids (Edit/Forget there) */
    onmemories?: (ids: string[]) => void;
    /** Auto routing is on: name the model that answered and why on the action row */
    auto?: boolean;
  }
  let { m, last = false, modelName = (id) => id ?? 'Assistant', onimage, onfollowup, onmemories, auto = false }: Props = $props();

  const typing = $derived(chat.isTyping(m));
  const shown = $derived(chat.display(m));
  const html = $derived(m.role === 'assistant' ? renderMarkdown(shown, { entities: true }) : '');
  const thinking = $derived(m.role === 'assistant' && (m.status === 'pending' || (typing && !shown)));
  const settled = $derived(m.role === 'assistant' && !typing && !thinking && m.status !== 'pending');
  const plan = $derived((m.props?.length ?? 0) >= 2);
  const versions = $derived(chat.variantCount(m));
  const version = $derived(chat.variantIndex(m));
  let details = $state(false);

  // The top bar already names the current model, so the action row only does when this reply came
  // from a different one (an older reply, a per-chat override, Auto picking Pro…). Command is always
  // labelled. The model always stays in the details sheet.
  const showModel = $derived(m.mode === 'command' || (!!m.model && (auto || modelName(m.model) !== modelName(undefined))));
  // "Answered by Flash because it was a short question" → "short question"; "…: live-data lookup, no deep
  // reasoning needed" → "live data". A short form that always fits the action row ("Flash · live data")
  // and never ellipsizes; the full sentence, model, tokens and quota pool are one tap away (details).
  function shortReason(r: string | undefined): string {
    if (!r) return '';
    let s = r.replace(/^.*?(?:\bbecause\b|:)\s*/i, '');
    s = s.replace(/^(?:it was|it's|it is|it has|this was|this is|there was|there is)\s+/i, '').replace(/^(?:an?|the)\s+/i, '');
    s = s.split(/[,;—–(.]/)[0].trim().replace(/-/g, ' ');
    s = s.replace(/\s+(?:lookup|request|query|task|needed)$/i, '');
    let words = s.split(/\s+/).filter(Boolean).slice(0, 3);
    while (words.length > 1 && words.join(' ').length > 18) words = words.slice(0, -1);
    return words.join(' ');
  }
  const why = $derived(auto && m.mode !== 'command' ? shortReason(m.routeReason) : '');
  const hasDetails = $derived(!!(m.stats || m.routeReason || m.model));
  let usedOpen = $state(false);

  function regen() {
    haptic('light');
    void chat.regenerate(m.id);
  }
  async function forget(id: string) {
    haptic('light');
    try {
      await chat.forgetMemory(m, id);
      toast.success('Forgotten', { duration: 1600 });
    } catch {
      toast.error('Couldn’t forget that — try again');
    }
  }

  // follow-up chips: fade the leading edge only once scrolled, the trailing edge until the end
  let fuStart = $state(false);
  let fuEnd = $state(true);
  function fuScroll(e: Event) {
    const el = e.currentTarget as HTMLElement;
    fuStart = el.scrollLeft > 4;
    fuEnd = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
  }
  function fuMeasure(el: HTMLElement) {
    const update = () => {
      fuStart = el.scrollLeft > 4;
      fuEnd = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return { destroy: () => ro.disconnect() };
  }

  async function copyText(text: string, label = 'Copied') {
    try {
      await navigator.clipboard.writeText(text);
      haptic('success');
      toast.success(label, { duration: 1600 });
    } catch {
      toast.error('Couldn’t copy on this device');
    }
  }

  async function share() {
    haptic('light');
    const text = plainText(m.text);
    if (navigator.share) {
      try {
        await navigator.share({ text });
        return;
      } catch (e) {
        if ((e as DOMException).name === 'AbortError') return;
      }
    }
    void copyText(text, 'Copied — paste it anywhere');
  }

  // entity deep links (real <a href> from md.ts) + copy buttons in code blocks (real <button>s): each
  // element gets its own listener, so keyboard activation (Enter / Space) works natively and screen
  // readers announce them as links / buttons
  function openEntity(e: MouseEvent) {
    const ent = e.currentTarget as HTMLAnchorElement;
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    haptic('tick');
    const route = ent.dataset.route ?? '';
    if (ent.dataset.tab !== undefined) nav.tab(route as TabId);
    else {
      let params: Record<string, string> = {};
      try {
        params = ent.dataset.params ? JSON.parse(ent.dataset.params) : {};
      } catch {
        /* ignore */
      }
      nav.push(route, params);
    }
  }
  function mdWire(node: HTMLElement, _html: string) {
    const wire = () => {
      for (const a of node.querySelectorAll<HTMLAnchorElement>('a.md-ent:not([data-wired])')) {
        a.dataset.wired = '';
        a.addEventListener('click', openEntity);
      }
      for (const b of node.querySelectorAll<HTMLButtonElement>('[data-md-copy]:not([data-wired])')) {
        b.dataset.wired = '';
        b.addEventListener('click', copyCode);
      }
    };
    wire();
    return { update: () => queueMicrotask(wire) };
  }
  function copyCode(e: MouseEvent) {
    const btn = e.currentTarget as HTMLButtonElement;
    const code = btn.closest('.md-code')?.querySelector('code')?.textContent ?? '';
    void navigator.clipboard?.writeText(code).then(
      () => {
        haptic('success');
        btn.textContent = 'Copied';
        btn.classList.add('done');
        setTimeout(() => {
          btn.textContent = 'Copy';
          btn.classList.remove('done');
        }, 1600);
      },
      () => toast.error('Couldn’t copy on this device'),
    );
  }

  // ---------------------------------------------------------------- edit in place (your messages)
  let editing = $state(false);
  let draft = $state('');
  let ta = $state<HTMLTextAreaElement | null>(null);

  function grow() {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`;
  }
  async function startEdit() {
    draft = m.text;
    editing = true;
    await tick();
    grow();
    ta?.focus();
    ta?.setSelectionRange(draft.length, draft.length);
  }
  function cancelEdit() {
    haptic('tick');
    editing = false;
  }
  const canSend = $derived(!!draft.trim() && draft.trim() !== m.text.trim() && !chat.busy);
  function submitEdit() {
    if (!canSend) return;
    editing = false;
    void chat.editMessage(m, draft);
  }
  function editKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancelEdit();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || (!e.shiftKey && !('ontouchstart' in window)))) {
      e.preventDefault();
      submitEdit();
    }
  }

  const userMenu = $derived([
    { label: 'Copy', icon: 'copy' as const, run: () => copyText(m.text) },
    ...(m.text && !chat.busy ? [{ label: 'Edit', icon: 'edit' as const, run: startEdit }] : []),
    { label: 'Share', icon: 'share' as const, run: share },
  ]);

  // ---------------------------------------------------------------- attachments
  const CTX_ICON: Record<string, IconName> = { processes: 'activity', events: 'warning', file: 'file', clipboard: 'clipboard' };
  const attLabel = (a: Attachment) =>
    a.kind === 'screen' ? 'Screen' : a.kind === 'camera' ? 'PC camera' : a.kind === 'context' ? (a.ctx?.summary ?? a.name ?? 'Context') : 'Photo';
  const attIcon = (a: Attachment): IconName =>
    a.kind === 'screen' ? 'screen' : a.kind === 'camera' ? 'camera' : a.kind === 'context' ? (CTX_ICON[a.ctx?.type ?? ''] ?? 'file') : 'image';

  // ---------------------------------------------------------------- Command-mode results + Undo
  const ranClock = undoClock(() => (m.ran ?? []).map((r) => (r.ok && r.undo && !r.undone ? r.done_ms : undefined)));
  const ranLeft = (i: number) => {
    const r = m.ran?.[i];
    return r && r.ok && r.undo && !r.undone ? undoLeft(r.done_ms, ranClock.now) : 0;
  };
  let ranUndoing = $state<number | null>(null);
  async function undoRan(i: number) {
    haptic('medium');
    ranUndoing = i;
    try {
      await chat.undoRan(m, i);
    } catch {
      toast.error('Couldn’t undo that');
    } finally {
      ranUndoing = null;
    }
  }
  async function undoProp(p: NonNullable<Msg['props']>[number]) {
    try {
      await chat.undoProp(m, p);
    } catch {
      toast.error('Couldn’t undo that');
    }
  }

  // ---------------------------------------------------------------- sources footer
  const SRC: Record<string, [string, IconName]> = {
    sensors: ['Sensors', 'thermometer'],
    system: ['System', 'cpu'],
    miner: ['Miner', 'miner'],
    updates: ['Updates', 'package'],
    packages: ['Updates', 'package'],
    processes: ['Processes', 'activity'],
    weather: ['Weather', 'cloud-sun'],
    calendar: ['Calendar', 'calendar'],
    screen: ['Screen', 'screen'],
    camera: ['Camera', 'camera'],
    media: ['Now Playing', 'music'],
    network: ['Network', 'network'],
    battery: ['Battery', 'battery'],
    fans: ['Fans', 'fan'],
    perf: ['Performance', 'gauge'],
    events: ['Event log', 'warning'],
    files: ['Files', 'folder'],
    clipboard: ['Clipboard', 'clipboard'],
    memory: ['Memory', 'memory'],
    web: ['Web', 'globe'],
  };
  const sources = $derived(
    [...new Set(m.sources ?? [])].map((s) => SRC[s.toLowerCase()] ?? ([s.charAt(0).toUpperCase() + s.slice(1), 'info'] as [string, IconName])),
  );
</script>

{#if m.role === 'user'}
  <div class="row user">
    {#if m.atts?.length}
      <div class="atts">
        {#each m.atts as a (a.id)}
          {#if a.kind === 'context'}
            <span class="ctx"><Icon name={attIcon(a)} size={15} stroke={2.1} /><span>{attLabel(a)}</span></span>
          {:else if a.thumb}
            <button class="thumb" onclick={() => onimage?.(a.data ?? a.thumb!, a.name ?? attLabel(a))} aria-label="View {attLabel(a)}">
              <img src={a.thumb} alt={attLabel(a)} />
              {#if a.kind !== 'image'}<span class="tag"><Icon name={attIcon(a)} size={11} stroke={2.4} />{attLabel(a)}</span>{/if}
            </button>
          {:else}
            <span class="thumb empty"><Icon name={attIcon(a)} size={20} /><span>{attLabel(a)}</span></span>
          {/if}
        {/each}
      </div>
    {/if}
    {#if editing}
      <div class="editor">
        <textarea
          bind:this={ta}
          bind:value={draft}
          oninput={grow}
          onkeydown={editKey}
          rows="1"
          enterkeyhint="send"
          aria-label="Edit your message"
        ></textarea>
        <div class="ebar">
          <span class="ehint">Asks again from here</span>
          <Button variant="gray" size="sm" onclick={cancelEdit}>Cancel</Button>
          <Button variant="filled" size="sm" icon="arrow-up" haptic="medium" disabled={!canSend} onclick={submitEdit}>Send</Button>
        </div>
      </div>
    {:else if m.text}
      <BubbleMenu items={userMenu} label="Your message" radius="21px 21px 7px 21px">
        <div class="bubble selectable" class:cmd={m.mode === 'command'}>
          {#if m.mode === 'command'}<Icon name="command" size={14} stroke={2.2} />{/if}{m.text}
        </div>
      </BubbleMenu>
      {#if m.edited}<span class="edited">Edited</span>{/if}
    {/if}
  </div>
{:else}
  <article class="row bot" aria-busy={typing || thinking} aria-label="Assistant reply">
    {#if thinking || m.steps?.length}
      <div class="steps-wrap" class:gap={!!shown}>
        <Steps steps={m.steps ?? []} collapsed={!!shown || settled} command={m.mode === 'command'} />
      </div>
    {/if}

    {#if shown}
      <div class="md selectable" class:typing use:mdWire={html}>{@html html}</div>
    {/if}

    {#if m.ran?.length}
      <ul class="ran">
        {#each m.ran as r, i (i)}
          {@const left = ranLeft(i)}
          {@const shot = !r.undone ? (r.image ?? r.thumb) : undefined}
          <li class:with-shot={!!shot}>
            <div class="ran-row">
              <span class="pill" class:bad={!r.ok} class:undone={r.undone}>
                <Icon name={r.undone ? 'history' : r.ok ? 'check-circle' : 'error'} size={16} stroke={2.2} />{r.title}{r.undone ? ' · Undone' : r.ok ? '' : ' failed'}
              </span>
              {#if left > 0 || ranUndoing === i}
                <UndoPill left={left} busy={ranUndoing === i} onclick={() => undoRan(i)} />
              {/if}
            </div>
            {#if shot}
              <button
                type="button"
                class="ran-shot tap"
                aria-label="Open captured image: {r.title}"
                onclick={() => {
                  haptic('light');
                  onimage?.(shot, r.title);
                }}
              >
                <img src={shot} alt={r.title} />
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if m.props?.length && !typing}
      {#if plan}
        <PlanCard {m} {onimage} />
      {:else}
        {#each m.props as p (p.id)}
          <ProposalCard {p} {onimage} onrun={() => chat.runProp(m, p)} ondismiss={() => chat.dismissProp(p)} onundo={() => undoProp(p)} />
        {/each}
      {/if}
    {/if}

    {#if m.status === 'error'}
      <div class="error" role="alert">
        <Icon name="warning" size={16} stroke={2.2} />
        <span>{m.error ?? 'Something went wrong.'}</span>
        {#if last}<Button variant="tinted" size="sm" icon="refresh" onclick={regen}>Retry</Button>{/if}
      </div>
    {/if}

    {#if settled && m.widgets?.length && m.status !== 'error'}
      <div class="widgets">
        {#each m.widgets as w, i (i)}
          <ReplyWidget {w} />
        {/each}
      </div>
    {/if}

    {#if settled && m.memory?.length}
      <ul class="mems" aria-label="Saved to memory">
        {#each m.memory as n (n.id)}
          <li class="mem" class:gone={n.undone}>
            <Icon name="memory" size={15} stroke={2.2} />
            <span class="mtxt">{#if n.undone}Forgotten{:else}<b>Remembered:</b> {n.text}{/if}</span>
            {#if !n.undone}
              <button class="mundo" onclick={() => forget(n.id)} aria-label="Undo: forget “{n.text}”">Undo</button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if settled && (sources.length || m.memoriesUsed?.length) && m.status !== 'error'}
      <div class="sources" aria-label="Sources: {sources.map((s) => s[0]).join(', ')}{m.memoriesUsed?.length ? `, ${m.memoriesUsed.length} memories` : ''}">
        {#if sources.length}<span class="slbl">Sources</span>{/if}
        {#each sources as [label, icon], i (label)}
          {#if i}<span class="dot" aria-hidden="true">·</span>{/if}
          <span class="src"><Icon name={icon} size={12} stroke={2.2} />{label}</span>
        {/each}
        {#if m.memoriesUsed?.length}
          {#if sources.length}<span class="dot" aria-hidden="true">·</span>{/if}
          <button
            class="used"
            onclick={() => {
              haptic('tick');
              if (onmemories) onmemories(m.memoriesUsed?.map((u) => u.id) ?? []);
              else usedOpen = !usedOpen;
            }}
            aria-expanded={onmemories ? undefined : usedOpen}
            aria-haspopup={onmemories ? 'dialog' : undefined}
          >
            <Icon name="memory" size={12} stroke={2.2} />Used {m.memoriesUsed.length} {m.memoriesUsed.length === 1 ? 'memory' : 'memories'}
          </button>
        {/if}
      </div>
      {#if usedOpen && m.memoriesUsed?.length}
        <ul class="usedlist">
          {#each m.memoriesUsed as u (u.id)}<li>{u.text}</li>{/each}
        </ul>
      {/if}
    {/if}

    {#if settled && (m.status !== 'error' || versions > 1)}
      <div class="tools">
        {#if versions > 1}
          <div class="branch" role="group" aria-label="Reply versions">
            <button class="tool narrow" onclick={() => chat.showVariant(m, version - 1)} disabled={version <= 0 || chat.busy} aria-label="Previous version">
              <Icon name="chevron-left" size={17} stroke={2.4} />
            </button>
            <span class="bnum num" aria-live="polite" aria-label="Version {version + 1} of {versions}">{version + 1}/{versions}</span>
            <button class="tool narrow" onclick={() => chat.showVariant(m, version + 1)} disabled={version >= versions - 1 || chat.busy} aria-label="Next version">
              <Icon name="chevron-right" size={17} stroke={2.4} />
            </button>
          </div>
        {/if}
        {#if m.status === 'stopped'}<span class="stopped">Stopped</span>{/if}
        {#if m.text}
          <button class="tool" onclick={() => { haptic('light'); void copyText(m.text); }} aria-label="Copy reply"><Icon name="copy" size={18} /></button>
          <button class="tool" class:on={chat.speakingId === m.id} onclick={() => { haptic('tick'); void chat.speak(m); }} aria-label={chat.speakingId === m.id ? 'Stop reading aloud' : 'Read aloud'} aria-pressed={chat.speakingId === m.id}>
            <Icon name={chat.speakingId === m.id ? 'volume-mute' : 'volume'} size={18} />
          </button>
        {/if}
        {#if last}
          <button class="tool" onclick={regen} disabled={chat.busy} aria-label="Regenerate reply"><Icon name="refresh" size={18} /></button>
        {/if}
        {#if m.text}
          <button class="tool" onclick={share} aria-label="Share reply"><Icon name="share" size={18} /></button>
        {/if}
        {#if hasDetails}
          <button class="meta" onclick={() => { haptic('tick'); details = !details; }} aria-expanded={details} aria-label={why ? `Reply details. Answered by ${modelName(m.model)}: ${m.routeReason}` : 'Reply details'}>
            {#if m.mode === 'command'}Command{:else if showModel}{why ? nickname(modelName(m.model)) : modelName(m.model)}{#if why} · {why}{/if}{/if}{#if showModel && m.stats} · {/if}{#if m.stats}{secs(m.stats.latency_ms)}{:else if !showModel}<Icon name="info" size={16} />{/if}
          </button>
        {/if}
      </div>
      {#if details && hasDetails}
        <dl class="details">
          {#if m.mode !== 'command' && m.model}<div class="wide"><dt>Model</dt><dd>{modelName(m.model)}</dd></div>{/if}
          {#if m.routeReason}<div class="wide"><dt>Why this model</dt><dd class="why">{m.routeReason}</dd></div>{/if}
          {#if m.stats}
            <div><dt>First word</dt><dd class="num">{secs(m.stats.first_delta_ms)}</dd></div>
            <div><dt>Total</dt><dd class="num">{secs(m.stats.latency_ms)}</dd></div>
            <div><dt>Tokens</dt><dd class="num">{tok(m.stats.input)} in · {tok(m.stats.output)} out</dd></div>
            {#if m.mode !== 'command' && m.model}<div><dt>Counts against</dt><dd>{poolLabel(poolOfModel(m.model))} quota</dd></div>{/if}
            <div><dt>Session</dt><dd>{m.stats.warm ? 'Warm' : 'Cold start'}</dd></div>
          {/if}
        </dl>
      {/if}
    {/if}

    {#if last && settled && m.followups?.length && !chat.busy}
      <div class="follow" class:fs={fuStart} class:fe={fuEnd} role="group" aria-label="Suggested follow-ups" onscroll={fuScroll} use:fuMeasure>
        {#each m.followups as f, i (f)}
          <button class="fu" style="animation-delay:{i * 50}ms" onclick={() => { haptic('tick'); onfollowup?.(f); }}>
            {#if /^undo\b/i.test(f)}<Icon name="history" size={14} stroke={2.2} />{/if}{f}
          </button>
        {/each}
      </div>
    {/if}
  </article>
{/if}

<style>
  .row {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .user {
    align-items: flex-end;
    gap: 6px;
    margin: 18px 0 4px;
    animation: ao-rise-in var(--dur-spring-smooth) var(--spring-smooth) both;
  }
  .bubble {
    max-width: min(82vw, 560px);
    padding: 10px 15px;
    border-radius: 21px;
    border-bottom-right-radius: 7px;
    background: var(--fill-2);
    color: var(--label);
    font-size: var(--fs-body);
    line-height: 1.38;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .bubble.cmd {
    background: var(--accent-soft);
  }
  .bubble.cmd :global(svg) {
    display: inline-block;
    vertical-align: -2px;
    margin-right: 6px;
    color: var(--accent);
  }
  .edited {
    margin: -2px 6px 0 0;
    color: var(--label-3);
    font-size: var(--fs-caption2);
  }
  .editor {
    width: min(100%, 560px);
    padding: 10px 10px 8px 14px;
    border-radius: 21px;
    border-bottom-right-radius: 7px;
    background: var(--fill-2);
    box-shadow: 0 0 0 2px var(--accent);
    animation: ao-fade-in var(--dur-ui) var(--ease-out) both;
  }
  .editor textarea {
    display: block;
    width: 100%;
    min-height: 24px;
    max-height: 220px;
    padding: 0;
    border: 0;
    outline: none;
    resize: none;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    line-height: 1.38;
  }
  .ebar {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 8px;
  }
  .ehint {
    flex: 1;
    min-width: 0;
    color: var(--label-3);
    font-size: var(--fs-caption1);
  }
  .atts {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
    max-width: 82vw;
  }
  .ctx {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    max-width: 260px;
    height: 36px;
    padding: 0 13px 0 11px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    border: 0.5px solid var(--hairline);
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .ctx :global(svg) {
    flex: none;
    color: var(--accent);
  }
  .ctx span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .thumb {
    position: relative;
    width: 112px;
    height: 112px;
    border-radius: 18px;
    overflow: hidden;
    background: var(--fill-3);
    border: 0.5px solid var(--hairline);
  }
  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .thumb.empty {
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 6px;
    width: 96px;
    height: 72px;
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .tag {
    position: absolute;
    left: 6px;
    bottom: 6px;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 2px 7px;
    border-radius: var(--r-pill);
    background: var(--material-thick);
    color: var(--label);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    -webkit-backdrop-filter: blur(10px);
    backdrop-filter: blur(10px);
  }

  .bot {
    margin: 14px 0 2px;
  }
  .steps-wrap.gap {
    margin-bottom: 4px;
  }

  /* ---------------- markdown ---------------- */
  .md {
    font-size: var(--fs-body);
    line-height: 1.5;
    color: var(--label);
    overflow-wrap: anywhere;
  }
  .md :global(p) {
    margin: 0 0 0.7em;
  }
  .md :global(> :last-child) {
    margin-bottom: 0;
  }
  .md :global(h3),
  .md :global(h4),
  .md :global(h5),
  .md :global(h6) {
    margin: 1.05em 0 0.4em;
    font-weight: var(--w-semibold);
    line-height: 1.3;
  }
  .md :global(h3) {
    font-size: var(--fs-title3);
  }
  .md :global(h4) {
    font-size: var(--fs-headline);
  }
  .md :global(h5),
  .md :global(h6) {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .md :global(> h3:first-child),
  .md :global(> h4:first-child) {
    margin-top: 0;
  }
  .md :global(strong) {
    font-weight: var(--w-semibold);
  }
  .md :global(a) {
    color: var(--accent);
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 2px;
  }
  /* in-app entity links: accent text + a small chevron, no underline */
  .md :global(a.md-ent) {
    text-decoration: none;
    white-space: nowrap;
    border-radius: 5px;
    padding: 1px 1px;
    margin: -1px -1px;
    -webkit-tap-highlight-color: transparent;
    transition: background-color var(--dur-fast) var(--ease-out);
  }
  .md :global(a.md-ent:active) {
    background: var(--accent-soft);
  }
  .md :global(a.md-ent:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: 1px;
  }
  .md :global(.md-ent-chev) {
    display: inline-block;
    margin-left: 1px;
    vertical-align: 0;
    opacity: 0.7;
  }
  .md :global(ul),
  .md :global(ol) {
    margin: 0.2em 0 0.8em;
    padding-left: 1.4em;
  }
  .md :global(li) {
    margin: 0.28em 0;
    padding-left: 0.15em;
  }
  .md :global(li::marker) {
    color: var(--label-3);
  }
  .md :global(ol > li::marker) {
    font-variant-numeric: tabular-nums;
    font-weight: var(--w-semibold);
  }
  .md :global(li ul),
  .md :global(li ol) {
    margin: 0.2em 0;
  }
  .md :global(li.md-task) {
    list-style: none;
    margin-left: -1.3em;
  }
  .md :global(.md-box) {
    display: inline-block;
    width: 15px;
    height: 15px;
    margin-right: 8px;
    vertical-align: -2px;
    border-radius: 5px;
    border: 1.5px solid var(--label-3);
  }
  .md :global(li.done .md-box) {
    background: var(--accent);
    border-color: var(--accent);
  }
  .md :global(code) {
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.86em;
    padding: 0.12em 0.38em;
    border-radius: 6px;
    background: var(--fill-3);
  }
  .md :global(.md-code) {
    margin: 0.4em 0 0.9em;
    border-radius: 14px;
    overflow: hidden;
    background: var(--surface);
    border: 0.5px solid var(--hairline);
  }
  .md :global(.md-code-bar) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 34px;
    padding: 0 6px 0 14px;
    background: var(--fill-3);
    color: var(--label-3);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .md :global(.md-copy) {
    position: relative;
    height: 30px;
    padding: 0 10px;
    border-radius: 8px;
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .md :global(.md-copy::before) {
    content: '';
    position: absolute;
    inset: -7px 0;
  }
  .md :global(.md-copy:active) {
    background: var(--fill-2);
  }
  .md :global(.md-copy.done) {
    color: var(--good);
  }
  .md :global(pre) {
    margin: 0;
    padding: 12px 14px 14px;
    overflow-x: auto;
    font-size: var(--fs-footnote);
    line-height: 1.5;
    -webkit-overflow-scrolling: touch;
  }
  .md :global(pre code) {
    padding: 0;
    background: none;
    font-size: inherit;
    white-space: pre;
  }
  .md :global(blockquote) {
    margin: 0.4em 0 0.9em;
    padding: 2px 0 2px 14px;
    border-left: 3px solid var(--fill);
    color: var(--label-2);
  }
  .md :global(hr) {
    margin: 1.1em 0;
    border: 0;
    border-top: 0.5px solid var(--separator);
  }
  .md :global(.md-table) {
    margin: 0.4em 0 0.9em;
    overflow-x: auto;
    border-radius: 14px;
    border: 0.5px solid var(--hairline);
    background: var(--surface);
  }
  .md :global(table) {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-subhead);
    font-variant-numeric: tabular-nums;
  }
  .md :global(th),
  .md :global(td) {
    padding: 9px 12px;
    text-align: left;
    white-space: nowrap;
    border-bottom: 0.5px solid var(--separator);
  }
  .md :global(td:first-child) {
    color: var(--label-2);
  }
  .md :global(th) {
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    background: var(--fill-3);
  }
  .md :global(tr:last-child td) {
    border-bottom: 0;
  }
  /* value + delta cells: the value on one line, the pill always on its own line beneath it (md.ts), so
     every row reads the same and nothing clips off the right edge */
  .md :global(td:has(.md-delta)) {
    white-space: normal;
  }
  /* rows with a pill line are taller: keep every cell on the value's first line */
  .md :global(.md-table:has(.md-delta) td) {
    vertical-align: top;
  }
  .md :global(.md-v) {
    display: block;
    white-space: nowrap;
  }
  .md :global(td .md-v + .md-delta) {
    margin-top: 3px;
  }
  /* comparison deltas (md.ts): ↑4°C / ↓12% */
  .md :global(.md-delta) {
    display: inline-block;
    white-space: nowrap;
    padding: 1px 6px;
    border-radius: var(--r-pill);
    font-size: var(--fs-caption2);
    font-weight: var(--w-bold);
    line-height: 1.45;
    vertical-align: 1px;
    background: var(--fill-3);
    color: var(--label-2);
  }
  .md :global(.md-delta.good) {
    background: var(--good-bg);
    color: var(--good);
  }
  .md :global(.md-delta.bad) {
    background: var(--bad-bg);
    color: var(--bad);
  }
  /* streaming caret */
  .md.typing :global(> :last-child::after) {
    content: '';
    display: inline-block;
    width: 0.55em;
    height: 0.55em;
    margin-left: 4px;
    border-radius: 50%;
    background: var(--label);
    vertical-align: 0.05em;
    animation: ao-pulse 1s var(--ease-in-out) infinite;
  }
  .md.typing :global(> .md-code:last-child::after),
  .md.typing :global(> .md-table:last-child::after),
  .md.typing :global(> ul:last-child::after),
  .md.typing :global(> ol:last-child::after) {
    display: none;
  }
  .md.typing :global(> ul:last-child > li:last-child::after),
  .md.typing :global(> ol:last-child > li:last-child::after) {
    content: '';
    display: inline-block;
    width: 0.55em;
    height: 0.55em;
    margin-left: 4px;
    border-radius: 50%;
    background: var(--label);
    animation: ao-pulse 1s var(--ease-in-out) infinite;
  }
  :global([data-motion='reduce']) .md.typing :global(> :last-child::after),
  :global([data-motion='reduce']) .md.typing :global(> ul:last-child > li:last-child::after),
  :global([data-motion='reduce']) .md.typing :global(> ol:last-child > li:last-child::after) {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .md.typing :global(> :last-child::after),
    .md.typing :global(> ul:last-child > li:last-child::after),
    .md.typing :global(> ol:last-child > li:last-child::after) {
      animation: none;
    }
  }

  /* ---------------- Command-mode results ---------------- */
  .ran {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ran li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
  }
  .ran li.with-shot {
    flex-direction: column;
    align-items: stretch;
  }
  .ran-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
  }
  .ran-shot {
    display: block;
    width: 100%;
    padding: 0;
    border: 0;
    background: none;
  }
  .ran-shot img {
    display: block;
    width: 100%;
    max-height: 280px;
    object-fit: cover;
    border-radius: 14px;
    border: 0.5px solid var(--hairline);
    background: var(--fill-2);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 30px;
    padding: 0 12px 0 9px;
    border-radius: var(--r-pill);
    background: var(--good-bg);
    color: var(--good);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    animation: ao-rise-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .pill.bad {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .pill.undone {
    background: var(--fill-3);
    color: var(--label-2);
  }

  .error {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 10px;
    margin-top: 6px;
    padding: 10px 12px;
    border-radius: 14px;
    background: var(--bad-bg);
    color: var(--bad);
    font-size: var(--fs-subhead);
    line-height: 1.35;
  }
  .error span {
    flex: 1;
    min-width: 140px;
  }

  /* ---------------- sources ---------------- */
  .sources {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 6px;
    margin: 12px 0 0;
    color: var(--label-3);
    font-size: var(--fs-caption1);
  }
  .used {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--accent);
    font-size: inherit;
    font-weight: var(--w-medium);
  }
  .used::before {
    content: '';
    position: absolute;
    inset: -14px -6px;
  }
  .used:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
    border-radius: 4px;
  }
  .usedlist {
    margin: 8px 0 0;
    padding: 10px 14px 10px 30px;
    border-radius: 14px;
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-footnote);
    line-height: 1.4;
    animation: ao-rise-in var(--dur-spring-smooth) var(--spring-smooth) both;
  }
  .usedlist li + li {
    margin-top: 4px;
  }

  /* ---------------- inline widgets + memory chips ---------------- */
  .widgets {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 12px;
  }
  .mems {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .mem {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    padding: 4px 4px 4px 12px;
    border-radius: 12px;
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-footnote);
    line-height: 1.35;
    animation: ao-rise-in var(--dur-spring-smooth) var(--spring-smooth) both;
  }
  .mem :global(svg) {
    flex: none;
    color: var(--accent);
  }
  .mem b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .mem.gone {
    color: var(--label-3);
  }
  .mem.gone :global(svg) {
    color: var(--label-3);
  }
  .mtxt {
    flex: 1;
    min-width: 0;
    padding: 6px 0;
  }
  .mundo {
    flex: none;
    min-width: 60px;
    height: 36px;
    padding: 0 12px;
    border-radius: 10px;
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    position: relative;
    transition: transform var(--dur-press) var(--ease-out);
  }
  .mundo::before {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .mundo:active {
    transform: scale(0.94);
  }
  .mundo:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .slbl {
    font-weight: var(--w-semibold);
    margin-right: 2px;
  }
  .src {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--label-2);
  }
  .src :global(svg) {
    color: var(--label-3);
  }
  .dot {
    color: var(--label-3);
  }

  /* ---------------- action row ---------------- */
  .tools {
    display: flex;
    align-items: center;
    gap: 0;
    margin: 4px 0 0 -12px;
  }
  .tool {
    position: relative;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 12px;
    color: var(--label-3);
    transition:
      color var(--dur-fast) var(--ease-out),
      background-color var(--dur-fast) var(--ease-out),
      transform var(--dur-press) var(--ease-out);
  }
  .tool:hover,
  .tool:focus-visible {
    color: var(--label);
  }
  .tool:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .tool:active {
    background: var(--fill-3);
    transform: scale(0.9);
  }
  .tool:disabled {
    color: var(--label-4, var(--label-3));
    opacity: 0.4;
  }
  .tool.on {
    color: var(--accent);
  }
  .branch {
    display: flex;
    align-items: center;
    margin-right: 2px;
  }
  .tool.narrow {
    width: 36px;
  }
  /* 36pt visual, 44pt hit: the extension reaches 4pt past each side */
  .tool.narrow::before {
    content: '';
    position: absolute;
    inset: 0 -4px;
  }
  .bnum {
    min-width: 26px;
    text-align: center;
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
  }
  .stopped {
    margin: 0 6px 0 12px;
    color: var(--label-3);
    font-size: var(--fs-footnote);
    font-style: italic;
  }
  .meta {
    margin-left: auto;
    height: 44px;
    min-width: 44px;
    text-align: right;
    line-height: 44px;
    padding: 0 4px 0 10px;
    color: var(--label-3);
    font-size: var(--fs-caption1);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 52%;
    transition: color var(--dur-fast) var(--ease-out);
  }
  .meta:hover,
  .meta:focus-visible {
    color: var(--label);
  }
  .meta :global(svg) {
    vertical-align: middle;
  }
  .details {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 16px;
    margin: 4px 0 0;
    padding: 12px 14px;
    border-radius: 14px;
    background: var(--fill-3);
    font-size: var(--fs-footnote);
    animation: ao-rise-in var(--dur-spring-smooth) var(--spring-smooth) both;
  }
  .details dt {
    color: var(--label-3);
  }
  .details dd {
    margin: 1px 0 0;
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .details .wide {
    grid-column: 1 / -1;
  }
  .details .why {
    font-weight: var(--w-regular, 400);
    line-height: 1.4;
  }

  /* ---------------- follow-ups ---------------- */
  .follow {
    --fade-s: 0px;
    --fade-e: 0px;
    display: flex;
    gap: 8px;
    margin: 6px -16px 0;
    padding: 0 16px 2px;
    overflow-x: auto;
    scrollbar-width: none;
    scroll-padding-inline: 16px;
    scroll-snap-type: x mandatory;
    overscroll-behavior-x: contain;
    -webkit-overflow-scrolling: touch;
    mask-image: linear-gradient(to right, transparent, #000 var(--fade-s), #000 calc(100% - var(--fade-e)), transparent);
  }
  .follow.fs {
    --fade-s: 28px;
  }
  .follow.fe {
    --fade-e: 44px;
  }
  .follow::-webkit-scrollbar {
    display: none;
  }
  .fu {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 44px;
    padding: 0 16px;
    border-radius: var(--r-pill);
    background: var(--surface);
    border: 0.5px solid var(--separator);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    white-space: nowrap;
    scroll-snap-align: start;
    animation: ao-rise-in var(--dur-spring-smooth) var(--spring-smooth) both;
    transition:
      transform var(--dur-press) var(--ease-out),
      background-color var(--dur-fast) var(--ease-out);
  }
  .fu :global(svg) {
    color: var(--accent);
  }
  .fu:active {
    transform: scale(0.96);
    background: var(--fill-3);
  }
  .fu:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .fu:last-child {
    scroll-snap-align: end;
  }

  :global([data-motion='reduce']) .user,
  :global([data-motion='reduce']) .pill,
  :global([data-motion='reduce']) .details,
  :global([data-motion='reduce']) .fu,
  :global([data-motion='reduce']) .mem,
  :global([data-motion='reduce']) .usedlist,
  :global([data-motion='reduce']) .editor {
    animation: none;
  }
</style>
