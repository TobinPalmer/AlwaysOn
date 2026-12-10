<!-- One pending update: app icon, name, the part of the version that changes, a few plain-language tags and the
     action that fits the package. The row is a plain container: an invisible full-row button sits behind the
     content (opens details) and the action button is its sibling, so nothing interactive is nested. Swipe right
     to update, left to skip this version (also in the long-press menu). -->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import type { IconName } from '$lib/ui/icons';
  import AppIcon from './AppIcon.svelte';
  import SwipeRow from './SwipeRow.svelte';
  import { isMajor, isSecurity, kbOf, needsRestart, verDiff, type MgrX, type PkgX, type SwipeAction } from './model';

  type MenuItem = { label: string; icon?: IconName; destructive?: boolean; disabled?: boolean; run: () => void };
  interface Props {
    m: MgrX;
    u: PkgX;
    state?: 'idle' | 'current' | 'waiting' | 'queued' | 'done';
    busy?: boolean;
    /** request accepted: the button briefly morphs into a check */
    ok?: boolean;
    /** the manager is busy with another job */
    locked?: boolean;
    /** offline / stale data: actions off */
    stale?: boolean;
    menu: MenuItem[];
    onopen: () => void;
    onupdate: () => void;
    onskip?: () => void;
  }
  let { m, u, state = 'idle', busy = false, ok = false, locked = false, stale = false, menu, onopen, onupdate, onskip }: Props = $props();

  const sec = $derived(isSecurity(u));
  const major = $derived(isMajor(u, m));
  const restart = $derived(needsRestart(m, u));
  const wu = $derived(m.id === 'winupdate');
  const single = $derived(m.features.upgrade_selected || m.updates.length === 1);
  const kb = $derived(wu ? kbOf(u) : null);
  const vc = $derived(verDiff(u.current, u.latest));
  const sizeLabel = $derived(u.size_bytes && wu ? (u.size_bytes >= 1024 ** 3 ? `${(u.size_bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(u.size_bytes / 1024 ** 2)} MB`) : null);
  const shortName = $derived(wu ? u.name.replace(/^\d{4}-\d{2}\s+/, '').replace(/ for Windows 11, version \w+/, '').replace(/^Microsoft Defender Antivirus – /, 'Defender ') : u.name);
  const canUpdate = $derived(state === 'idle' && single && !u.firmware && !u.truncated && !u.explicit && !locked && !stale);
  const verb = $derived(wu ? 'Install' : 'Update');
  const a11y = $derived(kb ? `${u.name}, ${kb}. Details` : `${u.name}, ${u.current} to ${u.latest}. Details`);

  const leading = $derived<SwipeAction | null>(canUpdate ? { label: verb, icon: 'download', tone: 'accent', run: onupdate } : null);
  const trailing = $derived<SwipeAction | null>(state === 'idle' && !stale && onskip ? { label: 'Skip version', icon: 'eye-off', tone: 'gray', run: onskip } : null);
</script>

<ContextMenu title={u.name} items={menu}>
  <SwipeRow {leading} {trailing} disabled={stale || state !== 'idle'}>
    <div class="upk" class:is-done={state === 'done'}>
      <Pressable class="upk-hit" feedback="highlight" onclick={onopen} label={a11y}>
        <span class="sr-only">Details</span>
      </Pressable>
      <AppIcon manager={m.id} id={u.id} name={u.name} glyph={wu ? (sec ? 'shield' : 'download') : undefined} tone={wu ? (sec ? 'bad' : 'accent') : undefined} done={state === 'done'} />
      <span class="pm">
        <span class="pn">{shortName}</span>
        <span class="ver num" title="{u.current} → {u.latest}">
          {#if state === 'done'}
            <span class="ok">Updated to {u.latest}</span>
          {:else if state === 'current'}
            <span class="now">{wu ? 'Installing…' : 'Updating…'}</span>
          {:else if state === 'waiting'}
            <span class="q">Waiting…</span>
          {:else if state === 'queued'}
            <span class="q">In queue</span>
          {:else if wu && kb}
            <span class="vl">{kb}</span>
            {#if sizeLabel}<span class="sz">· {sizeLabel}</span>{/if}
          {:else}
            {#if vc.base}<span class="vb">{vc.base}</span><span class="dot" aria-hidden="true">·</span>{/if}
            <span class="vc">{vc.from}</span>
            <span class="arr" aria-hidden="true">→</span>
            <span class="vl">{vc.to}</span>
          {/if}
        </span>
        {#if state === 'idle' && (sec || major || u.truncated || restart || u.stops_miner || u.source === 'msstore' || u.firmware)}
          <span class="tags">
            {#if u.firmware}<span class="tag warn">Firmware</span>{/if}
            {#if sec}<span class="tag bad"><Icon name="shield" size={10} stroke={2.4} />Security</span>{/if}
            {#if major}<span class="tag warn"><Icon name="warning" size={10} stroke={2.4} />Major</span>{/if}
            {#if restart}<span class="tag"><Icon name="restart" size={10} stroke={2.4} />Restart</span>{/if}
            {#if u.stops_miner}<span class="tag"><Icon name="pause" size={10} stroke={2.6} />Pauses mining</span>{/if}
            {#if u.source === 'msstore'}<span class="tag">Microsoft Store</span>{/if}
            {#if u.truncated}<span class="tag info">With Update All</span>{/if}
          </span>
        {/if}
      </span>
      <span class="pa">
        {#if state === 'done'}
          <span class="okc" role="img" aria-label="Updated"><Icon name="check-circle" size={22} stroke={2} /></span>
        {:else if state === 'current'}
          <Spinner size={20} />
        {:else if state === 'waiting' || state === 'queued'}
          <span class="wait" aria-hidden="true"><Icon name="clock" size={18} stroke={2} /></span>
        {:else if ok}
          <Button variant="tinted" size="sm" class="pk-pill" icon="check" label="{u.name} update started">Started</Button>
        {:else if u.firmware}
          <Button variant="gray" size="sm" class="pk-pill" label="{u.name} details" onclick={onopen}>Details</Button>
        {:else if u.truncated}
          <Button variant="gray" size="sm" round class="pk-round" icon="info" label="Why {u.name} only updates with Update All" onclick={onopen} />
        {:else if u.explicit}
          <Button variant="gray" size="sm" class="pk-pill pinned" icon="lock" label="{u.name} is pinned. Details" onclick={onopen}>Pinned</Button>
        {:else if single}
          <Button variant="tinted" size="sm" class="pk-pill" loading={busy} disabled={locked || stale} label="{verb} {u.name}" onclick={onupdate}>{verb}</Button>
        {/if}
      </span>
    </div>
  </SwipeRow>
</ContextMenu>

<style>
  .upk {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 64px;
    padding: 10px var(--card-pad);
    position: relative;
    text-align: left;
  }
  .upk::after {
    content: '';
    position: absolute;
    left: calc(var(--card-pad) + 52px);
    right: 0;
    bottom: 0;
    border-bottom: 0.5px solid var(--separator);
    pointer-events: none;
  }
  :global(.rows > :last-child) .upk::after {
    display: none;
  }
  .upk :global(.upk-hit) {
    position: absolute;
    inset: 0;
    z-index: 0;
    border-radius: 0;
  }
  .upk > :global(:not(.upk-hit)) {
    position: relative;
    z-index: 1;
    pointer-events: none;
  }
  .upk > .pa {
    pointer-events: auto;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .pm {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  /* wraps to a second line before it truncates (App Store style) */
  .pn {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    line-height: 1.25;
    overflow-wrap: anywhere;
    text-wrap: pretty;
  }
  .ver {
    display: flex;
    align-items: baseline;
    column-gap: 4px;
    min-width: 0;
    margin-top: 1px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-size: var(--fs-footnote);
    line-height: 1.35;
  }
  /* the shared head may ellipsise; the part that changes never does */
  .vb {
    min-width: 0;
    flex: 0 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--label-3);
  }
  .dot {
    flex: none;
    color: var(--label-4);
  }
  .vc {
    flex: none;
    color: var(--label-2);
  }
  .arr {
    flex: none;
    color: var(--label-3);
  }
  .vl {
    flex: none;
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .sz {
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .now {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .q {
    color: var(--label-2);
  }
  .ok {
    color: var(--good);
    font-weight: var(--w-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    margin-top: 4px;
  }
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 6px;
    border-radius: var(--r-xs);
    background: var(--fill);
    font-size: var(--fs-caption2);
    line-height: 1.45;
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .tag.bad {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .tag.warn {
    background: var(--warn-bg);
    color: color-mix(in srgb, var(--warn) 78%, var(--label));
  }
  .tag.info {
    background: var(--accent-softer);
    color: var(--accent);
  }
  .pa {
    flex: none;
    display: grid;
    place-items: center;
    min-width: 44px;
  }
  /* App Store capsule: 30 px tall, ~72 px wide, 44 px hit area */
  .pa :global(.btn.pk-pill) {
    position: relative;
    height: 30px;
    min-width: 72px;
    padding: 0 12px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-bold);
    letter-spacing: -0.01em;
  }
  .pa :global(.btn.pk-pill .inner) {
    gap: 4px;
  }
  .pa :global(.btn.pk-pill.pinned) {
    color: var(--label-2);
    font-weight: var(--w-semibold);
  }
  .pa :global(.btn.pk-round) {
    position: relative;
    width: 30px;
    height: 30px;
    padding: 0;
  }
  .pa :global(.btn.pk-pill)::after,
  .pa :global(.btn.pk-round)::after {
    content: '';
    position: absolute;
    inset: -7px -4px;
  }
  .wait {
    color: var(--label-3);
    display: inline-flex;
  }
  .okc {
    color: var(--good);
    display: inline-flex;
    animation: pop var(--dur-spring) var(--spring-smooth) both;
  }
  @keyframes pop {
    from {
      transform: scale(0.9);
      opacity: 0;
    }
  }
</style>
