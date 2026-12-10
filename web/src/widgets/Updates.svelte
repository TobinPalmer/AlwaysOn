<!--
  Updates: total pending updates across package managers.
  small  — half column square: big total, caption, busiest managers on one line.
  medium — full width: total on the left, per-source counts on the right.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import type { PackagesTopic } from '$lib/types/packages';
  import type { WidgetProps } from './index';

  let { size = 'small' }: WidgetProps = $props();
  const small = $derived(size === 'small');

  const t = topic<PackagesTopic>('packages');
  const p = $derived(t.value);
  const busy = $derived(p ? p.managers.filter((m) => m.updates.length).sort((a, b) => b.updates.length - a.updates.length) : []);
  /** Short source labels for tight spots: "apt (Ubuntu 24.04)" → "apt", "Windows Update" → "Windows". */
  const SHORT: Record<string, string> = { winupdate: 'Windows', windows_update: 'Windows', msstore: 'Store', store: 'Store', winget: 'winget', apt: 'apt', npm: 'npm', brew: 'brew', cargo: 'cargo', pip: 'pip', rustup: 'rustup', scoop: 'scoop', choco: 'choco' };
  const shortName = (m: { id: string; name: string }) => SHORT[m.id] ?? m.name.replace(/\s*\(.*\)\s*$/, '').replace(/\s+Update$/i, '');
  const top = $derived(busy.slice(0, 2));
  /** Medium list: managers with updates first, then failing ones; at most 4 rows. */
  const rows = $derived.by(() => {
    if (!p) return [];
    const failing = p.managers.filter((m) => m.available && m.error && !m.updates.length);
    return [...busy, ...failing].slice(0, 4);
  });
  const more = $derived(p ? Math.max(0, busy.length + p.managers.filter((m) => m.available && m.error && !m.updates.length).length - rows.length) : 0);
  const caption = $derived(
    !p ? '' : p.upgrade_all_running ? 'Installing…' : p.total_updates === 1 ? 'update available' : p.total_updates ? 'updates available' : 'Everything is up to date',
  );
</script>

<Card title="Updates" icon="package" tint="good" to="packages" stale={t.stale} class={small ? 'half' : ''}>
  {#if p}
    {#if small}
      <div class="big">
        <span class="metric n" class:zero={!p.total_updates}><NumberRoll value={p.total_updates} /></span>
        {#if p.checking || p.upgrade_all_running}<Spinner size={18} />{/if}
      </div>
      <span class="cap">{caption}</span>
      {#if top.length}
        <span class="sub">
          {#each top as m, i (m.id)}{#if i}<span class="dot" aria-hidden="true">·</span>{/if}<span class="src">{shortName(m)} <b class="num">{m.updates.length}</b></span>{/each}
        </span>
      {/if}
    {:else}
      <div class="med">
        <div class="left">
          <div class="big m">
            <span class="metric n" class:zero={!p.total_updates}><NumberRoll value={p.total_updates} /></span>
            {#if p.checking || p.upgrade_all_running}<Spinner size={18} />{/if}
          </div>
          <span class="cap">{caption}</span>
        </div>
        {#if rows.length}
          <ul class="list">
            {#each rows as m (m.id)}
              <li>
                <span class="name">{m.name}</span>
                {#if m.checking || m.busy_job}
                  <Spinner size={13} />
                {:else if m.updates.length}
                  <span class="count metric">{m.updates.length}</span>
                {:else}
                  <span class="err" title={m.error}><Icon name="warning" size={14} stroke={2} /></span>
                {/if}
              </li>
            {/each}
            {#if more}<li class="more">+{more} more {more === 1 ? 'source' : 'sources'}</li>{/if}
          </ul>
        {:else}
          <div class="calm">
            <span class="ok"><Icon name="check" size={16} stroke={2.4} /></span>
            <span>{p.managers.filter((m) => m.available).length} sources checked</span>
          </div>
        {/if}
      </div>
    {/if}
  {:else}
    <Skeleton lines={small ? 2 : 3} />
  {/if}
</Card>

<style>
  .big {
    margin-top: auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .big.m {
    margin-top: 0;
    justify-content: flex-start;
    gap: var(--sp-2);
  }
  .n {
    font-size: 40px;
    line-height: 1;
    font-weight: var(--w-regular);
    letter-spacing: -0.04em;
  }
  .n.zero {
    color: var(--good);
  }
  .cap {
    margin-top: var(--sp-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub b {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .dot {
    margin: 0 5px;
    color: var(--label-3);
  }

  /* medium */
  .med {
    display: grid;
    grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
    gap: var(--sp-4);
    align-items: end;
  }
  .left {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .left .cap {
    line-height: 1.25;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0 0 0 var(--sp-4);
    border-left: 0.5px solid var(--separator);
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .list li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    font-size: var(--fs-footnote);
    min-height: 18px;
  }
  .name {
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .count {
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .err {
    display: inline-flex;
    color: var(--warn);
  }
  .more {
    color: var(--label-3);
  }
  .calm {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    padding-left: var(--sp-4);
    border-left: 0.5px solid var(--separator);
    align-self: stretch;
  }
  .ok {
    display: inline-flex;
    color: var(--good);
  }
</style>
