<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { getLayer } from '$lib/router/layer';
  import Signup from './accounts/Signup.svelte';
  import AccountInbox from './accounts/AccountInbox.svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import AccountRow from './accounts/AccountRow.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import AndroidScreen from './android/AndroidScreen.svelte';
  import { devices, createDevice, resetDevice, confirmReset, type Device } from './android/device';
  import type { PageProps } from '$lib/router/routes';

  type Session = { device: string; device_reset_ms: number };
  type Account = Session & { cart_linked?: boolean; email: string; first_name: string; last_name: string };
  type Status = { accounts: Account[]; archived_sessions: Session[]; domain: string; next_number: number };
  const menuUrl = 'https://order.thanx.com/saltandstraw?location=12659';
  type Option = { id: number; name: string; price: number; max_quantity: number | null };
  type Group = { id: number; name: string; options: Option[]; min_selections: number; max_selections: number | null };
  type Scoop = { id: number; name: string; price: number; groups: Group[] };
  let scoops = $state<Scoop[]>([]);
  let index = $state(0);
  let scoop = $derived(scoops[index]);
  let picks = $state<number[]>([]);
  let accounts = $state<Account[]>([]);
  let cartEmail = $state('');
  let cartId = $state('');
  let linked = $derived(accounts.find(a => a.email === cartEmail)?.cart_linked);
  let adding = $state(false);
  let message = $state('');
  let validatedFor = $state('');
  const money = (price: number) => '$' + price.toFixed(2);
  const count = (id: number) => picks.filter(p => p === id).length;
  const size = (g: Group) => g.options.reduce((n, o) => n + count(o.id), 0);
  let chosen = $derived(scoop?.groups.flatMap(g => g.options.filter(o => count(o.id))) ?? []);
  let price = $derived(chosen.reduce((n, o) => n + Math.round(o.price * 100) * count(o.id), Math.round((scoop?.price ?? 0) * 100)));
  let complete = $derived(scoop?.groups.every(g => size(g) >= g.min_selections && size(g) <= (g.max_selections ?? Infinity)));

  function choose(g: Group, o: Option, quantity: number) {
    message = '';
    picks = picks.filter(id => g.max_selections === 1 ? !g.options.some(x => x.id === id) : id !== o.id);
    picks.push(...Array(quantity).fill(o.id));
  }

  async function add() {
    if (busy || !complete || !cartEmail) return;
    adding = true;
    validatedFor = '';
    message = '';
    try {
      const result = await api.post<{ confirmed: boolean; validated: boolean; total: number | null }>('/saltstraw/cart/items', {
        email: cartEmail, cart_id: cartId.trim(), item_id: scoop.id, options: picks, price_cents: price
      }, { timeoutMs: 55000 });
      message = result.validated
        ? 'Added and validated.' + (result.total == null ? '' : ' Cart total ' + money(result.total))
        : result.confirmed ? 'Added to your cart. Check pickup availability on Thanx.'
        : 'Item sent. Check your cart on Thanx before adding anything else.';
      if (result.validated) validatedFor = cartEmail;
      const account = accounts.find(a => a.email === cartEmail);
      if (account) account.cart_linked = true;
      cartId = '';
      picks = [];
    } catch (e) {
      message = (e instanceof Error ? e.message : 'Could not confirm item.') + ' Check Thanx before retrying.';
    } finally {
      adding = false;
    }
  }
  let refreshing = $state(false);
  let rewards = $state<string[] | null>(null);
  let checking = $state(false);

  let { params: _params }: PageProps = $props();
  const layer = getLayer();
  let status = $state<Status>();
  let selected = $state('');
  let openAccount = $state('');
  let instances = $state<Device[]>([]);
  let selectedId = $state('');
  let opened = $state('');
  let viewer = $state<HTMLElement>();
  let error = $state('');
  let failed = $state(false);
  let loading = $state(true);
  let creating = $state(false);
  let signingUp = $state(false);
  let launching = $state(false);
  let inbox = $state<AccountInbox>();
  let signInId = $state('');
  let openedMail = $state('');
  let openingLink = $state(false);
  let linkError = $state('');
  let resetting = $state(false);
  let menuOpen = $state(false);
  let busy = $derived(loading || creating || signingUp || launching || openingLink || resetting || adding);
  let device = $derived(instances.find(d => d.id === selectedId));
  const matches = (d: Device, a: Session) => a.device === d.id && a.device_reset_ms === d.last_reset_ms;
  const accountFor = (d: Device) => accounts.find(a => matches(d, a));
  let current = $derived(device && accountFor(device));
  let used = $derived(!!current || !!device && !!status?.archived_sessions?.some(a => matches(device!, a)));
  let showing = $derived(device?.running && opened === device.id);

  // The rewards lookup is specific to the current device session and never delays APK launch.
  $effect(() => {
    const email = current?.email;
    rewards = null;
    checking = false;
    if (!layer?.active || !email || resetting) return;
    const controller = new AbortController();
    checking = true;
    void api.get<{ rewards: string[] | null }>('/saltstraw/rewards', {
      query: { email }, retries: 0, signal: controller.signal
    }).then(result => {
      if (!controller.signal.aborted) rewards = result.rewards;
    }).catch(() => {}).finally(() => {
      if (!controller.signal.aborted) checking = false;
    });
    return () => controller.abort();
  });

  function chooseDevice(id: string) {
    selectedId = id;
    signInId = openedMail = linkError = '';
    opened = '';
    error = '';
    cartEmail = current?.email ?? '';
    cartId = message = '';
  }

  function replaceDevice(updated: Device) {
    instances = instances.map(d => d.id === updated.id ? updated : d);
  }

  async function refreshMenu() {
    if (refreshing || adding) return;
    picks = [];
    index = 0;
    message = "";
    refreshing = true;
    try {
      const menu = await api.get<{ scoops: Scoop[] }>('/saltstraw/menu');
      scoops = menu.scoops ?? [];
    } catch {
      scoops = [];
    } finally {
      refreshing = false;
    }
  }

  async function refresh() {
    if (signingUp || creating || resetting || launching || openingLink || adding) return;
    loading = true;
    try {
      const [data, list] = await Promise.all([api.get<Status>('/saltstraw'), devices()]);
      status = data;
      accounts = data.accounts.slice().reverse();
      instances = list;
      const pending = accounts.find(a => list.some(d => matches(d, a)));
      if (!device) chooseDevice(pending?.device ?? list.find(d => d.salt_straw_only)?.id ?? list[0]?.id ?? '');
      if (!device?.running) opened = '';
      failed = false;
      error = '';
      if (menuOpen) await refreshMenu();
    } catch (e) {
      failed = true;
      error = e instanceof Error ? e.message : 'Could not load Salt & Straw.';
    } finally { loading = false; }
  }

  async function create() {
    if (busy) return;
    creating = true;
    error = '';
    try {
      const d = await createDevice('Salt & Straw', true);
      instances.push(d);
      chooseDevice(d.id);
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not create an emulator.';
    } finally { creating = false; }
  }

  const sessionFor = (d: Device) => ({ device: d.id, device_reset_ms: d.last_reset_ms });

  function signInMail(email: string, id: string) {
    if (email !== current?.email || openingLink) return;
    if (id && id !== signInId) linkError = '';
    signInId = id === openedMail ? '' : id;
  }

  async function signIn() {
    if (busy || !showing || !current || !device || !signInId) return;
    const id = signInId;
    const email = current.email;
    openingLink = true;
    linkError = '';
    try {
      const result = await api.post<{opened: boolean}>('/saltstraw/sign-in', {
        ...sessionFor(device), email, message_id: id
      }, { retries: 0, timeoutMs: 45000 });
      if (!result.opened) throw new Error('Check the Android app before retrying.');
      openedMail = id;
      signInId = '';
      toast.success('Sign-in link opened in Salt & Straw.');
    } catch (e) {
      linkError = e instanceof Error ? e.message : 'Couldn’t open the sign-in link.';
      inbox?.watchForSignIn();
    } finally { openingLink = false; }
  }

  async function launch(d: Device) {
    if (launching || resetting) return;
    error = '';
    launching = true;
    try {
      const live = await api.post<Device>('/saltstraw/apk', sessionFor(d), { timeoutMs: 150000 });
      if (live.id !== d.id || !live.running || live.last_reset_ms !== d.last_reset_ms) throw new Error('Refresh the device list and try again.');
      replaceDevice(live);
      opened = d.id;
      inbox?.watchForSignIn();
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not open Salt & Straw. Try again.';
    } finally { launching = false; }
  }

  async function signup(details: object) {
    if (!device || used || busy || !status) return false;
    const d = device;
    opened = '';
    signingUp = true;
    error = '';
    try {
      const result = await api.post<{account: Account; domain: string; next_number: number}>(
        '/saltstraw/signup', { ...details, ...sessionFor(d) }, { timeoutMs: 300000 });
      accounts.unshift(result.account);
      signInId = openedMail = linkError = '';
      status.domain = result.domain;
      status.next_number = result.next_number;
      cartEmail = result.account.email;
      selected = openAccount = cartId = message = '';
      toast.success('Account saved. Opening Salt & Straw…');
      await launch(d);
      return true;
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not confirm signup. Refresh before retrying.';
      return false;
    } finally { signingUp = false; }
  }

  async function remove(a: Account) {
    try {
      await api.del('/saltstraw/accounts/' + encodeURIComponent(a.email));
      accounts = accounts.filter(x => x.email !== a.email);
      openAccount = '';
      if (selected === a.email) selected = '';
      if (cartEmail === a.email) cartEmail = cartId = '';
      toast.success('Account moved to backup');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not delete account');
    }
  }

  async function resetAfterOrder(d: Device) {
    if (busy || d.id !== selectedId || !confirmReset(d)) return;
    resetting = true;
    error = '';
    opened = '';
    try {
      const clean = await resetDevice(d);
      replaceDevice(clean);
      chooseDevice(clean.id);
      toast.success('Device reset. Salt & Straw is ready.');
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not confirm reset. Refresh to check the device.';
    } finally { resetting = false; }
  }

  $effect(() => {
    if (layer?.active) untrack(() => void refresh());
  });
</script>

<Page title="Salt & Straw" onrefresh={refresh}>
  {#snippet actions()}<Button round icon="devices" label="Manage devices" to="android" />{/snippet}
  {#if error}
    <div class="problem" role="alert">
      {error}
      <Button variant="plain" size="sm" label="Refresh" disabled={busy} onclick={refresh} />
    </div>
  {/if}
  {#if loading && !status}
    <p class="caption">Loading devices…</p>
  {:else if !failed}
    {#if device}
      {@const d = device}
      <div class="selector">
        <select aria-label="Salt & Straw emulator" disabled={busy} value={selectedId} onchange={e => chooseDevice(e.currentTarget.value)}>
          {#each instances as item}
            <option value={item.id}>{item.name} · {item.running ? 'Online' : 'Stopped'}</option>
          {/each}
        </select>
        {#if used || !d.salt_straw_installed}
          <Button size="sm" variant="destructive" label="Reset device" disabled={busy} onclick={() => resetAfterOrder(d)} />
        {:else}
          <Button size="sm" variant="plain" label={showing ? 'Hide app' : 'Open app'} disabled={busy}
            onclick={() => showing ? opened = '' : launch(d)} />
        {/if}
      </div>
      {#if resetting}
        <p class="caption" role="status">Erasing {d.name} and reinstalling apps…</p>
      {:else}
        {#if !used && d.salt_straw_installed}
          <Signup busy={signingUp} disabled={busy} submit={signup} domain={status?.domain} next={status?.next_number} />
          {#if !d.salt_straw_only && !instances.some(i => i.salt_straw_only)}
            <p class="caption">Reset after checkout erases the entire emulator.</p>
            <Button variant="plain" size="sm" label="Set up a dedicated device" disabled={busy} loading={creating} onclick={create} />
          {/if}
        {:else}
          <div class="session">
            <strong>{current?.email ?? (used ? 'Account in backup' : 'Incomplete installation')}</strong>
            {#if current}
              {#if signInId}
                <span role="status">Sign-in email received. Open the link from the Android controls below.</span>
              {:else if openedMail}
                <span role="status">Link opened. Check Salt & Straw to confirm you’re signed in.</span>
              {:else}
                <span>Request a sign-in email in the app. You can use Type email to fill in your address.</span>
              {/if}
            {:else}
              <span>Reset this device before creating an account.</span>
            {/if}
          </div>
          {#if !showing && d.salt_straw_installed}
            <Button full label="Open Salt & Straw" disabled={busy} loading={launching} onclick={() => launch(d)} />
          {/if}
        {/if}
        {#if showing}
          <div class="surface screen" bind:this={viewer}>
            {#key d.id}
              <AndroidScreen resetInFullscreenOnly device={d} email={current?.email} reset={() => resetAfterOrder(d)}
                onEmailTyped={() => { linkError = ''; inbox?.watchForSignIn(); }}>
                {#snippet accountAction(fullscreen)}
                  {#if current && signInId}
                    <Button size={fullscreen ? 'sm' : 'md'} full={!fullscreen} label={fullscreen ? 'Sign in' : 'Sign in on Android'}
                      loading={openingLink} disabled={busy} onclick={signIn} />
                  {/if}
                  {#if linkError}<span role="alert" class="caption">{linkError}</span>{/if}
                {/snippet}
              </AndroidScreen>
            {/key}
          </div>
        {/if}
        {#if current}
          <div class="surface mail">
            <div class="rewards">
              {#if checking}Checking rewards…
              {:else if !rewards}Check rewards in the app.
              {:else if !rewards.length}No rewards listed.
              {:else}<strong>Rewards</strong> {rewards.join(' · ')}{/if}
            </div>
            {#key current.email}
              <AccountInbox bind:this={inbox} service="saltstraw" email={current.email} waiting onSignIn={signInMail} />
            {/key}
          </div>
        {/if}
      {/if}
    {:else}
      <ListGroup header="Android">
        <div class="account">
          <span>Create a dedicated emulator with the Salt & Straw APK. It will open after signup.</span>
          <Button full label="Set up Android" loading={creating} onclick={create} />
        </div>
      </ListGroup>
    {/if}
  {/if}
  <details ontoggle={e => { menuOpen = e.currentTarget.open; if (menuOpen && !scoop) void refreshMenu(); }}>
    <summary>Pickup menu · Abbot Kinney</summary>
    <ListGroup>
      <div class="account pickup">
        <strong>1357 Abbot Kinney Blvd, Venice</strong>
        {#if refreshing}
          <span>Loading pickup flavors…</span>
        {:else if scoop}
          <label>Scoop
            <select bind:value={index} disabled={adding} onchange={() => { picks = []; message = ''; }}>
              {#each scoops as item, i}
                <option value={i}>{item.name} · {money(item.price)}</option>
              {/each}
            </select>
          </label>
          {#each scoop.groups as g (g.id)}
            {@const full = size(g) >= (g.max_selections ?? Infinity)}
            <fieldset disabled={adding}>
              <legend>{g.name}</legend>
              <span>{g.min_selections ? 'Choose ' + g.min_selections : 'Optional'}{g.max_selections && g.max_selections !== g.min_selections ? ' to ' + g.max_selections : ''}</span>
              {#each g.options as o (o.id)}
                <label class="choice">
                  {#if (o.max_quantity ?? 1) > 1}
                    <select aria-label={o.name} value={count(o.id)} onchange={e => choose(g, o, Number(e.currentTarget.value))}>
                      {#each Array((o.max_quantity ?? 1) + 1) as _, n}
                        <option value={n} disabled={size(g) - count(o.id) + n > (g.max_selections ?? Infinity)}>{n}</option>
                      {/each}
                    </select>
                  {:else if g.max_selections === 1}
                    <input type="radio" name={String(g.id)} checked={!!count(o.id)} onchange={() => choose(g, o, 1)} />
                  {:else}
                    <input type="checkbox" checked={!!count(o.id)} disabled={full && !count(o.id)} onchange={e => choose(g, o, +e.currentTarget.checked)} />
                  {/if}
                  {o.name}
                  {#if o.price}<span>+{money(o.price)}</span>{/if}
                </label>
              {/each}
            </fieldset>
          {/each}
          <strong>{scoop.name} · {money(price / 100)}</strong>
          <span>{chosen.map(o => (count(o.id) > 1 ? count(o.id) + ' × ' : '') + o.name).join(' · ')}</span>
          {#if accounts.length}
            <label>Thanx account
              <select bind:value={cartEmail} disabled={adding} onchange={() => { cartId = ''; message = ''; }}>
                <option value="">Select an account</option>
                {#each accounts as account}<option value={account.email}>{account.email}</option>{/each}
              </select>
            </label>
            {#if cartEmail}
              <span>{linked ? 'Using the saved pickup cart for this account.' : 'AlwaysOn will look for a pending cart. Some phone carts need to be linked once.'}</span>
              <label>{linked ? 'Use a different cart ID' : 'Phone cart ID (optional)'}
                <input placeholder={linked ? 'Leave blank for saved cart' : 'Look up on Thanx'} bind:value={cartId} disabled={adding} />
              </label>
            {/if}
            <Button full label="Add to existing cart" disabled={busy || !complete || !accounts.some(a => a.email === cartEmail)} loading={adding} onclick={add} />
            <span role="status">{message}</span>
            {#if device && current?.email === cartEmail && validatedFor === cartEmail}
              {@const d = device}
              <Button full variant="tinted" label="Review in Salt & Straw" disabled={busy} onclick={async () => {
                await launch(d);
                await tick();
                if (showing) viewer?.scrollIntoView({block:'start'});
              }} />
            {/if}
          {/if}
          <span>Adding requires an existing Abbot Kinney cart on the same account. Review your cart and confirm payment on Thanx.</span>
        {:else}
          <span>Pickup menu unavailable.</span>
          <Button label="Retry" onclick={refreshMenu} />
        {/if}
        <a href={menuUrl} target="_blank" rel="noopener noreferrer">Open Thanx ↗</a>
      </div>
    </ListGroup>
  </details>

  {#if accounts.some(a => a.email !== current?.email)}
    <ListGroup header="Saved accounts">
      {#each accounts.filter(a => a.email !== current?.email) as a (a.email)}
        <AccountRow service="saltstraw" account={a}
          selected={selected === a.email} onselect={() => selected = selected === a.email ? '' : a.email}
          ondelete={() => remove(a)} open={openAccount === a.email}
          onopenchange={o => openAccount = o ? a.email : ''} />
      {/each}
    </ListGroup>
  {/if}
</Page>

<style>
  .selector, .problem { display:flex; align-items:center; gap:10px; justify-content:space-between; padding:0 4px; margin-bottom:12px; }
  .selector select { min-width:0; max-width:100%; color:var(--label); font:inherit; background:var(--surface); border-radius:12px; padding:10px 12px; min-height:44px; }
  .selector :global(button) { flex:none; }
  .problem, .caption, .session span { font-size:var(--fs-subhead); line-height:1.45; color:var(--label-2); }
  .problem { color:var(--bad); overflow-wrap:anywhere; }
  .caption { margin:0 4px 4px; }
  .session { display:grid; gap:5px; padding:0 4px 14px; overflow-wrap:anywhere; }
  .screen, .mail { margin:12px 0; }
  .rewards { padding:14px 16px; border-bottom:1px solid var(--separator); color:var(--label-2); font-size:var(--fs-subhead); }
  details { margin:20px 0; }
  summary { padding:12px 4px; cursor:pointer; font-weight:var(--w-semibold); }
  .account { display: grid; gap: 5px; padding: 14px 16px; }
  .account span { color: var(--label-2); font-size: var(--fs-subhead); margin: 0; }
  .account a { color: var(--accent); font-weight: var(--w-semibold); }
  .pickup { gap: 10px; }
  .pickup { grid-template-columns: minmax(0, 1fr); }
  .pickup fieldset { min-width: 0; border: 0; margin: 8px 0; padding: 0; }
  .pickup legend { font-weight: var(--w-semibold); padding: 0; }
  .pickup select, .pickup input:not([type]) { display: block; width: 100%; min-height: 44px; border: 1px solid var(--separator); background: var(--fill-1); color: var(--label); border-radius: 10px; padding: 6px; font: inherit; }
  .choice { display: flex; align-items: center; gap: 10px; min-height: 44px; border-bottom: 1px solid var(--separator); }
  .choice input { accent-color: var(--accent); width: 19px; height: 19px; flex-shrink: 0; }
  .choice select { width: auto; }
  .choice span { margin-left: auto; }
  .pickup a { background: var(--accent); color: white; padding: 14px; border-radius: 12px; text-align: center; text-decoration: none; }
</style>
