<script lang="ts">
  // One recent command: three lines (command · meta · first output line), swipe left for Run Again /
  // Copy Output / Delete, long-press for the full menu, tap to open its output. Failed rows offer
  // "Ask AI Why" (inline diagnosis from the job's output) and one-tap "Fix It" (the first step of the
  // AI plan, proposed right here; running it continues the plan under the output card).
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { sse } from '$lib/core/sse';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';
  import { ago } from '$lib/core/format';
  import type { ShellJob } from '$lib/types/extras';
  import { STATUS, dirLabel, isDangerous, joinMeta, runTime, shellMeta, statusText } from '../term';
  import { stripAnsi } from './ansi';
  import { fadeEnd, softBreaks } from './fade';
  import { markCoach } from '$lib/ui/CoachMark.svelte';
  import { FixPlan, type Runner } from './plan.svelte.js';
  import type { Job } from './model';
  import DangerNote from './DangerNote.svelte';

  interface Props {
    job: Job;
    now: number;
    active: boolean;
    open: boolean;
    aiOn: boolean;
    menu: MenuItem[];
    runner: Runner;
    onopenchange: (open: boolean) => void;
    onselect: () => void;
    onrunagain: () => void;
    oncopy: () => void;
    ondelete: () => void;
    /** hand a started plan to the page (shown as the Fix It card) */
    onadopt: (plan: FixPlan) => void;
    /** name the shell in the meta line (only when rows from several shells are mixed, e.g. All Tabs) */
    showShell?: boolean;
  }
  let { job, now, active, open, aiOn, menu, runner, onopenchange, onselect, onrunagain, oncopy, ondelete, onadopt, showShell = false }: Props = $props();

  const running = $derived(job.status === 'running');
  const tone = $derived(running && job.waiting ? 'warn' : STATUS[job.status].tone);
  const failed = $derived(job.status === 'failed' || job.status === 'timeout' || job.status === 'error');
  const ACT = $derived(running ? 144 : 216);
  const took = $derived(runTime(job, now));
  // the trailing slot: what you need to know at a glance. A success's check icon already says "Exit 0",
  // so it shows how long it took; failures show their exit code; a live run its elapsed time.
  const slot = $derived(running ? (job.waiting ? 'Needs Input' : took) : job.status === 'success' ? took : statusText(job));
  const slotTone = $derived(running && !job.waiting ? 'accent' : job.status === 'success' ? 'time' : tone);
  // meta: [shell when mixed] · [duration, when the slot shows a status instead] · relative time
  const metaText = $derived(joinMeta(showShell && shellMeta(job.shell).label, !running && job.status !== 'success' && took, ago(job.started_ms, now)));

  // ------------------------------------------------------------------ swipe
  let x = $state(0);
  let dragging = $state(false);
  $effect(() => {
    if (!dragging) x = open ? -ACT : 0;
  });
  let sx = 0;
  let sy = 0;
  let base = 0;
  let axis: 'x' | 'y' | null = null;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  let suppress = false;

  function down(e: PointerEvent) {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.ai-btns')) return;
    sx = lastX = e.clientX;
    sy = e.clientY;
    lastT = performance.now();
    vx = 0;
    base = x;
    axis = null;
  }
  function move(e: PointerEvent) {
    if (!(e.buttons & 1) && e.pointerType === 'mouse') return;
    if (sx === 0 && sy === 0) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (axis === 'x') {
        dragging = true;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }
    }
    if (axis !== 'x') return;
    e.preventDefault();
    const t = performance.now();
    vx = (e.clientX - lastX) / Math.max(1, t - lastT);
    lastX = e.clientX;
    lastT = t;
    let nx = base + dx;
    if (nx > 0) nx = rubber(nx, 120);
    else if (nx < -ACT) nx = -ACT - rubber(-ACT - nx, 160);
    x = nx;
  }
  function up() {
    sx = sy = 0;
    if (!dragging) return;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    const shouldOpen = vx < -0.35 || (vx < 0.35 && x < -ACT / 2);
    dragging = false;
    x = shouldOpen ? -ACT : 0;
    if (shouldOpen !== open) {
      haptic(shouldOpen ? 'tick' : 'light');
      onopenchange(shouldOpen);
    }
    // they found the gesture: the swipe tip has done its job
    if (shouldOpen) markCoach('terminal-swipe');
  }
  function click(e: MouseEvent) {
    if (suppress || (e.target as HTMLElement).closest('.ai-btns')) return;
    if (open) onopenchange(false);
    else {
      haptic('light');
      onselect();
    }
  }
  function key(e: KeyboardEvent) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onselect();
    } else if (e.key === 'Delete' || e.key === 'Backspace' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onopenchange(!open);
    }
  }
  function act(fn: () => void) {
    onopenchange(false);
    fn();
  }

  // ------------------------------------------------------------------ inline AI
  let mode = $state<'why' | 'fix' | null>(null);
  const docTw = new Typewriter();
  let docErr = $state<string | null>(null);
  let docCtl: AbortController | null = null;
  let plan = $state<FixPlan | null>(null);
  const step = $derived(plan?.steps[0] ?? null);

  async function lines() {
    const full = await api.get<ShellJob>(`/shell/jobs/${encodeURIComponent(job.id)}`, { timeoutMs: 8000 });
    return (full.lines ?? []).filter((l) => (l.stream as string) !== 'stdin');
  }

  async function why() {
    close();
    mode = 'why';
    haptic('light');
    const my = (docCtl = new AbortController());
    try {
      const ls = await lines();
      const body = {
        source: `${shellMeta(job.shell).name}: ${job.command} (${statusText(job)})`,
        lines: [...ls.map((l) => (l.stream === 'stderr' ? '[stderr] ' : '') + stripAnsi(l.line)), `[exit] ${statusText(job)}`],
      };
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
      docErr = e instanceof ApiError ? e.message : (e as Error).message || 'The assistant ran into a problem';
    }
  }

  function fix() {
    close();
    mode = 'fix';
    haptic('light');
    plan = new FixPlan({ id: job.id, shell: job.shell, command: job.command, cwd: job.cwd, status: job.status, code: job.code, tail: [] }, runner);
    plan.next();
  }
  function runStep() {
    const p = plan;
    const s = step;
    if (!p || !s) return;
    onadopt(p);
    p.run(s);
    plan = null;
    mode = null;
  }
  function stepByStep() {
    // keep the explanation, continue in the page's Fix It card without running yet
    const p = plan;
    if (!p) return;
    onadopt(p);
    plan = null;
    mode = null;
  }
  function close() {
    docCtl?.abort();
    docCtl = null;
    docTw.reset();
    docErr = null;
    plan?.stop();
    plan = null;
    mode = null;
  }
  $effect(() => () => {
    docCtl?.abort();
    plan?.stop();
  });

  const fence = /```[\s\S]*?(```|$)/g;
  const stepText = $derived(step ? step.text.replace(fence, '').trim() : '');
</script>

<div class="hrow" class:active data-job={job.id}>
  <ContextMenu items={menu} title={job.command}>
    <div class="swipe">
      <!-- the action layer stays invisible until a swipe starts, so it can never peek past the rounded clip -->
      <div class="acts" class:on={dragging || open || x < 0} style="width:{ACT}px" aria-hidden={!open}>
        <button type="button" class="a run" tabindex={open ? 0 : -1} onclick={() => act(onrunagain)}><Icon name="restart" size={19} stroke={2.2} /><span>Run Again</span></button>
        <button type="button" class="a copy" tabindex={open ? 0 : -1} onclick={() => act(oncopy)}><Icon name="copy" size={19} stroke={2.2} /><span>Copy Output</span></button>
        {#if !running}
          <button type="button" class="a del" tabindex={open ? 0 : -1} onclick={() => act(ondelete)}><Icon name="trash" size={19} stroke={2.2} /><span>Delete</span></button>
        {/if}
      </div>
      <div
        class="front"
        class:dragging
        style="transform:translate3d({x}px,0,0)"
        role="button"
        tabindex="0"
        aria-label="{job.command}, {running && job.waiting ? 'waiting for input' : running ? `running for ${took}` : `${statusText(job)}, took ${took}`}, {ago(job.started_ms, now)}{showShell ? `, ${shellMeta(job.shell).label}` : ''}"
        onpointerdown={down}
        onpointermove={move}
        onpointerup={up}
        onpointercancel={up}
        onclick={click}
        onkeydown={key}
      >
        <span class="ic tone-{tone}" class:on={active}>
          {#if running && job.waiting}<Icon name="keyboard" size={14} stroke={2.2} />
          {:else if running}<Spinner size={13} />
          {:else}<Icon name={job.status === 'success' ? 'check' : job.status === 'cancelled' ? 'minus' : job.status === 'timeout' ? 'clock' : 'close'} size={14} stroke={2.6} />{/if}
        </span>
        <span class="main">
          <span class="l1">
            <span class="cmd">{job.command}</span>
            <span class="st tone-{slotTone} num">{slot}</span>
          </span>
          <span class="l2 num">
            <span>{metaText}</span>{#if job.cwd}<span class="sep" aria-hidden="true">{' · '}</span><span class="cwd"><Icon name="folder" size={11} /><span class="sr">in </span>{dirLabel(job.cwd)}</span>{/if}
          </span>
          {#if job.preview}<span class="l3">{job.preview}</span>{/if}
          {#if failed && aiOn}
            <span class="ai-btns">
              <button type="button" class="ai-b" class:on={mode === 'why'} onclick={() => (mode === 'why' ? close() : why())}><Icon name="sparkle" size={13} /> Ask AI Why</button>
              <button type="button" class="ai-b fix" class:on={mode === 'fix'} onclick={() => (mode === 'fix' ? close() : fix())}><Icon name="wand" size={13} /> Fix It</button>
            </span>
          {/if}
        </span>
      </div>
    </div>
  </ContextMenu>

  {#if mode === 'why'}
    <section class="ai" aria-label="Why it failed">
      {#if docErr}
        <p class="err"><Icon name="warning" size={14} /> {docErr}</p>
        <div class="row-acts"><Button variant="tinted" size="sm" onclick={why}>Try Again</Button><Button variant="plain" size="sm" onclick={close}>Close</Button></div>
      {:else if !docTw.shown}
        <Skeleton lines={2} />
      {:else}
        <div class="md selectable" class:typing={!docTw.done}>{@html md(docTw.shown)}</div>
        {#if docTw.done}
          <div class="row-acts">
            <Button variant="filled" size="sm" icon="wand" onclick={fix}>Fix It</Button>
            <Button variant="gray" size="sm" onclick={onselect}>Open Output</Button>
            <Button variant="plain" size="sm" onclick={close}>Close</Button>
          </div>
        {/if}
      {/if}
    </section>
  {:else if mode === 'fix' && step}
    {@const danger = !!step.command && isDangerous(step.command)}
    <section class="ai" aria-label="Fix it, step 1">
      {#if step.state === 'error'}
        <p class="err"><Icon name="warning" size={14} /> {step.error}</p>
        <div class="row-acts"><Button variant="tinted" size="sm" onclick={fix}>Try Again</Button><Button variant="plain" size="sm" onclick={close}>Close</Button></div>
      {:else if !step.tw.shown}
        <Skeleton lines={2} />
      {:else}
        {#if stepText}<div class="md selectable" class:typing={step.state === 'thinking' && !step.preview}>{@html md(stepText)}</div>{/if}
        {#if step.preview && step.state !== 'final'}
          <div class="code mono selectable" class:typing={step.state === 'thinking'} use:fadeEnd><span class="p">{shellMeta(step.shell).prompt}</span> {#each softBreaks(step.preview) as seg, i (i)}{seg}<wbr />{/each}</div>
        {/if}
        {#if step.state === 'proposed'}
          {#if danger && step.command}<DangerNote command={step.command} showCommand={false} />{/if}
          <div class="row-acts">
            {#if danger}
              <HoldButton label="Hold to Run" icon="play" tone="bad" onconfirm={runStep} />
            {:else}
              <Button variant="filled" size="sm" icon="play" haptic="medium" onclick={runStep}>Run Step 1</Button>
            {/if}
            <Button variant="gray" size="sm" onclick={stepByStep}>Open Plan</Button>
            <Button variant="plain" size="sm" onclick={close}>Not Now</Button>
          </div>
        {:else if step.state === 'final'}
          <div class="row-acts"><Button variant="plain" size="sm" onclick={close}>Close</Button></div>
        {/if}
      {/if}
    </section>
  {/if}
</div>

<style>
  .hrow {
    position: relative;
  }
  :global(.hrow + .hrow)::before {
    content: '';
    position: absolute;
    z-index: 1;
    left: 56px;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .swipe {
    position: relative;
    overflow: hidden;
  }
  .acts {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    display: flex;
    opacity: 0;
    visibility: hidden;
    /* hide only after the row has sprung shut */
    transition:
      opacity 0s linear 440ms,
      visibility 0s linear 440ms;
  }
  .acts.on {
    opacity: 1;
    visibility: visible;
    transition: none;
  }
  .a {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 0 4px;
    border: 0;
    font: inherit;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    line-height: 1.15;
    text-align: center;
    color: #fff;
  }
  .a.run {
    background: var(--accent);
    color: var(--on-accent);
  }
  .a.copy {
    background: var(--label-3);
  }
  .a.del {
    background: var(--bad);
  }
  .front {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: 12px var(--sp-4);
    min-height: 64px;
    background: var(--surface);
    touch-action: pan-y;
    cursor: pointer;
    transition:
      transform 420ms var(--spring-snappy),
      background-color 250ms;
    -webkit-tap-highlight-color: transparent;
  }
  .front.dragging {
    transition: none;
  }
  .front:active:not(.dragging) {
    background: var(--surface-2);
    transition:
      transform 420ms var(--spring-snappy),
      background-color 0ms;
  }
  .front:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    margin-top: 1px;
    border-radius: 50%;
    background: var(--fill-3);
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .ic.tone-good {
    background: var(--good-bg);
  }
  .ic.tone-bad {
    background: var(--bad-bg);
  }
  .ic.tone-warn {
    background: var(--warn-bg);
  }
  .ic.tone-accent {
    background: var(--accent-soft);
  }
  .ic.on {
    box-shadow:
      0 0 0 2px var(--surface),
      0 0 0 4px var(--accent);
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
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .l1 {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
  }
  .cmd {
    flex: 1;
    min-width: 0;
    font-family: var(--font-mono);
    font-size: var(--fs-subhead);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .st {
    flex: none;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .st.tone-time {
    font-weight: var(--w-regular);
    color: var(--label-3);
  }
  .l2 {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sep {
    white-space: pre;
  }
  .cwd {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    vertical-align: -1px;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .l3 {
    font-family: var(--font-mono);
    font-size: var(--fs-caption1);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ai-btns {
    display: flex;
    gap: var(--sp-2);
    margin-top: 8px;
  }
  .ai-b {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 12px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--cool);
    transition:
      background var(--dur-ui) var(--ease-out),
      scale var(--dur-ui) var(--ease-out);
  }
  .ai-b::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: 44px;
    translate: 0 -50%;
  }
  .ai-b:active {
    scale: 0.95;
  }
  .ai-b.fix {
    background: color-mix(in oklch, var(--cool) 16%, transparent);
  }
  .ai-b.on {
    background: var(--cool);
    color: var(--surface);
  }
  .ai {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: 0 var(--sp-4) var(--sp-4) calc(var(--sp-4) + 28px + var(--sp-3));
    background: var(--surface);
    animation: open var(--dur-ui) var(--ease-out);
  }
  @keyframes open {
    from {
      opacity: 0;
      translate: 0 -4px;
    }
  }
  .md {
    font-size: var(--fs-subhead);
    line-height: 1.45;
    color: var(--label);
    overflow-wrap: anywhere;
  }
  .md :global(p) {
    margin: 0 0 var(--sp-2);
  }
  .md :global(p:last-child) {
    margin-bottom: 0;
  }
  .md :global(code) {
    font-family: var(--font-mono);
    font-size: 0.86em;
    padding: 1px 5px;
    border-radius: var(--r-xs);
    background: var(--fill-3);
  }
  .code {
    padding: 10px 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
    line-height: 1.5;
    white-space: pre-wrap;
    /* wrap at spaces and after / ; | , (the <wbr>s), never mid-word; scroll if a token is too long */
    overflow-wrap: normal;
    word-break: keep-all;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .code::-webkit-scrollbar {
    display: none;
  }
  .code:global([data-more]) {
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  }
  .p {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .row-acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
  }
  .err {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--bad);
  }
  .typing::after {
    content: '';
    display: inline-block;
    width: 0.5em;
    height: 0.5em;
    margin-left: 4px;
    border-radius: 50%;
    background: var(--cool);
    vertical-align: middle;
    animation: ao-pulse 1s infinite;
  }
  :global([data-motion='reduce']) .typing::after,
  :global([data-motion='reduce']) .ai {
    animation: none;
  }
</style>
