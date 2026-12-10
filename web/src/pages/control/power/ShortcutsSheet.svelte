<!--
  "Add to Shortcuts": deep links for power actions and Keep Awake that a Siri Shortcut (Open URLs),
  the Action button or a Home Screen bookmark can open. Every destructive link lands on the
  hold-to-confirm sheet — nothing runs without a hold.

  A web app can't add a shortcut to Siri itself, so each row offers the one-tap paths there are:
    Get   — a published iCloud shortcut (ICLOUD_SHORTCUTS in ../power) → "Add Shortcut" and done
    Add   — no published link yet: copies the URL and opens a new shortcut in Shortcuts (iOS) to paste into
    Copy  — just the URL, for anything else (Action button, bookmarks, other automation apps)
  Real App Intents / Home & Lock Screen widgets need a native shell (platform limit, reported).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import type { IconName } from '$lib/ui/icons';
  import { hm, ICLOUD_SHORTCUTS } from '../power';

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
  type Link = (typeof LINKS)[number];
  const base = () => `${location.origin}${location.pathname.replace(/index\.html$/, '')}`;
  const url = (q: string) => `${base()}#/power?${q}`;
  /** the full link without the scheme, so the row shows which host it opens */
  const shown = (q: string) => url(q).replace(/^https?:\/\//, '');
  const icloud = (l: Link) => ICLOUD_SHORTCUTS[l.q] ?? null;
  const anyPublished = LINKS.some((l) => icloud(l));
  const ios = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent);

  async function writeUrl(l: Link): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(url(l.q));
      return true;
    } catch (e) {
      haptic('error');
      toast.error(e);
      return false;
    }
  }
  async function copy(l: Link) {
    if (!(await writeUrl(l))) return;
    haptic('success');
    toast.success('Link copied', { icon: 'copy' });
  }
  /** the one-tap path: the published iCloud shortcut, else copy + open a new shortcut to paste into */
  async function add(l: Link) {
    const link = icloud(l);
    if (link) {
      haptic('light');
      window.open(link, '_blank', 'noopener');
      return;
    }
    if (!(await writeUrl(l))) return;
    haptic('success');
    toast.success(`Copied — add “Open URLs”, paste, and name it “${l.name}”`, { icon: 'shortcut', duration: 6000 });
    if (ios) location.href = 'shortcuts://create-shortcut';
  }
</script>

<Sheet bind:open title="Add to Shortcuts" subtitle="Siri, the Action button and Home Screen">
  <div class="sh">
    <ol class="steps">
      {#if anyPublished}
        <li>Tap <b>Get</b> and then <b>Add Shortcut</b> — that’s it.</li>
        <li>Say its name: <b>“Hey Siri, restart my PC in 30 minutes”</b>.</li>
      {:else}
        <li>Tap <b>Add</b>: the link is copied{ios ? ' and Shortcuts opens a new shortcut' : ''}.</li>
        <li>Add the <b>Open URLs</b> action and paste.</li>
        <li>Name it — then say <b>“Hey Siri, restart my PC in 30 minutes”</b>.</li>
      {/if}
    </ol>
    <div class="wrap">
      <ListGroup footer="Lock, sleep, keep-awake and wake links run right away. Restart and shut-down links open with the time or download already picked — one hold or tap confirms, so nothing destructive runs by accident.">
        {#each LINKS as l (l.q)}
          <ListRow title={l.name} subtitle={shown(l.q)} icon={l.icon} iconTint={l.tint} onclick={() => add(l)} haptic={false}>
            {#snippet accessory()}
              <span class="acts">
                <Button variant="plain" size="sm" round icon="copy" label="Copy link for {l.name}" onclick={(e) => (e.stopPropagation(), copy(l))} />
                <Button variant="tinted" size="sm" label="{icloud(l) ? 'Get shortcut' : 'Add shortcut'}: {l.name}" onclick={(e) => (e.stopPropagation(), add(l))}>{icloud(l) ? 'Get' : 'Add'}</Button>
              </span>
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    </div>
    <p class="gap">Web apps can’t add shortcuts to Siri on their own, and Home Screen and Lock Screen widgets need the native app.</p>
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
  .acts {
    display: inline-flex;
    align-items: center;
    gap: 2px;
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
