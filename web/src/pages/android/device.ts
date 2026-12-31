import { api } from '$lib/core/api';

export type Device = {
  id: string;
  name: string;
  serial?: string;
  android_id: string;
  running: boolean;
  salt_straw_installed: boolean;
  salt_straw_only: boolean;
  last_reset_ms: number;
  idle_reset?: {state: 'off' | 'resetting' | 'failed'} | {state: 'waiting'; at_ms: number};
  salt_location_granted?: boolean | null;
  notifications_granted?: boolean | null;
};

// The agent owns the deadline. Reading it never keeps a session alive.
export function watchReset(d: Device, update: (next: Device) => void) {
  const phase = d.idle_reset?.state;
  if (phase !== 'waiting' && phase !== 'resetting') return;
  const controller = new AbortController();
  const { signal } = controller;
  let pending = false;
  async function check() {
    if (pending || document.hidden) return;
    pending = true;
    try {
      const next = await api.get<Device>('/android/instances/' + d.id, { retries: 0, signal });
      if (!signal.aborted && next.id === d.id && next.last_reset_ms >= d.last_reset_ms) update(next);
    } catch { /* Keep the session visible while reconnecting. */ }
    finally { pending = false; }
  }
  const timer = setInterval(check, phase === 'resetting' ? 3000 : 15000);
  document.addEventListener('visibilitychange', check);
  return () => {
    controller.abort();
    clearInterval(timer);
    document.removeEventListener('visibilitychange', check);
  };
}

export function resetNotice(d: Device) {
  if (d.idle_reset?.state === 'failed') return 'Reset incomplete. Use Reset device to retry.';
  if (d.idle_reset?.state !== 'waiting') return '';
  const minutes = Math.ceil((d.idle_reset.at_ms - Date.now()) / 60000);
  return minutes <= 0 ? 'Full reset due now' : `Full reset in ${minutes} min if idle`;
}

export async function devices() {
  return (await api.get<{ instances: Device[] }>('/android/instances')).instances;
}

export function createDevice(name: string, saltOnly = false) {
  return api.post<Device>('/android/instances', { name, install_salt_straw: true, salt_straw_only: saltOnly }, { timeoutMs: 300000 });
}

export function confirmReset(device: Device) {
  return window.confirm(`Erase all data on ${device.name}? This removes every app, account, file and setting on this emulator. Android will reinstall the templates. Saved AlwaysOn accounts stay on your computer.`);
}

export async function resetDevice(device: Device) {
  const { instance } = await api.post<{ instance: Device }>(`/android/instances/${device.id}/reset`,
    { confirmation: 'RESET_DEVICE_DATA', expected_reset_ms: device.last_reset_ms }, { timeoutMs: 300000 });
  if (!instance?.running || instance.id !== device.id || !instance.salt_straw_installed || instance.last_reset_ms <= device.last_reset_ms || !instance.android_id || instance.android_id === device.android_id) {
    throw new Error('Could not confirm a clean device. Check the simulator before continuing.');
  }
  return instance;
}
