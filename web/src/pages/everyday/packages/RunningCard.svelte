<!-- Live progress for every running update job, with View log and Stop. -->
<script lang="ts">
  import type { PackageJob } from '$lib/types/packages';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';

  interface Props {
    jobs: PackageJob[];
    nameOf: (id: string) => string;
    all?: boolean;
    /** the miner was paused for this update and resumes afterwards */
    minerPaused?: boolean;
    stopping?: boolean;
    onlog: (id: string) => void;
    onstop: () => void;
  }
  let { jobs, nameOf, all = false, minerPaused = false, stopping = false, onlog, onstop }: Props = $props();

  const done = $derived(jobs.reduce((n, j) => n + j.steps_done, 0));
  const totalSteps = $derived(jobs.reduce((n, j) => n + Math.max(1, j.steps_total), 0));
  const cur = $derived(jobs.find((j) => j.current) ?? jobs[0]);
  const sources = $derived(jobs.map((j) => nameOf(j.manager)));
  const frac = $derived(Math.max(0.04, Math.min(1, (done + 0.35) / Math.max(1, totalSteps))));
</script>

<Card padding="normal" class="upd-run">
  <div class="rj" aria-live="polite">
    <span class="sp"><Spinner size={22} /></span>
    <div class="rjt">
      <p class="rjl">{stopping ? 'Stopping after this one…' : cur?.current ? `Updating ${cur.current}` : `Starting ${nameOf(cur?.manager ?? '')}…`}</p>
      <p class="rjs">
        <NumberRoll value={done} /> of {totalSteps} · {sources.slice(0, 2).join(' + ')}{sources.length > 2 ? ` +${sources.length - 2}` : ''}{all ? ' · Update All' : ''}
      </p>
    </div>
  </div>
  <span class="rjp" aria-hidden="true"><span style="transform:scaleX({frac})"></span></span>
  {#if minerPaused}
    <p class="mn"><Icon name="pause" size={13} stroke={2.4} />Mining is paused and resumes when this finishes</p>
  {/if}
  <div class="rb">
    <Button variant="gray" size="sm" icon="terminal" onclick={() => onlog(cur.id)}>View log</Button>
    <Button variant="plain" size="sm" icon="stop" disabled={stopping} haptic="warning" onclick={onstop} class="stop">{stopping ? 'Stopping…' : 'Stop'}</Button>
  </div>
</Card>

<style>
  :global(.card.upd-run) {
    margin-bottom: var(--sp-5);
  }
  .rj {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .sp {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 11px;
    background: color-mix(in oklch, var(--accent) 12%, transparent);
  }
  .rjt {
    flex: 1;
    min-width: 0;
  }
  .rjl {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rjs {
    display: flex;
    align-items: baseline;
    gap: 0.28em;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
  }
  .rjp {
    display: block;
    height: 4px;
    margin-top: 14px;
    border-radius: 2px;
    background: var(--fill);
    overflow: hidden;
  }
  .rjp span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 600ms var(--ease-out);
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
  .rb :global(.stop) {
    color: var(--bad);
  }
</style>
