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
};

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
