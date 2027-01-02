<script lang="ts">
  import Birthday from "../accounts/Birthday.svelte";
  import { callingCodes } from '$lib/core/accountDefaults';
  import SignupSummary from '../accounts/SignupSummary.svelte';
  import { pollOtp } from './insomniaApi';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import type { InsomniaState } from './state.svelte.js';

  let { model }: { model: InsomniaState } = $props();
  const account = $derived(model.account);
  const busy = $derived(!!model.busy);
  let editing = $state(false);
  let smsStatus = $state('');
  $effect(() => {
    const row = account;
    void model.pollVersion;
    smsStatus = '';
    if (!row?.smscode_order_id || row.status !== 'pending' || model.code || busy) return;
    const controller = new AbortController();
    const { signal } = controller;
    const deadline = Date.now() + 30000;
    let timer: ReturnType<typeof setTimeout>;
    async function check(id: string) {
      if (Date.now() >= deadline) {
        smsStatus = 'No code yet. Check again or resend to this number.';
        return;
      }
      try {
        const code = await pollOtp(id, signal);
        if (signal.aborted || model.current !== id || model.code) return;
        if (code && /^\d{4}$/.test(code)) {
          model.code = code;
          if (model.autoVerifyId === id && model.account) void model.verify(model.account);
          return;
        }
        timer = setTimeout(() => void check(id), 2000);
      } catch (error) {
        if (!signal.aborted) smsStatus = error instanceof Error ? error.message : 'Could not check for a code.';
      }
    }
    void check(row.id);
    return () => { controller.abort(); clearTimeout(timer); };
  });
</script>

<ListGroup>
  {#if !model.ready}
    <div class="pad">
      {#if busy}<Spinner />{:else}<Button label="Retry" onclick={() => model.load()} />{/if}
    </div>
  {:else if account}
    {#if account.status === 'pending'}
      <form onsubmit={e => { e.preventDefault(); void model.verify(account); }}>
        <strong>Verify {account.phone}</strong>
        {#if account.smscode_order_id}
          <p role="status">{model.code ? (busy ? 'Verifying your phone…' : 'Review the code and tap Verify code.') : smsStatus || 'Waiting for the SMSCode text…'}</p>
          {#if smsStatus}<Button variant="tinted" label="Check again" disabled={busy} onclick={() => model.pollVersion++} />{/if}
        {:else}
          <p>Enter the four-digit code sent to your phone.</p>
        {/if}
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
        <Button variant="plain" label="Number didn’t work?" disabled={busy} onclick={() => model.restart(account)} />
      </form>
    {:else}
      <ListRow icon="check" iconTint="good" title="{account.first_name} {account.last_name}"
        subtitle="Phone verified · {account.phone}" />
      <div class="pad">
        <Button full variant="tinted" icon="plus" label="Add another account" disabled={busy} onclick={() => model.select()} />
      </div>
    {/if}
  {:else}
    <form class="signup" oninvalidcapture={() => editing = true}
      onsubmit={e => { e.preventDefault(); void model.create(); }}>
      <SignupSummary icon="moon" name="{model.draft.first_name} {model.draft.last_name}"
        address={model.draft.email.trim() || model.suggestion || 'New inbox'} {busy} bind:editing />
      {#if model.replacing}
        <strong>Replace {model.replacing.phone}</strong>
        <p>A new signup uses a fresh inbox. Once saved, it removes {model.replacing.email} from AlwaysOn. The old inbox and any record at Insomnia remain.</p>
        {#if model.replacing.smscode_order_id}
          <p>We’ll request cancellation of the old rental. A refund isn’t guaranteed.</p>
        {/if}
        <Button variant="plain" label="Keep existing signup" disabled={busy} onclick={() => model.select(model.replacing?.id)} />
      {/if}
      <fieldset hidden={!editing} disabled={busy}>
        <label>First name<input required pattern=".*\S.*" autocomplete="given-name" bind:value={model.draft.first_name} /></label>
        <label>Last name<input required pattern=".*\S.*" autocomplete="family-name" bind:value={model.draft.last_name} /></label>
        <p class="wide"><Birthday value={model.draft.birthday} /></p>
        {#if !model.replacing}
        <label class="wide">Email<input type="email" placeholder={model.suggestion || "New inbox"} autocomplete="email" autocapitalize="none" bind:value={model.draft.email} /></label>
        <p class="wide">{model.draft.email.trim() && model.draft.email.trim().toLowerCase() !== model.suggestion.toLowerCase() ? "Check this address in your own mail app." : "Uses the mail provider in Settings. Enter a personal address to use your own inbox."}</p>
        {/if}
        <div class="wide line">Email newsletter<Switch label="Email newsletter" bind:checked={model.draft.newsletter} disabled={busy} /></div>
      </fieldset>
      <div class="wide line">Rent a US number<Switch label="Rent a US number" bind:checked={model.draft.rent} disabled={busy} /></div>
        {#if model.draft.rent}
          <p class="wide">SMSCode charges for one number. We’ll verify the text automatically.</p>
        {:else}
        <fieldset class="wide phone" disabled={busy}>
          <label>Country code
            <select autocomplete="tel-country-code" bind:value={model.draft.countryCode}>
              {#each callingCodes as prefix}
                <option value={prefix}>{prefix}</option>
              {/each}
            </select>
          </label>
          <label>Phone<input type="tel" required pattern="[0-9 \(\).\-]+" autocomplete="tel-national" bind:value={model.draft.phone} /></label>
        </fieldset>
        {/if}
      <button type="submit" disabled={busy}>{#if model.busy === 'create'}<Spinner />{/if} {model.replacing ? (model.draft.rent ? 'Rent a new number and replace' : 'Replace pending signup') : (model.draft.rent ? 'Rent number and sign up' : 'Create account')}</button>
    </form>
  {/if}
  {#if model.error}<p class="pad" role="alert">{model.error}</p>{/if}
</ListGroup>

<style>
  form, .pad { display:grid; gap:12px; padding:16px; }
  .signup { --ink:var(--accent); padding-top:4px; }
  fieldset:not([hidden]), .phone { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; margin:0; padding:0; border:0; min-width:0; }
  fieldset.phone { grid-template-columns:auto minmax(0,1fr); }
  p { overflow-wrap:anywhere; }
  .wide { grid-column:1/-1; }
  .line { display:flex; align-items:center; justify-content:space-between; gap:8px; }
  label, p { color:var(--label-2); font-size:var(--fs-footnote); }
  input, select { border:0; display:block; margin-top:4px; width:100%; min-width:0; min-height:44px; border-radius:var(--r-sm); padding:8px 10px; color:var(--label); background:var(--fill-2); font-size:var(--fs-body); }
  .code { text-align:center; font-size:var(--fs-title2); letter-spacing:.5em; font-variant-numeric:tabular-nums; }
  button { display:flex; align-items:center; justify-content:center; gap:8px; min-height:48px; border-radius:var(--r-control); background:var(--accent); color:var(--on-accent); font-weight:650; }
  button:disabled { opacity:.55; }
  [role=alert] { color:var(--bad); }
</style>
