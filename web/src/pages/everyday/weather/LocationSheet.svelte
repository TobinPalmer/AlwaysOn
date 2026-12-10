<!-- Which forecast to show: the PC's (agent config / IP lookup), this phone's GPS fix, or a saved place.
     Search uses GET /weather/geocode; places live on the phone. -->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import { deviceName, type GeoResult, type Place } from '../wx';
  import { addPlace, locate, removePlace, restorePlace, saveWxPrefs, wxPrefs, type Source } from './places.svelte.js';
  import SwipeRow from './SwipeRow.svelte';

  interface Props {
    open?: boolean;
    pcName: string;
    pcFromConfig: boolean;
  }
  let { open = $bindable(false), pcName, pcFromConfig }: Props = $props();

  const device = deviceName();
  let locating = $state(false);
  let q = $state('');
  let results = $state<GeoResult[]>([]);
  let searching = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;

  $effect(() => {
    const s = q.trim();
    clearTimeout(timer);
    if (s.length < 2) {
      results = [];
      searching = false;
      return;
    }
    searching = true;
    const my = ++seq;
    timer = setTimeout(async () => {
      try {
        const r = await api.get<{ results: GeoResult[] }>(`/weather/geocode?q=${encodeURIComponent(s)}`);
        if (my === seq) results = r.results;
      } catch (e) {
        if (my === seq) toast.error(e);
      } finally {
        if (my === seq) searching = false;
      }
    }, 250);
    return () => clearTimeout(timer);
  });

  function pick(s: Source) {
    if (wxPrefs.source !== s) haptic('tick');
    wxPrefs.source = s;
    saveWxPrefs();
    open = false;
  }

  function remove(p: Place) {
    const index = wxPrefs.saved.findIndex((x) => x.id === p.id);
    const wasSource = wxPrefs.source === p.id;
    removePlace(p.id);
    haptic('medium');
    toast.undo(`Removed ${p.name}`, () => restorePlace(p, index, wasSource));
  }

  async function usePhone() {
    if (locating) return;
    locating = true;
    haptic('light');
    try {
      const p = await locate();
      const { latitude, longitude } = p.coords;
      wxPrefs.phone = { name: wxPrefs.phone && Math.abs(wxPrefs.phone.latitude - latitude) < 0.02 && Math.abs(wxPrefs.phone.longitude - longitude) < 0.02 ? wxPrefs.phone.name : '', latitude, longitude, at_ms: Date.now() };
      pick('phone');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      locating = false;
    }
  }

  function add(r: GeoResult) {
    const p = addPlace(r);
    q = '';
    results = [];
    pick(p.id);
  }

  const sub = (p: { admin?: string; country?: string }) => [p.admin, p.country].filter((x, i, a) => x && a.indexOf(x) === i).join(', ');
</script>

<Sheet bind:open title="Location" subtitle="Whose weather to show" detents={['medium', 'large']}>
  <div class="search">
    <SearchField bind:value={q} placeholder="Add a city or town" />
  </div>

  {#if q.trim().length >= 2}
    <ListGroup header={searching ? 'Searching…' : results.length ? 'Results' : undefined} footer={!searching && !results.length ? `No places match “${q.trim()}”.` : undefined}>
      {#each results as r (`${r.latitude},${r.longitude}`)}
        <ListRow title={r.name} subtitle={sub(r)} icon="location" iconTint="neutral" onclick={() => add(r)}>
          {#snippet accessory()}<span class="plus"><Icon name="plus" size={18} stroke={2.4} /></span>{/snippet}
        </ListRow>
      {/each}
    </ListGroup>
  {:else}
    <ListGroup footer="Your PC’s forecast drives its automations and fan suggestions, whichever one you’re viewing.">
      <ListRow title="Your PC · {pcName || 'Unknown'}" subtitle={pcFromConfig ? 'Location from AlwaysOn settings' : 'Approximate, from the PC’s IP address'} icon="laptop" iconTint="accent" haptic={false} checked={wxPrefs.source === 'pc'} onclick={() => pick('pc')} />
      <ListRow
        title={device}
        subtitle={locating ? 'Finding your location…' : wxPrefs.phone ? `${wxPrefs.phone.name || 'Current location'} · ${ago(wxPrefs.phone.at_ms)}` : 'Use this phone’s location'}
        icon="phone"
        iconTint="good"
        haptic={false}
        checked={wxPrefs.source === 'phone' && !locating}
        onclick={usePhone}
      >
        {#snippet accessory()}{#if locating}<Spinner size={18} />{:else if wxPrefs.phone}<span class="loc"><Icon name="location" size={16} stroke={2.2} /></span>{/if}{/snippet}
      </ListRow>
    </ListGroup>

    <div class="places">
      <ListGroup header="Saved places" footer={wxPrefs.saved.length ? 'Swipe left on a place to remove it.' : 'Search above to save a city — handy for trips or family elsewhere.'}>
        {#each wxPrefs.saved as p (p.id)}
          <SwipeRow id={p.id} trailing={[{ label: 'Delete', icon: 'trash', tone: 'bad', run: () => remove(p) }]}>
            <ListRow title={p.name} subtitle={sub(p)} icon="star" iconTint="warn" haptic={false} checked={wxPrefs.source === p.id} onclick={() => pick(p.id)} />
          </SwipeRow>
        {/each}
      </ListGroup>
    </div>
  {/if}
</Sheet>

<style>
  .search {
    margin-bottom: var(--sp-4);
  }
  .plus {
    color: var(--accent);
    display: grid;
  }
  .loc {
    color: var(--accent);
    display: grid;
  }
  .places :global(.sw + .sw .main::before) {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
</style>
