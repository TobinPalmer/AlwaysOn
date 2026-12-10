<!--
  AI vision sheet: sends the frame the user is looking at to POST /ai/vision and streams the answer.
  The captured frame is shown at the top so it's obvious exactly what was shared. Follow-ups reuse the
  same frame; proposed actions appear as chips that run only when tapped (dangerous: hold).
    <VisionSheet bind:open source="screen" prompt="What's on my screen?" capture={() => s.lastBlob} />
-->
<script lang="ts" module>
  import type { IconName } from '$lib/ui/icons';
  /** a follow-up chip: plain prompt, or a short label + full prompt (+ glyph) from the page's context */
  export type Followup = string | { label: string; prompt: string; icon?: IconName };
</script>

<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { sse } from '$lib/core/sse';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { runProposed, type ProposedAction } from '$lib/core/ai';
  import type { Proposal } from '$lib/types/ai';
  import { blobToBase64 } from './stream.svelte.js';

  interface Props {
    open?: boolean;
    source: 'screen' | 'camera';
    /** question asked when the sheet opens */
    prompt: string;
    /** the frame to send (null → the server captures `source` itself) */
    capture: () => Blob | null | Promise<Blob | null>;
    /** 2–3 follow-up chips (contextual to the frame where the page knows it) */
    suggestions?: Followup[];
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
  let b64 = $state<string | null>(null);
  let ctrl: AbortController | null = null;
  let last = false;
  let field = $state<HTMLInputElement>();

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

  /** failed turn → drop it and send the same question with the same frame; keep typing possible */
  function retry(i: number) {
    const t = turns[i];
    if (!t) return;
    haptic('select');
    turns = turns.filter((_, j) => j !== i);
    void run(t.q);
    field?.focus({ preventScroll: true });
  }

  const chips = $derived(
    suggestions
      .map((s) => (typeof s === 'string' ? { label: s, prompt: s, icon: undefined } : s))
      .filter((s) => !turns.some((t) => t.q === s.prompt))
      .slice(0, 3),
  );
  // follow-up rail edge fades (only on the side with more)
  let rail = $state<HTMLDivElement>();
  let railL = $state(false);
  let railR = $state(false);
  function railEdges() {
    if (!rail) return;
    railL = rail.scrollLeft > 4;
    railR = rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 4;
  }
  $effect(() => {
    void chips.length;
    if (!rail) return;
    requestAnimationFrame(railEdges);
    const ro = new ResizeObserver(railEdges);
    ro.observe(rail);
    return () => ro.disconnect();
  });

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
  interface Box {
    x: number;
    y: number;
    w: number;
    h: number;
  }
  const unit = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;
  /** normalized click target of an action (input.click {x, y} + optional control `bounds`), if any */
  function target(a: Act): { x: number; y: number; b: Box } | null {
    const g = a.args as { x?: unknown; y?: unknown; bounds?: Partial<Box> } | null | undefined;
    if (!unit(g?.x) || !unit(g?.y)) return null;
    const bb = g.bounds;
    const b: Box =
      bb && unit(bb.x) && unit(bb.y) && unit(bb.w) && unit(bb.h) && bb.w > 0 && bb.h > 0
        ? { x: bb.x, y: bb.y, w: bb.w, h: bb.h }
        : { x: Math.max(0, g.x - 0.035), y: Math.max(0, g.y - 0.03), w: 0.07, h: 0.06 }; // no bounds: a box around the point
    return { x: g.x, y: g.y, b };
  }
  /**
   * The confirm card's preview: the frame at 2× in a 2:1 window centred (as far as possible) on the
   * target, with the control outlined. Positions are % of the window (top/height: of its height).
   */
  const ZK = 2;
  function zoomed(p: { x: number; y: number; b: Box }) {
    const ih = ZK / thumbAR; // image height in window widths
    const ox = Math.max(0, Math.min(ZK - 1, p.x * ZK - 0.5));
    const oy = Math.max(0, Math.min(Math.max(0, ih - 0.5), p.y * ih - 0.25));
    return {
      img: `width:${ZK * 100}%;left:${-ox * 100}%;top:${-oy * 200}%`,
      box: `left:${(p.b.x * ZK - ox) * 100}%;top:${(p.b.y * ih - oy) * 200}%;width:${p.b.w * ZK * 100}%;height:${p.b.h * ih * 200}%`,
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
  const pendingTargets = $derived.by(() => {
    const t = turns[turns.length - 1];
    if (!t || t.dismissed || !t.tw.done) return [];
    return t.actions
      .filter((a) => a.state !== 'done')
      .map(target)
      .filter((p): p is NonNullable<typeof p> => !!p);
  });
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
            <span class="tbox sm" style="left:{p.b.x * 100}%;top:{p.b.y * 100}%;width:{p.b.w * 100}%;height:{p.b.h * 100}%" aria-hidden="true"></span>
          {/each}
        </span>
        <figcaption><Icon name="image" size={13} stroke={2} /> {pendingTargets.length ? 'Sent this frame · click target outlined' : 'Sent this frame'}</figcaption>
      </figure>
    {/if}
    {#each turns as t, i (i)}
      <p class="q" class:first={i === 0}>{t.q}</p>
      {#if t.error}
        <div class="err" role="alert">
          <span class="err-ic"><Icon name="warning" size={18} stroke={2.2} /></span>
          <span class="err-t"><strong>{t.error}</strong><span>{b64 ? 'Retry sends the same frame and question.' : 'Retry asks the same question again.'}</span></span>
          {#if !busy}
            <Pressable class="chip retry" onclick={() => retry(i)} label="Retry — send the same frame and question again">
              <Icon name="refresh" size={15} stroke={2.4} />Retry
            </Pressable>
          {/if}
        </div>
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
              {#if p && a.state !== 'done'}
                {@const z = zoomed(p)}
                <span class="pv" role="img" aria-label={`Preview: ${a.title}, outlined on your screen`}>
                  <img src={thumb} alt="" style={z.img} draggable="false" />
                  <span class="tbox" style={z.box}></span>
                </span>
              {/if}
              <div class="prop-row">
                <span class="prop-ic" class:warn={a.dangerous}><Icon name={kindIcon(a)} size={18} stroke={2} /></span>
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
    {#if chips.length && !busy && turns.length}
      <div class="sugg" role="list" aria-label="Follow-up questions" bind:this={rail} onscroll={railEdges} style:--fl={railL ? '24px' : '0px'} style:--fr={railR ? '28px' : '0px'}>
        {#each chips as s (s.prompt)}
          <Pressable class="chip ghost" onclick={() => ask(s.prompt)} label={s.prompt}>
            {#if s.icon}<Icon name={s.icon} size={14} stroke={2.2} />{/if}{s.label}
          </Pressable>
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
      <input bind:this={field} bind:value={input} placeholder="Ask about this frame" enterkeyhint="send" autocomplete="off" aria-label="Ask about this frame" />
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
  /* the click target, outlined on the frame (thumbnail + the confirm card's zoomed preview) */
  .tbox {
    position: absolute;
    box-sizing: border-box;
    min-width: 14px;
    min-height: 12px;
    border-radius: 6px;
    border: 2px solid var(--warn);
    box-shadow:
      0 0 0 1.5px rgb(255 255 255 / 0.9),
      0 0 0 999px rgb(0 0 0 / 0.28);
    animation: tpulse 1.6s ease-in-out infinite;
    pointer-events: none;
  }
  .tbox.sm {
    min-width: 8px;
    min-height: 6px;
    border-width: 1.5px;
    border-radius: 3px;
    box-shadow:
      0 0 0 1px rgb(255 255 255 / 0.9),
      0 0 0 999px rgb(0 0 0 / 0.22);
  }
  @keyframes tpulse {
    50% {
      border-color: color-mix(in srgb, var(--warn) 55%, #fff);
    }
  }
  .shot-img {
    overflow: hidden;
    border-radius: var(--r-inner);
  }
  .pv {
    position: relative;
    display: block;
    width: 100%;
    aspect-ratio: 2 / 1;
    overflow: hidden;
    border-radius: 10px;
    background: #0b0c0e;
    box-shadow: 0 0 0 0.5px var(--hairline);
  }
  .pv img {
    position: absolute;
    max-width: none;
    height: auto;
    display: block;
    pointer-events: none;
    user-select: none;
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
    .tbox {
      animation: none;
    }
  }
  .err {
    display: flex;
    gap: 10px;
    align-items: center;
    margin-top: 2px;
    padding: 8px 8px 8px 12px;
    border-radius: var(--r-control);
    background: color-mix(in srgb, var(--warn) 11%, transparent);
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .err-ic {
    flex: none;
    display: grid;
    place-items: center;
    color: var(--warn);
  }
  .err-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .err-t strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .err-t span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .convo :global(.chip.retry) {
    flex: none;
    min-height: 44px;
    padding: 0 16px;
    background: var(--accent);
    color: var(--on-accent);
  }
  .acts {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 14px;
  }
  .sugg {
    display: flex;
    gap: 8px;
    margin: 14px -20px 0;
    padding: 0 20px;
    overflow-x: auto;
    scrollbar-width: none;
    --fl: 0px;
    --fr: 0px;
    -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
    mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
  }
  .sugg::-webkit-scrollbar {
    display: none;
  }
  .sugg :global(.chip) {
    flex: none;
    min-height: 44px;
    white-space: nowrap;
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
  .prop-ic.warn {
    background: color-mix(in srgb, var(--warn) 15%, transparent);
    color: var(--warn);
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
