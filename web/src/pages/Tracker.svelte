<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();
  let enabled = $state(false);
  let configured = $state(false);
  let token = $state('');
  let apiUrl = $state('https://tracker-api.boiler.tools');
  let leadHours = $state(2);
  let loading = $state(true);
  let saving = $state(false);
  let testing = $state(false);

  async function load() {
    loading = true;
    try {
      const s = await api.get<{ enabled: boolean; configured: boolean; api_url: string; lead_hours: number }>('/tracker/settings');
      enabled = s.enabled; configured = s.configured; apiUrl = s.api_url; leadHours = s.lead_hours;
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not load BoilerTracker settings'); }
    finally { loading = false; }
  }
  async function save() {
    saving = true;
    try {
      const s = await api.put<{ enabled: boolean; configured: boolean; api_url: string; lead_hours: number }>('/tracker/settings', { enabled, api_url: apiUrl, ...(token.trim() ? { token: token.trim() } : {}), lead_hours: Number(leadHours) });
      configured = s.configured; apiUrl = s.api_url; leadHours = s.lead_hours; token = '';
      toast.success('BoilerTracker reminders saved');
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not save BoilerTracker settings'); }
    finally { saving = false; }
  }
  async function test() {
    testing = true;
    try { const r = await api.post<{ assignments: number }>('/tracker/test'); toast.success(`Connected · found ${r.assignments} assignment${r.assignments === 1 ? '' : 's'}`); }
    catch (e) { toast.error(e instanceof Error ? e.message : 'BoilerTracker connection failed'); }
    finally { testing = false; }
  }
  $effect(() => { void load(); });
</script>

<Page title="BoilerTracker Reminders" subtitle="Assignment alerts before deadlines" onrefresh={load}>
  <p class="intro">AlwaysOn checks BoilerTracker for incomplete assignments and sends a phone alert plus a desktop notification before each due date.</p>
  <ListGroup header="Connection" footer="Create or copy an API token from BoilerTracker, then paste it here. The token is stored in AlwaysOn’s local settings.">
    <div class="field"><label for="token">API token</label><input id="token" type="password" autocomplete="off" placeholder={configured ? 'Token saved · enter a new one to replace it' : 'Paste BoilerTracker token'} bind:value={token} /></div>
    <div class="field"><label for="url">API URL</label><input id="url" type="url" bind:value={apiUrl} /></div>
    <ListRow title="Reminders enabled" subtitle={configured ? 'Connected to BoilerTracker' : 'Add a token to connect'}>
      {#snippet accessory()}<input class="toggle" type="checkbox" aria-label="Reminders enabled" bind:checked={enabled} />{/snippet}
    </ListRow>
  </ListGroup>
  <ListGroup header="Timing" footer="Only incomplete assignments are included. A reminder is sent once per assignment and due date.">
    <div class="field inline"><label for="hours">Notify me</label><input id="hours" type="number" min="0.25" max="72" step="0.25" bind:value={leadHours} /><span>hours before it is due</span></div>
  </ListGroup>
  <div class="actions"><Button full label="Save reminders" loading={saving} onclick={save} /><Button full variant="gray" label="Send connection test" loading={testing} disabled={!configured} onclick={test} /></div>
</Page>

<style>
  .intro { color: var(--label-2); margin: 0 4px 16px; }
  .field { display: flex; flex-direction: column; gap: 6px; padding: 14px 16px; border-bottom: 1px solid var(--separator); }
  .field:last-child { border-bottom: 0; }
  .field label { color: var(--label-2); font-size: var(--fs-footnote); }
  .field input:not(.toggle) { min-height: 40px; border: 1px solid var(--separator); border-radius: 10px; background: var(--fill-1); color: var(--label); padding: 0 10px; font: inherit; }
  .field.inline { flex-direction: row; align-items: center; flex-wrap: wrap; }
  .field.inline input { width: 78px; }
  .field.inline span { color: var(--label-2); }
  .toggle { width: 22px; height: 22px; accent-color: var(--accent); }
  .actions { display: grid; gap: 10px; margin: 4px; }
</style>
