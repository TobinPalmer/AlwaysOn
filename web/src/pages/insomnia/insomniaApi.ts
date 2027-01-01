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

function toAccount(a: Account): Account {
  const { id, first_name, last_name, email, phone, newsletter, status, smscode_order_id } = a;
  return {
    id, first_name, last_name, email, phone, newsletter, status, smscode_order_id,
    token: a.token ?? '', birthday: a.birthday ?? '', created_at: a.created_at ?? '',
    birthday_synced: !!a.birthday_synced, has_inbox: !!a.has_inbox,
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
export async function listAccounts() {
  try {
    const r = await api.get<{ accounts: Account[]; suggested_email?: string }>('/insomnia');
    const rows = (r.accounts ?? []).map(toAccount).reverse();
    saveAccounts(rows); // keep the offline mirror fresh
    return { accounts: rows, suggestion: r.suggested_email ?? '' };
  } catch {
    return { accounts: readMirror(), suggestion: '' };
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
export async function createAccount(draft: SignupDraft, suggestion: string, replaceId?: string) {
  const digits = draft.rent ? '' : draft.phone.replace(/[^0-9]/g, '');
  if (!draft.rent && (digits.length < 7 || (draft.countryCode.length - 1 + digits.length) > 15)) {
    throw new Error('Check the phone number and country code.');
  }
  const email = draft.email.trim();
  const managed = !email || email.toLowerCase() === suggestion.toLowerCase();
  const r = await api.post<{ account: Account; suggested_email?: string }>('/insomnia/signup', {
    replace_pending_id: replaceId,
    first_name: draft.first_name.trim(),
    last_name: draft.last_name.trim(),
    email: managed ? null : email,
    inbox_address: managed && suggestion ? suggestion : undefined,
    phone: digits || null,
    country_code: draft.countryCode || '+1',
    newsletter: draft.newsletter,
    auto_rent: draft.rent,
    birthday: draft.birthday,
  }, { timeoutMs: 120000, retries: 0 });
  return { account: toAccount(r.account), suggestion: r.suggested_email ?? '' };
}

/** Request a replacement SMS for an unfinished signup. */
export async function resendOtp(accountId: string): Promise<void> {
  await api.post('/insomnia/resend', { account_id: accountId });
}

/** Verify the four-digit SMS code and return the newly issued customer session. */
export async function confirmSignup(accountId: string, code: string): Promise<Account> {
  if (!/^\d{4}$/.test(code)) throw new Error('Enter four digits.');
  const r = await api.post<{ account: Account }>('/insomnia/confirm', {
    account_id: accountId,
    code,
  }, { timeoutMs: 120000, retries: 0 });
  return toAccount(r.account);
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

/** Poll a rented SMSCode number for its 4-digit code (auto-fill helper). */
export async function pollOtp(accountId: string, signal: AbortSignal): Promise<string | null> {
  const r = await api.get<{ code: string | null }>(`/insomnia/otp/${encodeURIComponent(accountId)}`, { signal, retries: 0 });
  return r.code;
}

export async function updateBirthday(id: string, birthday: string): Promise<Account> {
  const row = await api.post<Account>(`/insomnia/birthday/${encodeURIComponent(id)}`, { birthday });
  return toAccount(row);
}
