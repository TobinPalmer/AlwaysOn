<!--
  One AI watch rule: what the AI is watching for, when it's active (Always / When I'm Away / Custom
  hours) and a dry run — "Test on the Last Hour" replays recent clips through the rule and shows when
  it would have alerted, so you can trust it before it pings you at 3 AM.
    <RuleSheet bind:open rule={r} onschedule={(s) => …} onremove={(r) => …} onmatch={(id) => …} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago, timeOfDay } from '$lib/core/format';
  import ScheduleEditor from './ScheduleEditor.svelte';
  import type { WatchRule, WatchSchedule, WatchTest } from './types';

  interface Props {
    open: boolean;
    rule: WatchRule | null;
    onschedule: (r: WatchRule, s: WatchSchedule) => void;
    onremove: (r: WatchRule) => void;
    /** open the clip a test match came from */
    onmatch?: (eventId: string) => void;
  }
  let { open = $bindable(), rule, onschedule, onremove, onmatch }: Props = $props();

  let test = $state<(WatchTest & { minutes: number }) | null>(null);
  let testing = $state<number | null>(null);
  let lastId: string | null = null;
  $effect(() => {
    const id = rule?.id ?? null;
    if (id !== lastId) {
      lastId = id;
      test = null;
      testing = null;
    }
  });

  async function run(minutes: number) {
    if (!rule || testing) return;
    haptic('light');
    testing = minutes;
    try {
      const r = await api.post<WatchTest>(`/camera/watch/${rule.id}/test`, { minutes });
      test = { ...r, minutes };
      haptic(r.matches.length ? 'success' : 'light');
    } catch (e) {
      toast.error(e);
    } finally {
      testing = null;
    }
  }
  const span = (m: number) => (m <= 60 ? 'the last hour' : `the last ${Math.round(m / 60)} hours`);
</script>

<Sheet bind:open title="AI Watch" detents={['auto', 'large']}>
  {#if rule}
    <div class="body">
      <div class="what surface">
        <span class="ic" aria-hidden="true"><Icon name="eye" size={18} stroke={2.2} /></span>
        <div class="w-t">
          <span class="w-s">{rule.summary}</span>
          <span class="w-p">You asked: “{rule.prompt}”</span>
          <span class="w-l">{rule.last_match_ms ? `Last alerted ${timeOfDay(rule.last_match_ms)} · ${ago(rule.last_match_ms)}` : `No alerts yet · added ${ago(rule.created_ms)}`}</span>
        </div>
      </div>

      <section>
        <h3 class="t-eyebrow">Active</h3>
        <ScheduleEditor value={rule.schedule} label="When this watch is active" onchange={(s) => rule && onschedule(rule, s)} />
      </section>

      <section>
        <h3 class="t-eyebrow">Preview</h3>
        <div class="prev surface">
          {#if test}
            <div class="res" aria-live="polite">
              <span class="r-h">
                {#if test.matches.length}
                  <Icon name="bell-ring" size={15} stroke={2.2} />Would have alerted {test.matches.length === 1 ? 'once' : `${test.matches.length} times`} in {span(test.minutes)}
                {:else}
                  <Icon name="check-circle" size={15} stroke={2.2} />No alerts in {span(test.minutes)}
                {/if}
              </span>
              <span class="r-s">Checked {test.checked} {test.checked === 1 ? 'clip' : 'clips'}{test.matches.length ? '' : ' — nothing matched this watch'}.</span>
            </div>
            {#each test.matches as m (m.event_id)}
              <button class="m" onclick={() => onmatch?.(m.event_id)} disabled={!onmatch}>
                <span class="m-t num">{timeOfDay(m.ts)}</span>
                <span class="m-w">{m.why}</span>
                {#if onmatch}<Icon name="chevron-right" size={14} stroke={2.4} />{/if}
              </button>
            {/each}
          {:else}
            <p class="intro">Replay recent clips through this watch to see when it would have alerted you.</p>
          {/if}
          <div class="p-btns">
            <Button variant="tinted" full icon="history" loading={testing === 60} disabled={!!testing} onclick={() => run(60)}>Test on the Last Hour</Button>
            {#if test && test.minutes === 60}
              <Button variant="plain" full loading={testing === 1440} disabled={!!testing} onclick={() => run(1440)}>Try the Last 24 Hours</Button>
            {/if}
          </div>
        </div>
      </section>

      <Button variant="plain" full icon="trash" class="stop" haptic="warning" onclick={() => rule && onremove(rule)}>Stop Watching</Button>
    </div>
  {/if}
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
    padding: 0 var(--sp-4) var(--sp-4);
  }
  section h3 {
    margin: 0 var(--sp-4) var(--sp-2);
  }
  .what {
    display: flex;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: var(--r-sm);
    background: var(--accent);
    color: var(--on-accent);
  }
  .w-t {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .w-s {
    font-size: var(--fs-headline, var(--fs-body));
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .w-p {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .w-l {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .prev {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .intro {
    margin: 0;
    padding: var(--sp-4) var(--sp-4) 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.35;
  }
  .res {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--sp-4) var(--sp-4) var(--sp-3);
    animation: ao-fade-in 220ms var(--ease-out) both;
  }
  .r-h {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .r-h :global(svg) {
    color: var(--accent);
  }
  .r-s {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    padding-left: 21px;
  }
  .m {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 48px;
    padding: 8px var(--sp-3) 8px var(--sp-4);
    border: 0;
    border-top: 0.5px solid var(--separator);
    background: none;
    color: var(--label-4);
    font: inherit;
    text-align: left;
    cursor: pointer;
    animation: ao-fade-in 260ms var(--ease-out) both;
  }
  .m:active:not(:disabled) {
    background: var(--fill-4, var(--fill-3));
  }
  .m-t {
    flex: none;
    min-width: 64px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .m-w {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.3;
  }
  .p-btns {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--sp-3) var(--sp-4) var(--sp-3);
  }
  .body :global(.stop) {
    color: var(--bad);
  }
  @media (prefers-reduced-motion: reduce) {
    .res,
    .m {
      animation: none;
    }
  }
</style>
