<script lang="ts">
  import Button from '$lib/ui/Button.svelte';
  import { parseLogin, type Fields, type Action } from './cpx';
  let { editing, email, submit }: {editing:boolean; email:string; submit:(a:Action,f:Fields)=>void} = $props();
  let address = $state('');
  let password = $state('');
  let seed = $state('');
  let master = $state('');
  let phone = $state('');
  let review = $state(false);
  let error = $state('');
  const account = $derived(editing ? email : address.trim());
  function paste(event:ClipboardEvent) {
    const input=event.clipboardData?.getData('text') ?? '';
    if (!input.includes('\n')) return;
    event.preventDefault();
    const parsed=parseLogin(input);
    if (!parsed || (editing && parsed.email.toLowerCase()!==email.toLowerCase())) {
      error='Paste the matching email, password and setup key on three lines.';
      return;
    }
    error='';
    address=parsed.email;
    password=parsed.password;
    seed=parsed.seed;
  }
  function next(){
    error='';
    if(!review){
      if (editing && !password && !seed) {error='Enter a password or setup key to change.';return;}
      review=true;
      return;
    }
    submit(editing?'save':'add',{email:account,password,seed,master,phone});
    password=seed=master=phone='';
  }
</script>

<form onsubmit={(event)=>{event.preventDefault();next();}}>
  {#if !review}
    <p>{editing?'Leave a secret blank to keep its saved value.':'Add an existing OpenAI login to the encrypted vault, then connect it on this computer.'} You can paste all three login fields at once.</p>
    {#if editing}<strong>{email}</strong>
    {:else}<label>Email<input type="email" autocomplete="off" required bind:value={address} onpaste={paste} /></label>{/if}
    <label>Password<input type="password" autocomplete="new-password" required={!editing} bind:value={password} onpaste={paste} /></label>
    <label>Authenticator setup key<input type="password" autocomplete="off" placeholder="Base32 key" required={!editing} bind:value={seed} onpaste={paste} /></label>
    {#if !editing}<label>Phone number (optional)<input type="tel" autocomplete="off" placeholder="+1 …" bind:value={phone} /></label>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
    <Button full label="Review login" onclick={(e)=>(e.currentTarget as HTMLElement).closest('form')?.requestSubmit()} />
  {:else}
    <strong>{account}</strong>
    <p>CPX stores the password and authenticator key together in KeePass and syncs the encrypted vault. Close KeePassXC first.</p>
    <p>Password · {password?'Update':'Keep saved'}<br/>Authenticator key · {seed?'Update':'Keep saved'}</p>
    <label>Vault master password<input type="password" autocomplete="off" placeholder="Use saved password" bind:value={master} /></label>
    <Button full label={editing?'Save login':'Save and connect'} onclick={next} />
    <Button full variant="plain" label="Edit details" onclick={()=>review=false} />
  {/if}
</form>
