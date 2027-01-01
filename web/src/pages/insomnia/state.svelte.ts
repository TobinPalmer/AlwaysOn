import { toast } from '$lib/core/toast.svelte.js';
import * as api from './insomniaApi';
import type { Account, SignupDraft } from './insomniaApi';

const blank = (): SignupDraft => ({
  first_name: '', last_name: '', email: '', countryCode: '+1', phone: '', newsletter: false
});

export const masked = (phone: string) => '••• ••• ' + phone.slice(-4);

export class InsomniaState {
  accounts = $state.raw<Account[]>([]);
  draft = $state(blank());
  code = $state('');
  current = $state('');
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

  select(id = '') {
    this.current = id;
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
      const account = await api.createAccount($state.snapshot(this.draft));
      this.save([account, ...this.accounts]);
      this.draft = blank();
      this.select(account.id);
    }, 'Enter the code sent by text.');
  }

  resend(id: string) {
    return this.run('resend', async () => {
      await api.resendOtp(id);
      this.code = '';
    }, 'New code sent by text.');
  }

  signIn(account: Account) {
    const pending = account.status === 'pending';
    return this.run(account.id, async () => {
      const session = pending ? await api.confirmSignup(account.id, this.code) : await api.signIn(account.id);
      this.save(this.accounts.map(a => a.id === account.id
        ? { ...a, status: 'signed_in', token: session.token } : a));
      this.select(account.id);
      const profile = await api.getUser(account.id);
      this.save(this.accounts.map(a => a.id === account.id ? { ...a, ...profile } : a));
    }, pending ? 'Phone verified. Signed in.' : 'Signed in');
  }

  signOut(id: string) {
    return this.run(id, async () => {
      // Optimistic local update, then persist to the agent (best-effort offline).
      this.save(this.accounts.map(a => a.id === id ? { ...a, status: 'verified', token: '' } : a));
      if (this.current === id) this.select();
      try { await api.signOut(id); } catch { /* offline: local state already updated */ }
    }, 'Signed out');
  }

  forget(id: string) {
    return this.run(id, async () => {
      this.save(this.accounts.filter(a => a.id !== id));
      if (this.current === id) this.select();
      try { await api.forget(id); } catch { /* offline: local state already updated */ }
    }, 'Account forgotten');
  }
}
