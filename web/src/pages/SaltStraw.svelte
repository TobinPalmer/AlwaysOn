<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { getLayer } from '$lib/router/layer';
  import Signup from './accounts/Signup.svelte';
  import AccountInbox from './accounts/AccountInbox.svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { deleteAccount, signupAccount, type SignupState, type SignupDetails } from './accounts/accountApi';
  import AccountRow from './accounts/AccountRow.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import AndroidScreen from './android/AndroidScreen.svelte';
  import { devices, createDevice, resetDevice, confirmReset, watchReset, resetNotice, type Device } from './android/device';
  import type { PageProps } from '$lib/router/routes';

  type Session = { device: string; device_reset_ms: number };
  type Account = Session & { cart_linked?: boolean; email: string; first_name: string; last_name: string };
  type Status = SignupState & { accounts: Account[]; archived_sessions: Session[]; sign_in_screen?: boolean };
  type Field = [number, number, number, number];
  type ScreenResult = { state: 'ready'; field: Field } | { state: 'filled' | 'occupied' | 'menu' | 'auto' };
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

  let coupon = $state('');
  let ordering = $state(false);
  let orderMessage = $state('');

  // One press: build a single-scoop pickup cart, then drive the in-app checkout
  // to the card entry step. The order is never submitted; the user pays in the app.
  async function autoOrder() {
    if (busy || ordering || !device || !current) return;
    ordering = true;
    orderMessage = '';
    try {
      if (!showing) await launch(device);
      const result = await api.post<{ cart: { confirmed: boolean; validated: boolean; total: number | null }; screen: { state: string } }>(
        '/saltstraw/order',
        { ...sessionFor(device), coupon: coupon.trim() },
        { timeoutMs: 120000, retries: 0 }
      );
      const total = result.cart.total != null ? ' Total ' + money(result.cart.total) + '.' : '';
      orderMessage = result.screen.state === 'card'
        ? 'Single scoop added' + total + ' Checkout stopped at the card entry step. Enter your card details in the app; the order was not submitted.'
        : 'Single scoop added' + total + ' Checkout state: ' + result.screen.state + '. Review the order in Salt & Straw.';
      if (showing) viewer?.scrollIntoView({ block: 'start' });
    } catch (e) {
      orderMessage = e instanceof Error ? e.message : 'Could not run the automatic order.';
    } finally { ordering = false; }
  }
  let refreshing = $state(false);
  let rewards = $state<string[] | null>(null);
  let checking = $state(false);

  let { params: _params }: PageProps = $props();
  const layer = getLayer();
  let status = $state<Status>();
  let selected = $state('');
  let openAccount = $state('');
  let openingSaved = $state('');
  let savedError = $state('');
  let instances = $state<Device[]>([]);
  let selectedId = $state('');
  const opened = $state<Record<string, number>>({});
  let fullscreen = $state(false);
  let previousPhone = $state<Session>();
  let starting = $state<string[]>([]);
  let swapOpen = $state(false);
  let swapId = $state('');
  let swapError = $state('');
  let viewer = $state<HTMLElement>();
  let error = $state('');
  let failed = $state(false);
  let loading = $state(true);
  let creating = $state(false);
  let signingUp = $state(false);
  let launching = $state(false);
  let inbox = $state<AccountInbox>();
  let signInId = $state('');
  const openedMail = $state<Record<string, string>>({});
  let openingLink = $state(false);
  let linkError = $state('');
  let shortcut = $state<'navigate' | 'fill_email' | 'auto' | ''>('');
  let autoFlow = $state(false);
  let emailField = $state<Field>();
  let emailState = $state<'filled' | 'occupied' | ''>('');
  let earlyTap: {x: number; y: number; time: number} | undefined;
  let resetting = $state(false);
  let menuOpen = $state(false);
  let device = $derived(instances.find(d => d.id === selectedId));
  const autoResetting = $derived(device?.idle_reset?.state === 'resetting');
  let busy = $derived(loading || creating || signingUp || launching || openingLink || !!shortcut || resetting || autoResetting || adding);
  const matches = (d: Device, a: Session) => a.device === d.id && a.device_reset_ms === d.last_reset_ms;
  const accountFor = (d: Device) => accounts.find(a => matches(d, a));
  const inUse = (d: Device) => !!accountFor(d) || !!status?.archived_sessions?.some(a => matches(d, a));
  let current = $derived(device && accountFor(device));
  let used = $derived(device && inUse(device));
  const swapDevice = $derived(instances.find(d => d.id === swapId));
  const clone = $derived(instances.find(d => !d.salt_straw_only && d.name === 'Android clone 1')
    ?? instances.find(d => !d.salt_straw_only));
  const dedicated = $derived(instances.find(d => d.salt_straw_only && d.name === 'Salt & Straw')
    ?? instances.find(d => d.salt_straw_only));
  const partner = $derived(instances.find(d => previousPhone && matches(d, previousPhone) && d.id !== selectedId)
    ?? (device?.salt_straw_only ? clone : dedicated) ?? instances.find(d => d.id !== selectedId));
  const phoneName = (d: Device) => d.name === 'Salt & Straw' ? 'Salt & Straw phone' : d.name;
  let showing = $derived(device?.running && opened[device.id] === device.last_reset_ms);
  const canNavigate = $derived(!!current && !!status?.sign_in_screen);

  function setupProblem(d: Device) {
    if (d.idle_reset?.state === 'resetting') return 'This phone is resetting.';
    if (d.idle_reset?.state === 'failed' || !d.salt_straw_installed) return 'Phone setup is incomplete.';
    return '';
  }

  function signupBlock(d: Device) {
    return setupProblem(d) || (inUse(d) ? 'This phone already has an account for this session.' : '');
  }

  function phoneForSaved(a: Account) {
    const assigned = instances.find(d => matches(d, a));
    if (assigned) return setupProblem(assigned) ? undefined : assigned;
    return [device, partner, ...instances].find((d): d is Device => !!d && !signupBlock(d));
  }

  function openSwap() {
    if (busy || !device || swapOpen) return;
    const next = partner;
    // Remember the return phone even if the user swapped before signing up there.
    // A reset invalidates the return session, so it needs a fresh confirmation.
    if (next && !setupProblem(next) && (accountFor(next) || (previousPhone && matches(next, previousPhone)))) {
      chooseDevice(next.id, true);
      if (!showing && current) void launch(next);
      else if (!showing) fullscreen = false;
      return;
    }
    swapId = next?.id ?? device.id;
    swapError = '';
    swapOpen = true;
  }

  function clearField() {
    emailField = undefined;
    earlyTap = undefined;
    emailState = '';
  }

  function typedEmail(state: 'filled' | 'occupied' = 'filled') {
    clearField();
    emailState = state;
    linkError = '';
    inbox?.watchForSignIn();
  }

  function screenTap(x: number, y: number) {
    if (!layer?.active || document.hidden || !showing || !current || signInId) return;
    if (shortcut === 'navigate') {
      earlyTap = { x, y, time: performance.now() };
      return;
    }
    if (!emailField || busy) return;
    const [left, top, right, bottom] = emailField;
    if (x >= left && x <= right && y >= top && y <= bottom) void controlScreen('fill_email');
  }

  async function controlScreen(action: 'navigate' | 'fill_email' | 'auto') {
    if (busy || !canNavigate || !current || !device || !showing || signInId) return;
    const email = current.email;
    const target = sessionFor(device);
    const stillHere = () => layer?.active && showing && !signInId && current?.email === email && device && matches(device, target);
    shortcut = action;
    linkError = '';
    clearField();
    try {
      const response = await api.post<ScreenResult>('/saltstraw/sign-in-screen',
        { ...target, email, action }, { timeoutMs: 62000, retries: 0 });
      if (!stillHere()) return;
      if (response.state === 'ready') emailField = response.field;
      else if (response.state === 'filled' || response.state === 'occupied') {
        autoFlow = action === 'auto';
        typedEmail(response.state);
      }
      else if (response.state === 'auto') {
        autoFlow = true;
        typedEmail('filled');
      }
      else if (response.state === 'menu') linkError = 'Account menu open. Check your sign-in status there.';
      else linkError = 'Use Type email to enter the address.';
    } catch (e) {
      if (!stillHere()) return;
      linkError = action === 'auto'
        ? (e instanceof Error ? e.message : 'Automatic sign-in failed. Try Sign in again or use Type email.')
        : action === 'fill_email' ? 'Check the email field. If it’s empty, tap Type email.'
        : e instanceof Error ? e.message : 'Open More, then Log In in the app.';
    } finally {
      shortcut = '';
      // A tap on the newly visible form can arrive before Android returns its bounds.
      const tap = earlyTap;
      earlyTap = undefined;
      if (emailField && tap && performance.now() - tap.time < 2500) screenTap(tap.x, tap.y);
    }
  }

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

  function chooseDevice(id: string, swapping = false) {
    previousPhone = swapping && device ? sessionFor(device) : undefined;
    if (!swapping) fullscreen = false;
    clearField();
    selectedId = id;
    signInId = linkError = '';
    autoFlow = false;
    error = '';
    cartEmail = current?.email ?? '';
    cartId = message = validatedFor = '';
    selected = openAccount = '';
  }

  function replaceDevice(updated: Device) {
    instances = instances.map(d => d.id === updated.id ? updated : d);
  }

  // Watch both reset generations. An idle reset on the other phone must
  // invalidate its old account and stream without disturbing the active one.
  const sessions = $derived(instances.map(d => [d.id, d.last_reset_ms, d.idle_reset?.state].join(':')).join(','));
  $effect(() => {
    if (!layer?.active || loading || resetting || launching || !sessions) return;
    const watchers = untrack(() => instances.map(before => watchReset(before, next => {
      replaceDevice(next);
      if (next.last_reset_ms !== before.last_reset_ms || setupProblem(next)) {
        delete opened[next.id];
        if (next.id === selectedId) {
          chooseDevice(next.id);
          if (next.last_reset_ms !== before.last_reset_ms && !setupProblem(next)) toast.success('Device reset. Salt & Straw is ready.');
        }
      }
    })));
    return () => watchers.forEach(stop => stop?.());
  });

  async function warm(d: Device) {
    if (d.running || setupProblem(d) || starting.includes(d.id)) return;
    starting.push(d.id);
    try {
      const live = await api.post<Device>('/android/instances/' + d.id + '/start', {},
        { query: { background: true }, timeoutMs: 270000 });
      const latest = instances.find(i => i.id === d.id);
      if (!latest || latest.idle_reset?.state === 'resetting' || !matches(latest, sessionFor(d))) return;
      if (!live.running || live.id !== d.id) throw new Error();
      replaceDevice(live);
    } catch {
      error = 'Could not start ' + phoneName(d) + '. Refresh to retry.';
    } finally {
      starting = starting.filter(id => id !== d.id);
    }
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
    if (signingUp || creating || resetting || launching || openingLink || shortcut || adding || starting.length) return;
    loading = true;
    try {
      const [data, list] = await Promise.all([api.get<Status>('/saltstraw'), devices()]);
      const old = current;
      status = data;
      accounts = data.accounts.slice().reverse();
      instances = list;
      const pending = accounts.find(a => list.some(d => matches(d, a)));
      const active = list.find(d => d.idle_reset?.state === 'waiting' || d.idle_reset?.state === 'resetting');
      if (!device) chooseDevice((clone && dedicated ? clone.id : pending?.device) ?? active?.id ?? list[0]?.id ?? '');
      for (const d of list) {
        if (!d.running || setupProblem(d)) delete opened[d.id];
        else if (d.idle_reset?.state === 'waiting' && accountFor(d)) opened[d.id] = d.last_reset_ms;
      }
      if (!showing || (old && device && (!matches(device, old) || current?.email !== old.email))) {
        clearField();
        signInId = linkError = '';
        fullscreen = false;
      }
      failed = false;
      error = '';
      if (device && partner) {
        void warm(device);
        void warm(partner);
      }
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
    signInId = id === openedMail[email] ? '' : id;
    if (signInId) clearField();
    // During an auto run, open the magic link as soon as the email arrives.
    if (autoFlow && signInId && !busy) void signIn();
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
      openedMail[email] = id;
      signInId = '';
      toast.success('Sign-in link opened in Salt & Straw.');
    } catch (e) {
      linkError = e instanceof Error ? e.message : 'Couldn’t open the sign-in link.';
      inbox?.watchForSignIn();
    } finally { openingLink = false; }
  }

  async function launch(d: Device) {
    if (launching || resetting) return;
    clearField();
    error = '';
    launching = true;
    try {
      const live = await api.post<Device>('/saltstraw/apk', sessionFor(d), { timeoutMs: 150000 });
      if (live.id !== d.id || !live.running || live.last_reset_ms !== d.last_reset_ms) throw new Error('Refresh the device list and try again.');
      replaceDevice(live);
      opened[d.id] = d.last_reset_ms;
      inbox?.watchForSignIn();
    } catch (e) {
      fullscreen = false;
      error = e instanceof Error ? e.message : 'Could not open Salt & Straw. Try again.';
    } finally { launching = false; }
  }

  async function openSaved(a: Account, target: Device) {
    if (busy || starting.length || phoneForSaved(a)?.id !== target.id) return;
    const sameSession = matches(target, a);
    openingSaved = a.email;
    launching = true;
    savedError = '';
    try {
      const { instance, account } = await api.post<{ instance: Device; account: Account }>(
        '/saltstraw/open-account', { email: a.email, ...sessionFor(target) }, { timeoutMs: 150000, retries: 0 });
      if (!instance?.running || instance.id !== target.id || instance.last_reset_ms !== target.last_reset_ms
          || account?.email !== a.email || !matches(instance, account)) {
        throw new Error('Phone changed. Refresh Salt & Straw and try again.');
      }
      replaceDevice(instance);
      accounts = accounts.map(item => item.email === a.email ? account : item);
      if (!sameSession) delete openedMail[a.email];
      opened[instance.id] = instance.last_reset_ms;
      chooseDevice(instance.id, instance.id !== selectedId);
    } catch (e) {
      savedError = e instanceof Error ? e.message : 'Could not open this account. Refresh and try again.';
      return;
    } finally {
      launching = false;
      openingSaved = '';
    }

    await tick();
    if (!layer?.active || current?.email !== a.email || !showing) return;
    viewer?.closest('[data-page-scroller]')?.scrollTo({ top: 0 });
    // A phone already assigned to this account may still be signed in.
    // Leave its app screen intact. On a fresh phone run the automatic sign-in.
    if (!sameSession && canNavigate && !document.hidden) void controlScreen('auto');
  }

  async function signup(details: SignupDetails, d = device) {
    if (!d || signupBlock(d) || busy || starting.length || !status) return false;
    signingUp = true;
    error = swapError = '';
    try {
      const account = await signupAccount<Account>('saltstraw', { ...details, ...sessionFor(d) }, status);
      accounts.unshift(account);
      chooseDevice(d.id, swapOpen);
      swapOpen = false;
      cartEmail = account.email;
      toast.success('Account saved. Opening Salt & Straw…');
      await launch(d);
      return true;
    } catch (e) {
      const reason = e instanceof Error ? e.message : 'Could not confirm signup. Refresh before retrying.';
      if (swapOpen) swapError = reason;
      else error = reason;
      return false;
    } finally { signingUp = false; }
  }

  async function remove(a: Account) {
    if (openingSaved) return;
    try {
      await deleteAccount('saltstraw', a.email);
      if (current?.email === a.email) {
        clearField();
        signInId = linkError = '';
      }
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
    delete opened[d.id];
    fullscreen = false;
    clearField();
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
    else clearField();
  });
</script>

{#snippet phoneHeader()}
  {#if device}
    <div class="phone-header">
      <div class="phone">
        <h1 aria-live="polite">{phoneName(device)}</h1>
        {#if !fullscreen && instances.length > 1}
          <Icon name="chevron-down" size={16} />
          <select aria-label="Salt & Straw emulator" disabled={busy} value={selectedId} onchange={e => chooseDevice(e.currentTarget.value)}>
            {#each instances as item}
              <option value={item.id}>{phoneName(item)} · {starting.includes(item.id) ? 'Starting…' : item.running ? 'Online' : 'Stopped'}</option>
            {/each}
          </select>
        {/if}
      </div>
      {#if partner || used || showing}
        <Button variant="tinted" label="Swap" disabled={busy} onclick={openSwap} />
      {/if}
    </div>
  {/if}
{/snippet}

<Page title="Salt & Straw" large={false} onrefresh={refresh}>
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
      {#if !fullscreen || !showing}{@render phoneHeader()}{/if}
      {#if starting.length}
        <p class="caption" role="status">Starting {instances.filter(i => starting.includes(i.id)).map(phoneName).join(' and ')}…</p>
      {/if}
      {#if resetting || autoResetting}
        <p class="caption" role="status">Erasing {d.name} and reinstalling apps…</p>
      {:else}
        {#if d.idle_reset?.state === 'failed'}
          <p class="problem" role="alert">{resetNotice(d)}</p>
        {/if}
        {#if d.notifications_granted === false}
          <p class="caption">Some apps may still ask for notification access.</p>
        {/if}
        {#if d.salt_location_granted === false}
          <p class="caption">Android couldn’t confirm location access. Allow location in Salt & Straw if prompted.</p>
        {/if}
        {#if !showing && d.idle_reset?.state === 'off'}
          <p class="caption">After you open Salt & Straw, 30 minutes without input erases all data on this emulator.</p>
        {:else if !showing && d.idle_reset?.state === 'waiting'}
          <p class="caption">{resetNotice(d)}. This erases all apps’ data.</p>
        {/if}
        {#if !signupBlock(d)}
          <Signup busy={signingUp} disabled={busy || !!starting.length} submit={signup} {status} />
          <Button size="sm" variant="plain" label={showing ? 'Hide app' : 'Open app'} disabled={busy}
            onclick={() => { if (showing) delete opened[d.id]; else void launch(d); }} />
          {#if !d.salt_straw_only && !instances.some(i => i.salt_straw_only)}
            {#if !d.idle_reset}<p class="caption">Reset after checkout erases the entire emulator.</p>{/if}
            <Button variant="plain" size="sm" label="Set up a dedicated device" disabled={busy} loading={creating} onclick={create} />
          {/if}
        {:else}
          <div class="session">
            <strong>{current?.email ?? (used ? 'Account in backup' : 'Incomplete installation')}</strong>
            {#if current}
              {#if signInId}
                <span role="status">Email received. Tap Open sign-in link below.</span>
              {:else if shortcut === 'navigate'}
                <span role="status">Opening the sign-in screen…</span>
              {:else if shortcut === 'fill_email'}
                <span role="status">Filling your email…</span>
              {:else if shortcut === 'auto'}
                <span role="status">Signing in automatically…</span>
              {:else if emailField}
                <span role="status">Tap the email field to fill it, then tap Continue.</span>
              {:else if emailState === 'occupied'}
                <span role="status">The field already has text. Check the address before continuing.</span>
              {:else if emailState === 'filled'}
                <span role="status">{autoFlow
                  ? 'Email filled and submitted. Watching for the sign-in link…'
                  : 'Tap Continue in Salt & Straw, then open the link here.'}</span>
              {:else if openedMail[current.email]}
                <span role="status">Link opened. Check Salt & Straw to confirm you’re signed in.</span>
              {:else if canNavigate && showing}
                <span>Tap Sign in to open the form, fill your email and submit it automatically.</span>
              {:else}
                <span>Request a sign-in email in the app. You can use Type email to fill in your address.</span>
              {/if}
            {:else}
              <span>Reset this device before creating an account.</span>
            {/if}
          </div>
          {#if !showing}
            <div class="session-actions">
              {#if d.salt_straw_installed}
                <Button label="Open Salt & Straw" disabled={busy} loading={launching} onclick={() => launch(d)} />
              {/if}
              <Button size="sm" variant="destructive" label="Reset device" disabled={busy} onclick={() => resetAfterOrder(d)} />
            </div>
          {/if}
        {/if}
        {#if showing}
          <div class="surface screen" bind:this={viewer}>
            {#key d.id + ':' + d.last_reset_ms}
              <AndroidScreen bind:fullscreen fullscreenHeader={phoneHeader} device={d} email={current?.email} reset={() => resetAfterOrder(d)}
                typing={!!shortcut} onScreenTap={canNavigate ? screenTap : undefined} onEmailTyped={typedEmail}>
                {#snippet accountAction(fullscreen)}
                  {#if current && signInId}
                    <Button size={fullscreen ? 'sm' : 'md'} full={!fullscreen} label={fullscreen ? 'Open link' : 'Open sign-in link'}
                      loading={openingLink} disabled={busy} onclick={signIn} />
                  {:else if current}
                    {#if emailField}
                      <span class="hint" role="status">Tap the email field to fill</span>
                    {:else if emailState}
                      {#if fullscreen && emailState === 'occupied'}<span class="hint" role="status">Check the existing address</span>{/if}
                      <Button size="sm" variant="tinted" label="Check inbox" disabled={busy} onclick={() => inbox?.watchForSignIn()} />
                    {/if}
                    {#if canNavigate}
                      <Button size="sm" variant={emailField || emailState ? 'gray' : 'filled'}
                        label={shortcut === 'fill_email' ? 'Filling…' : shortcut === 'auto' ? 'Signing in…' : 'Sign in'}
                        disabled={busy} loading={!!shortcut}
                        onclick={() => controlScreen('auto')} />
                    {/if}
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
            {#if device && current}
              <label>Coupon code (optional)
                <input placeholder="e.g. WELCOME10" bind:value={coupon} disabled={busy || ordering} />
              </label>
              <Button full variant="tinted" label="Auto order: single scoop" disabled={busy || ordering} loading={ordering} onclick={autoOrder} />
              <span role="status">{orderMessage}</span>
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
          selected={selected === a.email} onselect={() => {
            if (openingSaved) return;
            savedError = '';
            selected = selected === a.email ? '' : a.email;
          }}
          ondelete={() => remove(a)} open={openAccount === a.email}
          onopenchange={o => openAccount = o ? a.email : ''}>
          {#snippet actions()}
            {@const target = phoneForSaved(a)}
            <div class="saved-action" {@attach node => node.scrollIntoView({ block: 'nearest' })}>
              {#if target}
                <Button full label={matches(target, a) ? 'Open app' : 'Open & sign in'}
                  disabled={busy || !!starting.length} loading={openingSaved === a.email}
                  onclick={() => openSaved(a, target)} />
                <span>{phoneName(target)} · After 30 minutes of inactivity, this phone erases all app data.</span>
              {:else}
                <span>No phone available. Wait for a reset to finish or set up another phone.</span>
                <Button size="sm" variant="tinted" label="Manage devices" to="android" />
              {/if}
              {#if savedError}<span class="problem" role="alert">{savedError}</span>{/if}
            </div>
          {/snippet}
        </AccountRow>
      {/each}
    </ListGroup>
  {/if}
</Page>

<Sheet bind:open={swapOpen} title="New account" dismissible={!signingUp}>
  {#if instances.length > 1}
    <div class="selector">
      <select aria-label="Phone for new account" bind:value={swapId} disabled={busy} onchange={() => swapError = ''}>
        <option value="" disabled>Choose a phone</option>
        {#each instances as item (item.id)}
          <option value={item.id} disabled={!!signupBlock(item)}>
            {phoneName(item)}{signupBlock(item) ? ' · Unavailable' : ''}
          </option>
        {/each}
      </select>
    </div>
  {:else if swapDevice}
    <p class="caption">{phoneName(swapDevice)}</p>
  {/if}
  {#if swapError}
    <p class="problem" role="alert">{swapError}</p>
  {:else if swapDevice && signupBlock(swapDevice)}
    <p class="caption" role="status">{signupBlock(swapDevice)}</p>
    <Button full variant="plain" label="Manage devices" to="android" onclick={() => swapOpen = false} />
  {:else if !instances.some(d => !signupBlock(d))}
    <p class="caption" role="status">No phone is available for a new account.</p>
  {/if}
  {#if starting.length}<p class="caption" role="status">Waiting for Android to start…</p>{/if}
  <Signup busy={signingUp} disabled={busy || !!starting.length || !swapDevice || !!signupBlock(swapDevice)}
    submit={details => swapDevice ? signup(details, swapDevice) : Promise.resolve(false)}
    {status} />
</Sheet>

<style>
  .saved-action { display:grid; gap:8px; padding:0 16px 12px; font-size:var(--fs-footnote); line-height:1.4; color:var(--label-2); }
  .saved-action .problem { padding:0; margin:0; }
  .phone-header, .session-actions { display:flex; align-items:center; justify-content:space-between; gap:10px; }
  .phone-header { margin:0 4px 12px; }
  .phone { position:relative; display:flex; align-items:center; gap:6px; min-width:0; min-height:44px; }
  .phone h1 { margin:0; font-size:var(--fs-title2); line-height:1.15; letter-spacing:-0.02em; overflow-wrap:anywhere; }
  .phone :global(svg) { flex:none; color:var(--label-2); }
  .phone select { position:absolute; inset:0; width:100%; height:100%; opacity:0; cursor:pointer; }
  .phone:focus-within { outline:2px solid var(--accent); outline-offset:3px; border-radius:var(--r-sm); }
  .session-actions { flex-wrap:wrap; }
  .screen .phone-header { margin-bottom:0; }
  .selector, .problem { display:flex; align-items:center; gap:10px; justify-content:space-between; padding:0 4px; margin-bottom:12px; }
  .selector select { min-width:0; max-width:100%; color:var(--label); font:inherit; background:var(--surface); border-radius:12px; padding:10px 12px; min-height:44px; }
  .selector select:only-child { width:100%; }
  .problem, .caption, .session span { font-size:var(--fs-subhead); line-height:1.45; color:var(--label-2); }
  .problem { color:var(--bad); overflow-wrap:anywhere; }
  .caption { margin:0 4px 4px; }
  .session { display:grid; gap:5px; padding:0 4px 14px; overflow-wrap:anywhere; }
  .hint { font-size:var(--fs-footnote); color:var(--accent); font-weight:var(--w-semibold); text-align:center; }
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
