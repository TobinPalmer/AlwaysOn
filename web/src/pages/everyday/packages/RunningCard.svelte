<!-- Live progress for every running update job, with View log and Stop. One clear "Updating 3 of 21…" state
     replaces the summary's buttons while anything installs (no greyed-out controls). Not a live region:
     the finish is announced once by the page's toast. -->
<script lang="ts">
  import type { PackageJob } from '$lib/types/packages';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';

  interface Props {
    jobs: PackageJob[];
    nameOf: (id: string) => string;
    all?: boolean;
    /** managers still waiting their turn in Update All */
    queued?: number;
    /** the miner was paused for this update and resumes afterwards */
    minerPaused?: boolean;
    stopping?: boolean;
    onlog: (id: string) => void;
    onstop: () => void;
  }
  let { jobs, nameOf, all = false, queued = 0, minerPaused = false, stopping = false, onlog, onstop }: Props = $props();

  const done = $derived(jobs.reduce((n, j) => n + j.steps_done, 0));
  const totalSteps = $derived(jobs.reduce((n, j) => n + Math.max(1, j.steps_total), 0));
  const cur = $derived(jobs.find((j) => j.current) ?? jobs[0]);
  const step = $derived(Math.min(totalSteps, done + 1));
  const sources = $derived(jobs.map((j) => nameOf(j.manager)));
  const frac = $derived(Math.max(0.04, Math.min(1, (done + 0.35) / Math.max(1, totalSteps))));
</script>

<div class="rj">
  <span class="sp" aria-hidden="true"><Spinner size={22} /></span>
  <div class="rjt">
    <h2 class="rjl num">
      {#if stopping}
        Stopping after this one…
      {:else}
        Updating <NumberRoll value={step} /> of {totalSteps}…
      {/if}
    </h2>
    <p class="rjs">
      {cur?.current ?? `Starting ${nameOf(cur?.manager ?? '')}`} · {sources.slice(0, 2).join(' + ')}{sources.length > 2 ? ` +${sources.length - 2}` : ''}{all && queued ? ` · ${queued} more ${queued === 1 ? 'source' : 'sources'} queued` : ''}
    </p>
  </div>
</div>
<span class="rjp" role="progressbar" aria-label="Update progress" aria-valuemin={0} aria-valuemax={totalSteps} aria-valuenow={done}><span style:transform="scaleX({frac})"></span></span>
{#if minerPaused}
  <p class="mn"><Icon name="pause" size={13} stroke={2.4} />Mining is paused and resumes when this finishes</p>
{/if}
<div class="rb">
  <Button variant="gray" icon="terminal" class="rk-pill" onclick={() => onlog(cur.id)}>View log</Button>
  <Button variant="plain" icon="stop" disabled={stopping} haptic="warning" onclick={onstop} class="rk-pill stop">{stopping ? 'Stopping…' : all ? 'Stop all' : 'Stop'}</Button>
</div>

<style>
  .rj {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .sp {
    flex: none;
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: var(--r-card);
    background: var(--accent-softer);
  }
  .rjt {
    flex: 1;
    min-width: 0;
  }
  .rjl {
    display: flex;
    align-items: baseline;
    gap: 0.28em;
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .rjs {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rjp {
    display: block;
    height: 6px;
    margin-top: 16px;
    border-radius: var(--r-pill);
    background: var(--fill);
    overflow: hidden;
  }
  .rjp span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform var(--dur-spring) var(--spring-smooth);
  }
  .mn {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 10px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .rb {
    display: flex;
    justify-content: space-between;
    margin-top: 12px;
    margin-bottom: -4px;
  }
  .rb :global(.btn.rk-pill) {
    padding: 0 16px;
    font-size: var(--fs-subhead);
  }
  .rb :global(.stop) {
    color: var(--bad);
  }
</style>
