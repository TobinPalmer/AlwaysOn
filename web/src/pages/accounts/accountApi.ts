import { toast } from '$lib/core/toast.svelte.js';
import { copyText } from '../monitor/util';
import { api } from '$lib/core/api';

export type AccountService = 'coffeebean' | 'saltstraw' | 'insomnia';

import type { AccountDefaults } from '$lib/core/accountDefaults';

export type SignupState = { defaults?: Pick<AccountDefaults, 'first_name' | 'last_name' | 'birthday'>; domain: string; next_number: number };
export type SignupDetails = {
  first_name: string;
  last_name: string;
  email?: string;
  existing_inbox?: boolean;
  password?: string;
  birthday?: string;
};

// An interrupted signup may already have created an account. Never replay it.
export async function signupAccount<T>(
  service: 'coffeebean' | 'saltstraw',
  details: SignupDetails & { device?: string; device_reset_ms?: number },
  status: SignupState,
): Promise<T> {
  const result = await api.post<SignupState & { account: T }>(
    `/${service}/signup`, details, { timeoutMs: 300000, retries: 0 },
  );
  status.domain = result.domain;
  status.next_number = result.next_number;
  return result.account;
}

export function deleteAccount(service: AccountService, id: string) {
  return api.del(`/${service}/accounts/${encodeURIComponent(id)}`);
}

export async function copyAccountField(field: 'email' | 'password' | 'code', value?: string) {
  if (value && await copyText(value)) toast.success(field[0].toUpperCase() + field.slice(1) + ' copied');
  else toast.error('Could not copy ' + field);
}
