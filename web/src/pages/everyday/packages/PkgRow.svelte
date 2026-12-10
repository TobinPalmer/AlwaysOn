<!-- One pending update: app icon, name, one-line version change, a few plain-language tags and the action
     that fits the package (Update / Install / pinned / only-with-Update-All / firmware details). -->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import type { IconName } from '$lib/ui/icons';
  import AppIcon from './AppIcon.svelte';
  import { isMajor, isSecurity, midTrunc, needsRestart, type MgrX, type PkgX } from './model';

  type MenuItem = { label: string; icon?: IconName; destructive?: boolean; disabled?: boolean; run: () => void };
  interface Props {
    m: MgrX;
    u: PkgX;
    state?: 'idle' | 'current' | 'waiting' | 'done';
    busy?: boolean;
    /** the manager is busy with another job */
    locked?: boolean;
    menu: MenuItem[];
    onopen: () => void;
    onupdate: () => void;
  }
  let { m, u, state = 'idle', busy = false, locked = false, menu, onopen, onupdate }: Props = $props();

  const sec = $derived(isSecurity(u));
  const major = $derived(isMajor(u, m));
  const restart = $derived(needsRestart(m, u));
  const wu = $derived(m.id === 'winupdate');
  const single = $derived(m.features.upgrade_selected || m.updates.length === 1);
  const fromShort = $derived(midTrunc(u.current, u.latest.length > 10 ? 9 : 12));
  const sizeLabel = $derived(wu && u.size_bytes ? (u.size_bytes >= 1024 ** 3 ? `${(u.size_bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(u.size_bytes / 1024 ** 2)} MB`) : null);
  const shortName = $derived(wu ? u.name.replace(/^\d{4}-\d{2}\s+/, '').replace(/ for Windows 11, version \w+/, '').replace(/^Microsoft Defender Antivirus – /, 'Defender ') : u.name);
</script>

<ContextMenu title={u.name} items={menu}>
  <Pressable class="upk {state === 'done' ? 'is-done' : ''}" feedback="highlight" onclick={onopen} label="{u.name}, {u.current} to {u.latest}">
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
        {:else}
          <span class="vc">{fromShort}</span>
          <span class="arr" aria-hidden="true"><Icon name="chevron-right" size={10} stroke={2.6} /></span>
          <span class="vl">{u.latest}</span>
          {#if sizeLabel}<span class="sz">· {sizeLabel}</span>{/if}
        {/if}
      </span>
      {#if state === 'idle' && (sec || major || u.explicit || u.truncated || restart || u.stops_miner || u.source === 'msstore' || u.firmware)}
        <span class="tags">
          {#if u.firmware}<span class="tag warn">Firmware</span>{/if}
          {#if sec}<span class="tag bad">Security</span>{/if}
          {#if major}<span class="tag warn">Major</span>{/if}
          {#if u.explicit && !u.firmware}<span class="tag"><Icon name="pin" size={10} stroke={2.4} />Pinned</span>{/if}
          {#if restart}<span class="tag"><Icon name="restart" size={10} stroke={2.4} />Restart</span>{/if}
          {#if u.stops_miner}<span class="tag"><Icon name="pause" size={10} stroke={2.6} />Pauses mining</span>{/if}
          {#if u.source === 'msstore'}<span class="tag">Microsoft Store</span>{/if}
          {#if u.truncated}<span class="tag info">Updates with Update All<Icon name="info" size={11} stroke={2.2} /></span>{/if}
        </span>
      {/if}
    </span>
    <span class="pa">
      {#if state === 'done'}
        <span class="okc"><Icon name="check-circle" size={22} stroke={2} /></span>
      {:else if state === 'current'}
        <Spinner size={20} />
      {:else if state === 'waiting'}
        <span class="wait"><Icon name="clock" size={18} stroke={2} /></span>
      {:else if u.firmware}
        <Button variant="gray" size="sm" onclick={(e) => (e.stopPropagation(), onopen())}>Details</Button>
      {:else if u.truncated}
        <span class="dim"><Button variant="gray" size="sm" label="Why can’t {u.name} update by itself?" onclick={(e) => (e.stopPropagation(), onopen())}>Update</Button></span>
      {:else if u.explicit}
        <Button variant="gray" size="sm" icon="pin" disabled={locked} label="Update pinned app {u.name}" onclick={(e) => (e.stopPropagation(), onopen())}>Update</Button>
      {:else if single}
        <Button variant="tinted" size="sm" loading={busy} disabled={locked} onclick={(e) => (e.stopPropagation(), onupdate())}>{wu ? 'Install' : 'Update'}</Button>
      {/if}
    </span>
  </Pressable>
</ContextMenu>

<style>
  :global(.upk) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 64px;
    padding: 10px var(--card-pad) !important;
    position: relative;
    text-align: left;
  }
  :global(.upk)::after {
    content: '';
    position: absolute;
    left: calc(var(--card-pad) + 52px);
    right: 0;
    bottom: 0;
    border-bottom: 0.5px solid var(--separator);
  }
  :global(.rows > :last-child .upk)::after {
    display: none;
  }
  .pm {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .pn {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ver {
    display: flex;
    align-items: baseline;
    gap: 3px;
    min-width: 0;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-size: var(--fs-footnote);
    line-height: 1.35;
  }
  .vc {
    flex: none;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .arr {
    flex: none;
    align-self: center;
    display: inline-flex;
    color: var(--label-4);
  }
  .vl {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .sz {
    flex: none;
    font-size: var(--fs-caption1);
    color: var(--label-3);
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
    border-radius: 5px;
    background: var(--fill);
    font-size: var(--fs-caption2);
    line-height: 1.45;
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .tag.bad {
    background: color-mix(in oklch, var(--bad) 14%, transparent);
    color: var(--bad);
  }
  .tag.warn {
    background: color-mix(in oklch, var(--warn) 16%, transparent);
    color: color-mix(in srgb, var(--warn) 78%, var(--label));
  }
  .tag.info {
    background: color-mix(in oklch, var(--accent) 12%, transparent);
    color: var(--accent);
  }
  .pa {
    flex: none;
    display: grid;
    place-items: center;
    min-width: 44px;
  }
  .wait {
    color: var(--label-3);
    display: inline-flex;
  }
  .okc {
    color: var(--good);
    display: inline-flex;
    animation: pop 380ms cubic-bezier(0.34, 1.56, 0.64, 1) both;
  }
  .dim {
    opacity: 0.5;
  }
  @keyframes pop {
    from {
      transform: scale(0.4);
      opacity: 0;
    }
  }
</style>
