// Run after the web build. All agent responses are local fixtures.
import { origin, mockAgent } from './mock-agent.mjs';
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright-core';
import { findChromium } from './chromium.mjs';

const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage({ ...devices['iPhone 13'], serviceWorkers: 'block', reducedMotion: 'reduce' });
const button = name => page.getByRole('button', { name, exact: true });
const errors = [];
let account, draft, mailbox, polls = 0;
const android = { id: 'shared', name: 'Android clone 1', running: true, last_reset_ms: 42, salt_straw_installed: true };
const launches = [];
try {
  page.setDefaultTimeout(7000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => window.copied = text } });
    navigation.addEventListener('navigate', event => {
      if (event.destination.url.startsWith('https://insomniacookies.com/')) {
        event.preventDefault();
        window.loginUrl = event.destination.url;
        window.pastedEmail = window.copied;
      }
    });
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/*', () => {});
  await mockAgent(page, ({ api, request, url, send }) => {
    if (api === '/android/instances') return send({ instances: [android] });
    if (api === '/insomnia/open-account') {
      launches.push(request.postDataJSON());
      return send({ instance: android, state: launches.length === 2 ? 'switch_required' : 'signed_in' });
    }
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
    if (api === '/insomnia/user/abc') return send(account);
    if (api === '/insomnia/accounts/abc' && request.method() === 'DELETE') {
      account = undefined;
      return send({ ok: true });
    }
    if (api === '/insomnia/inbox') {
      if (url.searchParams.has('id')) return send({ html: url.searchParams.get('id') === 'm'
        ? '<div data-id="9988">Your code is <table><tr><td>0</td><td>0</td><td>4</td><td>2</td></tr></table></div>'
        : '<p>© 2027</p>' });
      mailbox = url.searchParams.get('email');
      return send({ complete: true, messages: [
        { id: 'old', subject: 'Your code is 5555', received_at: '2027-01-01T01:00:00Z' },
        { id: 'promo', subject: 'Cookie news', received_at: '2027-01-01T03:00:00Z' },
        { id: 'm', subject: 'Saved message', received_at: '2027-01-01T02:00:00Z', from: { address: 'shop@example.test' } },
      ] });
    }
    return send(api === '/actions' ? [] : {});
  });
  await page.goto(origin + '/#/insomnia');
  const date = new Date();
  date.setDate(date.getDate() + 3);
  const expected = [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
  await page.getByText('TobinP11234@example.test').click();
  assert.equal(await page.getByLabel('Email', { exact: true }).inputValue(), 'TobinP11234@example.test');
  await page.getByText('Birthday in 3 days').first().waitFor();
  assert.equal(await page.locator('input[type=date]').count(), 0);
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
  await page.getByText('Signed in on Android.').waitFor();
  assert.deepEqual(launches, [{ account_id: 'abc', device: 'shared', device_reset_ms: 42, switch_account: false }]);
  await button('Sign in with email').waitFor();
  assert.equal(await page.getByText(/Sign out|Forget|Pickup|Copy password/i).count(), 0);
  assert.equal(await button('Birthday').count(), 0);
  await page.getByText('Birthday in 3 days').first().waitFor();
  await page.reload();
  await button('Sign in on Android').click();
  await button('Switch account').click();
  await page.getByText('Signed in on Android.').waitFor();
  assert.deepEqual(launches.map(l => l.switch_account), [false, false, true]);
  await page.reload();
  await button('Copy email').click();
  assert.equal(await page.evaluate(() => window.copied), account.email);
  await page.evaluate(() => window.copied = '');
  await button('Sign in with email').click();
  await page.waitForFunction(() => window.loginUrl);
  assert.equal(await page.evaluate(() => window.pastedEmail), account.email);
  assert.equal(await page.evaluate(() => window.loginUrl), 'https://insomniacookies.com/user');
  await page.getByText('Latest email code').waitFor();
  assert.equal(await page.locator('.inbox > :first-child').getByText('0042').count(), 1);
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
