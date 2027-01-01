import { deleteAccount } from '../accounts/accountApi';
import { toast } from '$lib/core/toast.svelte.js';
import * as api from './insomniaApi';
import type { Account, SignupDraft } from './insomniaApi';

function defaultBirthday() {
  const day = new Date();
  day.setDate(day.getDate() + 3);
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
}

const blank = (email = ''): SignupDraft => ({
  first_name: 'Tobin', last_name: 'P', birthday: defaultBirthday(), rent: true, email, countryCode: '+1', phone: '', newsletter: false
});

export class InsomniaState {
  accounts = $state.raw<Account[]>([]);
  draft = $state(blank());
  suggestion = $state('');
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
    this.draft = { ...blank(this.suggestion), first_name: account.first_name, last_name: account.last_name,
      birthday: account.birthday || defaultBirthday(), newsletter: account.newsletter, rent: !!account.smscode_order_id };
  }

  select(id = '') {
    if (this.replaceId) {
      this.replaceId = '';
      this.customBirthday = false;
      this.draft = blank(this.suggestion);
    }
    if (!id && !this.customBirthday) this.draft.birthday = defaultBirthday();
    this.current = id;
    this.pollVersion++;
    this.code = this.error = '';
  }

  load() {
    return this.run('load', async () => {
      const { accounts, suggestion } = await api.listAccounts();
      this.accounts = accounts;
      this.suggestion = suggestion;
      this.draft = blank(suggestion);
      this.select(this.accounts.find(a => a.status === 'pending')?.id ??
        this.accounts.find(a => a.status === 'signed_in')?.id);
      this.ready = true;
    });
  }

  create() {
    return this.run('create', async () => {
      if (!this.customBirthday) this.draft.birthday = defaultBirthday();
      const replacement = this.replacing;
      const { account, suggestion } = await api.createAccount($state.snapshot(this.draft), this.suggestion, replacement?.id);
      this.suggestion = suggestion;
      this.save([account, ...this.accounts.filter(a => a.id !== replacement?.id)]);
      this.customBirthday = false;
      this.draft = blank(this.suggestion);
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

  verify(account: Account) {
    return this.run(account.id, async () => {
      const updated = await api.confirmSignup(account.id, this.code);
      this.save(this.accounts.map(a => a.id === account.id ? updated : a));
      this.select(account.id);
      const profile = await api.getUser(account.id);
      this.save(this.accounts.map(a => a.id === account.id ? { ...a, ...profile } : a));
    }, 'Phone verified. Signed in.');
  }

  async birthday(id: string, value: string) {
    if (this.busy) return false;
    await this.run('birthday', async () => {
      const updated = await api.updateBirthday(id, value);
      this.save(this.accounts.map(a => a.id === id ? updated : a));
    }, 'Birthday saved');
    return !this.error;
  }

  remove(id: string) {
    return this.run(id, async () => {
      await deleteAccount('insomnia', id);
      this.save(this.accounts.filter(a => a.id !== id));
      if (this.current === id || this.replaceId === id) this.select();
    }, 'Account moved to backup');
  }
}
