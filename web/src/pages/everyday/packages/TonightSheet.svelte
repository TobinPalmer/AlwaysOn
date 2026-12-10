<!-- Overnight updates: once the PC has been idle after a set hour it pauses mining, installs the low-risk (or
     all) updates, restarts only if one asks for it and resumes mining. The step list is the agent's own
     plan for tonight. PUT /packages/maintenance (backend gap; the mock serves it). -->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { ago } from '$lib/core/format';
  import { clock, hourLabel, type Maintenance, type MaintenanceStep } from './model';

  type Patch = Partial<Pick<Maintenance, 'enabled' | 'at' | 'idle_min' | 'scope' | 'pause_miner' | 'restart'>>;
  interface Props {
    open: boolean;
    mt: Maintenance;
    /** the miner exists on this PC (hides the pause toggle otherwise) */
    hasMiner?: boolean;
    now: number;
    onsave: (p: Patch) => Promise<unknown>;
  }
  let { open = $bindable(), mt, hasMiner = true, now, onsave }: Props = $props();

  // optimistic local edits layered over the live value until the agent confirms
  let draft = $state<Patch>({});
  const v = $derived({ ...mt, ...draft });
  async function set(p: Patch) {
    draft = { ...draft, ...p };
    try {
      await onsave(p);
    } finally {
      const rest = { ...draft };
      for (const k of Object.keys(p) as (keyof Patch)[]) delete rest[k];
      draft = rest;
    }
  }
  const TIMES = ['01:00', '03:00', '05:00'];
  const STEP_ICON: Record<MaintenanceStep['id'], IconName> = { wait: 'moon', pause: 'pause', install: 'download', restart: 'restart', resume: 'play' };
</script>

<Sheet bind:open title="Overnight updates" detents={['large']}>
  <div class="hero">
    <span class="ic" class:on={v.enabled} aria-hidden="true"><Icon name="moon" size={24} stroke={2} /></span>
    <div class="tx">
      <h3>{v.enabled ? (mt.next_ms ? `Next run ${clock(mt.next_ms)}` : 'On') : 'Install updates while you sleep'}</h3>
      <p>{v.enabled ? `${mt.count ?? 0} ${mt.count === 1 ? 'update' : 'updates'} waiting · after ${hourLabel(v.at)} once you’re away` : 'Low-risk updates go in overnight, so they never interrupt you.'}</p>
    </div>
  </div>

  <ListGroup>
    <ListRow title="Overnight updates" icon="moon" iconTint="cool">
      {#snippet accessory()}<Switch checked={v.enabled} label="Overnight updates" onchange={(c) => set({ enabled: c })} />{/snippet}
    </ListRow>
  </ListGroup>

  <div class="dim" class:off={!v.enabled}>
    <ListGroup header="Start after" footer="It waits until nobody has touched the keyboard or mouse for {v.idle_min} minutes and the PC is plugged in.">
      <div class="seg"><Segmented options={TIMES.map((t) => ({ value: t, label: hourLabel(t) }))} value={v.at} label="Start after" onchange={(t) => set({ at: t })} /></div>
      <ListRow title="Idle for" icon="clock" iconTint="neutral">
        {#snippet accessory()}<Stepper value={v.idle_min} min={5} max={60} step={5} unit=" min" label="idle time" size="sm" onchange={(n) => set({ idle_min: n })} />{/snippet}
      </ListRow>
    </ListGroup>

    <ListGroup header="Install" footer={v.scope === 'safe' ? 'Major versions, pinned apps and BIOS stay put. You choose those yourself.' : 'Everything except BIOS updates and versions you skipped.'}>
      <div class="seg">
        <Segmented options={[{ value: 'safe', label: 'Low-risk only' }, { value: 'all', label: 'Everything' }]} value={v.scope} label="What to install" onchange={(s) => set({ scope: s as Maintenance['scope'] })} />
      </div>
      {#if hasMiner}
        <ListRow title="Pause mining" subtitle="Resumes when updates finish" icon="pause" iconTint="warn">
          {#snippet accessory()}<Switch checked={v.pause_miner} label="Pause mining" onchange={(c) => set({ pause_miner: c })} />{/snippet}
        </ListRow>
      {/if}
      <ListRow title="Restart if needed" subtitle="Only when an update asks for it" icon="restart" iconTint="accent">
        {#snippet accessory()}<Switch checked={v.restart === 'if_needed'} label="Restart if needed" onchange={(c) => set({ restart: c ? 'if_needed' : 'never' })} />{/snippet}
      </ListRow>
    </ListGroup>

    <ListGroup header="Tonight’s plan">
      <ol class="steps">
        {#each mt.steps as s, i (s.id)}
          <li>
            <span class="si" aria-hidden="true"><Icon name={STEP_ICON[s.id]} size={15} stroke={2.2} /></span>
            {#if i < mt.steps.length - 1}<span class="line" aria-hidden="true"></span>{/if}
            <span class="st"><b>{s.label}</b>{#if s.detail}<small>{s.detail}</small>{/if}</span>
          </li>
        {/each}
      </ol>
    </ListGroup>
  </div>

  {#if mt.last_run}
    <p class="last">
      <Icon name={mt.last_run.ok ? 'check-circle' : 'warning'} size={14} stroke={2.2} />
      Last run {ago(mt.last_run.ts, now)}: {mt.last_run.summary}
    </p>
  {/if}
</Sheet>

<style>
  .hero {
    display: flex;
    align-items: center;
    gap: 14px;
    margin: 0 4px var(--sp-5);
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 52px;
    height: 52px;
    border-radius: 15px;
    background: var(--fill);
    color: var(--label-2);
    transition:
      background 200ms var(--ease-out),
      color 200ms var(--ease-out);
  }
  .ic.on {
    background: color-mix(in oklch, var(--cool) 18%, transparent);
    color: var(--cool);
  }
  .tx h3 {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .tx p {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .dim {
    transition: opacity 200ms var(--ease-out);
  }
  .dim.off {
    opacity: 0.45;
    pointer-events: none;
  }
  .seg {
    padding: 10px var(--card-pad);
    border-bottom: 0.5px solid var(--separator);
  }
  .steps {
    list-style: none;
    margin: 0;
    padding: 12px var(--card-pad) 4px;
  }
  .steps li {
    position: relative;
    display: flex;
    gap: 12px;
    padding-bottom: 14px;
  }
  .si {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: color-mix(in oklch, var(--cool) 14%, var(--surface));
    color: var(--cool);
    z-index: 1;
  }
  .line {
    position: absolute;
    left: 13.5px;
    top: 28px;
    bottom: 0;
    width: 1px;
    background: var(--separator);
  }
  .st {
    display: flex;
    flex-direction: column;
    padding-top: 4px;
    min-width: 0;
  }
  .st b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .st small {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .last {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin: 4px 8px 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
  }
</style>
