<!--
  One calendar source: colour, show/hide on this phone, refresh, remove (hold to confirm).
  Writes go to the proposed /calendar/sources endpoints and degrade on older agents (see sources.ts):
  colours are then kept on this phone, removal explains where to do it on the PC.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import Swatches from './Swatches.svelte';
  import { calPrefs, forget, setColor, setHidden } from './prefs.svelte.js';
  import { keyOf, patchSource, providerOf, refreshSource, removeSource, unsupported, type CalSource } from './sources';

  interface Props {
    open?: boolean;
    source: CalSource | null;
    /** the colour the source shows now (override → source → its events) */
    color?: string;
    hidden: boolean;
    /** topic `updated_ms`, when the source has no own timestamp */
    updated: number;
    now: number;
    onchanged: () => void;
  }
  let { open = $bindable(false), source, color, hidden, updated, now, onchanged }: Props = $props();

  const key = $derived(source ? keyOf(source) : '');
  const provider = $derived(source ? providerOf(source) : '');
  const removable = $derived(source?.kind === 'ics');
  let refreshing = $state(false);
  let removing = $state(false);
  let toldLocal = false;

  async function pickColor(c: string) {
    if (!source) return;
    const k = key;
    const before = calPrefs.colors[k] ?? null;
    setColor(k, c); // optimistic: events recolour at once
    try {
      await patchSource(k, { color: c });
    } catch (e) {
      if (unsupported(e)) {
        if (!toldLocal) toast.show('Colour saved on this iPhone', { icon: 'check-circle', detail: 'Update AlwaysOn on your PC to sync colours everywhere.' });
        toldLocal = true;
        return;
      }
      setColor(k, before);
      haptic('error');
      toast.error(e);
    }
  }

  function toggle(show: boolean) {
    if (!source) return;
    setHidden(key, !show);
  }

  async function refresh() {
    if (!source || refreshing) return;
    refreshing = true;
    try {
      await refreshSource(key);
      onchanged();
      haptic('success');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      refreshing = false;
    }
  }

  async function remove() {
    if (!source) return;
    const { name } = source;
    const k = key;
    removing = true;
    try {
      await removeSource(k);
      forget(k);
      open = false;
      onchanged();
      toast.success(`Removed “${name}”`, { detail: 'Nothing was deleted from the calendar itself.' });
    } catch (e) {
      haptic('error');
      if (unsupported(e)) toast.warning('Your PC can’t remove calendars from here yet', { detail: 'Remove it under Calendar in AlwaysOn’s settings on your PC.', duration: 6000 });
      else toast.error(e);
    } finally {
      removing = false;
    }
  }
</script>

<Sheet bind:open title={source?.name ?? ''} subtitle={source ? `${provider} · ${source.count} event${source.count === 1 ? '' : 's'}` : undefined}>
  {#snippet leading()}
    <span class="hdot" style="background:{color ?? 'var(--accent)'}" aria-hidden="true"></span>
  {/snippet}
  {#if source}
    {#if !source.ok}
      <div class="err surface" role="alert">
        <span class="err-ic"><Icon name="warning" size={20} stroke={2} /></span>
        <div class="err-tx">
          <p class="err-t">Couldn’t sync this calendar</p>
          <p class="err-s">{source.error ?? 'The PC couldn’t download it.'}</p>
        </div>
        <Button size="sm" variant="tinted" loading={refreshing} onclick={refresh}>Retry</Button>
      </div>
    {/if}

    <p class="cap">Colour</p>
    <div class="card surface"><Swatches value={color} onpick={pickColor} /></div>

    <ListGroup footer={hidden ? 'Hidden on this iPhone. It keeps syncing, so turning it back on is instant.' : 'Hiding a calendar only affects this iPhone.'}>
      <ListRow title="Show in Calendar" icon={hidden ? 'eye-off' : 'eye'} iconTint={hidden ? 'neutral' : 'accent'}>
        {#snippet accessory()}<Switch checked={!hidden} label="Show {source?.name} in Calendar" onchange={toggle} />{/snippet}
      </ListRow>
    </ListGroup>

    <ListGroup>
      <ListRow title="Refresh Now" icon="refresh" iconTint="cool" onclick={refresh} disabled={refreshing} haptic="tick">
        {#snippet accessory()}
          {#if refreshing}<Spinner size={18} />{:else}<span class="val">Updated {ago(source?.updated_ms ?? updated, now)}</span>{/if}
        {/snippet}
      </ListRow>
      <ListRow title="Source" value={source.kind === 'zebar' ? 'Zebar file on your PC' : (source.host ?? provider)} icon="link" iconTint="neutral" />
    </ListGroup>

    {#if removable}
      <div class="rm">
        <HoldButton label="Hold to Remove Calendar" holdingLabel="Keep holding to remove…" icon="trash" tone="bad" busy={removing} onconfirm={remove} />
        <p class="rm-n">Stops syncing it to AlwaysOn. Nothing is deleted from {provider === 'iCal link' ? 'the calendar' : provider}.</p>
      </div>
    {:else}
      <p class="rm-n">Zebar calendars are found automatically on your PC. Hide it here if you don’t want to see it.</p>
    {/if}
  {/if}
</Sheet>

<style>
  .hdot {
    display: block;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    margin-right: 2px;
  }
  .cap {
    margin: 0 var(--sp-4) 7px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .card {
    border-radius: var(--r-card);
    margin-bottom: var(--sp-6);
  }
  .val {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    white-space: nowrap;
  }
  .err {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px var(--card-pad);
    border-radius: var(--r-card);
    margin-bottom: var(--sp-6);
  }
  .err-ic {
    display: grid;
    color: var(--warn);
  }
  .err-tx {
    flex: 1;
    min-width: 0;
  }
  .err-t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .err-s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    overflow-wrap: anywhere;
  }
  .rm {
    margin-top: 4px;
  }
  .rm-n {
    margin: 10px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
    text-wrap: pretty;
  }
</style>
