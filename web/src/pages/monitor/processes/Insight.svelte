<!--
  "What is this?" for one process / app.
  - Known executables show the cached signature one-liner (signatures.ts) plus a deep-dive button.
  - Unknown or unsigned binaries, anything above 20% CPU, and anything running above its own
    baseline stream an explanation automatically (POST /ai/process-insight) with the baseline and
    current usage in the body so the answer can say "usually 1%, now 11%".
  - Finished answers are cached per executable (localStorage) and shown with "Answered 2 h ago".
  - Proposals (end, set priority…) render through AiAnswer: dangerous ones need a hold.
  - Every finished answer ends in deterministic next steps (Efficiency mode / Lower priority / End),
    skipping any the AI already proposed; End needs a hold (ProposalChips).
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import type { ProposedAction } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { haptic } from '$lib/core/haptics';
  import { ago } from '$lib/core/format';
  import type { Proposal } from '$lib/types/ai';
  import AiAnswer from '../AiAnswer.svelte';
  import { AiStream } from '../stream.svelte.js';
  import { friendlyName, signatureFor } from './signatures';
  import { lowerPriority, PRIORITY_LABEL, type Anomaly, type Baseline, type Priority, type ProcDetails, type Row } from './model';

  interface Props {
    row: Row;
    details: ProcDetails | null;
    /** details request finished (ok or not): safe to decide on auto-run */
    ready: boolean;
    anomaly: Anomaly | null;
    baseline: Baseline | undefined;
    /** opened via "What is this?" / ai=1 / the Unusual badge: always stream */
    force?: boolean;
    onexecuted?: (p: Proposal) => void;
    /** what the agent supports, for the follow-up chips */
    caps?: { efficiency: boolean; priority: boolean };
    priority?: Priority | null;
    onefficiency?: (row: Row, on: boolean) => unknown;
    onsetpriority?: (row: Row, p: Priority) => unknown;
    onkill?: (row: Row, all: boolean) => unknown;
    /** efficiency mode is already offered next to the anomaly: don't repeat it as a chip */
    skipEco?: boolean;
  }
  let { row, details, ready, anomaly, baseline, force = false, onexecuted, caps, priority = null, onefficiency, onsetpriority, onkill, skipEco = false }: Props = $props();

  const KEY = 'ao.monitor.processes.insights';
  const MAX = 40;
  /** cached answers for busy / unusual processes go stale quickly */
  const FRESH_MS = 30 * 60_000;
  const KEEP_MS = 14 * 86_400_000;
  type Cached = { text: string; at: number };

  const cacheKey = $derived((row.exe || row.name).toLowerCase());
  function readCache(): Record<string, Cached> {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
    } catch {
      return {};
    }
  }
  function writeCache(k: string, v: Cached) {
    try {
      const all = readCache();
      all[k] = v;
      const keep = Object.entries(all)
        .filter(([, c]) => Date.now() - c.at < KEEP_MS)
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, MAX);
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(keep)));
    } catch {
      /* storage full / private mode: just don't cache */
    }
  }

  // read once per process (the sheet re-mounts this component per row key)
  let cached = $state<Cached | null>(null);
  $effect.pre(() => {
    const c = readCache()[cacheKey];
    cached = c && Date.now() - c.at < KEEP_MS ? c : null;
  });

  const sig = $derived(signatureFor(row.name));
  const unsigned = $derived(details != null && details.signer === null);
  const busy = $derived(row.cpu > 20);
  const reason = $derived(
    anomaly ? 'unusual' : unsigned ? 'unsigned' : busy ? 'busy' : !sig ? 'unknown' : null,
  );

  const stream = new AiStream();

  function ask() {
    haptic('light');
    const pid = row.pids[0];
    void stream.start('/ai/process-insight', {
      pid,
      pids: row.pids.slice(0, 32),
      name: row.name,
      title: row.title,
      description: row.desc ?? undefined,
      exe: row.exe,
      signer: details?.signer,
      cmdline: details?.cmdline ?? undefined,
      group_count: row.count,
      current: { cpu: row.cpu, mem: row.mem, gpu: row.gpu, disk: row.disk },
      baseline: baseline ? { cpu_p50: baseline.cpu_p50, cpu_p95: baseline.cpu_p95, mem_p50: baseline.mem_p50 } : null,
      anomaly: anomaly ? { kind: anomaly.kind, usual: anomaly.usual, ratio: Math.round(anomaly.ratio * 10) / 10 } : null,
      reason,
    });
  }

  /** the anomaly card's "Ask why": stream unless an answer is already coming / here */
  export function why() {
    if (stream.running || (stream.started && !stream.error)) return;
    ask();
  }

  // auto-run once, when the reason warrants it and the cache doesn't already answer it
  let decided = false;
  $effect(() => {
    if (decided || !ready) return;
    decided = true;
    const c = cached;
    const fresh = c && (reason === 'unknown' || reason === 'unsigned' || !reason ? true : Date.now() - c.at < FRESH_MS);
    if (force || (reason && !fresh)) ask();
  });

  // cache the finished answer
  $effect(() => {
    if (stream.finishedAt && !stream.error && stream.tw.target) {
      const v = { text: stream.tw.target, at: stream.finishedAt };
      writeCache(cacheKey, v);
      cached = v;
    }
  });
  $effect(() => () => stream.cancel());

  const showCached = $derived(!stream.started && cached != null);

  // ------------------------------------------------------------------ follow-up chips
  // The answer should end in something you can do. These are computed locally (not by the model) so
  // they're always correct for this process and what the agent supports.
  const answered = $derived((stream.started && !!stream.finishedAt && !stream.error && stream.tw.done) || showCached);
  const next = $derived.by<ProposedAction[]>(() => {
    if (row.prot) return [];
    const proposed = stream.proposals.map((p) => p.action).join(' ');
    const short = friendlyName(row.name, { description: row.desc, short: true });
    const out: ProposedAction[] = [];
    if (!skipEco && caps?.efficiency && onefficiency && row.eco === false && !/efficien/.test(proposed))
      out.push({ id: 'eco', action: 'process.set_efficiency', title: 'Efficiency mode', reason: 'Runs it at low power, last in line when the PC is busy.' });
    const lower = lowerPriority(priority);
    if (caps?.priority && onsetpriority && lower && !/priority/.test(proposed))
      out.push({ id: 'prio', action: 'process.set_priority', title: 'Lower priority', reason: `${PRIORITY_LABEL[priority ?? 'normal']} to ${PRIORITY_LABEL[lower]}` });
    if (onkill && !/kill|end|terminate/.test(proposed))
      out.push({
        id: 'end',
        action: 'process.kill',
        title: row.count > 1 ? `End all ${row.count}` : `End ${short}`,
        dangerous: true,
        reason: `Closes ${short} now. Anything unsaved in it is lost.`,
      });
    return out;
  });
  let chipStatus = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  async function runNext(a: ProposedAction) {
    if (a.id === 'eco') await onefficiency?.(row, true);
    else if (a.id === 'prio') {
      const lower = lowerPriority(priority);
      if (lower) await onsetpriority?.(row, lower);
    } else if (a.id === 'end') await onkill?.(row, row.count > 1);
  }
  const NOTE: Record<string, string> = {
    unusual: 'Running well above its usual level — here’s why that might be.',
    unsigned: 'This program isn’t digitally signed, so it’s worth knowing what it is.',
    busy: 'Using a lot of CPU right now.',
  };
</script>

<section class="ins" aria-label="What is this?">
  <div class="head">
    <span class="title"><Icon name="sparkle" size={15} stroke={2.2} /> What is this?</span>
    {#if (stream.started && !stream.running) || showCached}
      <Button variant="plain" size="sm" icon="refresh" onclick={ask}>Ask again</Button>
    {/if}
  </div>

  {#if sig}
    <div class="sig">
      <span class="sigt">{row.title}</span>
      {#if sig.publisher.toLowerCase() !== row.title.toLowerCase()}<span class="sigp">{sig.publisher}</span>{/if}
    </div>
    <p class="blurb">{sig.blurb}</p>
  {:else if unsigned}
    <p class="flag"><Icon name="warning" size={14} stroke={2.2} /> Not signed by a publisher</p>
  {/if}

  {#if stream.started}
    {#if reason && NOTE[reason] && stream.running && !stream.tw.shown}<p class="note">{NOTE[reason]}</p>{/if}
    <AiAnswer {stream} onretry={ask} {onexecuted} />
  {:else if showCached && cached}
    <div class="answer">{@html md(cached.text)}</div>
    <p class="when">Answered {ago(cached.at)}</p>
  {:else if sig}
    <Button variant="tinted" icon="sparkle" onclick={ask}>{anomaly || busy ? 'Why is it this busy?' : 'Is this normal?'}</Button>
  {:else}
    <p class="hint">Find out what {row.title} does, whether this much use is normal for it, and if it’s safe to end.</p>
    <Button variant="tinted" icon="sparkle" onclick={ask}>Ask AI</Button>
  {/if}

  {#if answered && next.length}
    <ProposalChips class="next" actions={next} bind:status={chipStatus} runner={runNext} />
  {/if}
</section>

<style>
  .ins {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--accent-softer);
  }
  .ins > :global(.btn) {
    align-self: flex-start;
  }
  /* the section's gap already spaces the chips from the answer */
  .ins > :global(.pc.next) {
    margin-top: 0;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    min-height: 28px;
    margin-bottom: calc(-1 * var(--sp-1));
  }
  .title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .sig {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
  }
  .sigt {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
  }
  .sigp {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .blurb,
  .hint,
  .note {
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.4;
  }
  .blurb {
    margin-top: calc(-1 * var(--sp-2));
  }
  .flag {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--warn);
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
  .answer :global(strong) {
    font-weight: var(--w-semibold);
  }
  .answer :global(code) {
    font-family: var(--font-mono);
    font-size: 0.86em;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--fill);
    overflow-wrap: anywhere;
  }
  .when {
    margin: calc(-1 * var(--sp-1)) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
</style>
