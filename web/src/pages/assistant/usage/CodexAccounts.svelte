<script lang="ts">
  import { onMount } from 'svelte';
  import { api, ApiError } from '$lib/core/api';
  import Button from '$lib/ui/Button.svelte';
  import Card from '$lib/ui/Card.svelte';

  const labels = {
    ready: 'Ready', sent: 'Ping sent', sign_in: 'Sign in again', limited: 'At limit',
    disabled: 'Disabled', unavailable: 'Unavailable', failed: 'Failed', unknown: 'Unconfirmed',
  };
  type Account = { label: string; state: keyof typeof labels; reset_ms: number | null };
  type Report = { accounts: Account[]; checked_ms: number; attempted: number };

  let report = $state<Report>();
  let error = $state('');
  let unavailable = $state(false);
  let busy = $state<'reading' | 'sending' | null>(null);
  let expanded = $state(false);
  let finished = $state(false);
  const accounts = $derived(report?.accounts ?? []);
  const ready = $derived(accounts.filter(row => row.state === 'ready').length);
  const sent = $derived(accounts.filter(row => row.state === 'sent').length);
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  export async function refresh() {
    if (busy) return;
    busy = 'reading';
    error = '';
    finished = false;
    try {
      report = await api.get<Report>('/usage/codex/accounts', { retries: 0 });
      unavailable = !Array.isArray(report?.accounts);
    } catch (e) {
      unavailable = e instanceof ApiError && (e.unsupported || e.status === 404);
      error = e instanceof Error ? e.message : 'Couldn’t check CLIProxyAPI.';
      report = undefined;
    } finally { busy = null; }
  }

  async function ping() {
    if (busy || !ready || finished) return;
    busy = 'sending';
    error = '';
    try {
      report = await api.post<Report>('/usage/codex/ping', { confirm: true }, { timeoutMs: 60000, retries: 0 });
      finished = true;
      expanded = true;
    } catch (e) {
      error = e instanceof ApiError && e.offline
        ? 'The connection dropped. Some pings may have arrived. Refresh before trying again.'
        : e instanceof Error ? e.message : 'Couldn’t confirm the pings.';
      report = undefined;
    } finally { busy = null; }
  }

  onMount(() => { void refresh(); });
</script>

{#if !unavailable}
  <Card title="Codex accounts" icon="terminal" tint="neutral" meta="CLIProxyAPI" class="codex-accounts">
    {#snippet accessory()}
      <Button variant="plain" round size="sm" icon="refresh" label="Refresh Codex accounts" disabled={!!busy} onclick={refresh} />
    {/snippet}
    <div class="group">
      {#if error}
        <p role="alert">{error}</p>
      {:else if !report}
        <p role="status">Checking accounts…</p>
      {:else if !accounts.length}
        <p>No Codex accounts connected to this computer’s proxy.</p>
      {:else}
        <div class="line">
          <strong role="status">
            {#if busy === 'sending'}Sending pings…
            {:else if finished && !report.attempted}No accounts ready
            {:else if finished}{sent} of {report.attempted} confirmed at {time(report.checked_ms)}
            {:else}{ready} of {accounts.length} ready{/if}
          </strong>
          <button aria-expanded={expanded} onclick={() => expanded = !expanded}>{expanded ? 'Hide details' : 'Show details'}</button>
        </div>
        {#if expanded}
          <ul>
            {#each accounts as row}
              <li>
                <span>{row.label}</span>
                <span class:good={row.state === 'sent'}>{labels[row.state]}</span>
                {#if row.reset_ms}
                  <small>5-hour reset {new Date(row.reset_ms).toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' })}</small>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#if finished}
          <p>Reset times come from Codex. Refresh to check for updates.</p>
          <Button full variant="tinted" label="Check accounts again" onclick={refresh} />
        {:else}
          <p>Send “ping” once to each ready account to start 5-hour windows together. This uses a little quota. Active windows keep their reset times.</p>
          <Button full label="Ping all ready accounts" icon="clock" disabled={!ready || !!busy} loading={busy === 'sending'} onclick={ping} />
        {/if}
      {/if}
    </div>
  </Card>
{/if}

<style>
  .group { display:grid; gap:10px; }
  .line { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
  .line button { color:var(--accent); font-size:var(--fs-subhead); min-height:36px; }
  p, small { color:var(--label-2); font-size:var(--fs-footnote); line-height:1.45; }
  ul { list-style:none; padding:0; margin:0; }
  li { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:4px 12px; padding:10px 0; border-top:1px solid var(--separator); font-size:var(--fs-subhead); overflow-wrap:anywhere; }
  li span + span { color:var(--label-2); }
  small { grid-column:1/-1; }
  li .good { color:var(--good); }
  @media (max-width:360px) {
    :global(.codex-accounts .meta) { display:none; }
  }
</style>
