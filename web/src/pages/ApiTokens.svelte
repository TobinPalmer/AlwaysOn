<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { api, BASE } from '$lib/core/api';
  import { computers } from '$lib/core/computers.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import { copyValue } from './core/settings/util';

  let { params: _params }: PageProps = $props();
  type Grant = { id: string; name: string; expires: number; scopes: string[] };
  type Inventory = { tokens: Grant[]; scopes: Record<string, string> };
  let data = $state<Inventory>();
  let error = $state('');
  let busy = $state(false);
  let name = $state('');
  let duration = $state(86400);
  let scopes = $state<string[]>([]);
  let secret = $state('');
  let copied = $state(false);
  let now = $state(Date.now());
  let generation = 0;
  const base = $derived((computers.active?.url || location.origin).replace(/\/$/, '') + BASE);

  $effect(() => {
    const id = computers.activeId;
    untrack(() => {
      generation++;
      secret = name = error = '';
      data = undefined;
      scopes = [];
      busy = false;
      void refresh();
    });
    const timer = setInterval(() => now = Date.now(), 10000);
    return () => { clearInterval(timer); generation++; };
  });

  async function refresh() {
    const seq = generation;
    try {
      const result = await api.get<Inventory>('/tokens', { retries: 0 });
      if (seq === generation) { data = result; error = ''; now = Date.now(); }
    } catch (e) {
      if (seq === generation) error = e instanceof Error ? e.message : 'Could not load tokens';
    }
  }
  async function change(id?: string) {
    if (busy || secret) return;
    const seq = generation;
    busy = true;
    try {
      if (id) {
        await api.del('/tokens/' + encodeURIComponent(id));
        if (seq !== generation) return;
        toast.show('Token revoked');
      } else {
        const result = await api.post<{token: string}>('/tokens', { name, duration_seconds: duration, scopes });
        if (seq !== generation) return;
        secret = result.token;
        copied = false;
        name = '';
        scopes = [];
      }
      await refresh();
    } catch (e) {
      if (seq === generation) toast.error(e instanceof Error ? e.message : 'Could not update tokens');
    } finally {
      if (seq === generation) busy = false;
    }
  }
  async function copySecret() {
    try { await navigator.clipboard.writeText(secret); copied = true; }
    catch { toast.error('Select the token and copy it manually'); }
  }
</script>

<Page title="API Tokens" large={false} onrefresh={refresh}>
  <ListGroup header={computers.active?.name ?? 'This computer'} footer="Tokens work only on this computer. Use HTTPS outside localhost.">
    <div class="stack">
      <code>{base}</code>
      <div class="actions">
        <Button size="sm" variant="tinted" icon="copy" onclick={() => copyValue('API URL', base)}>Copy URL</Button>
        <a href="/api-docs.html" target="_blank" rel="noopener">API reference ↗</a>
      </div>
    </div>
  </ListGroup>
  {#if error}
    <div class="stack" role="alert">{error}<Button variant="gray" onclick={refresh}>Retry</Button></div>
  {/if}
  {#if secret}
    <ListGroup header="Token created">
      <div class="stack">
        <strong>Save this token now. You won’t see it again.</strong>
        <code class="secret">{secret}</code>
        <Button icon="copy" onclick={copySecret}>{copied ? 'Copied' : 'Copy token'}</Button>
        <Button variant="gray" onclick={() => secret = ''}>Done</Button>
      </div>
    </ListGroup>
  {/if}
  {#if data}
    <ListGroup header="Issued tokens" footer="Revoking stops new requests. Jobs already started can keep running.">
      {#each data.tokens as grant (grant.id)}
        <div class="stack">
          <strong>{grant.name}</strong>
          <small>{grant.scopes.join(' · ')}</small>
          <small>{grant.expires <= now ? 'Expired' : 'Expires'} {new Date(grant.expires).toLocaleString()}</small>
          <HoldButton full label="Hold to revoke" icon="trash" disabled={busy || !!secret} onconfirm={() => change(grant.id)} />
        </div>
      {:else}
        <div class="stack">No tokens issued</div>
      {/each}
    </ListGroup>
    {#if !secret}
      <ListGroup header="New token">
        <div class="stack">
          <label>Name<input bind:value={name} maxlength="40" placeholder="Dashboard" autocomplete="off" /></label>
          <label>Expires in
            <select bind:value={duration}>
              {#each [[300,'5 minutes'],[3600,'1 hour'],[86400,'1 day'],[604800,'7 days'],[2592000,'30 days'],[7776000,'90 days'],[31536000,'1 year']] as option}
                <option value={option[0]}>{option[1]}</option>
              {/each}
            </select>
          </label>
        </div>
      </ListGroup>
      <ListGroup header="Permissions · {scopes.length} selected">
        {#each Object.entries(data.scopes) as [scope, description]}
          <label class="scope">
            <input type="checkbox" bind:group={scopes} value={scope} />
            <span><strong>{scope}</strong><small>{description}</small></span>
          </label>
        {/each}
      </ListGroup>
      {#if scopes.some(s => ['terminal','desktop','files','software','automation'].includes(s))}
        <p role="alert">These permissions can give someone full control of this computer.</p>
      {/if}
      <HoldButton full label="Hold to create token" icon="key" tone="accent" busy={busy} disabled={!name.trim() || !scopes.length || busy} onconfirm={() => change()} />
    {/if}
  {:else if !error}
    <div class="stack">Loading tokens…</div>
  {/if}
</Page>

<style>
  .stack, .scope { display:flex; gap:12px; padding:16px; overflow-wrap:anywhere; }
  .stack { flex-direction:column; }
  .actions { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px; }
  a { color:var(--accent); font-size:var(--fs-subhead); }
  .scope { align-items:center; cursor:pointer; }
  .scope + .scope, .stack + .stack { border-top:1px solid var(--fill-3); }
  small { display:block; color:var(--label-2); line-height:1.4; margin-top:3px; }
  code { user-select:text; -webkit-user-select:text; font-size:14px; }
  .secret { user-select:all; -webkit-user-select:all; }
  input:not([type=checkbox]),select { display:block; width:100%; padding:12px; margin-top:6px; border-radius:12px; background:var(--fill-3); color:inherit; font-size:16px; }
  input[type=checkbox] { appearance:auto; accent-color:var(--accent); width:22px; height:22px; flex:none; }
  p { color:var(--bad); margin:0 12px 16px; }
</style>
