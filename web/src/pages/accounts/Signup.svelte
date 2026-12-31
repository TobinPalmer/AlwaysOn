<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';

  type Details = { first_name: string; last_name: string; email?: string; password?: string; birthday?: string };
  let { coffee = false, disabled = false, busy, submit, domain, next }: {
    coffee?: boolean;
    disabled?: boolean;
    busy: boolean;
    submit: (details: Details) => Promise<boolean>;
    domain?: string;
    next?: number;
  } = $props();

  let first = $state('Tobin');
  let last = $state('P');
  let email = $state('');
  let password = $state('');
  let birthday = $state('2002-01-04');
  let editing = $state(false);
  const suggested = $derived(domain && next ? `${coffee ? 'cb' : 'salt'}${next}@${domain}` : 'New inbox');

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

<form class="surface" class:coffee onsubmit={create} oninvalidcapture={() => editing = true}>
  <button type="button" class="summary" aria-expanded={editing} disabled={busy} onclick={e => { if (!editing || e.currentTarget.form?.reportValidity()) editing = !editing; }}>
    <span class="mark"><Icon name={coffee ? 'coffee' : 'sparkle'} size={24} /></span>
    <span class="identity">
      <strong>{first} {last}</strong>
      <span>{email.trim() || suggested}</span>
    </span>
    <span class="edit">{editing ? 'Close' : 'Edit'}</span>
  </button>
  <fieldset disabled={busy} hidden={!editing}>
    <label>First name<input required pattern=".*\S.*" autocomplete="given-name" bind:value={first} /></label>
    <label>Last name<input required pattern=".*\S.*" autocomplete="family-name" bind:value={last} /></label>
    <label class="wide">Inbox address (optional)
      <input type="email" autocapitalize="none" autocomplete="off" placeholder={suggested} bind:value={email} />
    </label>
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
  .summary { display:flex; align-items:center; gap:12px; width:100%; padding:14px 0; text-align:left; }
  .identity { display:grid; min-width:0; flex:1; gap:3px; overflow-wrap:anywhere; }
  .identity span, label { color:var(--label-2); font-size:var(--fs-footnote); }
  .mark { display:grid; place-items:center; width:44px; height:44px; flex:none; border-radius:50%; color:var(--ink); background:color-mix(in srgb, var(--ink) 12%, transparent); }
  .edit { color:var(--ink); font-size:var(--fs-subhead); font-weight:600; }
  fieldset:not([hidden]) { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px; min-width:0; padding:0 0 16px; border:0; margin:0; }
  .wide { grid-column:1/-1; }
  input { display:block; color:var(--label); background:var(--fill-2); font-size:var(--fs-body); padding:8px 10px; border-radius:var(--r-sm); margin-top:4px; min-height:44px; min-width:0; width:100%; }
  .create { display:flex; align-items:center; justify-content:center; gap:6px; width:100%; padding:12px 6px; min-height:48px; border-radius:var(--r-control); background:var(--ink); color:var(--paper); font-weight:650; }
  .create:active { opacity:0.8; }
  .create:disabled { opacity:0.55; }
</style>
