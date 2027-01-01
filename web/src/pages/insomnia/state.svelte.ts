import { toast } from '$lib/core/toast.svelte.js';
import * as api from './insomniaApi';
import type { Account, SignupDraft } from './insomniaApi';

function defaultBirthday() {
  const day = new Date();
  day.setDate(day.getDate() + 3);
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
}

const blank = (): SignupDraft => ({
  first_name: 'Tobin', last_name: 'P', birthday: defaultBirthday(), rent: true, email: '', countryCode: '+1', phone: '', newsletter: false
});

export class InsomniaState {
  accounts = $state.raw<Account[]>([]);
  draft = $state(blank());
  customBirthday = false;
  pollVersion = $state(0);
  code = $state('');
  current = $state('');
  replaceId = $state('');
  replacing = $derived(this.accounts.find(a => a.id === this.replaceId && a.status === 'pending'));
  account = $derived(this.accounts.find(a => a.id === this.current));
  busy = $state('');
  error = $state('');
  ready = $state(false);

  private async run(action: string, work: () => Promise<void>, success?: string) {
    if (this.busy) return;
    this.busy = action;
    this.error = '';
    try {
      await work();
      if (success) toast.success(success);
    } catch (e) {
      this.error = e instanceof Error ? e.message : 'Could not update accounts.';
      toast.error(this.error);
    } finally {
      this.busy = '';
    }
  }

  private save(rows: Account[]) {
    api.saveAccounts(rows);
    this.accounts = rows;
  }

  restart(account: Account) {
    if (this.busy || account.status !== 'pending') return;
    this.select();
    this.replaceId = account.id;
    this.customBirthday = !!account.birthday;
    this.draft = { ...blank(), first_name: account.first_name, last_name: account.last_name,
      birthday: account.birthday || defaultBirthday(), newsletter: account.newsletter, rent: !!account.smscode_order_id };
  }

  select(id = '') {
    if (this.replaceId) {
      this.replaceId = '';
      this.customBirthday = false;
      this.draft = blank();
    }
    if (!id && !this.customBirthday) this.draft.birthday = defaultBirthday();
    this.current = id;
    this.pollVersion++;
    this.code = this.error = '';
  }

  load() {
    return this.run('load', async () => {
      this.accounts = await api.listAccounts();
      this.select(this.accounts.find(a => a.status === 'pending')?.id ??
        this.accounts.find(a => a.status === 'signed_in')?.id);
      this.ready = true;
    });
  }

  create() {
    return this.run('create', async () => {
      if (!this.customBirthday) this.draft.birthday = defaultBirthday();
      const replacement = this.replacing;
      const account = await api.createAccount($state.snapshot(this.draft), replacement?.id);
      this.save([account, ...this.accounts.filter(a => a.id !== replacement?.id)]);
      this.customBirthday = false;
      this.draft = blank();
      this.select(account.id);
    });
  }

  resend(id: string) {
    return this.run('resend', async () => {
      await api.resendOtp(id);
      this.pollVersion++;
      this.code = '';
    }, 'New code sent by text.');
  }

  signIn(account: Account) {
    const pending = account.status === 'pending';
    return this.run(account.id, async () => {
      const updated: Account = pending
        ? await api.confirmSignup(account.id, this.code)
        : { ...account, status: 'signed_in', token: (await api.signIn(account.id)).token };
      this.save(this.accounts.map(a => a.id === account.id ? updated : a));
      this.select(account.id);
      const profile = await api.getUser(account.id);
      this.save(this.accounts.map(a => a.id === account.id ? { ...a, ...profile } : a));
    }, pending ? 'Phone verified. Signed in.' : 'Signed in');
  }

  async birthday(id: string, value: string) {
    if (this.busy) return false;
    await this.run('birthday', async () => {
      const updated = await api.updateBirthday(id, value);
      this.save(this.accounts.map(a => a.id === id ? updated : a));
    }, 'Birthday saved');
    return !this.error;
  }

  signOut(id: string) {
    return this.run(id, async () => {
      // Optimistic local update, then persist to the agent (best-effort offline).
      this.save(this.accounts.map(a => a.id === id ? { ...a, status: 'verified', token: '' } : a));
      if (this.current === id || this.replaceId === id) this.select();
      try { await api.signOut(id); } catch { /* offline: local state already updated */ }
    }, 'Signed out');
  }

  forget(id: string) {
    return this.run(id, async () => {
      this.save(this.accounts.filter(a => a.id !== id));
      if (this.current === id || this.replaceId === id) this.select();
      try { await api.forget(id); } catch { /* offline: local state already updated */ }
    }, 'Account forgotten');
  }
}
