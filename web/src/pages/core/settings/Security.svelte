<!--
  Settings › Face ID & Security. App lock built on a platform passkey (Face ID / Touch ID / device
  passcode, see lock.svelte.ts): on/off, how long AlwaysOn may sit in the background before it asks
  again, Lock Now, a lock-screen preview (`?preview=lock`), and "Confirm sensitive actions"
  (hold-to-confirm for power and camera). Unsupported phones/addresses get plain guidance instead
  of a dead switch; a passkey made on another address (passkeys are scoped to the host name) is
  flagged with a one-tap "Set Up Here".
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { settings, type SecurityPrefs } from '$lib/core/settings.svelte.js';
  import { session } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { portal } from '$lib/core/motion';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import LockScreen from './LockScreen.svelte';
  import { armLock, biometricName, disarmLock, lock, lockNow, lockSupport, lockUsableHere, passkeyError, registerPasskey, verifyPasskey, type LockSupport } from './lock.svelte.js';

  let { params }: PageProps = $props();

  const s = $derived(settings.security);
  const pc = $derived(session.info?.name ?? 'your PC');
  const host = location.hostname;

  let sup = $state<LockSupport | null>(null);
  $effect(() => {
    let alive = true;
    void lockSupport().then((r) => alive && (sup = r));
    return () => (alive = false);
  });

  /** Lock is on, but its passkey was made on another address (e.g. LAN IP vs Tailscale name). */
  const elsewhere = $derived(s.lock && !!s.credentialId && !!s.credentialHost && s.credentialHost !== host);
  const on = $derived(s.lock && lockUsableHere());
  let busy = $state<'on' | 'off' | null>(null);

  const badge = $derived.by(() => {
    if (sup && !sup.ok) return { tone: 'neutral' as const, label: 'Unavailable' };
    if (elsewhere) return { tone: 'warn' as const, label: 'Needs Setup Here' };
    if (on) return { tone: 'good' as const, label: 'On' };
    return { tone: 'neutral' as const, label: 'Off' };
  });

  async function turnOn() {
    busy = 'on';
    try {
      const id = await registerPasskey(session.info?.name ? `iPhone for ${session.info.name}` : 'This phone');
      settings.patch('security', { lock: true, credentialId: id, credentialHost: host });
      armLock(false); // armed, but don't lock the page you're looking at
      haptic('success');
      toast.success(`${biometricName} is on`, { icon: 'face-id', detail: lockDetail(s.autoLockMin) });
    } catch (e) {
      haptic('error');
      toast.show(`Couldn’t turn on ${biometricName}`, { kind: 'error', icon: 'face-id', detail: passkeyError(e) });
    } finally {
      busy = null;
    }
  }

  async function turnOff() {
    // Like iOS: prove it's you before the lock comes off (skipped when the passkey isn't usable here)
    if (lockUsableHere() && s.credentialId) {
      busy = 'off';
      try {
        const ok = await verifyPasskey(s.credentialId);
        if (!ok) {
          haptic('error');
          toast.show(`${biometricName} didn’t verify you`, { kind: 'error', icon: 'face-id', detail: 'The lock is still on.' });
          return;
        }
      } catch (e) {
        haptic('warning');
        toast.show('Lock is still on', { kind: 'warning', icon: 'lock', detail: passkeyError(e) });
        return;
      } finally {
        busy = null;
      }
    }
    disarmLock();
    settings.patch('security', { lock: false, credentialId: undefined, credentialHost: undefined });
    toast.show(`${biometricName} is off`, { icon: 'unlock' });
  }

  function toggle(v: boolean) {
    if (busy) return;
    void (v ? turnOn() : turnOff());
  }

  const WHEN: { min: number; title: string; short: string }[] = [
    { min: 0, title: 'Immediately', short: 'every time you leave' },
    { min: 1, title: 'After 1 Minute', short: 'after 1 minute away' },
    { min: 5, title: 'After 5 Minutes', short: 'after 5 minutes away' },
    { min: 15, title: 'After 15 Minutes', short: 'after 15 minutes away' },
    { min: 60, title: 'After 1 Hour', short: 'after an hour away' },
  ];
  function lockDetail(min: number) {
    const w = WHEN.find((x) => x.min === min) ?? WHEN[2];
    return `Asks ${w.short}`;
  }
  function setWhen(min: number) {
    if (min === s.autoLockMin) return;
    settings.patch('security', { autoLockMin: min });
  }

  function setConfirm(v: boolean) {
    settings.patch('security', { confirmSensitive: v } satisfies Partial<SecurityPrefs>);
  }

  function doLockNow() {
    if (!lock.armed) armLock(false);
    lockNow();
  }

  // Lock-screen preview (works with the lock off): `?preview=lock` or the row below
  let preview = $state(false);
  $effect(() => {
    if (params.preview === 'lock') preview = true;
  });
  function closePreview() {
    preview = false;
  }
</script>

<Page title="Face ID & Security" large={false}>
  <div class="hero">
    <span class="glyph" class:on aria-hidden="true"><Icon name="face-id" size={34} stroke={1.7} /></span>
    <h2>Lock AlwaysOn with {biometricName}</h2>
    <p>Anyone holding your unlocked phone would need your face to see or control {pc}.</p>
    <Badge tone={badge.tone}>{badge.label}</Badge>
  </div>

  {#if sup && !sup.ok}
    <ListGroup header="Before You Start">
      <div class="guide">
        {#if sup.reason === 'insecure'}
          <Icon name="shield" size={20} />
          <p>{biometricName} needs a secure (HTTPS) address, and <b>{location.host}</b> isn’t one. Open AlwaysOn through your Tailscale address (<span class="mono">https://…ts.net</span>) and turn it on there.</p>
        {:else if sup.reason === 'none'}
          <Icon name="lock" size={20} />
          <p>This phone has no {biometricName} or passcode set up. Add one in <b>Settings › {biometricName} &amp; Passcode</b>, then come back.</p>
        {:else}
          <Icon name="info" size={20} />
          <p>This browser can’t use passkeys. Open AlwaysOn in Safari on iPhone (iOS 16 or later) or Chrome on Android.</p>
        {/if}
      </div>
      {#if sup.reason === 'insecure'}<ListRow title="Connection Settings" icon="network" iconTint="cool" to="settings/connection" chevron />{/if}
    </ListGroup>
  {/if}

  {#if elsewhere}
    <ListGroup header="Set Up on This Address">
      <div class="guide warn">
        <Icon name="warning" size={20} />
        <p>The lock was set up on <span class="mono">{s.credentialHost}</span>. Passkeys belong to a single address, so AlwaysOn can’t ask for {biometricName} here at <span class="mono">{host}</span> yet.</p>
      </div>
      <div class="pad">
        <Button variant="tinted" icon="face-id" full loading={busy === 'on'} disabled={!!busy || (sup !== null && !sup.ok)} onclick={turnOn}>Set Up {biometricName} Here</Button>
      </div>
    </ListGroup>
  {/if}

  <ListGroup footer={on ? `AlwaysOn asks for ${biometricName} when you open it. If ${biometricName} fails, you can use your phone’s passcode.` : `Uses a passkey stored on this phone. Your face never leaves the device.`}>
    <ListRow
      title={`Require ${biometricName}`}
      icon="face-id"
      iconTint="good"
      subtitle={busy === 'on' ? `Waiting for ${biometricName}…` : busy === 'off' ? `Confirm with ${biometricName} to turn off…` : undefined}
    >
      {#snippet accessory()}
        <Switch checked={s.lock} disabled={!!busy || !sup || (!sup.ok && !s.lock)} label={`Require ${biometricName}`} onchange={toggle} />
      {/snippet}
    </ListRow>
  </ListGroup>

  <div class="dim" class:off={!on} aria-disabled={!on}>
    <ListGroup header="Ask Again" footer={on ? (s.autoLockMin === 0 ? 'AlwaysOn also hides its contents in the app switcher.' : 'Time AlwaysOn can spend in the background before it locks.') : `Turn on ${biometricName} to choose when it locks.`}>
      {#each WHEN as w (w.min)}
        <ListRow title={w.title} checked={s.autoLockMin === w.min} haptic="select" onclick={on ? () => setWhen(w.min) : undefined} />
      {/each}
    </ListGroup>

    <ListGroup>
      <ListRow title="Lock Now" icon="lock" iconTint="neutral" haptic="medium" onclick={on ? doLockNow : undefined} />
    </ListGroup>
  </div>

  <ListGroup>
    <ListRow title="Preview Lock Screen" icon="eye" iconTint="cool" onclick={() => (preview = true)} chevron />
  </ListGroup>

  <ListGroup header="Confirmations" footer="Shut down, restart, sleep and turning on the PC camera need a press-and-hold, so a stray tap can’t do them.">
    <ListRow title="Confirm Sensitive Actions" icon="hand" iconTint="warn">
      {#snippet accessory()}<Switch checked={s.confirmSensitive} label="Confirm sensitive actions" onchange={setConfirm} />{/snippet}
    </ListRow>
  </ListGroup>

  <ListGroup header="How This Protects You">
    <div class="note">
      <Icon name="shield" size={20} />
      <p>The lock runs on this phone and keeps what’s on screen private. {pc} separately checks this phone’s pairing key on every request, so a lost phone can be cut off by unpairing it.</p>
    </div>
    <ListRow title="Paired Devices" icon="devices" iconTint="neutral" to="settings/devices" chevron />
    <ListRow title="API Tokens" icon="key" iconTint="neutral" to="settings/tokens" chevron />
  </ListGroup>
</Page>

<!-- Portalled out of the page's transformed layer so the preview covers the tab bar like the real lock. -->
{#if preview}<div use:portal><LockScreen preview onclose={closePreview} /></div>{/if}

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
    background: oklch(0.64 0.17 150);
  }
  h2 {
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.01em;
    text-wrap: balance;
  }
  .hero p {
    color: var(--label-2);
    font-size: var(--fs-subhead);
    max-width: 32ch;
    margin-bottom: var(--sp-1);
    text-wrap: balance;
  }
  .guide,
  .note {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
    padding: var(--sp-3) var(--sp-4);
    color: var(--accent);
  }
  .guide.warn {
    color: var(--warn);
  }
  .note {
    color: var(--good);
  }
  .guide :global(svg),
  .note :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .guide p,
  .note p {
    color: var(--label);
    font-size: var(--fs-subhead);
    line-height: 1.4;
  }
  .note p {
    color: var(--label-2);
  }
  .mono {
    font-family: var(--font-mono);
    font-size: 0.92em;
    overflow-wrap: anywhere;
  }
  .pad {
    padding: 0 var(--sp-4) var(--sp-4);
  }
  .dim {
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .dim.off {
    opacity: 0.55;
  }
  :global([data-motion='reduce']) .dim,
  :global([data-motion='reduce']) .glyph {
    transition: none;
  }
</style>
