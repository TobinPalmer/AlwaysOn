<!--
  Privacy sheet: who is using the PC's camera, microphone and screen right now (topics camera / mic /
  screen: viewers, since_ms, controllers, talkback) with a Stop action per device
  (POST /stream/{camera|mic|screen}/stop — closes every viewer's stream on the agent).
-->
<script lang="ts" module>
  export type Kind = 'camera' | 'mic' | 'screen';
</script>

<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { ago } from '$lib/core/format';
  import type { IconName } from '$lib/ui/icons';
  import type { ViewerState } from '$lib/types/desktop';

  interface Props {
    open?: boolean;
    states: Record<Kind, ViewerState | undefined>;
    busy?: Partial<Record<Kind, boolean>>;
    onstop: (k: Kind) => void;
  }
  let { open = $bindable(false), states, busy = {}, onstop }: Props = $props();

  const ROWS: { k: Kind; title: string; icon: IconName; off: IconName; verb: string }[] = [
    { k: 'camera', title: 'Camera', icon: 'camera', off: 'camera-off', verb: 'Watching' },
    { k: 'mic', title: 'Microphone', icon: 'mic', off: 'mic-off', verb: 'Listening' },
    { k: 'screen', title: 'Screen', icon: 'screen', off: 'screen', verb: 'Viewing' },
  ];

  let now = $state(Date.now());
  $effect(() => {
    if (!open) return;
    now = Date.now();
    const id = setInterval(() => (now = Date.now()), 10_000);
    return () => clearInterval(id);
  });

  const activeCount = $derived(ROWS.filter((r) => states[r.k]?.active).length);
  const since = (ms: number | null | undefined) => (ms ? ago(ms, now) : '');
</script>

<Sheet bind:open title="Privacy" subtitle={activeCount ? `${activeCount} in use` : 'Nothing in use'} detents={['auto']}>
  <div class="pv">
    <ul class="rows surface">
      {#each ROWS as r (r.k)}
        {@const s = states[r.k]}
        {@const on = !!s?.active}
        <li class="row" class:on>
          <span class="chip k-{r.k}"><Icon name={on ? r.icon : r.off} size={18} stroke={2} /></span>
          <span class="tx">
            <span class="t">{r.title}</span>
            {#if on && s}
              <span class="s">{r.verb}: <b>{s.viewers.length ? s.viewers.join(', ') : 'a paired device'}</b>{s.since_ms ? ` · since ${since(s.since_ms)}` : ''}</span>
              {#if s.controllers?.length}<span class="s">Remote control: <b>{s.controllers.join(', ')}</b></span>{/if}
              {#if s.talkback?.length}<span class="s">Talking through speakers: <b>{s.talkback.join(', ')}</b></span>{/if}
            {:else}
              <span class="s">Not in use</span>
            {/if}
          </span>
          {#if on}
            <Button size="sm" variant="destructive" disabled={!!busy[r.k]} onclick={() => onstop(r.k)}>Stop</Button>
          {/if}
        </li>
      {/each}
    </ul>
    <p class="note">
      {activeCount
        ? 'Stop closes the stream for every device using it. The PC shows a notification whenever the camera turns on.'
        : 'When a paired device opens the camera, mic or screen, it shows up here and as a dot at the top of Control.'}
    </p>
  </div>
</Sheet>

<style>
  .pv {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    min-height: 60px;
  }
  .row + .row {
    border-top: 0.5px solid var(--separator);
  }
  .chip {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label-3);
    flex-shrink: 0;
  }
  .on .chip.k-camera {
    background: var(--good);
    color: oklch(0.2 0.03 150);
  }
  .on .chip.k-mic {
    background: var(--warn);
    color: oklch(0.22 0.04 70);
  }
  .on .chip.k-screen {
    background: var(--cool);
    color: oklch(0.2 0.03 230);
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .t {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
  }
  .row:not(.on) .t {
    color: var(--label-2);
    font-weight: var(--w-regular);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .s b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .note {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
    padding: 0 var(--sp-4);
    text-wrap: balance;
  }
</style>
