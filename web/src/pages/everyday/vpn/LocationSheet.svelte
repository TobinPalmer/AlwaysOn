<!-- IPVanish location picker: search, Fastest, favourites (synced with the IPVanish app), recents, then every
     country (tap to expand cities). Each city shows load and ping; picking reconnects when connected. -->
<script lang="ts">
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { rank } from '$lib/core/fuzzy';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Flag from './Flag.svelte';
  import { loadTone, type VpnCity, type VpnCountry, type VpnLoc, type VpnServers } from '../vpn';

  interface Props {
    open: boolean;
    current: { cc: string | null; city: string | null };
    connected: boolean;
    /** resolves once the agent switched (reconnected); `null` country = fastest */
    onpick: (cc: string | null, city: string | null) => Promise<boolean>;
  }
  let { open = $bindable(), current, connected, onpick }: Props = $props();

  let data = $state<VpnServers | null>(null);
  let err = $state<string | null>(null);
  let q = $state('');
  let expanded = $state<string | null>(null);
  let busy = $state<string | null>(null);

  async function load() {
    err = null;
    try {
      data = await api.get<VpnServers>('/vpn/servers', { timeoutMs: 15000 });
    } catch (e) {
      if (!data) err = (e as Error).message || 'Couldn’t load the server list';
    }
  }
  $effect(() => {
    if (open) {
      load();
      expanded = current.cc;
    } else q = '';
  });

  const key = (cc: string, city: string | null) => `${cc}/${city ?? '*'}`;
  const byCode = $derived(new Map((data?.countries ?? []).map((c) => [c.code, c])));
  const find = (l: VpnLoc) => {
    const c = byCode.get(l.country_code);
    const ci = c?.cities.find((x) => x.name === l.city);
    return c && ci ? { c, ci } : null;
  };
  const favs = $derived((data?.favorites ?? []).map(find).filter((x) => !!x));
  const recents = $derived(
    (data?.recents ?? [])
      .filter((r) => !data?.favorites.some((f) => f.country_code === r.country_code && f.city === r.city))
      .map(find)
      .filter((x) => !!x)
      .slice(0, 3),
  );
  const isFav = (cc: string, city: string) => !!data?.favorites.some((f) => f.country_code === cc && f.city === city);
  const isCur = (cc: string, city: string | null) => current.cc === cc && (city === null || current.city === city);

  const flat = $derived((data?.countries ?? []).flatMap((c) => c.cities.map((ci) => ({ c, ci }))));
  const results = $derived(q.trim() ? rank(flat, q, (x) => [x.ci.name, x.c.name, x.c.code]).map((r) => r.item) : []);

  const best = (c: VpnCountry) => [...c.cities].sort((a, z) => a.ping_ms + a.load * 0.4 - (z.ping_ms + z.load * 0.4))[0];

  async function pick(cc: string | null, city: string | null) {
    if (busy) return;
    if (cc && city && isCur(cc, city)) return void (open = false);
    busy = cc ? key(cc, city) : 'fastest';
    try {
      if (await onpick(cc, city)) open = false;
    } finally {
      busy = null;
    }
  }

  async function toggleFav(c: VpnCountry, ci: VpnCity) {
    if (!data) return;
    const favorite = !isFav(c.code, ci.name);
    const prev = data.favorites;
    data.favorites = favorite ? [...prev, { country_code: c.code, city: ci.name }] : prev.filter((f) => !(f.country_code === c.code && f.city === ci.name));
    haptic(favorite ? 'success' : 'light');
    try {
      const r = await api.put<{ favorites: VpnLoc[] }>('/vpn/favorites', { country_code: c.code, city: ci.name, favorite });
      data.favorites = r.favorites;
    } catch (e) {
      data.favorites = prev;
      toast.error(e);
    }
  }

  function tapCountry(c: VpnCountry) {
    if (c.cities.length === 1) return pick(c.code, c.cities[0].name);
    expanded = expanded === c.code ? null : c.code;
  }
</script>

{#snippet meters(ci: { load: number; ping_ms: number })}
  <span class="meters">
    <span class="load {loadTone(ci.load)}" title={`${ci.load}% load`}>
      <span class="track"><span class="fill" style="transform:scaleX({Math.max(0.06, ci.load / 100)})"></span></span>
      <span class="lv">{ci.load}%</span>
    </span>
    <span class="ping">{ci.ping_ms} ms</span>
  </span>
{/snippet}

{#snippet cityRow(c: VpnCountry, ci: VpnCity, sub: string, indent = false)}
  {@const k = key(c.code, ci.name)}
  {@const cur = isCur(c.code, ci.name)}
  <div class="row" class:indent>
    <Pressable class="rmain" feedback="highlight" haptic="tick" onclick={() => pick(c.code, ci.name)} disabled={!!busy} label={`${ci.name}, ${c.name}. ${ci.load}% load, ${ci.ping_ms} milliseconds`}>
      {#if !indent}<Flag code={c.code} />{/if}
      <span class="tx">
        <span class="t">{ci.name}</span>
        <span class="s">{sub}</span>
      </span>
      {#if busy === k}
        <Spinner size={18} />
      {:else}
        {@render meters(ci)}
        {#if cur}<span class="cur" aria-label="Current location"><Icon name="check" size={18} stroke={2.6} /></span>{/if}
      {/if}
    </Pressable>
    <Pressable class="star {isFav(c.code, ci.name) ? 'on' : ''}" haptic={false} onclick={() => toggleFav(c, ci)} label={isFav(c.code, ci.name) ? `Remove ${ci.name} from favourites` : `Add ${ci.name} to favourites`}>
      <Icon name="star" size={18} stroke={1.9} />
    </Pressable>
  </div>
{/snippet}

<Sheet bind:open title="Location" subtitle={connected ? 'IPVanish reconnects to the place you pick' : 'IPVanish connects here next time'} detents={['large']}>
  <div class="search"><SearchField bind:value={q} placeholder="Country or city" cancel={false} /></div>

  {#if !data}
    {#if err}
      <EmptyState icon="warning" tone="warn" title="Couldn’t Load Servers" body={err}>
        {#snippet action()}<Button variant="tinted" icon="refresh" onclick={load}>Try Again</Button>{/snippet}
      </EmptyState>
    {:else}
      <div class="sk surface" aria-busy="true">
        {#each [0, 1, 2, 3, 4, 5] as i (i)}
          <div class="skr"><Skeleton w={22} h={15} r="3px" /><Skeleton w={140 - i * 9} h={15} r="5px" /><span class="sp"></span><Skeleton w={64} h={12} r="5px" /></div>
        {/each}
      </div>
    {/if}
  {:else if q.trim()}
    {#if results.length}
      <ListGroup header={`${results.length} ${results.length === 1 ? 'Place' : 'Places'}`}>
        {#each results.slice(0, 40) as r (key(r.c.code, r.ci.name))}
          {@render cityRow(r.c, r.ci, `${r.c.name} · ${r.ci.servers} servers`)}
        {/each}
      </ListGroup>
    {:else}
      <EmptyState icon="search" title="No Matches" body={`IPVanish has no servers matching “${q.trim()}”.`} />
    {/if}
  {:else}
    {#if data.fastest}
      {@const f = data.fastest}
      {@const fc = byCode.get(f.country_code)}
      <ListGroup footer="Picks the closest, least-busy server when it connects.">
        <div class="row">
          <Pressable class="rmain" feedback="highlight" haptic="tick" onclick={() => pick(null, null)} disabled={!!busy} label="Fastest available">
            <span class="bolt"><Icon name="bolt" size={16} stroke={2.2} /></span>
            <span class="tx">
              <span class="t">Fastest Available</span>
              <span class="s">Now {f.city}, {fc?.name ?? f.country_code}</span>
            </span>
            {#if busy === 'fastest'}<Spinner size={18} />{:else}{@render meters(f)}{/if}
          </Pressable>
        </div>
      </ListGroup>
    {/if}

    {#if favs.length}
      <ListGroup header="Favourites">
        {#each favs as x (key(x.c.code, x.ci.name))}
          {@render cityRow(x.c, x.ci, x.c.name)}
        {/each}
      </ListGroup>
    {/if}

    {#if recents.length}
      <ListGroup header="Recent">
        {#each recents as x (key(x.c.code, x.ci.name))}
          {@render cityRow(x.c, x.ci, isCur(x.c.code, x.ci.name) && connected ? `${x.c.name} · Connected` : x.c.name)}
        {/each}
      </ListGroup>
    {/if}

    <ListGroup header={`All Countries · ${data.countries.length}`} footer="Load is how busy the busiest-free server is right now; ping is measured from the PC.">
      {#each data.countries as c (c.code)}
        {@const b = best(c)}
        {@const open1 = expanded === c.code && c.cities.length > 1}
        <div class="row">
          <Pressable class="rmain" feedback="highlight" haptic="tick" onclick={() => tapCountry(c)} disabled={!!busy} label={`${c.name}, ${c.cities.length} ${c.cities.length === 1 ? 'city' : 'cities'}`}>
            <Flag code={c.code} />
            <span class="tx">
              <span class="t">{c.name}</span>
              <span class="s">{c.cities.length === 1 ? c.cities[0].name : `${c.cities.length} cities`} · {c.cities.reduce((n, x) => n + x.servers, 0)} servers</span>
            </span>
            {#if c.cities.length === 1 && busy === key(c.code, c.cities[0].name)}
              <Spinner size={18} />
            {:else}
              {@render meters(b)}
              {#if c.cities.length === 1 && isCur(c.code, c.cities[0].name)}<span class="cur" aria-label="Current location"><Icon name="check" size={18} stroke={2.6} /></span>{/if}
            {/if}
            {#if c.cities.length > 1}
              <span class="chev" class:open={open1}><Icon name="chevron-down" size={16} stroke={2.2} /></span>
            {/if}
          </Pressable>
        </div>
        {#if open1}
          <div class="cities">
            {#each c.cities as ci (ci.name)}
              {@render cityRow(c, ci, `${ci.servers} servers${isCur(c.code, ci.name) && connected ? ' · Connected' : ''}`, true)}
            {/each}
          </div>
        {/if}
      {/each}
    </ListGroup>
  {/if}
</Sheet>

<style>
  .search {
    margin-bottom: var(--sp-4);
  }
  .sk {
    border-radius: var(--r-card);
    padding: 4px var(--card-pad);
  }
  .skr {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 56px;
  }
  .skr + .skr {
    border-top: 0.5px solid var(--separator);
  }
  .sp {
    flex: 1;
  }
  .row {
    position: relative;
    display: flex;
    align-items: stretch;
  }
  .row + .row::before,
  .cities::before,
  .cities + .row::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: calc(var(--card-pad) + 22px + 12px);
    border-top: 0.5px solid var(--separator);
  }
  .cities {
    position: relative;
  }
  .row :global(.rmain) {
    flex: 1;
    min-width: 0;
    display: flex !important;
    align-items: center;
    gap: 12px;
    min-height: 56px;
    padding: 8px 4px 8px var(--card-pad);
  }
  .row.indent :global(.rmain) {
    padding-left: calc(var(--card-pad) + 34px);
  }
  .row:not(:has(:global(.star))) :global(.rmain) {
    padding-right: var(--card-pad);
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    text-align: left;
  }
  .t {
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bolt {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 6px;
    background: var(--accent);
    color: var(--on-accent);
    flex-shrink: 0;
  }
  .meters {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 3px;
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }
  .ping {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .load {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    --c: var(--good);
  }
  .load.warn {
    --c: var(--warn);
  }
  .load.bad {
    --c: var(--bad);
  }
  .track {
    width: 28px;
    height: 4px;
    border-radius: 2px;
    background: var(--fill);
    overflow: hidden;
  }
  .fill {
    display: block;
    height: 100%;
    background: var(--c);
    transform-origin: left center;
  }
  .lv {
    min-width: 26px;
    text-align: right;
  }
  .cur {
    color: var(--accent);
    display: grid;
    place-items: center;
  }
  .chev {
    color: var(--label-3);
    display: grid;
    place-items: center;
    transition: transform var(--dur-ui) var(--ease-out);
  }
  .chev.open {
    transform: rotate(180deg);
  }
  .row :global(.star) {
    flex-shrink: 0;
    display: grid !important;
    place-items: center;
    width: 44px;
    color: var(--label-4);
    padding-right: 6px;
  }
  .row :global(.star.on) {
    color: var(--warn);
  }
  .row :global(.star.on svg) {
    fill: currentColor;
  }
</style>
