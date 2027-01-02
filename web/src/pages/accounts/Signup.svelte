<script lang="ts">
  import SignupSummary from './SignupSummary.svelte';
  import Icon from '$lib/ui/Icon.svelte';

  import type { SignupDetails, SignupState } from './accountApi';

  let { coffee = false, disabled = false, busy, submit, status }: {
    coffee?: boolean;
    disabled?: boolean;
    busy: boolean;
    submit: (details: SignupDetails) => Promise<boolean>;
    status?: SignupState;
  } = $props();

  import { defaults } from '$lib/core/accountDefaults';
  let first = $derived(status?.defaults?.first_name ?? defaults.first_name);
  let last = $derived(status?.defaults?.last_name ?? defaults.last_name);
  let email = $state('');
  let password = $state('');
  let birthday = $derived(status?.defaults?.birthday ?? defaults.birthday);
  let editing = $state(false);
  let form: HTMLFormElement;

  export function review() {
    editing = true;
    form.scrollIntoView({ block: 'nearest' });
  }
  const domain = $derived(status?.domain);
  const suggested = $derived(domain === '' ? 'New DropMail inbox' : domain && status?.next_number ? `New inbox at ${domain}` : 'New inbox');

  async function create(event: SubmitEvent) {
    event.preventDefault();
    if (busy || disabled) return;
    if (await submit({
      first_name: first.trim(), last_name: last.trim(), email: email.trim() || undefined,
      password: coffee && password ? password : undefined, birthday: coffee ? birthday : undefined,
    })) {
      email = password = '';
      editing = false;
    }
  }
</script>

<form bind:this={form} class="surface" class:coffee onsubmit={create} oninvalidcapture={() => editing = true}>
  <SignupSummary name="{first} {last}" address={email.trim() || suggested}
    icon={coffee ? 'coffee' : 'sparkle'} {busy} bind:editing />
  {#if !coffee}<p class="note">Preferred pickup · Abbot Kinney</p>{/if}
  <fieldset disabled={busy} hidden={!editing}>
    <label>First name<input required pattern=".*\S.*" autocomplete="given-name" bind:value={first} /></label>
    <label>Last name<input required pattern=".*\S.*" autocomplete="family-name" bind:value={last} /></label>
    {#if domain === ''}
      <span class="wide note">DropMail generates an address. Sync mail before the session expires.</span>
    {:else}
      <label class="wide">New inbox address (optional)
        <input type="email" autocapitalize="none" autocomplete="off" placeholder={suggested} bind:value={email} />
      </label>
    {/if}
    {#if coffee}
      <label class="wide">Password (optional)<input minlength="8" type="password" autocomplete="new-password" placeholder="Generate a unique password" bind:value={password} /></label>
      <label class="wide">Birthday<input required type="date" autocomplete="bday" bind:value={birthday} /></label>
    {/if}
  </fieldset>
  <button class="create" type="submit" disabled={busy || disabled}>
    {#if !busy}<Icon name="plus" size={19} stroke={2.4} />{/if}
    {busy ? 'Creating account…' : coffee ? 'Create account' : 'Create account & open app'}
  </button>
</form>

<style>
  form { padding: 4px 16px 16px; margin-bottom: 14px; --ink: var(--accent); --paper: var(--on-accent); }
  .coffee { --ink: #592e85; --paper: #fff; }
  :global([data-theme='dark']) .coffee { --ink: #d7b7ff; --paper: #301747; }
  label { color:var(--label-2); font-size:var(--fs-footnote); }
  fieldset:not([hidden]) { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px; min-width:0; padding:0 0 16px; border:0; margin:0; }
  .wide { grid-column:1/-1; }
  .note { margin:0 0 12px; color:var(--label-2); font-size:var(--fs-footnote); }
  input { display:block; color:var(--label); background:var(--fill-2); font-size:var(--fs-body); padding:8px 10px; border-radius:var(--r-sm); margin-top:4px; min-height:44px; min-width:0; width:100%; }
  .create { display:flex; align-items:center; justify-content:center; gap:6px; width:100%; padding:12px 6px; min-height:48px; border-radius:var(--r-control); background:var(--ink); color:var(--paper); font-weight:650; }
  .create:active { opacity:0.8; }
  .create:disabled { opacity:0.55; }
</style>
