<!--
  One chat turn. You: a bubble on the right (long-press for Copy / Edit / Share). Assistant: full-width
  Markdown with an action row (copy, speak, regenerate, share) and any proposed action cards.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { renderMarkdown, plainText } from './md';
  import { chat, type Msg } from './store.svelte';
  import ProposalCard from './ProposalCard.svelte';
  import { secs, tok } from './models';

  interface Props {
    m: Msg;
    /** last assistant message in the thread (gets Regenerate) */
    last?: boolean;
    modelName?: (id: string | undefined) => string;
    onedit?: (m: Msg) => void;
    onimage?: (src: string) => void;
  }
  let { m, last = false, modelName = (id) => id ?? 'Assistant', onedit, onimage }: Props = $props();

  const typing = $derived(chat.isTyping(m));
  const shown = $derived(chat.display(m));
  const html = $derived(m.role === 'assistant' ? renderMarkdown(shown) : '');
  const thinking = $derived(m.role === 'assistant' && (m.status === 'pending' || (typing && !shown)));
  const settled = $derived(m.role === 'assistant' && !typing && !thinking && m.status !== 'pending');
  let details = $state(false);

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

  // copy buttons inside rendered code blocks
  function mdClick(e: MouseEvent) {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-md-copy]');
    if (!btn) return;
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

  const userMenu = $derived([
    { label: 'Copy', icon: 'copy' as const, run: () => copyText(m.text) },
    ...(onedit ? [{ label: 'Edit', icon: 'edit' as const, run: () => onedit?.(m) }] : []),
    { label: 'Share', icon: 'share' as const, run: share },
  ]);

  const attLabel = (k: string) => (k === 'screen' ? 'Screen' : k === 'camera' ? 'PC camera' : 'Photo');
  const attIcon = (k: string) => (k === 'screen' ? 'screen' : k === 'camera' ? 'camera' : 'image') as 'screen' | 'camera' | 'image';
</script>

{#if m.role === 'user'}
  <div class="row user">
    {#if m.atts?.length}
      <div class="atts">
        {#each m.atts as a (a.id)}
          {#if a.thumb}
            <button class="thumb" onclick={() => onimage?.(a.data ?? a.thumb!)} aria-label="View {attLabel(a.kind)}">
              <img src={a.thumb} alt={attLabel(a.kind)} />
              {#if a.kind !== 'image'}<span class="tag"><Icon name={attIcon(a.kind)} size={11} stroke={2.4} />{attLabel(a.kind)}</span>{/if}
            </button>
          {:else}
            <span class="thumb empty"><Icon name={attIcon(a.kind)} size={20} /><span>{attLabel(a.kind)}</span></span>
          {/if}
        {/each}
      </div>
    {/if}
    {#if m.text}
      <ContextMenu items={userMenu}>
        <div class="bubble selectable" class:cmd={m.mode === 'command'}>
          {#if m.mode === 'command'}<Icon name="command" size={14} stroke={2.2} />{/if}{m.text}
        </div>
      </ContextMenu>
    {/if}
  </div>
{:else}
  <article class="row bot" aria-busy={typing || thinking} aria-label="Assistant reply">
    {#if thinking}
      <div class="thinking" role="status">
        <span class="orb" aria-hidden="true"><Icon name={m.mode === 'command' ? 'command' : 'sparkle'} size={15} stroke={2.2} /></span>
        <span class="shimmer">{m.mode === 'command' ? 'Working on it…' : 'Thinking…'}</span>
      </div>
    {:else if shown}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="md selectable" class:typing onclick={mdClick}>{@html html}</div>
    {/if}

    {#if m.ran?.length}
      <ul class="ran">
        {#each m.ran as r, i (i)}
          <li class:bad={!r.ok}><Icon name={r.ok ? 'check-circle' : 'error'} size={16} stroke={2.2} />{r.title}{r.ok ? '' : ' failed'}</li>
        {/each}
      </ul>
    {/if}

    {#if m.props?.length && !typing}
      {#each m.props as p (p.id)}
        <ProposalCard {p} onrun={() => chat.runProp(m, p)} ondismiss={() => chat.dismissProp(p)} />
      {/each}
    {/if}

    {#if m.status === 'error'}
      <div class="error" role="alert">
        <Icon name="warning" size={16} stroke={2.2} />
        <span>{m.error ?? 'Something went wrong.'}</span>
        {#if last}<Button variant="tinted" size="sm" icon="refresh" onclick={() => chat.regenerate(m.id)}>Retry</Button>{/if}
      </div>
    {/if}

    {#if settled && m.status !== 'error'}
      <div class="tools" class:show={last}>
        {#if m.status === 'stopped'}<span class="stopped">Stopped</span>{/if}
        {#if m.text}
          <button class="tool" onclick={() => copyText(m.text)} aria-label="Copy reply"><Icon name="copy" size={18} /></button>
          <button class="tool" class:on={chat.speakingId === m.id} onclick={() => { haptic('tick'); void chat.speak(m); }} aria-label={chat.speakingId === m.id ? 'Stop reading aloud' : 'Read aloud'} aria-pressed={chat.speakingId === m.id}>
            <Icon name={chat.speakingId === m.id ? 'volume-mute' : 'volume'} size={18} />
          </button>
        {/if}
        {#if last}
          <button class="tool" onclick={() => chat.regenerate(m.id)} disabled={chat.busy} aria-label="Regenerate reply"><Icon name="refresh" size={18} /></button>
        {/if}
        {#if m.text}
          <button class="tool" onclick={share} aria-label="Share reply"><Icon name="share" size={18} /></button>
        {/if}
        {#if m.model || m.stats}
          <button class="meta" onclick={() => { haptic('tick'); details = !details; }} aria-expanded={details}>
            {#if m.mode === 'command'}Command{:else}{modelName(m.model)}{/if}{#if m.stats} · {secs(m.stats.latency_ms)}{/if}
          </button>
        {/if}
      </div>
      {#if details && m.stats}
        <dl class="details">
          <div><dt>First word</dt><dd class="num">{secs(m.stats.first_delta_ms)}</dd></div>
          <div><dt>Total</dt><dd class="num">{secs(m.stats.latency_ms)}</dd></div>
          <div><dt>Tokens</dt><dd class="num">{tok(m.stats.input)} in · {tok(m.stats.output)} out</dd></div>
          <div><dt>Session</dt><dd>{m.stats.warm ? 'Warm' : 'Cold start'}</dd></div>
        </dl>
      {/if}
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
  .atts {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
    max-width: 82vw;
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
  .thinking {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 28px;
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
  .orb {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
    animation: ao-pulse 1.6s var(--ease-in-out) infinite;
  }
  .shimmer {
    animation: breathe 1.6s var(--ease-in-out) infinite;
  }
  @keyframes breathe {
    0%,
    100% {
      opacity: 0.45;
    }
    50% {
      opacity: 1;
    }
  }
  :global([data-motion='reduce']) .shimmer,
  :global([data-motion='reduce']) .orb {
    animation: none;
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
    height: 30px;
    padding: 0 10px;
    border-radius: 8px;
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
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
    padding: 8px 12px;
    text-align: left;
    white-space: nowrap;
    border-bottom: 0.5px solid var(--separator);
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

  .ran {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ran li {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    align-self: flex-start;
    height: 30px;
    padding: 0 12px 0 9px;
    border-radius: var(--r-pill);
    background: var(--good-bg);
    color: var(--good);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    animation: ao-rise-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .ran li.bad {
    background: var(--bad-bg);
    color: var(--bad);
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

  .tools {
    display: flex;
    align-items: center;
    gap: 2px;
    margin: 6px 0 0 -10px;
    opacity: 0.55;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .tools.show,
  .row:hover .tools,
  .tools:focus-within {
    opacity: 1;
  }
  .tool {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    color: var(--label-2);
    transition:
      background-color var(--dur-fast) var(--ease-out),
      transform var(--dur-press) var(--ease-out);
  }
  .tool:active {
    background: var(--fill-3);
    transform: scale(0.9);
  }
  .tool:disabled {
    opacity: 0.35;
  }
  .tool.on {
    color: var(--accent);
  }
  .stopped {
    margin: 0 6px 0 10px;
    color: var(--label-3);
    font-size: var(--fs-footnote);
    font-style: italic;
  }
  .meta {
    margin-left: auto;
    height: 40px;
    padding: 0 6px 0 10px;
    color: var(--label-3);
    font-size: var(--fs-caption1);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 52%;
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
</style>
