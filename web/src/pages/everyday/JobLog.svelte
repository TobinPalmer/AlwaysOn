<!-- Live log sheet for a package job: streams `packages.log`, shows step results, cancel, and an AI diagnosis
     for failed / partial runs. --><script lang="ts">
  import type { PackageJob, PackagesLogLine, PackagesTopic } from '$lib/types/packages';
  import { api } from '$lib/core/api';
  import { on, topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import { took } from './cal';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import AiAnswer from './AiAnswer.svelte';

  interface Props {
    open: boolean;
    job: string | null;
    /** manager id → display name */
    nameOf: (id: string) => string;
  }
  let { open = $bindable(), job, nameOf }: Props = $props();

  type Line = { text: string; stream: PackagesLogLine['stream'] };
  const pk = topic<PackagesTopic>('packages');
  let detail = $state<PackageJob | null>(null);
  let lines = $state<Line[]>([]);
  let error = $state<string | null>(null);
  let loading = $state(false);
  let cancelling = $state(false);
  let aiNonce = $state(0);
  let logEl = $state<HTMLDivElement>();
  let pinned = true;

  const guess = (t: string): Line['stream'] => (/^[▶✓✗■]|^cancelled$/.test(t) ? 'meta' : /(error|failed|fatal|denied)/i.test(t) ? 'stderr' : 'stdout');

  // live brief from the topic (status / progress update without refetching)
  const live = $derived(pk.value?.jobs.find((j) => j.id === job) ?? null);
  const j = $derived(live ? { ...(detail ?? live), ...live, results: live.results?.length ? live.results : (detail?.results ?? []) } : detail);
  const running = $derived(j?.status === 'running');

  $effect(() => {
    if (!open || !job) return;
    const id = job;
    let buffered: Line[] = [];
    let loaded = false;
    lines = [];
    detail = null;
    error = null;
    loading = true;
    aiNonce = 0;
    pinned = true;
    const off = on<PackagesLogLine>('packages.log', (l) => {
      if (l.job !== id) return;
      const ln = { text: l.line, stream: l.stream };
      if (loaded) lines.push(ln);
      else buffered.push(ln);
    });
    api
      .get<PackageJob>(`/packages/jobs/${encodeURIComponent(id)}`, { query: { tail: 400 } })
      .then((r) => {
        detail = r;
        const base = r.log_tail.map((t) => ({ text: t, stream: guess(t) }));
        // drop buffered lines that the tail already contains
        const last = base.at(-1)?.text;
        const k = last ? buffered.findLastIndex((b) => b.text === last) : -1;
        lines = [...base, ...buffered.slice(k + 1)];
      })
      .catch((e) => (error = (e as Error).message))
      .finally(() => {
        loaded = true;
        buffered = [];
        loading = false;
      });
    return () => off();
  });

  // keep the log pinned to the bottom while streaming unless the user scrolled up
  $effect(() => {
    void lines.length;
    if (logEl && pinned) queueMicrotask(() => logEl && (logEl.scrollTop = logEl.scrollHeight));
  });
  function onScroll() {
    if (!logEl) return;
    pinned = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 24;
  }

  async function cancel() {
    if (!job) return;
    cancelling = true;
    try {
      await api.post(`/packages/jobs/${encodeURIComponent(job)}/cancel`);
      haptic('warning');
    } catch (e) {
      toast.error(e);
    } finally {
      cancelling = false;
    }
  }
  async function copyLog() {
    try {
      await navigator.clipboard.writeText(lines.map((l) => l.text).join('\n'));
      haptic('success');
      toast.success('Log copied');
    } catch {
      toast.warning('Couldn’t access the clipboard');
    }
  }

  const STATUS = {
    running: { label: 'Updating', icon: 'download', tone: 'accent' },
    success: { label: 'Completed', icon: 'check-circle', tone: 'good' },
    partial: { label: 'Finished with errors', icon: 'warning', tone: 'warn' },
    failed: { label: 'Failed', icon: 'error', tone: 'bad' },
    cancelled: { label: 'Cancelled', icon: 'close', tone: 'neutral' },
  } as const;
  const st = $derived(j ? STATUS[j.status] : null);
  const pct = $derived(j && j.steps_total ? j.steps_done / j.steps_total : 0);
  const failed = $derived(j ? j.results.filter((r) => !r.ok) : []);
  const aiContext = $derived({
    topic: 'packages.job',
    title: 'Update log',
    data: j ? { manager: j.manager, status: j.status, failed: failed.map((r) => ({ pkg: r.label, code: r.code })), log: lines.slice(-80).map((l) => l.text) } : null,
  });
</script>

<Sheet bind:open title={j ? `${nameOf(j.manager)} update` : 'Update'} subtitle={j ? (j.finished_ms ? `${ago(j.finished_ms)} · took ${took(j.finished_ms - j.started_ms)}` : `Started ${ago(j.started_ms)}`) : undefined} detents={['large']}>
  {#if j && st}
    <div class="hd tone-{st.tone}">
      <span class="hi">
        {#if running}<Spinner size={20} />{:else}<Icon name={st.icon} size={22} stroke={2} />{/if}
      </span>
      <div class="ht">
        <p class="hl">{running && j.current ? `Updating ${j.current}…` : st.label}</p>
        <p class="hs num">{j.steps_done} of {j.steps_total} {j.steps_total === 1 ? 'step' : 'steps'}{failed.length ? ` · ${failed.length} failed` : ''}</p>
      </div>
    </div>
    <span class="prog tone-{st.tone}" aria-hidden="true"><span style="transform:scaleX({running ? Math.max(0.04, pct) : 1})"></span></span>

    {#if j.results.length}
      <ul class="res" aria-label="Results">
        {#each j.results as r, i (i)}
          <li class:bad={!r.ok}>
            <Icon name={r.ok ? 'check' : 'close'} size={15} stroke={2.6} />
            <span class="rl">{r.label}</span>
            {#if !r.ok}<span class="rc num">exit {r.code}</span>{/if}
          </li>
        {/each}
      </ul>
    {/if}
  {/if}

  <div class="log" bind:this={logEl} onscroll={onScroll} role="log" aria-live="polite" aria-label="Output">
    {#if loading && !lines.length}
      <p class="ph">Loading output…</p>
    {:else if error}
      <p class="ph">{error}</p>
    {:else if !lines.length}
      <p class="ph">{running ? 'Waiting for output…' : 'No output was recorded.'}</p>
    {/if}
    {#each lines as l, i (i)}
      <div class="ln {l.stream}" class:ok={l.text.startsWith('✓')} class:err={l.text.startsWith('✗')}>{l.text}</div>
    {/each}
  </div>

  {#if aiNonce}
    <div class="ai"><AiAnswer context={aiContext} question="Why did this update fail, and how do I fix it?" title="Diagnosis" nonce={aiNonce} onclose={() => (aiNonce = 0)} /></div>
  {/if}

  <div class="btns">
    {#if running}
      <Button variant="destructive" full icon="close" loading={cancelling} onclick={cancel}>Stop update</Button>
    {:else if failed.length && (!caps.known || caps.has('ai')) && !aiNonce}
      <Button variant="tinted" full icon="sparkle" onclick={() => (aiNonce = Date.now())}>Why did it fail?</Button>
    {/if}
    <Button variant="gray" full icon="copy" disabled={!lines.length} onclick={copyLog}>Copy log</Button>
  </div>
</Sheet>

<style>
  .hd {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .hi {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: color-mix(in oklch, var(--tone) 16%, transparent);
    color: var(--tone);
  }
  .tone-accent { --tone: var(--accent); }
  .tone-good { --tone: var(--good); }
  .tone-warn { --tone: var(--warn); }
  .tone-bad { --tone: var(--bad); }
  .tone-neutral { --tone: var(--label-2); }
  .ht {
    min-width: 0;
  }
  .hl {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hs {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .prog {
    display: block;
    height: 4px;
    margin: 14px 0 4px;
    border-radius: 2px;
    background: var(--fill);
    overflow: hidden;
  }
  .prog span {
    display: block;
    height: 100%;
    background: var(--tone);
    transform-origin: left;
    transition: transform 600ms var(--ease-out);
  }
  .res {
    list-style: none;
    margin: 12px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .res li {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-subhead);
    color: var(--good);
  }
  .res li.bad {
    color: var(--bad);
  }
  .rl {
    flex: 1;
    min-width: 0;
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rc {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .log {
    margin-top: 16px;
    height: auto;
    max-height: 42vh;
    min-height: 120px;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 12px 14px;
    border-radius: 14px;
    background: var(--fill-2, var(--fill));
    font-family: var(--font-mono);
    font-size: 11.5px;
    line-height: 1.55;
    -webkit-user-select: text;
    user-select: text;
  }
  .ln {
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--label-2);
  }
  .ln.meta {
    color: var(--label);
    font-weight: 600;
    margin-top: 4px;
  }
  .ln.stderr {
    color: var(--warn);
  }
  .ln.ok {
    color: var(--good);
  }
  .ln.err {
    color: var(--bad);
  }
  .ph {
    color: var(--label-3);
    font-family: var(--font-ui);
    font-size: var(--fs-footnote);
  }
  .ai {
    margin-top: 14px;
  }
  .btns {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 16px;
  }
</style>
