import { toast } from '$lib/core/toast.svelte.js';
import { copyText } from '../monitor/util';
import { api } from '$lib/core/api';

export type AccountService = 'coffeebean' | 'saltstraw' | 'insomnia';

export function deleteAccount(service: AccountService, id: string) {
  return api.del(`/${service}/accounts/${encodeURIComponent(id)}`);
}

export async function copyAccountField(field: 'email' | 'password' | 'code', value?: string) {
  if (value && await copyText(value)) toast.success(field[0].toUpperCase() + field.slice(1) + ' copied');
  else toast.error('Could not copy ' + field);
}
