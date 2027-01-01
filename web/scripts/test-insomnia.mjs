// Run after the web build. All agent responses are local fixtures.
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright-core';
import { findChromium } from './chromium.mjs';

const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage({ ...devices['iPhone 13'], serviceWorkers: 'block', reducedMotion: 'reduce' });
const origin = 'https://alwayson.test';
const button = name => page.getByRole('button', { name, exact: true });
const errors = [];
let account, draft, mailbox, polls = 0;
try {
  page.setDefaultTimeout(7000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => window.copied = text } });
    window.open = url => { window.loginUrl = url; };
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/v1/')) {
      return route.fulfill({ path: 'dist' + (url.pathname === '/' ? '/index.html' : url.pathname) });
    }
    const api = url.pathname.slice(7);
    const send = json => route.fulfill({ json });
    if (api === '/info' || api === '/health') return send({ ok: true, name: 'Test', platform: 'macos', machine_id: 'test', caps: {} });
    if (api === '/insomnia') return send({ suggested_email: 'TobinP11234@example.test', accounts: account ? [account] : [] });
    if (api === '/insomnia/signup') {
      draft = request.postDataJSON();
      const initial = !draft.replace_pending_id;
      account = { ...draft, email: initial ? 'old@example.test' : 'fixture@example.test',
        phone: initial ? '+12025550100' : '+12025550123', id: initial ? 'old' : 'abc',
        has_inbox: true, smscode_order_id: 22, status: 'pending' };
      return send({ account, suggested_email: 'TobinP15678@example.test' });
    }
    if (api === '/insomnia/otp/old') return send({ code: null });
    if (api === '/insomnia/otp/abc') return send({ code: ++polls > 1 ? '0123' : null });
    if (api === '/insomnia/confirm') {
      assert.deepEqual(request.postDataJSON(), { account_id: 'abc', code: '0123' });
      account = { ...account, status: 'signed_in', birthday_synced: true };
      return send({ account });
    }
    if (api === '/insomnia/birthday/abc') {
      account.birthday = request.postDataJSON().birthday;
      return send(account);
    }
    if (api === '/insomnia/user/abc') return send(account);
    if (api === '/insomnia/accounts/abc' && request.method() === 'DELETE') {
      account = undefined;
      return send({ ok: true });
    }
    if (api === '/insomnia/inbox') {
      if (url.searchParams.has('id')) return send({ html: '<div data-id="9988">Your code is <b>0042</b></div>' });
      mailbox = url.searchParams.get('email');
      return send({ complete: true, messages: [{ id: 'm', subject: 'Saved message', from: { address: 'shop@example.test' } }] });
    }
    return send(api === '/actions' ? [] : {});
  });
  await page.goto(origin + '/#/insomnia');
  const date = new Date();
  date.setDate(date.getDate() + 3);
  const expected = [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
  await page.getByText('TobinP11234@example.test').click();
  assert.equal(await page.getByLabel('Email', { exact: true }).inputValue(), 'TobinP11234@example.test');
  assert.equal(await page.getByLabel('Birthday', { exact: true }).inputValue(), expected);
  await button('Rent number and sign up').click();
  await page.getByText('Verify +12025550100', {exact:true}).waitFor();
  assert.deepEqual(draft, { first_name: 'Tobin', last_name: 'P', email: null, inbox_address: 'TobinP11234@example.test', phone: null,
    country_code: '+1', newsletter: false, auto_rent: true, birthday: expected });
  await button('Number didn’t work?').click();
  await button('Keep existing signup').click();
  await page.getByText('Verify +12025550100', {exact:true}).waitFor();
  await button('Number didn’t work?').click();
  await button('Rent a new number and replace').click();
  await page.getByText('Verify +12025550123', {exact:true}).waitFor();
  assert.equal(draft.replace_pending_id, 'old');
  assert.equal(draft.email, null);
  assert.equal(draft.inbox_address, 'TobinP15678@example.test');
  assert.equal(draft.birthday, expected);
  assert.equal(await page.getByText('old@example.test').count(), 0);
  await page.waitForFunction(() => document.querySelector('input.code')?.value === '0123');
  await button('Verify code').click();
  await button('Sign in with email').waitFor();
  assert.equal(await page.getByText(/Sign out|Forget|Pickup|Copy password/i).count(), 0);
  await button('Birthday').click();
  await page.getByLabel('Saved birthday').fill('2000-02-29');
  await button('Save').click();
  await page.getByText(/Tobin P · 2000-02-29/).waitFor();
  await page.reload();
  await button('Copy email').click();
  assert.equal(await page.evaluate(() => window.copied), account.email);
  await button('Sign in with email').click();
  assert.equal(await page.evaluate(() => window.loginUrl), 'https://insomniacookies.com/login');
  await button('Copy code').click();
  assert.equal(await page.evaluate(() => window.copied), '0042');
  await page.getByText('Saved message').waitFor();
  assert.equal(mailbox, account.email);
  await button('Add another account').click();
  await page.getByRole('switch', { name: 'Rent a US number' }).click({force:true});
  await page.getByLabel('Phone', {exact:true}).waitFor();
  const row = button(account.email);
  await row.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await row.hover();
  const box = await row.boundingBox();
  await page.mouse.move(box.x + box.width - 12, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 12, box.y + 20, { steps: 12 });
  await page.mouse.up();
  await row.waitFor({ state: 'detached' });
  assert.equal(account, undefined);
  assert.deepEqual(errors, []);
  console.log('Insomnia defaults, SMS, birthday, reload, inbox and manual phone passed');
} catch (error) {
  console.error(errors, (await page.locator('body').innerText()).slice(0,600));
  throw error;
} finally { await browser.close(); }
