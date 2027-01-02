<script lang="ts">
  import { api, getTarget } from '$lib/core/api';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';

  const names: Record<string,string> = {
    notifications: 'Notifications', accessibility: 'Accessibility', screen: 'Screen Recording',
    camera: 'Camera', microphone: 'Microphone', bluetooth: 'Bluetooth', location: 'Location for Wi-Fi',
    events: 'Automation · System Events', spotify: 'Automation · Spotify', music: 'Automation · Music',
    finder: 'Automation · Finder', network: 'Local Network', files: 'Files and Folders'
  };
  const path = '/devices/mac-permissions';
  let open = $state(false);
  let busy = $state('');
  let error = $state('');
  let stopped = $state(false);
  let statuses = $state<Record<string,string>>({});
  const allowed = $derived(Object.values(statuses).filter(s => s === 'Allowed').length);
  async function run(action: 'status'|'request'|'open', key?: string) {
    if (busy) return;
    const target = getTarget() ?? undefined;
    error = '';
    stopped = false;
    busy = 'Checking access…';
    try {
      const opts = { target, retries: 0, timeoutMs: 70000 };
      if (action === 'open') {
        await api.post(path, {action,key},opts);
        return;
      }
      const check = () => api.post<Record<string,string>>(path,{action:'status'},opts);
      statuses = await check();
      if (action === 'request') {
        for (const k of Object.keys(names)) {
          if (stopped || !open) break;
          if (!statuses[k] || statuses[k] === 'Allowed' || ['network','files'].includes(k)) continue;
          busy = names[k] + ' · Check your Mac';
          const r = await api.post<{status:string}>(path,{action,key:k},opts);
          statuses[k] = r.status;
        }
        statuses = await check();
      }
    } catch(e) { error = (e as Error).message; }
    finally { busy = ''; }
  }
  $effect(() => { if (!open) stopped = true; });
</script>

<ListGroup>
  <ListRow title="Mac Permissions" subtitle="Check access and request missing permissions" icon="shield" iconTint="accent" chevron onclick={() => {open = true; void run('status');}} />
</ListGroup>
<Sheet bind:open title="Mac Permissions" closeButton detents={['large']}>
  <p>Approve each prompt on your Mac. Open Spotify and Music first to include them. For CyberGhost, allow Accessibility and System Events. Look for AlwaysOn Notifications under Notifications.</p>
  <div class="buttons">
    <Button loading={!!busy} disabled={!!busy} onclick={() => void run('request')}>Run permission sweep</Button>
    {#if busy}<Button variant="gray" onclick={() => stopped = true}>Stop</Button>
    {:else}<Button variant="gray" onclick={() => void run('status')}>Recheck</Button>{/if}
  </div>
  <p aria-live="polite">{error || busy || (allowed + ' permissions confirmed')}</p>
  <ListGroup header="Access on this Mac" footer="Tap a row to open System Settings on your Mac. Files and local network access are prompted when used. Restart the agent if macOS requests it.">
    {#each Object.entries(names) as [key,name]}
      <ListRow title={name} subtitle={statuses[key] ?? 'Unchecked'} icon={statuses[key] === 'Allowed' ? 'check-circle' : 'settings'} iconTint={statuses[key] === 'Allowed' ? 'good' : 'neutral'} disabled={!!busy} chevron onclick={() => void run('open',key)} />
    {/each}
  </ListGroup>
</Sheet>

<style>
  p { color:var(--label-2); font-size:14px; line-height:1.45; margin:14px 0 }
  .buttons { display:flex; gap:10px; flex-wrap:wrap }
</style>
