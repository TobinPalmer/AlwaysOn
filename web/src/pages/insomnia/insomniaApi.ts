import { api } from '$lib/core/api';

export type SignupDraft = {
  first_name: string;
  last_name: string;
  email: string;
  countryCode: string;
  birthday: string;
  rent: boolean;
  phone: string;
  newsletter: boolean;
};

export type Profile = Omit<SignupDraft, 'countryCode' | 'rent' | 'birthday'> & { id: string };
export type Session = { token: string; customerId: string };
export type Account = Profile & {
  status: 'pending' | 'verified' | 'signed_in';
  token: string;
  created_at: string;
  birthday: string;
  birthday_synced: boolean;
  has_inbox: boolean;
  smscode_order_id?: number;
};

// Local mirror for offline use; the agent (Rust /insomnia routes) is the source of truth.
const key = 'insomnia:accounts';

// Raw account shape returned by the agent (Rust InsomniaAccount::profile()).
type RawAccount = {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  newsletter: boolean;
  status: Account['status'];
  token: string;
  created_at: string;
  birthday: string;
  birthday_synced: boolean;
  has_inbox: boolean;
  smscode_order_id?: number;
  pending_id?: string;
  customer_id?: string;
  dial_code?: string;
  national?: string;
};

function toAccount(a: RawAccount): Account {
  return {
    id: a.id,
    first_name: a.first_name,
    last_name: a.last_name,
    email: a.email,
    phone: a.phone,
    newsletter: a.newsletter,
    status: a.status,
    token: a.token ?? '',
    birthday: a.birthday ?? '',
    birthday_synced: !!a.birthday_synced,
    has_inbox: !!a.has_inbox,
    smscode_order_id: a.smscode_order_id,
    created_at: a.created_at ?? '',
  };
}

function readMirror(): Account[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(rows) ? rows.map(toAccount) : [];
  } catch {
    return [];
  }
}

/** Load the saved accounts and their session state. Agent first, offline mirror as fallback. */
export async function listAccounts(): Promise<Account[]> {
  try {
    const r = await api.get<{ accounts: RawAccount[] }>('/insomnia');
    const rows = (r.accounts ?? []).map(toAccount);
    saveAccounts(rows); // keep the offline mirror fresh
    return rows;
  } catch {
    return readMirror();
  }
}

/** Mirror accounts to localStorage so the page works offline. */
export function saveAccounts(accounts: Account[]) {
  try {
    localStorage.setItem(key, JSON.stringify(accounts));
  } catch {
    /* ignore quota / private-mode errors */
  }
}

/** Start signup with the supplied contact details; the agent sends the first SMS. */
export async function createAccount(draft: SignupDraft, replaceId?: string): Promise<Account> {
  const digits = draft.rent ? '' : draft.phone.replace(/[^0-9]/g, '');
  if (!draft.rent && (digits.length < 7 || (draft.countryCode.length - 1 + digits.length) > 15)) {
    throw new Error('Check the phone number and country code.');
  }
  const r = await api.post<{ account: RawAccount }>('/insomnia/signup', {
    replace_pending_id: replaceId,
    first_name: draft.first_name.trim(),
    last_name: draft.last_name.trim(),
    email: draft.email.trim() || null,
    phone: digits || null,
    country_code: draft.countryCode || '+1',
    newsletter: draft.newsletter,
    auto_rent: draft.rent,
    birthday: draft.birthday,
  }, { timeoutMs: 120000, retries: 0 });
  return toAccount(r.account);
}

/** Request a replacement SMS for an unfinished signup. */
export async function resendOtp(accountId: string): Promise<void> {
  await api.post('/insomnia/resend', { account_id: accountId });
}

/** Verify the four-digit SMS code and return the newly issued customer session. */
export async function confirmSignup(accountId: string, code: string): Promise<Account> {
  if (!/^\d{4}$/.test(code)) throw new Error('Enter four digits.');
  const r = await api.post<{ account: RawAccount }>('/insomnia/confirm', {
    account_id: accountId,
    code,
  }, { timeoutMs: 120000, retries: 0 });
  return toAccount(r.account);
}

/** Restore a verified customer's session when signing back in (reuses the stored token). */
export async function signIn(accountId: string): Promise<Session> {
  const account = (await listAccounts()).find(a => a.id === accountId);
  if (!account) throw new Error('Account no longer saved.');
  if (account.status === 'pending') throw new Error('Verify your phone first.');
  return { token: account.token, customerId: accountId };
}

/** Fetch the profile for the current signed-in session (live `me` from Insomnia). */
export async function getUser(accountId: string): Promise<Profile> {
  const r = await api.get<Profile>(`/insomnia/user/${encodeURIComponent(accountId)}`);
  return {
    id: r.id,
    first_name: r.first_name,
    last_name: r.last_name,
    email: r.email,
    phone: r.phone,
    newsletter: r.newsletter,
  };
}

/** Persist a sign-out to the agent (keeps the token so the account can sign back in). */
export async function signOut(accountId: string): Promise<void> {
  await api.post('/insomnia/signout', { account_id: accountId });
}

/** Persist "forget" to the agent. */
export async function forget(accountId: string): Promise<void> {
  await api.del(`/insomnia/accounts/${encodeURIComponent(accountId)}`);
}

/** Poll a rented SMSCode number for its 4-digit code (auto-fill helper). */
export async function pollOtp(accountId: string, signal: AbortSignal): Promise<string | null> {
  const r = await api.get<{ code: string | null }>(`/insomnia/otp/${encodeURIComponent(accountId)}`, { signal, retries: 0 });
  return r.code;
}

export async function updateBirthday(id: string, birthday: string): Promise<Account> {
  const row = await api.post<RawAccount>(`/insomnia/birthday/${encodeURIComponent(id)}`, { birthday });
  return toAccount(row);
}
