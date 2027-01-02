// After pnpm build, run node scripts/test-coffeebean.mjs [webkit] from web/.
// Only local assets and simulated API responses are used.
import { origin, mockAgent } from './mock-agent.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit, devices } from 'playwright-core';
import { findChromium } from './chromium.mjs';

const useWebKit = process.argv[2] === 'webkit';
const browser = useWebKit ? await webkit.launch() : await chromium.launch({ executablePath: findChromium() });
try {
  const page = await browser.newPage({ ...devices['iPhone 13'], serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  const phone = { id: 'cb', name: 'Coffee Bean', last_reset_ms: 10, running: true,
    salt_straw_installed: true, salt_straw_only: false, idle_reset: { state: 'waiting', at_ms: Date.now() + 1800000 } };
  const accounts = [];
  const writes = [], errors = [];
  let state = 'verification', messageId = 'v1', verificationState = 'signed_in';
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket('**/*', ws => {
    ws.send(readFileSync('dist/icons/icon-192.png'));
  });
  await mockAgent(page, async ({ api, request, url, route, send: json }) => {
    if (request.method() !== 'GET') writes.push({ api, query: url.search, body: request.postDataJSON() });
    if (api === '/android/instances') return json({ instances: [phone] });
    if (api === '/android/instances/cb/reset') {
      assert.equal(request.postDataJSON().expected_reset_ms, 10);
      Object.assign(phone, { last_reset_ms:11, android_id:'fresh', idle_reset:{state:'off'} });
      return json({ instance:phone });
    }
    if (api === '/android/instances/cb') return json(phone);
    if (api === '/coffeebean') return json({ accounts, sign_in_screen: true, domain: 'example.test', next_number: 2, total_created: 0 });
    if (api === '/coffeebean/signup') {
      const body = request.postDataJSON();
      const account = { email: 'new@example.test', password: 'Aa1!testpassword123',
        first_name: body.first_name, last_name: body.last_name, birthday: body.birthday,
        created_at: new Date().toISOString(), device: body.device, device_reset_ms: body.device_reset_ms };
      accounts.push(account);
      return json({ account, next_number: 3, domain: 'example.test' });
    }
    if (api === '/coffeebean/apk') return json(phone);
    if (api === '/coffeebean/open-account') return json({ instance: phone, account: accounts[0] });
    if (api === '/coffeebean/sign-in-screen') {
      await new Promise(resolve => setTimeout(resolve, 250));
      return json({ state });
    }
    if (api === '/coffeebean/open-verification') return json({ state: verificationState });
    if (api === '/coffeebean/inbox') return json({ complete: true, messages: [], verification: messageId ? { id: messageId, href: 'https://coffeebeanrewards.com/verify/abc' } : null });
    if (api === '/actions') return json([]);
    return json(phone);
  });

  await page.goto(origin + '/#/coffeebean');
  await page.getByRole('heading', { name: 'Coffee Bean phone', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();

  // One press: signup → launch APK → automatic sign-in.
  await page.getByText('Coffee Bean member dashboard open.').waitFor();
  assert.equal(page.context().pages().length, 1);
  assert.deepEqual(writes.map(w => w.api), [
    '/coffeebean/signup', '/coffeebean/apk', '/coffeebean/sign-in-screen', '/coffeebean/open-verification'
  ]);
  const session = { device: 'cb', device_reset_ms: 10 };
  assert.deepEqual(writes[1].body, session);
  assert.deepEqual(writes[2].body, { ...session, email: 'new@example.test', action: 'auto' });
  assert.deepEqual(writes[3].body, { ...session, message_id: 'v1' });
  assert.equal(writes[0].body.device, 'cb');
  assert.equal(writes[0].body.device_reset_ms, 10);
  assert.ok(writes[0].body.first_name && writes[0].body.last_name && writes[0].body.birthday);
  assert.deepEqual(errors, []);

  // The automation also reports a login field that already contains text.
  state = 'signed_in';
  const tools = page.getByRole('button', {name: 'More', exact: true}).last();
  await tools.click();
  await page.getByRole('button', {name: 'Type email', exact: true}).waitFor();
  await page.getByRole('button', {name: 'Reset device', exact: true}).waitFor();
  await page.getByRole('button', {name:'Type text', exact:true}).click();
  const editor = page.getByRole('textbox', {name:'Type on Android'});
  assert.ok(await editor.evaluate(e => e === document.activeElement));
  await editor.fill('draft');
  await page.getByRole('button', {name:'Cancel', exact:true}).click();
  await page.getByRole('button', {name: 'Less', exact: true}).click();
  assert.equal(await page.getByRole('button', {name: 'Reset device', exact: true}).count(), 0);
  const reopened = page.waitForResponse(r => r.url().endsWith('/coffeebean/sign-in-screen'));
  await page.getByRole('button', { name: 'Open on phone', exact: true }).click();
  await reopened;
  await page.getByText('Coffee Bean member dashboard open.').waitFor();
  assert.deepEqual(writes.slice(4).map(w => w.api), ['/coffeebean/open-account', '/coffeebean/sign-in-screen']);
  state = 'occupied';
  assert.equal(await page.getByRole('button', { name: 'Sign in', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Open on phone', exact: true }).click();
  await page.getByText('The field already has text. Check the address before continuing.').first().waitFor();
  assert.deepEqual(errors, []);

  // A restored device has no in-memory sign-in state. Refresh either inbox.
  messageId = '';
  await page.reload();
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  await page.getByText('Waiting for the verification email.', { exact: false }).first().waitFor();
  messageId = 'v2';
  verificationState = 'verification';
  const count = writes.length;
  const opened = page.waitForResponse(r => r.url().endsWith('/coffeebean/open-verification'));
  await refresh.last().click();
  await opened;
  await page.getByText('Coffee Bean still needs verification.', { exact: false }).first().waitFor();
  assert.equal(await page.getByText('Coffee Bean member dashboard open.').count(), 0);
  assert.deepEqual(writes[count].body, { ...session, message_id: 'v2' });
  verificationState = 'signed_in';
  await page.getByRole('button', { name: 'Verify your email on Android' }).first().click();
  await page.getByText('Coffee Bean member dashboard open.').waitFor();
  assert.deepEqual(writes[count + 1].body, { ...session, message_id: 'v2' });
  await refresh.first().click();
  await page.waitForTimeout(300);
  assert.equal(writes.length, count + 2);
  assert.equal(await page.getByRole('button', { name: 'Verify your email on Android' }).count(), 0);
  assert.equal(page.context().pages().length, 1);
  assert.deepEqual(errors, []);
  const newAccount = page.getByRole('button', {name:'New account', exact:true});
  page.once('dialog', d => d.dismiss());
  await newAccount.click();
  assert.equal(writes.length, count + 2);
  page.once('dialog', d => d.accept());
  await newAccount.click();
  await page.getByLabel('First name').waitFor();
  assert.equal(writes.at(-1).api, '/android/instances/cb/reset');
  assert.equal(writes.filter(w => w.api === '/coffeebean/signup').length, 1);
  console.log('Inbox refresh, duplicate suppression and manual Android verification passed.');
  console.log('Coffee Bean one-press signup, automatic sign-in, verification open and occupied-field handling passed.');
} finally {
  await browser.close();
}
