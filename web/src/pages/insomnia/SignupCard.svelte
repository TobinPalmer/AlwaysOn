<script lang="ts">
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { masked, type InsomniaState } from './state.svelte.js';

  let { model }: { model: InsomniaState } = $props();
  const account = $derived(model.account);
  const busy = $derived(!!model.busy);
</script>

<ListGroup header="Account">
  {#if !model.ready}
    <div class="pad">
      {#if busy}<Spinner />{:else}<Button label="Retry" onclick={() => model.load()} />{/if}
    </div>
  {:else if account}
    {#if account.status === 'pending'}
      <form onsubmit={e => { e.preventDefault(); void model.signIn(account); }}>
        <strong>Verify {masked(account.phone)}</strong>
        <p>Enter the four-digit code sent to your phone.</p>
        <label>SMS code
          <input class="code" required autocomplete="one-time-code" inputmode="numeric" maxlength="4"
            pattern={"[0-9]{4}"} placeholder="0000" disabled={busy} bind:value={model.code} />
        </label>
        <button type="submit" disabled={busy || !/^\d{4}$/.test(model.code)}>
          {#if model.busy === account.id}<Spinner />{/if} Verify code
        </button>
        <div class="line">
          <Button variant="plain" label="Verify later" disabled={busy} onclick={() => model.select()} />
          <Button variant="tinted" label="Resend" loading={model.busy === 'resend'} disabled={busy}
            onclick={() => model.resend(account.id)} />
        </div>
      </form>
    {:else}
      <ListRow icon="check" iconTint="good" title="{account.first_name} {account.last_name}"
        subtitle="Phone verified · {masked(account.phone)}" />
      <div class="pad">
        <Button full variant="tinted" icon="plus" label="Add another account" disabled={busy} onclick={() => model.select()} />
      </div>
    {/if}
  {:else}
    <form onsubmit={e => { e.preventDefault(); void model.create(); }}>
      <fieldset disabled={busy}>
        <label>First name<input required pattern=".*\S.*" autocomplete="given-name" bind:value={model.draft.first_name} /></label>
        <label>Last name<input required pattern=".*\S.*" autocomplete="family-name" bind:value={model.draft.last_name} /></label>
        <label class="wide">Email<input required type="email" autocomplete="email" autocapitalize="none" bind:value={model.draft.email} /></label>
        <div class="wide phone">
          <label>Country code
            <select autocomplete="tel-country-code" bind:value={model.draft.countryCode}>
              {#each ['+1', '+33', '+44', '+49', '+52', '+61', '+81', '+91'] as prefix}
                <option value={prefix}>{prefix}</option>
              {/each}
            </select>
          </label>
          <label>Phone<input type="tel" required pattern="[0-9 \(\).\-]+" autocomplete="tel-national" bind:value={model.draft.phone} /></label>
        </div>
        <div class="wide line">Email newsletter<Switch label="Email newsletter" bind:checked={model.draft.newsletter} disabled={busy} /></div>
      </fieldset>
      <button type="submit" disabled={busy}>{#if model.busy === 'create'}<Spinner />{/if} Create account</button>
    </form>
  {/if}
  {#if model.error}<p class="pad" role="alert">{model.error}</p>{/if}
</ListGroup>

<style>
  form, .pad { display:grid; gap:12px; padding:16px; }
  fieldset, .phone { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; margin:0; padding:0; border:0; min-width:0; }
  .phone { grid-template-columns:auto minmax(0,1fr); }
  .wide { grid-column:1/-1; }
  .line { display:flex; align-items:center; justify-content:space-between; gap:8px; }
  label, p { color:var(--label-2); font-size:var(--fs-footnote); }
  input, select { border:0; display:block; margin-top:4px; width:100%; min-width:0; min-height:44px; border-radius:var(--r-sm); padding:8px 10px; color:var(--label); background:var(--fill-2); font-size:var(--fs-body); }
  .code { text-align:center; font-size:var(--fs-title2); letter-spacing:.5em; font-variant-numeric:tabular-nums; }
  button { display:flex; align-items:center; justify-content:center; gap:8px; min-height:48px; border-radius:var(--r-control); background:#48337a; color:white; font-weight:650; }
  button:disabled { opacity:.55; }
  [role=alert] { color:var(--bad); }
</style>
