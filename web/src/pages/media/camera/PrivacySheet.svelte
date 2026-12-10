<!--
  Privacy details behind the compact camera banner: what's on right now (camera light, microphone,
  your voice on the PC speakers), who else is watching, and what keeps running when you leave.
    <PrivacySheet bind:open phase since={liveSince} {now} micOn talking viewers={[]} rules={2} ontoggle={…} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { clock, timeOfDay } from '$lib/core/format';

  interface Props {
    open: boolean;
    phase: 'live' | 'connecting' | 'error' | 'off' | 'away' | 'offline';
    since: number | null;
    now: number;
    micOn: boolean;
    talking: boolean;
    viewers: string[];
    /** AI watch rules + alert switches that are on */
    watching: number;
    /** hours of footage the PC keeps (null = not recording) */
    retention?: number | null;
    ontoggle: () => void;
  }
  let { open = $bindable(), phase, since, now, micOn, talking, viewers, watching, retention = null, ontoggle }: Props = $props();

  const on = $derived(phase === 'live' || phase === 'connecting');
</script>

<Sheet bind:open title="Camera Privacy">
  <div class="body">
    <ListGroup>
      <ListRow
        title="Camera light"
        icon={on ? 'camera' : 'camera-off'}
        iconTint={on ? 'bad' : 'neutral'}
        value={on ? (since ? `On · ${clock((now - since) / 1000)}` : 'On') : 'Off'}
      />
      <ListRow title="PC microphone" icon={micOn ? 'mic' : 'mic-off'} iconTint={micOn ? 'bad' : 'neutral'} value={micOn ? 'You’re listening' : 'Off'} />
      <ListRow title="Talkback" icon="volume" iconTint={talking ? 'bad' : 'neutral'} value={talking ? 'Talking now' : 'While Holding'} />
      <ListRow
        title="Watching now"
        icon="eye"
        iconTint={viewers.length > 1 ? 'warn' : 'neutral'}
        value={viewers.length ? viewers.join(', ') : on ? 'Only you' : 'No one'}
      />
    </ListGroup>

    <ListGroup
      header="When you leave this page"
      footer={(watching
        ? 'Alerts and AI watch keep the camera running on your PC so it can spot motion. The camera light stays on while they do.'
        : 'Nothing keeps running. The camera and microphone turn off as soon as you leave, lock your phone or switch apps.') +
        (retention ? ` Recordings stay on your PC and are deleted after ${retention} hours.` : '')}
    >
      <ListRow title="Live view" icon="video" iconTint="neutral" value="Turns off" />
      <ListRow title="Motion detection" icon="activity" iconTint={watching ? 'accent' : 'neutral'} value={watching ? `On · ${watching} ${watching === 1 ? 'rule' : 'rules'}` : 'Off'} />
      {#if retention}<ListRow title="Recording" icon="film" iconTint="neutral" value="Last {retention} h" />{/if}
    </ListGroup>

    <p class="hw">
      The light next to the webcam is wired to the camera itself, so anyone at the PC can always tell when it's on. AlwaysOn can't turn it off.
      {#if since && on}Live since {timeOfDay(since)}.{/if}
    </p>

    {#if phase !== 'away' && phase !== 'offline'}
      <Button variant={on ? 'destructive' : 'filled'} full icon={on ? 'camera-off' : 'camera'} onclick={ontoggle}>{on ? 'Turn Off Camera' : 'Turn On Camera'}</Button>
    {/if}
  </div>
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding: 0 var(--sp-4) var(--sp-4);
  }
  .hw {
    margin: 0 var(--sp-4) var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
</style>
