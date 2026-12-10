// Web Push for AlwaysOn alerts (shared: Settings → Notifications, Miner → Earnings, …).
//
// Flow: Notification.requestPermission() → serviceWorker.ready → pushManager.subscribe({
// userVisibleOnly, applicationServerKey: GET /push/vapid}) → POST /push/subscribe {subscription,
// categories, quiet}. Category / quiet-hour edits re-POST the same subscription (upsert).
// iOS only offers Web Push to Home Screen web apps (16.4+), so `support()` explains that case.
// In the demo (?mock=1) there's no service worker: subscription is simulated end to end.

import { api } from '$lib/core/api';
import { transport } from '$lib/core/transport';
import { isIOS } from '$lib/core/haptics';
import { settings, type NotificationPrefs } from '$lib/core/settings.svelte.js';

export type PushPermission = NotificationPermission | 'unsupported';
export type PushSupport = { ok: true } | { ok: false; reason: 'install' | 'insecure' | 'browser' };

const mock = () => transport().kind === 'mock';

export const standalone = () =>
  (typeof matchMedia !== 'undefined' && matchMedia('(display-mode: standalone)').matches) || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function support(): PushSupport {
  if (mock()) return { ok: true };
  if (!isSecureContext) return { ok: false, reason: 'insecure' };
  if (isIOS && !standalone()) return { ok: false, reason: 'install' };
  if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) return { ok: false, reason: 'browser' };
  return { ok: true };
}

export function permission(): PushPermission {
  if (mock()) return settings.notifications.enabled ? 'granted' : 'default';
  return 'Notification' in window ? Notification.permission : 'unsupported';
}

function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function registration(timeoutMs = 4000): Promise<ServiceWorkerRegistration> {
  const ready = navigator.serviceWorker.ready;
  const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('The app’s service worker isn’t running yet. Reopen the app and try again.')), timeoutMs));
  return Promise.race([ready, timeout]);
}

function body(sub: PushSubscriptionJSON, prefs: NotificationPrefs) {
  return {
    subscription: sub,
    categories: Object.entries(prefs.categories)
      .filter(([, on]) => on)
      .map(([k]) => k),
    quiet: prefs.quiet?.enabled ? { from: prefs.quiet.from, to: prefs.quiet.to, tz: Intl.DateTimeFormat().resolvedOptions().timeZone } : null,
    // Daily AI recap pushes (backend gap: the agent doesn't schedule these yet; the mock accepts them).
    recap: { morning: !!prefs.recap?.morning, evening: !!prefs.recap?.evening, tz: Intl.DateTimeFormat().resolvedOptions().timeZone },
  };
}

async function currentSubscription(): Promise<PushSubscriptionJSON> {
  if (mock()) return { endpoint: 'https://web.push.apple.com/mock-' + (navigator.userAgent.length % 997), keys: { p256dh: 'mock', auth: 'mock' } };
  const reg = await registration();
  const existing = await reg.pushManager.getSubscription();
  if (existing) return existing.toJSON();
  const { public_key } = await api.get<{ public_key: string }>('/push/vapid');
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(public_key) });
  return sub.toJSON();
}

/** Ask permission (must run inside the tap), subscribe and register with the agent. */
export async function enablePush(prefs: NotificationPrefs): Promise<'granted' | 'denied' | 'default'> {
  if (!mock()) {
    const p = await Notification.requestPermission();
    if (p !== 'granted') return p;
  }
  const sub = await currentSubscription();
  await api.post('/push/subscribe', body(sub, prefs));
  return 'granted';
}

/** Re-send categories / quiet hours for the existing subscription. */
export async function syncPush(prefs: NotificationPrefs) {
  const sub = await currentSubscription();
  await api.post('/push/subscribe', body(sub, prefs));
}

export async function disablePush() {
  let endpoint: string | undefined;
  if (!mock()) {
    try {
      const reg = await registration(1500);
      const sub = await reg.pushManager.getSubscription();
      endpoint = sub?.endpoint;
      await sub?.unsubscribe();
    } catch {
      /* no SW: nothing to unsubscribe locally */
    }
  }
  await api.del('/push/subscribe', { query: { endpoint } });
}

export const sendTest = () => api.post<{ ok: boolean; sent: number }>('/push/test');
