<!--
  Restart suggestion. A *local heuristic* (no AI) over real signals — Windows has a restart pending
  (`power.reboot`, or staged Windows updates from `packages`), memory creeping up (`power.mem_trend`
  or the slope of /system/history), a week+ of uptime. The headline is the conclusion
  ("Restart to finish 3 updates"); below it only the signals that actually apply. The primary action
  schedules the restart for tonight (POST /power/restart {delay_s, require_idle_s}) — it waits until
  the user has been away a while — rather than restarting now. "Not Now" snoozes it for a day.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { hm, nextAt, dayWord, fmtDur, type Signal } from '../power';

  interface Props {
    signals: Signal[];
    /** minutes after midnight for the proposed restart (3:00 AM) */
    at?: number;
    /** the restart waits until the PC has been idle this long */
    idleS?: number;
    busy?: boolean;
    onaccept: () => void;
    ondismiss: () => void;
  }
  let { signals, at = 180, idleS = 900, busy = false, onaccept, ondismiss }: Props = $props();

  const reasons = $derived(signals.filter((s) => s.applies));
  const lead = $derived(reasons[0] ?? signals[0]);
  const when = $derived(nextAt(at));
  /** an early-morning time within the next day reads as "tonight" (3 AM after the evening) */
  const day = $derived.by(() => {
    const w = dayWord(when);
    return at < 6 * 60 && when - Date.now() < 24 * 3600e3 ? 'Tonight' : w[0].toUpperCase() + w.slice(1);
  });
</script>

<Card class="sugg">
  <div class="head">
    <span class="h-ic"><Icon name="restart" size={18} stroke={2.2} /></span>
    <h3>{lead.headline}</h3>
  </div>

  {#if reasons.length}
    <ul class="sig" aria-label="Why">
      {#each reasons as s (s.id)}
        <li>
          <span class="s-ic"><Icon name={s.icon} size={14} stroke={2.3} /></span>
          <span class="s-t"><b>{s.title}</b><span>{s.detail}</span></span>
        </li>
      {/each}
    </ul>
  {/if}

  <div class="acts">
    <Button variant="filled" size="md" icon="clock" loading={busy} onclick={onaccept}>Restart {day} at {hm(at)}</Button>
    <Button variant="plain" size="md" onclick={ondismiss}>Not Now</Button>
  </div>
  <p class="foot">Waits until you’ve been away {fmtDur(idleS)}. You can cancel it any time before then.</p>
</Card>

<style>
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .h-ic {
    width: 32px;
    height: 32px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 16%, transparent);
  }
  h3 {
    margin: 0;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    line-height: 1.25;
    color: var(--label);
  }
  .sig {
    list-style: none;
    margin: var(--sp-3) 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .sig li {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    min-width: 0;
  }
  .s-ic {
    width: 24px;
    height: 24px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--label-2);
    background: var(--fill-3);
  }
  .s-t {
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.3;
  }
  .s-t b {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .s-t span {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .acts {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-4);
  }
  .foot {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
</style>
