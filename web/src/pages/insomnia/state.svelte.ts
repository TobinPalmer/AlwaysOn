import { deleteAccount } from '../accounts/accountApi';
import { toast } from '$lib/core/toast.svelte.js';
import * as api from './insomniaApi';
import type { Account, SignupDraft } from './insomniaApi';

import { defaults, insomniaBirthday } from '$lib/core/accountDefaults';

const blank = (profile: typeof defaults, email = ''): SignupDraft => ({
  first_name: profile.first_name, last_name: profile.last_name, birthday: insomniaBirthday(profile),
  rent: profile.rent, email, countryCode: profile.country_code, phone: '', newsletter: profile.newsletter
});

export class InsomniaState {
  accounts = $state.raw<Account[]>([]);
  private profile = defaults;
  draft = $state(blank(this.profile));
  suggestion = $state('');
  pollVersion = $state(0);
  code = $state('');
  current = $state('');
  replaceId = $state('');
  replacing = $derived(this.accounts.find(a => a.id === this.replaceId && a.status === 'pending'));
  account = $derived(this.accounts.find(a => a.id === this.current));
  busy = $state('');
  error = $state('');
  ready = $state(false);
  autoVerifyId = $state('');
  onVerified?: (account: Account) => void;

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
    this.draft = { ...blank(this.profile, this.suggestion), first_name: account.first_name, last_name: account.last_name,
      birthday: account.birthday || insomniaBirthday(this.profile), newsletter: account.newsletter, rent: !!account.smscode_order_id };
  }

  select(id = '') {
    if (this.replaceId) {
      this.replaceId = '';
      this.draft = blank(this.profile, this.suggestion);
    }
    if (!id) this.draft.birthday = insomniaBirthday(this.profile);
    this.autoVerifyId = '';
    this.current = id;
    this.pollVersion++;
    this.code = this.error = '';
  }

  load() {
    return this.run('load', async () => {
      const { accounts, suggestion, defaults: saved } = await api.listAccounts();
      this.profile = saved ?? defaults;
      this.accounts = accounts;
      this.suggestion = suggestion;
      this.draft = blank(this.profile, suggestion);
      this.select(this.accounts.find(a => a.status === 'pending')?.id ??
        this.accounts.find(a => a.status === 'signed_in')?.id);
      this.ready = true;
    });
  }

  create() {
    return this.run('create', async () => {
      if (!this.replacing?.birthday) this.draft.birthday = insomniaBirthday(this.profile);
      const replacement = this.replacing;
      const { account, suggestion } = await api.createAccount($state.snapshot(this.draft), this.suggestion, replacement?.id);
      this.suggestion = suggestion;
      this.save([account, ...this.accounts.filter(a => a.id !== replacement?.id)]);
      this.draft = blank(this.profile, this.suggestion);
      this.select(account.id);
      if (account.smscode_order_id) this.autoVerifyId = account.id;
    });
  }

  resend(id: string) {
    return this.run('resend', async () => {
      await api.resendOtp(id);
      this.pollVersion++;
      this.code = '';
    }, 'New code sent by text.');
  }

  async verify(account: Account) {
    let verified: Account | undefined;
    await this.run(account.id, async () => {
      const updated = await api.confirmSignup(account.id, this.code);
      verified = updated;
      this.save(this.accounts.map(a => a.id === account.id ? updated : a));
      this.select(account.id);
      const profile = await api.getUser(account.id);
      this.save(this.accounts.map(a => a.id === account.id ? { ...a, ...profile } : a));
    });
    if (verified) this.onVerified?.(verified);
  }

  remove(id: string) {
    return this.run(id, async () => {
      await deleteAccount('insomnia', id);
      this.save(this.accounts.filter(a => a.id !== id));
      if (this.current === id || this.replaceId === id) this.select();
    }, 'Account moved to backup');
  }
}
