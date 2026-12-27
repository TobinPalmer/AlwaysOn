<!--
  Settings › Notifications. Web Push on/off with the real permission state, per-category alerts
  (temps, miner stopped, updates, camera motion, PC offline), quiet hours and a test push.
  Every change re-registers the subscription with the agent (POST /push/subscribe, upsert).
  Optimistic: toggles flip at once and roll back with a toast if the agent refuses.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import { settings, type NotificationPrefs } from '$lib/core/settings.svelte.js';
  import { caps, session } from '$lib/core/session.svelte.js';
  import { haptic, isIOS } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { enablePush, disablePush, permission, sendTest, support, syncPush, type PushPermission } from './push';
  import type { IconName } from '$lib/ui/icons';
  import type { PageProps } from '$lib/router/routes';
  import { inbox } from './inbox.svelte.js';

  let { params: _params }: PageProps = $props();

  const n = $derived(settings.notifications);
  const sup = support();
  let perm = $state<PushPermission>(permission());
  let busy = $state(false);
  let testing = $state(false);

  // keep the permission badge honest if the user changes it in system settings meanwhile
  $effect(() => {
    let status: PermissionStatus | null = null;
    const update = () => (perm = permission());
    navigator.permissions
      ?.query({ name: 'notifications' as PermissionName })
      .then((s) => {
        status = s;
        s.addEventListener('change', update);
      })
      .catch(() => {});
    document.addEventListener('visibilitychange', update);
    return () => {
      status?.removeEventListener('change', update);
      document.removeEventListener('visibilitychange', update);
    };
  });

  const on = $derived(n.enabled && perm === 'granted');
  const badge = $derived.by(() => {
    if (!sup.ok) return { tone: 'neutral' as const, label: 'Unavailable' };
    if (perm === 'denied') return { tone: 'bad' as const, label: 'Blocked' };
    if (on) return { tone: 'good' as const, label: 'On' };
    return { tone: 'neutral' as const, label: 'Off' };
  });

  async function toggleAll(v: boolean) {
    if (busy) return;
    busy = true;
    const before = n;
    try {
      if (v) {
        const p = await enablePush({ ...n, enabled: true });
        perm = p === 'granted' ? 'granted' : p;
        if (p !== 'granted') {
          haptic('warning');
          if (p === 'denied') toast.show('Notifications are blocked', { kind: 'warning', icon: 'bell-off', detail: isIOS ? 'Settings › Notifications › AlwaysOn' : 'Allow them in your browser’s site settings' });
          return;
        }
        settings.patch('notifications', { enabled: true });
        haptic('success');
        toast.success('Notifications on', { icon: 'bell' });
      } else {
        settings.patch('notifications', { enabled: false });
        await disablePush();
        perm = permission();
      }
    } catch (e) {
      settings.set('notifications', before);
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }

  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  /** Optimistic edit: apply now, sync shortly after (coalesced), roll back on failure. */
  function edit(next: Partial<NotificationPrefs>) {
    const before = $state.snapshot(settings.notifications) as NotificationPrefs;
    settings.patch('notifications', next);
    if (!on) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      try {
        await syncPush(settings.notifications);
      } catch (e) {
        settings.set('notifications', before);
        toast.error(e, { detail: 'Change undone' });
      }
    }, 450);
  }

  async function test() {
    testing = true;
    try {
      const r = await sendTest();
      haptic('success');
      toast.show(r.sent ? 'Test sent' : 'No devices subscribed', { icon: 'bell-ring', detail: r.sent ? 'It should arrive in a moment' : undefined });
    } catch (e) {
      toast.error(e);
    } finally {
      testing = false;
    }
  }

  const categories: { key: string; title: string; subtitle: string; icon: IconName; tint: 'bad' | 'warn' | 'accent' | 'cool' | 'neutral' }[] = [
    { key: 'temps', title: 'High Temperatures', subtitle: 'CPU or GPU running hot for a while', icon: 'thermometer', tint: 'bad' },
    { key: 'miner', title: 'Miner Stopped', subtitle: 'Crashed, paused by a rule, or hashrate dropped', icon: 'pickaxe', tint: 'warn' },
    { key: 'updates', title: 'Updates Available', subtitle: 'Apps, drivers and the agent', icon: 'download', tint: 'accent' },
    { key: 'camera', title: 'Camera Motion', subtitle: 'Movement seen by the PC camera', icon: 'camera', tint: 'cool' },
    { key: 'offline', title: 'PC Offline', subtitle: 'Asleep, shut down or lost network', icon: 'power', tint: 'neutral' },
  ];
  const CATS = $derived(categories.filter((c) => c.key !== 'miner' || caps.has('miner')));
  const onCount = $derived(CATS.filter((c) => n.categories[c.key]).length);
  const pc = $derived(session.info?.name ?? 'your PC');
  $effect(() => {
    void inbox.refresh();
    return inbox.watch();
  });
</script>

<Page title="Notifications" large={false}>
  <div class="hero">
    <span class="glyph" class:on aria-hidden="true"><Icon name={on ? 'bell-ring' : perm === 'denied' ? 'bell-off' : 'bell'} size={30} stroke={1.8} /></span>
    <h2>Alerts from {pc}</h2>
    <p>Get a notification when something needs you, even when AlwaysOn is closed.</p>
    <Badge tone={badge.tone}>{badge.label}</Badge>
  </div>

  {#if !sup.ok}
    <ListGroup header="Before You Start">
      <div class="guide">
        {#if sup.reason === 'install'}
          <Icon name="share" size={20} />
          <p>iPhone only delivers web notifications to apps on the Home Screen. Tap <b>Share</b> › <b>Add to Home Screen</b>, then open AlwaysOn from there and come back here.</p>
        {:else if sup.reason === 'insecure'}
          <Icon name="shield" size={20} />
          <p>Notifications need a secure (HTTPS) address. Open AlwaysOn through your Tailscale address instead of the LAN IP.</p>
        {:else}
          <Icon name="info" size={20} />
          <p>This browser doesn’t support web notifications. Use Safari on iPhone (iOS 16.4+) or Chrome on Android.</p>
        {/if}
      </div>
      {#if sup.reason === 'insecure'}<ListRow title="Connection Settings" icon="network" iconTint="cool" to="settings/connection" chevron />{/if}
    </ListGroup>
  {/if}

  <ListGroup
    footer={perm === 'denied'
      ? isIOS
        ? 'Blocked for AlwaysOn. Turn them on in Settings › Notifications › AlwaysOn, then come back.'
        : 'Blocked for this site. Allow notifications in the browser’s site settings, then come back.'
      : 'Your PC sends alerts through Apple/Google push. Only the alert text leaves your network.'}
  >
    <ListRow title="Allow Notifications" icon="bell" iconTint="bad" subtitle={busy ? 'Asking…' : undefined}>
      {#snippet accessory()}<Switch checked={on} disabled={!sup.ok || busy || perm === 'denied'} label="Allow notifications" onchange={toggleAll} />{/snippet}
    </ListRow>
  </ListGroup>

  <ListGroup footer="Warnings and errors your PC raised, kept here even when notifications are off.">
    <ListRow title="Alerts" icon="warning" iconTint="warn" to="inbox" chevron>
      {#snippet accessory()}
        {#if inbox.unread}<Badge tone={inbox.urgent ? 'bad' : 'warn'} count={inbox.unread} />{/if}
      {/snippet}
    </ListRow>
  </ListGroup>

  <div class="dim" class:off={!on} aria-disabled={!on}>
    <ListGroup header="Alert Me About" footer={on ? `${onCount} of ${CATS.length} on.` : 'Turn on notifications to choose alerts.'}>
      {#each CATS as c (c.key)}
        <ListRow title={c.title} subtitle={c.subtitle} icon={c.icon} iconTint={c.tint}>
          {#snippet accessory()}
            <Switch checked={!!n.categories[c.key]} disabled={!on} label={c.title} onchange={(v) => edit({ categories: { ...n.categories, [c.key]: v } })} />
          {/snippet}
        </ListRow>
      {/each}
    </ListGroup>

    <ListGroup header="Quiet Hours" footer="Alerts wait until quiet hours end. A PC overheating still comes through.">
      <ListRow title="Quiet Hours" icon="moon" iconTint="accent">
        {#snippet accessory()}
          <Switch checked={!!n.quiet?.enabled} disabled={!on} label="Quiet hours" onchange={(v) => edit({ quiet: { ...n.quiet!, enabled: v } })} />
        {/snippet}
      </ListRow>
      {#if n.quiet?.enabled}
        <label class="time">
          <span>From</span>
          <input type="time" value={n.quiet.from} disabled={!on} onchange={(e) => edit({ quiet: { ...n.quiet!, from: e.currentTarget.value || '22:00' } })} />
        </label>
        <label class="time">
          <span>To</span>
          <input type="time" value={n.quiet.to} disabled={!on} onchange={(e) => edit({ quiet: { ...n.quiet!, to: e.currentTarget.value || '07:00' } })} />
        </label>
      {/if}
    </ListGroup>

    <ListGroup header="Daily Recap" footer="A short summary written by Gemini: what happened overnight, and what’s planned for tonight.">
      <ListRow title="Morning Recap" subtitle="Around 8 AM" icon="sun" iconTint="warn">
        {#snippet accessory()}
          <Switch checked={!!n.recap?.morning} disabled={!on} label="Morning recap" onchange={(v) => edit({ recap: { morning: v, evening: !!n.recap?.evening } })} />
        {/snippet}
      </ListRow>
      <ListRow title="Evening Recap" subtitle="Around 9 PM" icon="moon" iconTint="accent">
        {#snippet accessory()}
          <Switch checked={!!n.recap?.evening} disabled={!on} label="Evening recap" onchange={(v) => edit({ recap: { morning: !!n.recap?.morning, evening: v } })} />
        {/snippet}
      </ListRow>
    </ListGroup>

    <div class="test">
      <Button variant="gray" icon="bell-ring" full loading={testing} disabled={!on} onclick={test}>Send Test Notification</Button>
    </div>
  </div>

  <ListGroup header="In the App" footer="A dot on the More tab for routine updates; a red count only for security updates.">
    <ListRow title="Tab Badge" icon="bell" iconTint="neutral">
      {#snippet accessory()}
        <Switch checked={n.tabBadge !== false} label="Tab badge" onchange={(v) => settings.patch('notifications', { tabBadge: v })} />
      {/snippet}
    </ListRow>
  </ListGroup>
</Page>

<style>
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 6px;
    padding: var(--sp-4) var(--sp-4) var(--sp-6);
  }
  .glyph {
    width: 64px;
    height: 64px;
    border-radius: 18px;
    display: grid;
    place-items: center;
    color: #fff;
    background: oklch(0.56 0.012 var(--hue));
    margin-bottom: var(--sp-2);
    transition: background-color var(--dur-ui) var(--ease-out);
  }
  .glyph.on {
    background: oklch(0.63 0.2 25);
  }
  h2 {
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.01em;
  }
  .hero p {
    color: var(--label-2);
    font-size: var(--fs-subhead);
    max-width: 32ch;
    margin-bottom: var(--sp-1);
  }
  .guide {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
    padding: var(--sp-3) var(--sp-4);
    color: var(--accent);
  }
  .guide p {
    color: var(--label);
    font-size: var(--fs-subhead);
    line-height: 1.4;
  }
  .dim {
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .dim.off {
    opacity: 0.55;
  }
  .time {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: var(--row-h, 48px);
    margin-left: var(--sp-4);
    padding-right: var(--sp-4);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-body);
  }
  .time input {
    font: inherit;
    font-size: 17px;
    font-variant-numeric: tabular-nums;
    color: var(--accent);
    background: var(--fill);
    border: 0;
    border-radius: 8px;
    padding: 6px 10px;
    min-height: 36px;
    min-width: 96px;
    text-align: center;
  }
  .time input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .test {
    padding: 0 var(--sp-4) var(--sp-6);
  }
  :global([data-motion='reduce']) .dim,
  :global([data-motion='reduce']) .glyph {
    transition: none;
  }
</style>
