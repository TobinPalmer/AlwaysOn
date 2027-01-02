<script lang="ts">
  import Birthday from "./accounts/Birthday.svelte";
  import { onMount, tick } from 'svelte';
  import { getLayer } from '$lib/router/layer';
  import Signup from './accounts/Signup.svelte';
  import AccountInbox from './accounts/AccountInbox.svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { deleteAccount, signupAccount, type SignupState, type SignupDetails } from './accounts/accountApi';
  import AccountRow from './accounts/AccountRow.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import PhoneHeader from './android/PhoneHeader.svelte';
  import AndroidScreen from './android/AndroidScreen.svelte';
  import { devices, createDevice, resetDevice, confirmReset, watchReset, resetNotice, type Device } from './android/device';
  import type { PageProps } from '$lib/router/routes';

  type Session = { device: string; device_reset_ms: number };
  type Account = Session & { email: string; password: string; first_name: string; last_name: string; birthday: string };
  type Status = SignupState & { archived_sessions?: Session[]; accounts: Account[]; total_created: number; sign_in_screen?: boolean };

  let { params: _params }: PageProps = $props();
  const layer = getLayer();
  let status = $state<Status>();
  let instances = $state<Device[]>([]);
  let selectedId = $state('');
  let opened = $state<Record<string, number>>({});
  let fullscreen = $state(false);
  let loading = $state(true);
  let saving = $state(false);
  let launching = $state(false);
  let creating = $state(false);
  let resetting = $state(false);
  let openingVerification = $state(false);
  let error = $state('');
  let shortcut = $state<'navigate' | 'fill_email' | 'auto' | ''>('');
  let autoFlow = $state(false);
  let signedIn = $state(false);
  const verificationIds = new Map<string, string>();
  let linkError = $state('');
  let fresh = $state('');
  let selected = $state<string | null>(null);
  let open = $state('');
  let revision = $state(0);

  let device = $derived(instances.find(d => d.id === selectedId));
  let showing = $derived(device?.running && opened[device.id] === device.last_reset_ms);
  let current = $derived(device && status?.accounts.find(a => matches(device, a)));
  let signupForm = $state<Signup>();
  const occupied = (d: Device) => status?.accounts.some(a => matches(d, a)) || status?.archived_sessions?.some(a => matches(d, a));
  let archived = $derived(device && !current && occupied(device));
  let canNavigate = $derived(!!current && !!status?.sign_in_screen);
  let autoResetting = $derived(device?.idle_reset?.state === 'resetting');
  let busy = $derived(loading || saving || launching || creating || resetting || openingVerification || !!shortcut || autoResetting);

  const matches = (d: Device, a: Session) => a.device === d.id && a.device_reset_ms === d.last_reset_ms;
  const phoneName = (d: Device) => d.name === 'Coffee Bean' ? 'Coffee Bean phone' : d.name;
  const sessionFor = (d: Device) => ({ device: d.id, device_reset_ms: d.last_reset_ms });
  let accounts = $derived(status?.accounts.slice().reverse() ?? []);

  function replaceDevice(updated: Device) {
    instances = instances.map(d => d.id === updated.id ? updated : d);
  }

  function chooseDevice(id: string) {
    selectedId = id;
    fullscreen = false;
    autoFlow = signedIn = false;
    linkError = '';
  }

  async function load() {
    if (saving) return;
    loading = true;
    try {
      const [data, all] = await Promise.all([api.get<Status>('/coffeebean'), devices()]);
      const list = all.filter(d => !d.salt_straw_only);
      status = data;
      instances = list;
      error = '';
      revision++;
      if (!selectedId || !list.some(d => d.id === selectedId)) {
        const pending = data.accounts.find(a => list.some(d => matches(d, a)));
        chooseDevice(pending?.device ?? list[0]?.id ?? '');
      }
      for (const d of list) {
        if (!d.running) delete opened[d.id];
        else if (d.idle_reset?.state === 'waiting' && data.accounts.some(a => matches(d, a))) opened[d.id] = d.last_reset_ms;
      }
      if (!data.accounts.some(a => a.email === selected)) selected = data.accounts.at(-1)?.email ?? null;
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not load Coffee Bean.';
    } finally { loading = false; }
  }

  async function launch(d: Device) {
    if (launching || resetting) return;
    launching = true;
    error = '';
    try {
      const live = await api.post<Device>('/coffeebean/apk', sessionFor(d), { timeoutMs: 150000 });
      if (live.id !== d.id || !live.running || live.last_reset_ms !== d.last_reset_ms) throw new Error('Refresh the device list and try again.');
      replaceDevice(live);
      opened[d.id] = live.last_reset_ms;
      chooseDevice(live.id);
    } catch (e) {
      fullscreen = false;
      error = e instanceof Error ? e.message : 'Could not open Coffee Bean. Try again.';
    } finally { launching = false; }
  }

  async function signup(details: SignupDetails) {
    if (!status || saving || !device) return false;
    saving = true;
    let ok = false;
    try {
      const account = await signupAccount<Account>('coffeebean', { ...details, ...sessionFor(device) }, status);
      status.accounts.push(account);
      status.total_created = (status.total_created ?? status.accounts.length - 1) + 1;
      selected = fresh = account.email;
      open = '';
      // One press: create the account and open the app on the phone.
      await launch(device);
      ok = true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not create an account');
    } finally { saving = false; }
    // The same press continues into the automatic sign-in once busy clears.
    if (ok) {
      await tick();
      if (canNavigate && !document.hidden) void controlScreen('auto');
    }
    return ok;
  }

  async function controlScreen(action: 'navigate' | 'fill_email' | 'auto') {
    if (busy || !canNavigate || !current || !device || !showing) return;
    const email = current.email;
    const target = sessionFor(device);
    const stillHere = () => layer?.active && showing && current?.email === email && device && matches(device, target);
    shortcut = action;
    linkError = '';
    autoFlow = signedIn = false;
    try {
      const response = await api.post<{ state: string }>('/coffeebean/sign-in-screen',
        { ...target, email, action }, { timeoutMs: 62000, retries: 0 });
      if (!stillHere()) return;
      if (response.state === 'signed_in') {
        signedIn = true;
      } else if (response.state === 'verification') {
        autoFlow = true;
      } else if (response.state === 'filled') {
        linkError = 'Email and password filled. Tap Log In on the phone.';
      } else if (response.state === 'auto') {
        linkError = 'Login submitted. Check the phone for the result.';
      } else if (response.state === 'occupied') {
        linkError = 'The field already has text. Check the address before continuing.';
      } else {
        linkError = 'Open Log In and try again.';
      }
    } catch (e) {
      if (!stillHere()) return;
      linkError = e instanceof Error ? e.message : 'Automatic sign-in failed. Try Sign in again.';
    } finally {
      shortcut = '';
      // Mail can arrive during launch or while the helper holds the Android lock.
      const id = verificationIds.get(email);
      if (id && stillHere()) void verificationReady(email, id, false);
    }
  }

  async function verificationReady(email: string, id: string, manual: boolean) {
    const account = status?.accounts.find(a => a.email === email);
    const target = account && instances.find(d => matches(d, account));
    if (!target?.running || (!manual && current?.email !== email)) {
      if (manual) toast.error('Open this account on Android first.');
      return;
    }
    if (id) verificationIds.set(email, id);
    const key = 'coffee-verified:' + target.id + ':' + target.last_reset_ms;
    if (busy || (!manual && (signedIn || !showing || !layer?.active || document.hidden))) return;
    if (!manual && sessionStorage.getItem(key) === id) return;
    openingVerification = true;
    linkError = '';
    try {
      const result = await api.post<{ state: string }>('/coffeebean/open-verification',
        { ...sessionFor(target), message_id: id || undefined }, { retries: 0, timeoutMs: 90000 });
      if (!instances.some(d => matches(d, sessionFor(target)))) return;
      if (current?.email !== email) chooseDevice(target.id);
      opened[target.id] = target.last_reset_ms;
      signedIn = result.state === 'signed_in';
      autoFlow = !signedIn;
      if (signedIn) {
        if (id) sessionStorage.setItem(key, id);
      } else if (result.state === 'verification') {
        linkError = 'Coffee Bean still needs verification. Check for a newer email and retry.';
      } else {
        linkError = 'Sign-in could not be confirmed. Check Coffee Bean and retry.';
      }
    } catch (e) {
      linkError = e instanceof Error ? e.message : 'Could not verify your Coffee Bean email.';
      toast.error(linkError);
    } finally { openingVerification = false; }
  }

  function openVerification() {
    if (current) void verificationReady(current.email, verificationIds.get(current.email) ?? '', true);
  }

  async function resumeSignIn(d: Device) {
    await launch(d);
    await tick();
    if (!error && canNavigate && !document.hidden) void controlScreen('auto');
  }

  function phoneForSaved(a: Account) {
    const assigned = instances.find(d => matches(d, a));
    if (assigned) return assigned;
    return [device, ...instances].find(d => d && !occupied(d));
  }

  async function openSaved(a: Account) {
    const target = phoneForSaved(a);
    if (!target) {
      toast.error('No phone available. Reset or create one first.');
      return;
    }
    error = '';
    saving = true;
    try {
      const { instance, account } = await api.post<{ instance: Device; account: Account }>('/coffeebean/open-account',
        { email: a.email, ...sessionFor(target) }, { timeoutMs: 150000, retries: 0 });
      replaceDevice(instance);
      if (status) status.accounts = status.accounts.map(item => item.email === account.email ? { ...item, ...account } : item);
      opened[instance.id] = instance.last_reset_ms;
      chooseDevice(instance.id);
      selected = account.email;
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not open this account. Refresh and try again.';
      return;
    } finally { saving = false; }
    await tick();
    if (current?.email === a.email && canNavigate && !document.hidden) void controlScreen('auto');
  }

  async function newAccount() {
    if (busy) return;
    fullscreen = false;
    const available = [device, ...instances].find(d => d && !occupied(d) && d.salt_straw_installed
      && d.idle_reset?.state !== 'resetting' && d.idle_reset?.state !== 'failed');
    if (available) chooseDevice(available.id);
    else if (device) await resetAfterOrder(device);
    else await create();
    await tick();
    signupForm?.review();
  }

  async function resetAfterOrder(d: Device) {
    if (!confirmReset(d)) return;
    resetting = true;
    error = '';
    try {
      const next = await resetDevice(d);
      replaceDevice(next);
      delete opened[next.id];
      chooseDevice(next.id);
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not reset the device.';
    } finally { resetting = false; }
  }

  async function create() {
    if (busy) return;
    creating = true;
    error = '';
    try {
      const d = await createDevice('Coffee Bean', false);
      instances.push(d);
      chooseDevice(d.id);
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not create an emulator.';
    } finally { creating = false; }
  }

  async function remove(email: string) {
    try {
      await deleteAccount('coffeebean', email);
      if (status) {
        const old = status.accounts.find(a => a.email === email);
        if (old?.device) (status.archived_sessions ??= []).push({ device:old.device, device_reset_ms:old.device_reset_ms });
        status.accounts = status.accounts.filter(a => a.email !== email);
      }
      if (selected === email) selected = null;
      open = '';
      toast.success('Account moved to backup');
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not remove account'); }
  }

  $effect(() => {
    if (!device) return;
    return watchReset(device, next => replaceDevice(next));
  });
  onMount(() => { void load(); });
</script>

<Page title="Coffee Bean" large={false} onrefresh={load}>
  {#snippet actions()}
    <Button round icon="devices" label="Manage devices" to="android" />
  {/snippet}
  {#if error}
    <div class="line" role="alert">
      {error}
      <Button size="sm" variant="plain" label="Refresh" disabled={busy} onclick={load} />
    </div>
  {/if}
  {#if loading && !status}
    <p class="caption">Loading devices…</p>
  {:else if status}
    {#if device}
      {@const d = device}
      <PhoneHeader device={d} {instances} name={phoneName} label="Coffee Bean emulator" disabled={busy} choose={chooseDevice}>
        <Button size="sm" variant="tinted" label="New account" disabled={busy} onclick={newAccount} />
        <Button round size="sm" variant="gray" icon="plus" label="New phone" disabled={busy} loading={creating} onclick={create} />
      </PhoneHeader>
      {#if !showing && d.idle_reset?.state === 'waiting'}
        <p class="caption">{resetNotice(d)}. This erases all apps and data.</p>
      {:else if d.idle_reset?.state === 'failed'}
        <p class="problem" role="alert">{resetNotice(d)}</p>
      {/if}
      {#if resetting || autoResetting}
        <p class="caption" role="status">Erasing {d.name} and reinstalling apps…</p>
      {:else if archived}
        <p class="caption">This phone still has data from an archived account.</p>
      {:else if !current}
        <Signup bind:this={signupForm} coffee busy={saving} disabled={busy} submit={signup} {status} />
        <div class="app-toggle"><Button size="sm" variant="plain" label={showing ? 'Hide app' : 'Open app'} disabled={busy}
          onclick={() => { if (showing) delete opened[d.id]; else void launch(d); }} /></div>
      {:else}
        <div class="session">
          <strong>{current.email}</strong>
          <Birthday value={current.birthday} />
          {#if openingVerification}
            <span role="status">Verifying your email and signing in…</span>
          {:else if shortcut === 'auto'}
            <span role="status">Signing in automatically…</span>
          {:else if signedIn}
            <span role="status">Coffee Bean member dashboard open.</span>
          {:else if autoFlow}
            <span role="status">Coffee Bean will sign in automatically when the verification email arrives.</span>
          {:else if canNavigate}
            <span>Ready to sign in.</span>
          {:else}
            <span>Open the app and sign in with your saved email and password.</span>
          {/if}
          {#if linkError && !fullscreen}<span role="alert" class="problem">{linkError}</span>{/if}
        </div>
        {#if !showing}
          <div class="session">
            <Button label="Open Coffee Bean" disabled={busy} loading={launching} onclick={() => resumeSignIn(d)} />
            <Button size="sm" variant="destructive" label="Reset device" disabled={busy} onclick={() => resetAfterOrder(d)} />
          </div>
        {/if}
      {/if}
      {#if showing}
        <div class="surface screen">
          {#key d.id + ':' + d.last_reset_ms}
            <AndroidScreen bind:fullscreen device={d} email={current?.email} reset={() => resetAfterOrder(d)} typing={!!shortcut || openingVerification}>
              {#snippet accountAction(isFullscreen)}
                {#if isFullscreen}<Button size="sm" variant="tinted" label="New account" disabled={busy} onclick={newAccount} />{/if}
                {#if current}
                  {#if canNavigate && !signedIn}
                    <Button size={isFullscreen ? 'sm' : 'md'} full={!isFullscreen && !autoFlow} variant={autoFlow ? 'gray' : 'filled'}
                      label={openingVerification ? 'Verifying…' : shortcut === 'auto' ? 'Signing in…' : autoFlow ? 'Retry sign-in' : 'Sign in'} disabled={busy} loading={!!shortcut || openingVerification}
                      onclick={() => autoFlow ? resumeSignIn(d) : controlScreen('auto')} />
                  {/if}
                  {#if autoFlow}
                    <Button size="sm" variant="tinted" label="Retry verification" disabled={busy} onclick={openVerification} />
                  {/if}
                  {#if linkError && isFullscreen}<span role="alert" class="problem">{linkError}</span>{/if}
                {/if}
              {/snippet}
            </AndroidScreen>
          {/key}
        </div>
      {/if}
      {#if current}
        {@const inboxEmail = current.email}
        <div class="surface mail">
          {#key inboxEmail}
            <AccountInbox service="coffeebean" email={current.email} waiting={!signedIn} verified={signedIn} onVerification={verificationReady} />
          {/key}
        </div>
      {/if}
    {:else}
      <ListGroup header="Android">
        <div class="account">
          <span>Create a dedicated emulator with the Coffee Bean APK. It will open after signup.</span>
          <Button full label="New account" loading={creating} onclick={newAccount} />
        </div>
      </ListGroup>
    {/if}
    {@const total = status.total_created ?? accounts.length}
    <ListGroup header="Saved accounts">
      {#snippet action()}
        <Button size="sm" variant="plain" to="stats" icon="chart" label={String(total) + ' created'} />
      {/snippet}
      {#if accounts.length}
        {#each accounts as account (account.email)}
          <AccountRow service="coffeebean" {account} showInbox={account.email !== current?.email} onVerification={verificationReady}
            selected={selected === account.email} open={open === account.email}
            onopenchange={v => open = v ? account.email : ''}
            onselect={() => selected = selected === account.email ? null : account.email}
            ondelete={() => remove(account.email)}
            waiting={fresh === account.email} {revision}>
            {#snippet actions()}
              <div class="saved-action">
                <Button full variant="tinted" label="Open on phone" disabled={busy} onclick={() => openSaved(account)} />
              </div>
            {/snippet}
          </AccountRow>
        {/each}
      {:else}
        <p class="empty">Your accounts and inboxes will appear here.</p>
      {/if}
    </ListGroup>
  {/if}
</Page>

<style>
  .app-toggle { display:flex; justify-content:center; margin:-6px 0 18px; }
  .line { display:flex; justify-content:space-between; align-items:center; gap:8px; margin:4px 4px 6px; min-height:44px; }
  .empty { padding:16px; margin:0; }
  p { color:var(--label-2); margin:4px; line-height:1.45; font-size:var(--fs-subhead); }
  .caption { color:var(--label-2); font-size:var(--fs-footnote); margin:0 0 12px; }
  .problem, .session .problem { color:var(--bad); font-size:var(--fs-footnote); margin:4px; }
  .session { display:grid; gap:4px; padding:0 0 12px; }
  .session span { font-size:var(--fs-subhead); color:var(--label-2); line-height:1.45; }
  .session strong { overflow-wrap:anywhere; }
  .saved-action { width:100%; }
  .surface { margin:0 0 18px; }
  .account { display:grid; gap:10px; padding:14px 16px; }
</style>
