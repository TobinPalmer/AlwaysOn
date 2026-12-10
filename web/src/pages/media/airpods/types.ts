// Local extensions of the shared Bluetooth / AirPods types (lib/types/extras.ts) for the fields the
// Bluetooth page uses that the agent doesn't send yet. Every extra field is optional so the page
// degrades gracefully against today's backend (see the backend-gap notes in the report).

import type { AirPodsTopic, BluetoothDevice, BluetoothTopic } from '$lib/types/extras';

export type Anc = 'off' | 'anc' | 'transparency' | 'adaptive';

/** Bluetooth device class / GATT appearance, coarsened. */
export type DeviceCategory = 'airpods' | 'headphones' | 'speaker' | 'keyboard' | 'mouse' | 'gamepad' | 'phone' | 'computer' | 'watch' | 'other';

export type Pods = AirPodsTopic & {
  /** current noise-control mode; absent when the PC can't read/set it */
  anc?: Anc | null;
  /** ear detection */
  in_ear?: { left: boolean; right: boolean } | null;
  /** audio is streaming to the buds from this PC */
  in_use?: boolean;
};

export type Device = BluetoothDevice & {
  /** reconnect automatically when the PC wakes */
  auto_connect?: boolean;
  category?: DeviceCategory;
  /** the device reports it's on its charger (GATT Battery Power State); absent when unknown */
  charging?: boolean | null;
  /** when the PC last had a link to it (Windows DEVPKEY_Bluetooth_LastConnectedTime / BlueZ) — backend gap */
  last_connected_ms?: number | null;
};

export type BtTopic = Omit<BluetoothTopic, 'devices' | 'airpods'> & { devices: Device[]; airpods: Pods | null };

export interface HistoryPoint {
  ts: number;
  left?: number | null;
  right?: number | null;
  case?: number | null;
  percent?: number | null;
}

export interface BatteryHistory {
  address?: string;
  points: HistoryPoint[];
}

export interface Alerts {
  low_battery: { enabled: boolean; threshold: number };
}

/** A device found by `POST /bluetooth/scan` (not paired yet). */
export interface Found {
  address: string;
  name: string;
  kind: 'classic' | 'le';
  rssi: number;
  category?: DeviceCategory;
}
