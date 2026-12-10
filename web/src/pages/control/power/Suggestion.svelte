<!--
  Gemini suggestion strip: proposes a restart when Windows updates are staged and the PC has been
  up for days (or up a week+). One tap schedules it for the next 4:00 AM, postponed until the
  user is away (`require_idle_s`); "Not now" snoozes it for a day. The sparkle explains why.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { hm, nextAt, dayWord, upFor } from '../power';

  interface Props {
    uptime_s: number;
    winupdates: number;
    updates: number;
    idle_s: number | null;
    /** minutes after midnight for the proposed restart */
    at?: number;
    busy?: boolean;
    onaccept: (delay_s: number) => void;
    ondismiss: () => void;
  }
  let { uptime_s, winupdates, updates, idle_s, at = 240, busy = false, onaccept, ondismiss }: Props = $props();

  const when = $derived(nextAt(at));
  const why = $derived(
    [winupdates ? `${winupdates} Windows update${winupdates === 1 ? '' : 's'} waiting` : null, `up ${upFor(uptime_s)}`]
      .filter(Boolean)
      .join(' · '),
  );
  const ai = $derived({
    topic: 'power',
    title: 'Restart recommended',
    data: { uptime_s, updates, winupdates, idle_s, proposed: `${hm(at)} ${dayWord(when)}` },
    followups: ['What if I’m still using it at 4 AM?', 'Will mining resume after?'],
  });
</script>

<Card title="Restart Recommended" icon="sparkle" tint="accent" {ai} class="sugg">
  <p class="txt">
    {why[0].toUpperCase() + why.slice(1)}. Restart at <b>{hm(at)}</b> {dayWord(when)}, once you’re away?
  </p>
  <div class="acts">
    <Button variant="filled" size="sm" icon="clock" loading={busy} onclick={() => onaccept(Math.round((when - Date.now()) / 1000))}>Schedule for {hm(at)}</Button>
    <Button variant="plain" size="sm" onclick={ondismiss}>Not Now</Button>
  </div>
</Card>

<style>
  .txt {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.35;
    color: var(--label-2);
  }
  .txt b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .acts {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
</style>
