<script lang="ts">
  import Birthday from "./accounts/Birthday.svelte";
  import { onMount, tick } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { api } from '$lib/core/api';
  import type { PageProps } from '$lib/router/routes';
  import SignupCard from './insomnia/SignupCard.svelte';
  import AccountList from './insomnia/AccountList.svelte';
  import { InsomniaState } from './insomnia/state.svelte.js';
  import type { Account } from './insomnia/insomniaApi';
  import AndroidScreen from './android/AndroidScreen.svelte';
  import PhoneHeader from './android/PhoneHeader.svelte';
  import AccountInbox from './accounts/AccountInbox.svelte';
  import { devices, createDevice, watchReset, resetDevice, confirmReset, type Device } from './android/device';

  let { params: _params }: PageProps = $props();
  const model = new InsomniaState();
  let phones = $state<Device[]>([]);
  let selected = $state('');
  let device = $derived(phones.find(d => d.id === selected));
  let activeId = $state('');
  let active = $derived(model.accounts.find(a => a.id === activeId));
  let status = $state('');
  let issue = $state('');
  let working = $state(false);
  let fullscreen = $state(false);
  let signupForm = $state<SignupCard>();
  async function newAccount() {
    if (busy || !model.ready) return;
    fullscreen = false;
    choose(selected);
    model.select();
    await tick();
    signupForm?.review();
  }
  let viewer = $state<HTMLDivElement>();
  let busy = $derived(working || !!model.busy || device?.idle_reset?.state === 'resetting');

  function choose(id: string) {
    selected = id;
    activeId = issue = status = '';
  }

  function update(next: Device) {
    if (device?.id === next.id && device.last_reset_ms !== next.last_reset_ms) choose(next.id);
    phones = phones.map(d => d.id === next.id ? next : d);
  }

  async function loadPhones() {
    if (working) return;
    try {
      const all = await devices();
      const previous = device;
      phones = (all ?? []).filter(d => !d.salt_straw_only);
      if (!device || previous?.last_reset_ms !== device.last_reset_ms) choose(phones[0]?.id ?? '');
    } catch { issue = 'Android is unavailable. You can still use email sign-in.'; }
  }

  async function setup() {
    working = true;
    try {
      const next = await createDevice('Insomnia Cookies');
      phones.push(next);
      choose(next.id);
    } catch (e) { issue = e instanceof Error ? e.message : 'Could not create the phone.'; }
    finally { working = false; }
  }

  async function reset(d: Device) {
    if (busy || !confirmReset(d)) return;
    working = true;
    try { update(await resetDevice(d)); }
    catch (e) { issue = e instanceof Error ? e.message : 'Could not reset this phone.'; }
    finally { working = false; }
  }

  async function signIn(account: Account, switchAccount = false) {
    if (!device || busy) return;
    const d = device;
    activeId = account.id;
    working = true;
    issue = '';
    status = '';
    model.select(account.id);
    await tick();
    viewer?.scrollIntoView({block:'nearest'});
    try {
      const result = await api.post<{ instance: Device; state: string }>('/insomnia/open-account', {
        account_id: account.id, device: d.id, device_reset_ms: d.last_reset_ms, switch_account: switchAccount
      }, { timeoutMs: 240000, retries: 0 });
      if (device?.id !== d.id || device.last_reset_ms !== d.last_reset_ms || result.instance.last_reset_ms !== d.last_reset_ms) return;
      update(result.instance);
      status = result.state;
      if (status === 'occupied') issue = 'Another address or code is in the form. Check it before retrying.';
      if (status === 'check_code') issue = 'Check the code in Insomnia and request a new one if needed.';
    } catch (e) {
      issue = e instanceof Error ? e.message : 'Could not open Insomnia Cookies.';
    } finally { working = false; }
  }

  model.onVerified = account => { if (device) void signIn(account); };
  $effect(() => { if (device) return watchReset(device, update); });
  onMount(() => { void loadPhones(); void model.load(); });
</script>

<Page title="Insomnia Cookies" large={false} onrefresh={loadPhones}>
  {#snippet actions()}<Button round icon="devices" label="Manage devices" to="android" />{/snippet}
  {#if device}
    <PhoneHeader {device} instances={phones} name={d => d.name} label="Insomnia emulator" {choose} disabled={busy}>
      <Button size="sm" variant="tinted" label="New account" disabled={busy || !model.ready} onclick={newAccount} />
      <Button round size="sm" variant="gray" icon="plus" label="New phone" disabled={busy} onclick={setup} />
    </PhoneHeader>
  {:else if model.ready}
    <div class="setup"><Button size="sm" variant="tinted" label="New account" disabled={busy} onclick={newAccount} />
      <Button size="sm" variant="plain" label="Set up Android" disabled={busy} onclick={setup} /></div>
  {/if}
  {#if issue}<p role="alert">{issue}</p>{/if}
  {#if active && device}
    {@const account = active}
    {@const d = device}
    <div class="session" bind:this={viewer}>
      <strong>{account.email}</strong>
      <Birthday value={account.birthday} />
      <span role="status">
        {#if working}Opening Insomnia and checking for a new login code…
        {:else if status === 'signed_in'}Signed in on Android.
        {:else if status === 'switch_required'}A different account is signed in. Switching will log it out on this phone.
        {:else if status === 'code_sent' || status === 'pending_code'}Enter the latest code sent to this email in the app.
        {/if}
      </span>
    </div>
    {#if !d.running && !working}
      <div class="setup"><Button label="Open Insomnia" disabled={busy} onclick={() => signIn(account)} /></div>
    {/if}
    {#if d.running}
      <div class="surface phone">
        {#key d.id + ':' + d.last_reset_ms}
          <AndroidScreen bind:fullscreen device={d} email={account.email} reset={() => reset(d)} typing={working}>
            {#snippet accountAction(isFullscreen)}
              {#if isFullscreen}<Button size="sm" variant="tinted" label="New account" disabled={busy} onclick={newAccount} />{/if}
              {#if status !== 'signed_in'}
                <Button full={!isFullscreen} disabled={busy} loading={working}
                  label={working ? 'Signing in…' : status === 'switch_required' ? 'Switch account' : 'Retry sign-in'}
                  onclick={() => signIn(account, status === 'switch_required')} />
              {/if}
            {/snippet}
          </AndroidScreen>
        {/key}
      </div>
    {/if}
    {#if account.has_inbox && !working}
      <div class="surface phone">
        {#key account.id}<AccountInbox service="insomnia" email={account.email} verified={status === 'signed_in'} waiting={status !== 'signed_in'} />{/key}
      </div>
    {/if}
  {:else}
    <SignupCard bind:this={signupForm} {model} />
  {/if}
  <AccountList {model} onPending={id => { choose(selected); model.select(id); }} openAndroid={device ? signIn : undefined} androidBusy={working} activeId={active?.id ?? ''} />
</Page>

<style>
  .setup { display:flex; justify-content:center; margin:0 0 18px; }
  .session { display:grid; gap:4px; padding:0 0 12px; overflow-wrap:anywhere; }
  .session span, p { color:var(--label-2); font-size:var(--fs-subhead); line-height:1.45; }
  p { color:var(--bad); margin:0 0 12px; }
  .phone { margin:0 0 18px; }
</style>
