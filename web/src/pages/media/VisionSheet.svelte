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
    /** called after a proposed action ran successfully (e.g. refresh the page's state) */
    onran?: (a: ProposedAction) => void;
  }

  let { open = $bindable(false), source, prompt, capture, suggestions = [], onran }: Props = $props();

  interface Turn {
    q: string;
    tw: Typewriter;
    error?: string;
    actions: (ProposedAction & { state?: 'running' | 'done' | 'failed' })[];
    /** "Not now": the proposals were set aside without running anything */
    dismissed?: boolean;
  }

  let turns = $state<Turn[]>([]);
  let input = $state('');
  let thumb = $state<string | null>(null);
  /** width / height of the sent frame (positions click previews) */
  let thumbAR = $state(16 / 9);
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
      haptic('success'); // the turn now shows a "Done" row with Check again
      onran?.(a);
    } catch (e) {
      a.state = 'failed';
      toast.error(e);
    }
  }

  const busy = $derived(turns.length > 0 && !turns[turns.length - 1].tw.done && !turns[turns.length - 1].error);

  /** after a fix ran: grab a fresh frame and ask whether it worked */
  async function recheck() {
    haptic('select');
    const blob = await capture();
    if (blob) {
      if (thumb) URL.revokeObjectURL(thumb);
      thumb = URL.createObjectURL(blob);
      b64 = await blobToBase64(blob);
    }
    void run('Did that work? Look at my screen again.');
  }
  function dismiss(t: Turn) {
    haptic('light');
    t.dismissed = true;
  }

  // ---------------------------------------------------------------- action previews
  type Act = Turn['actions'][number];
  /** normalized click target of an action (input.click {x, y}), if any */
  function target(a: Act): { x: number; y: number } | null {
    const g = a.args as { x?: unknown; y?: unknown } | null | undefined;
    return typeof g?.x === 'number' && typeof g?.y === 'number' && g.x >= 0 && g.x <= 1 && g.y >= 0 && g.y <= 1 ? { x: g.x, y: g.y } : null;
  }
  /** CSS for a 3× crop of the frame centred (as far as possible) on the target, plus crosshair position */
  const CROP_W = 76;
  const CROP_H = 52;
  const K = 3;
  function crop(p: { x: number; y: number }) {
    const bw = CROP_W * K;
    const bh = bw / thumbAR;
    const ox = Math.max(0, Math.min(bw - CROP_W, p.x * bw - CROP_W / 2));
    const oy = Math.max(0, Math.min(bh - CROP_H, p.y * bh - CROP_H / 2));
    return {
      bg: `background-image:url(${thumb});background-size:${bw}px ${bh}px;background-position:${-ox}px ${-oy}px`,
      cx: p.x * bw - ox,
      cy: p.y * bh - oy,
    };
  }
  function kindIcon(a: Act): 'cursor' | 'keyboard' | 'text' | 'wand' {
    if (target(a)) return 'cursor';
    if (a.action === 'input.key') return 'keyboard';
    if (a.action === 'input.text') return 'text';
    return 'wand';
  }
  function detail(a: Act): string {
    if (a.reason) return a.reason;
    const g = (a.args ?? {}) as { key?: string; modifiers?: string[]; text?: string };
    if (a.action === 'input.key' && g.key) return `Presses ${[...(g.modifiers ?? []), g.key].map((k) => k.charAt(0).toUpperCase() + k.slice(1)).join('+')}`;
    if (a.action === 'input.text' && g.text) return `Types “${g.text.length > 40 ? g.text.slice(0, 39) + '…' : g.text}”`;
    return '';
  }
  const pendingTargets = $derived(
    (turns[turns.length - 1]?.actions ?? []).filter((a) => a.state !== 'done').map(target).filter((p): p is { x: number; y: number } => !!p),
  );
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
        <span class="shot-img">
          <img
            src={thumb}
            alt="Frame sent to the assistant"
            onload={(e) => {
              const im = e.currentTarget as HTMLImageElement;
              if (im.naturalWidth && im.naturalHeight) thumbAR = im.naturalWidth / im.naturalHeight;
            }}
          />
          {#each pendingTargets as p, i (i)}
            <span class="mark" style="left:{p.x * 100}%;top:{p.y * 100}%" aria-hidden="true"></span>
          {/each}
        </span>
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
        {@const ran = t.actions.find((a) => a.state === 'done')}
        {#if ran}
          <div class="result" role="status">
            <span class="result-ic"><Icon name="check-circle" size={18} stroke={2.2} /></span>
            <span class="prop-t"><strong>Done</strong><span>{ran.title}</span></span>
            {#if i === turns.length - 1 && thumb}
              <Pressable class="chip run" disabled={busy} onclick={recheck} label="Check the screen again">Check again</Pressable>
            {/if}
          </div>
        {:else if t.dismissed}
          <p class="skipped"><Icon name="close" size={13} stroke={2.4} /> Skipped — nothing was changed</p>
        {:else}
        <div class="acts" aria-label="Suggested actions">
          <h4 class="acts-h t-eyebrow">{t.actions.length > 1 ? 'Pick one' : 'Proposed step'}</h4>
          {#each t.actions as a (a.id)}
            {@const p = thumb ? target(a) : null}
            {@const d = detail(a)}
            <div class="prop" class:done={a.state === 'done'}>
              <div class="prop-row">
                {#if p}
                  {@const c = crop(p)}
                  <span class="crop" style={c.bg} role="img" aria-label="Where it will click">
                    <span class="cross" style="left:{c.cx}px;top:{c.cy}px"></span>
                  </span>
                {:else}
                  <span class="prop-ic"><Icon name={kindIcon(a)} size={18} stroke={2} /></span>
                {/if}
                <span class="prop-t">
                  <strong>{a.title}</strong>
                  {#if a.state === 'done'}<span class="ok"><Icon name="check-circle" size={13} stroke={2.2} /> Done</span>{:else if d}<span>{d}</span>{/if}
                </span>
                {#if !a.dangerous && a.state !== 'done'}
                  <Pressable class="chip run" disabled={a.state === 'running'} onclick={() => act(a)} label={`Run: ${a.title}`}>
                    {a.state === 'running' ? 'Running…' : a.state === 'failed' ? 'Retry' : 'Run'}
                  </Pressable>
                {/if}
              </div>
              {#if a.dangerous && a.state !== 'done'}
                <HoldButton full label={`Hold to ${a.title.charAt(0).toLowerCase()}${a.title.slice(1)}`} holdingLabel="Keep holding…" icon={p ? 'cursor' : 'wand'} tone="warn" busy={a.state === 'running'} onconfirm={() => act(a)} />
              {/if}
            </div>
          {/each}
          {#if !t.actions.some((a) => a.state === 'running')}
            <Pressable class="chip notnow" onclick={() => dismiss(t)} label="Not now — don't change anything">Not now</Pressable>
          {/if}
        </div>
        {/if}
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
  .shot-img {
    position: relative;
    flex: none;
    width: 112px;
    line-height: 0;
  }
  .shot img {
    width: 112px;
    height: auto;
    border-radius: var(--r-inner);
    background: var(--fill);
    box-shadow: 0 0 0 0.5px var(--hairline);
  }
  .mark {
    position: absolute;
    width: 12px;
    height: 12px;
    margin: -6px 0 0 -6px;
    border-radius: 50%;
    border: 2px solid #fff;
    background: var(--warn);
    box-shadow: 0 0 0 1px rgb(0 0 0 / 0.35);
    animation: ao-pulse 1.4s ease-in-out infinite;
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
    .shimmer span,
    .mark {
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
  .acts {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 14px;
  }
  .sugg {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 14px;
  }
  .prop {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 10px;
    border-radius: var(--r-control);
    background: var(--surface);
    box-shadow: 0 0 0 0.5px var(--hairline);
  }
  .prop-row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 44px;
  }
  .crop {
    position: relative;
    flex: none;
    width: 76px;
    height: 52px;
    border-radius: 10px;
    background-color: #0b0c0e;
    background-repeat: no-repeat;
    overflow: hidden;
    box-shadow: 0 0 0 0.5px var(--hairline);
  }
  .cross {
    position: absolute;
    width: 22px;
    height: 22px;
    margin: -11px 0 0 -11px;
    border-radius: 50%;
    border: 2px solid #fff;
    box-shadow: 0 0 0 1.5px var(--warn), 0 1px 4px rgb(0 0 0 / 0.5);
  }
  .cross::before,
  .cross::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    background: #fff;
    box-shadow: 0 0 0 0.5px rgb(0 0 0 / 0.4);
  }
  .cross::before {
    width: 2px;
    height: 8px;
    margin: -4px 0 0 -1px;
  }
  .cross::after {
    width: 8px;
    height: 2px;
    margin: -1px 0 0 -4px;
  }
  .prop-ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .prop-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .prop-t strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .prop-t span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .prop-t .ok {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--good);
  }
  .prop.done {
    opacity: 0.8;
  }
  .convo :global(.chip.run) {
    flex: none;
    min-height: 44px;
    padding: 0 18px;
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
    background: var(--fill-3);
    color: var(--label-3);
  }
  .send:disabled:active {
    transform: none;
  }
  .acts-h {
    margin: 0 2px;
  }
  .convo :global(.chip.notnow) {
    align-self: center;
    min-height: 44px;
    background: none;
    color: var(--label-2);
    font-weight: var(--w-medium, 500);
  }
  .result {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 56px;
    margin-top: 14px;
    padding: 6px 6px 6px 12px;
    border-radius: var(--r-control);
    background: color-mix(in srgb, var(--good) 12%, transparent);
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .result-ic {
    flex: none;
    display: grid;
    place-items: center;
    color: var(--good);
  }
  .skipped {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 12px 2px 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  @media (prefers-reduced-motion: reduce) {
    .result {
      animation: none;
    }
  }
  .send:active {
    transform: scale(0.9);
  }
</style>
