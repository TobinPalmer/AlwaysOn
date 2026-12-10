<!--
  "Add to Shortcuts": deep links for power actions and Keep Awake that a Siri Shortcut (Open URLs),
  the Action button or a Home Screen bookmark can open. Every destructive link lands on the
  hold-to-confirm sheet — nothing runs without a hold. Real App Intents / Home & Lock Screen
  widgets need a native shell (platform gap, reported).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import type { IconName } from '$lib/ui/icons';
  import { hm } from '../power';

  interface Props {
    open: boolean;
  }
  let { open = $bindable(false) }: Props = $props();

  /**
   * Every link performs (or directly stages) its action:
   *   lock / sleep&run=1 / awake / wake=HH:MM  run straight away and confirm with a toast
   *   restart / shut down                      land on hold-to-confirm with the time already picked
   *   shut down when the download finishes     lands on Schedule with that download chosen — one tap arms it
   */
  const LINKS: { name: string; q: string; icon: IconName; tint: 'accent' | 'cool' | 'warn' | 'bad' | 'good' }[] = [
    { name: 'Lock My PC', q: 'op=lock', icon: 'lock', tint: 'accent' },
    { name: 'Turn Off My PC’s Display', q: 'op=display_off', icon: 'display-off', tint: 'accent' },
    { name: 'Put My PC to Sleep', q: 'op=sleep&run=1', icon: 'sleep', tint: 'cool' },
    { name: 'Restart My PC in 30 Minutes', q: 'op=restart&in=30', icon: 'restart', tint: 'warn' },
    { name: 'Shut Down My PC in an Hour', q: 'op=shutdown&in=60', icon: 'power', tint: 'bad' },
    { name: 'Shut Down When the Download Finishes', q: 'op=shutdown&when=job', icon: 'download', tint: 'bad' },
    { name: 'Keep My PC Awake for an Hour', q: 'awake=60', icon: 'sun', tint: 'warn' },
    { name: 'Keep My PC Awake Until the Download Finishes', q: 'awake=until', icon: 'sun', tint: 'warn' },
    { name: `Wake My PC at ${hm(7 * 60)}`, q: 'wake=07:00', icon: 'sunrise', tint: 'warn' },
  ];
  const base = () => `${location.origin}${location.pathname.replace(/index\.html$/, '')}`;
  const url = (q: string) => `${base()}#/power?${q}`;
  /** the full link without the scheme, so the row shows which host it opens */
  const shown = (q: string) => url(q).replace(/^https?:\/\//, '');

  async function copy(l: (typeof LINKS)[number]) {
    try {
      await navigator.clipboard.writeText(url(l.q));
      haptic('success');
      toast.success(`Link copied — paste it into “Open URLs” and name it “${l.name}”`, { icon: 'shortcut' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  async function share(l: (typeof LINKS)[number]) {
    try {
      await navigator.share({ title: l.name, url: url(l.q) });
    } catch {
      /* cancelled */
    }
  }
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
</script>

<Sheet bind:open title="Add to Shortcuts" subtitle="Siri, the Action button and Home Screen">
  <div class="sh">
    <ol class="steps">
      <li><b>Copy a link</b> below.</li>
      <li>In <b>Shortcuts</b>, add the <b>Open URLs</b> action and paste it.</li>
      <li>Name the shortcut — say <b>“Hey Siri, restart my PC in 30 minutes”</b>.</li>
    </ol>
    <div class="wrap">
      <ListGroup footer="Lock, sleep, keep-awake and wake links run right away. Restart and shut-down links open with the time or download already picked — one hold or tap confirms, so nothing destructive runs by accident.">
        {#each LINKS as l (l.q)}
          <ListRow title={l.name} subtitle={shown(l.q)} icon={l.icon} iconTint={l.tint} onclick={() => copy(l)} haptic={false}>
            {#snippet accessory()}
              {#if canShare}
                <Button variant="plain" size="sm" round icon="share" label="Share {l.name}" onclick={(e) => (e.stopPropagation(), share(l))} />
              {:else}
                <Button variant="plain" size="sm" round icon="copy" label="Copy {l.name}" onclick={(e) => (e.stopPropagation(), copy(l))} />
              {/if}
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    </div>
    <p class="gap">Home Screen and Lock Screen widgets need the native app — web apps can’t add them yet.</p>
  </div>
</Sheet>

<style>
  .sh {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-5);
  }
  .sh :global(.group) {
    margin: 0;
  }
  .steps {
    margin: 0;
    padding: var(--sp-3) var(--sp-4) var(--sp-3) calc(var(--sp-4) + 18px);
    border-radius: var(--r-card);
    background: var(--surface);
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    font-size: var(--fs-subhead);
    line-height: 1.35;
    color: var(--label-2);
  }
  .steps b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .wrap :global(.lrow .title) {
    white-space: normal;
  }
  .wrap :global(.lrow .sub) {
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: var(--fs-caption1);
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .gap {
    margin: 0 var(--sp-3);
    text-align: center;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
</style>
