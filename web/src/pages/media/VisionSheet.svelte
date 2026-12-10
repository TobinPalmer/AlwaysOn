<!--
  AI vision sheet: sends the frame the user is looking at to POST /ai/vision and streams the answer.
  The captured frame is shown at the top so it's obvious exactly what was shared. Follow-ups reuse the
  same frame; proposed actions appear as chips that run only when tapped (dangerous: hold).
    <VisionSheet bind:open source="screen" prompt="What's on my screen?" capture={() => s.lastBlob} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { sse } from '$lib/core/sse';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { runProposed, type ProposedAction } from '$lib/core/ai';
  import type { Proposal } from '$lib/types/ai';
  import { blobToBase64 } from './stream.svelte';

  interface Props {
    open?: boolean;
    source: 'screen' | 'camera';
    /** question asked when the sheet opens */
    prompt: string;
    /** the frame to send (null → the server captures `source` itself) */
    capture: () => Blob | null | Promise<Blob | null>;
    suggestions?: string[];
  }

  let { open = $bindable(false), source, prompt, capture, suggestions = [] }: Props = $props();

  interface Turn {
    q: string;
    tw: Typewriter;
    error?: string;
    actions: (ProposedAction & { state?: 'running' | 'done' | 'failed' })[];
  }

  let turns = $state<Turn[]>([]);
  let input = $state('');
  let thumb = $state<string | null>(null);
  let model = $state<string | null>(null);
  let b64: string | null = null;
  let ctrl: AbortController | null = null;
  let last = false;

  $effect(() => {
    const o = open;
    if (o && !last) void start(prompt);
    if (!o && last) ctrl?.abort();
    last = o;
  });

  async function start(q: string) {
    turns = [];
    model = null;
    if (thumb) URL.revokeObjectURL(thumb);
    thumb = null;
    b64 = null;
    const blob = await capture();
    if (blob) {
      thumb = URL.createObjectURL(blob);
      b64 = await blobToBase64(blob);
    }
    void run(q);
  }

  const toAction = (p: Proposal): ProposedAction => ({
    id: p.proposal_id || p.action,
    action: p.action,
    title: p.title || p.action,
    args: p.args,
    dangerous: p.dangerous,
    reason: p.reason,
    proposal_id: p.proposal_id || undefined,
  });

  async function run(q: string) {
    ctrl?.abort();
    const c = (ctrl = new AbortController());
    const turn: Turn = $state({ q, tw: new Typewriter(), actions: [] });
    turns = [...turns, turn];
    const body = b64 ? { source: 'image', data_base64: b64, prompt: q } : { source, prompt: q };
    try {
      for await (const ev of sse('/ai/vision', body, { signal: c.signal })) {
        const j = ev.json as Record<string, unknown> | unknown[] | string | undefined;
        if (ev.event === 'meta') model = ((j as { model?: string })?.model as string) ?? null;
        else if (ev.event === 'delta') {
          const t = typeof j === 'string' ? j : ((j as { text?: string; delta?: string })?.text ?? (j as { delta?: string })?.delta);
          if (t) turn.tw.push(t);
        } else if (ev.event === 'actions') {
          const list = (Array.isArray(j) ? j : ((j as { actions?: unknown[] })?.actions ?? [])) as Proposal[];
          turn.actions = list.map(toAction);
        } else if (ev.event === 'error') {
          const e = (j as { error?: string })?.error ?? ev.data;
          if (e !== 'cancelled') turn.error = e || 'The assistant ran into a problem';
          break;
        } else if (ev.event === 'done') {
          const d = j as { text?: string; actions?: Proposal[] } | undefined;
          if (!turn.tw.target && d?.text) turn.tw.push(d.text);
          if (!turn.actions.length && d?.actions?.length) turn.actions = d.actions.map(toAction);
          break;
        } else if (ev.event === 'message' && typeof ev.data === 'string' && ev.data) {
          const t = (j as { text?: string; answer?: string })?.text ?? (j as { answer?: string })?.answer ?? ev.data;
          turn.tw.push(t);
        }
      }
    } catch (e) {
      if (!c.signal.aborted) turn.error = (e as Error).message || 'The assistant is unavailable right now.';
    } finally {
      turn.tw.end();
    }
  }

  function ask(q: string) {
    if (!q.trim()) return;
    haptic('tick');
    input = '';
    void run(q.trim());
  }

  async function act(a: Turn['actions'][number]) {
    a.state = 'running';
    try {
      await runProposed(a);
      a.state = 'done';
      haptic('success');
      toast.success(a.title);
    } catch (e) {
      a.state = 'failed';
      toast.error(e);
    }
  }

  const busy = $derived(turns.length > 0 && !turns[turns.length - 1].tw.done && !turns[turns.length - 1].error);
</script>

<Sheet bind:open detents={['medium', 'large']} title="" class="vision">
  {#snippet header()}
    <div class="vh">
      <span class="spark"><Icon name="sparkle" size={18} stroke={2} /></span>
      <div class="vt">
        <span class="t">{source === 'camera' ? 'Camera' : 'Screen'} · Vision</span>
        <span class="s">{model ? `Answered by ${model}` : 'Only this frame is shared'}</span>
      </div>
    </div>
  {/snippet}

  <div class="convo">
    {#if thumb}
      <figure class="shot">
        <img src={thumb} alt="Frame sent to the assistant" />
        <figcaption><Icon name="image" size={13} stroke={2} /> Sent this frame</figcaption>
      </figure>
    {/if}
    {#each turns as t, i (i)}
      <p class="q" class:first={i === 0}>{t.q}</p>
      {#if t.error}
        <p class="err"><Icon name="warning" size={16} stroke={2} /> {t.error}</p>
      {:else if !t.tw.shown}
        <div class="shimmer" aria-label="Looking">
          <span style="width:90%"></span><span style="width:74%"></span><span style="width:84%"></span><span style="width:40%"></span>
        </div>
      {:else}
        <div class="answer" class:typing={!t.tw.done}>{@html md(t.tw.shown)}</div>
      {/if}
      {#if t.actions.length && t.tw.done}
        <div class="acts">
          {#each t.actions as a (a.id)}
            {#if a.dangerous && a.state !== 'done'}
              <HoldButton label={a.title} holdingLabel="Keep holding…" icon="wand" tone="bad" busy={a.state === 'running'} onconfirm={() => act(a)} />
            {:else}
              <Pressable class="chip {a.state ?? ''}" disabled={a.state === 'running' || a.state === 'done'} onclick={() => act(a)} label={a.title}>
                <Icon name={a.state === 'done' ? 'check-circle' : 'wand'} size={15} stroke={2} />
                <span>{a.title}</span>
              </Pressable>
            {/if}
          {/each}
        </div>
      {/if}
    {/each}
    {#if suggestions.length && !busy && turns.length}
      <div class="sugg" aria-label="Suggestions">
        {#each suggestions.filter((s) => !turns.some((t) => t.q === s)) as s (s)}
          <Pressable class="chip ghost" onclick={() => ask(s)} label={s}>{s}</Pressable>
        {/each}
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <form
      class="follow"
      onsubmit={(e) => {
        e.preventDefault();
        ask(input);
      }}
    >
      <input bind:value={input} placeholder="Ask about this frame" enterkeyhint="send" autocomplete="off" />
      <button type="submit" class="send" disabled={!input.trim()} aria-label="Send"><Icon name="arrow-up" size={18} stroke={2.5} /></button>
    </form>
  {/snippet}
</Sheet>

<style>
  .vh {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 52px;
    padding: 4px 20px 12px;
  }
  .spark {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .vt {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .t {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .convo {
    padding: 0 0 12px;
    min-height: 180px;
  }
  .shot {
    margin: 0 0 4px;
    display: flex;
    align-items: flex-end;
    gap: 10px;
  }
  .shot img {
    width: 112px;
    aspect-ratio: 16 / 10;
    object-fit: cover;
    border-radius: var(--r-inner);
    background: var(--fill);
    box-shadow: 0 0 0 0.5px var(--hairline);
  }
  .shot figcaption {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .q {
    margin: 18px 0 10px auto;
    width: fit-content;
    max-width: 85%;
    padding: 8px 14px;
    border-radius: 18px 18px 6px 18px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: var(--fs-subhead);
  }
  .q.first {
    margin-top: 6px;
  }
  .answer {
    font-size: var(--fs-body);
    line-height: 1.5;
    color: var(--label);
    text-wrap: pretty;
  }
  .answer :global(p + p),
  .answer :global(ul),
  .answer :global(ol) {
    margin-top: 0.7em;
  }
  .answer :global(ul),
  .answer :global(ol) {
    padding-left: 1.2em;
  }
  .answer :global(li + li) {
    margin-top: 0.3em;
  }
  .answer :global(strong) {
    font-weight: var(--w-semibold);
  }
  .answer :global(code) {
    font-family: var(--font-mono);
    font-size: 0.9em;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--fill);
  }
  .answer.typing > :global(:last-child)::after {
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
  .shimmer {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-top: 6px;
  }
  .shimmer span {
    height: 13px;
    border-radius: 6px;
    background: linear-gradient(90deg, var(--skeleton) 0%, var(--accent-softer) 40%, var(--skeleton) 80%);
    background-size: 300% 100%;
    animation: look 1.6s linear infinite;
  }
  @keyframes look {
    from {
      background-position: 100% 0;
    }
    to {
      background-position: -200% 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .shimmer span {
      animation: none;
    }
  }
  .err {
    display: flex;
    gap: 8px;
    align-items: center;
    color: var(--warn);
    font-size: var(--fs-subhead);
  }
  .acts,
  .sugg {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 14px;
  }
  .convo :global(.chip) {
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
  }
  .convo :global(.chip.done) {
    background: var(--fill);
    color: var(--good);
  }
  .convo :global(.chip.ghost) {
    background: var(--fill-2);
    color: var(--label);
    font-weight: var(--w-regular);
  }
  .follow {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px;
    border-radius: var(--r-pill);
    background: var(--fill);
  }
  .follow input {
    flex: 1;
    min-width: 0;
    height: 36px;
    padding: 0 12px;
    border: 0;
    background: none;
    outline: none;
    color: var(--label);
    font-size: 16px;
  }
  .follow input::placeholder {
    color: var(--label-3);
  }
  .send {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
    transition:
      opacity var(--dur-fast) var(--ease-out),
      transform var(--dur-spring-press) var(--spring-press);
  }
  .send:disabled {
    opacity: 0.3;
  }
  .send:active {
    transform: scale(0.9);
  }
</style>
