// After pnpm build, run node scripts/test-salt-swap.mjs [webkit] from web/.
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
  const clone = { id: 'clone', name: 'Android clone 1', last_reset_ms: 10, running: true,
    salt_straw_installed: true, salt_straw_only: false, idle_reset: { state: 'waiting', at_ms: Date.now() + 1800000 } };
  const salt = { ...clone, id: 'salt', name: 'Salt & Straw', last_reset_ms: 20,
    running: false, salt_straw_only: true, idle_reset: { state: 'off' } };
  const spare = { ...clone, id: 'spare', name: 'Android clone 2', running: false, idle_reset: { state: 'off' } };
  const instances = [spare, salt, clone];
  const accounts = [{ email: 'first@example.test', device: clone.id, device_reset_ms: 10 }];
  const writes = [], streams = [], errors = [];
  let failOpen = true;
  let helper = true;
  let signInId = '';
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket('**/*', ws => {
    const id = ws.url().match(/instances\/([^/]+)\/stream/)?.[1];
    if (!id) return;
    streams.push(id);
    ws.send(readFileSync('dist/icons/icon-192.png'));
  });
  await mockAgent(page, ({ api, request, url, route, send: json }) => {
    if (request.method() !== 'GET') writes.push({ api, query: url.search, body: request.postDataJSON() });
    if (api === '/android/instances') return json({ instances });
    if (api === '/android/instances/salt/reset') {
      Object.assign(salt, { last_reset_ms:21, android_id:'fresh', idle_reset:{state:'off'} });
      return json({ instance:salt });
    }
    if (api === '/android/instances/salt/start') {
      salt.running = true;
      return json(salt);
    }
    if (api === '/saltstraw') return json({ accounts, sign_in_screen: helper, archived_sessions: [], domain: 'example.test', next_number: 2 });
    if (api === '/saltstraw/open-account') {
      if (failOpen) {
        failOpen = false;
        return route.fulfill({ status: 409, json: { error: 'Phone unavailable. Please retry.' } });
      }
      const body = request.postDataJSON();
      const account = accounts.find(a => a.email === body.email);
      const instance = instances.find(d => d.id === body.device);
      instance.idle_reset = { state: 'waiting', at_ms: Date.now() + 1800000 };
      Object.assign(account, body);
      return json({ instance, account });
    }
    if (api === '/saltstraw/sign-in') return json({ opened:true });
    if (api === '/saltstraw/sign-in-screen') {
      const body = request.postDataJSON();
      const state = { cards:'cards', add_card:'card_added', scoop:'flavor', cart:'cart_opened' }[body.action];
      if (state) return json({ state });
      return body?.action === 'auto'
        ? json({ state: 'auto' })
        : json({ state: 'ready', field: [0.1, 0.3, 0.9, 0.4] });
    }
    if (api === '/saltstraw/inboxes') return json(['second@example.test']);
    if (api === '/saltstraw/signup') {
      const account = { email: 'second@example.test', device: salt.id, device_reset_ms: 20 };
      accounts.push(account);
      return json({ account, next_number: 3, domain: 'example.test' });
    }
    if (api === '/saltstraw/apk') {
      salt.idle_reset = { ...clone.idle_reset };
      return json(salt);
    }
    if (api === '/saltstraw/inbox') return json({ complete: true, messages: [], sign_in_id:signInId });
    if (api === '/actions') return json([]);
    return json(instances.find(d => api === '/android/instances/' + d.id) ?? {});
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const sheet = page.getByRole('dialog', { name: 'New account' });
  async function active(phone) {
    const name = phone === salt ? 'Salt & Straw phone' : clone.name;
    await page.getByRole('heading', { name, exact: true }).waitFor();
    await page.getByLabel(phone.name + ' touch screen').waitFor();
    await page.getByText('Connecting…', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(streams.at(-1), phone.id);
    assert.equal(await page.locator('canvas[data-android-touch]').count(), 1);
    assert.equal(await sheet.count(), 0);
  }

  await page.goto(origin + '/#/saltstraw');
  await active(clone);
  await button('Swap').click();
  await sheet.waitFor();
  assert.deepEqual(writes, [{ api: '/android/instances/salt/start', query: '?background=true', body: {} }]);
  assert.equal(await sheet.getByLabel('Phone for new account').inputValue(), salt.id);
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await sheet.waitFor({ state: 'detached' });
  await active(clone);
  await button('Full screen').click();
  await button('Swap').click();
  assert.equal(await sheet.getByText(/existing AgentMail/i).count(), 0);
  assert.equal(await page.getByText(/Pickup menu/).count(), 0);
  const create = sheet.getByRole('button', { name: 'Create account & open app' });
  await create.click();
  await sheet.waitFor({ state: 'detached' });
  await active(salt);
  await button('Exit').waitFor();
  await button('Swap').click();
  await active(clone);
  await button('Exit').click();
  await button('Swap').click();
  await active(salt);
  await page.reload();
  await active(clone);
  await button('Swap').click();
  await active(salt);
  assert.deepEqual(streams, ['clone', 'salt', 'clone', 'salt', 'clone', 'salt']);
  assert.deepEqual(writes.map(w => w.api), ['/android/instances/salt/start', '/saltstraw/signup', '/saltstraw/apk']);
  assert.equal(writes[1].body.existing_inbox, undefined);
  for (const { body } of writes.slice(1)) {
    assert.equal(body.device, 'salt');
    assert.equal(body.device_reset_ms, 20);
  }

  // A background reset invalidates the old account even while the other stream is visible.
  clone.last_reset_ms++;
  clone.idle_reset = { state: 'off' };
  const updated = page.waitForResponse(res => res.url().endsWith('/android/instances/clone'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await (await updated).finished();
  await button('Swap').click();
  await sheet.waitFor();
  assert.equal(await sheet.getByLabel('Phone for new account').inputValue(), clone.id);
  assert.equal(writes.length, 3);
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await sheet.waitFor({ state: 'detached' });

  // Reopen the old email after a reset. Failed launches keep the current phone intact.
  await button(accounts[0].email).click();
  const reopen = button('Open & sign in');
  await reopen.click();
  await page.getByText('Phone unavailable. Please retry.').waitFor();
  await active(salt);
  assert.equal(accounts[0].device_reset_ms, 10);
  await reopen.evaluate(el => { el.click(); el.click(); });
  await active(clone);
  await page.getByText('Waiting for your sign-in email…').waitFor();
  const first = { email: accounts[0].email, device: clone.id, device_reset_ms: 11 };
  assert.deepEqual(writes.slice(3).map(w => w.api), [
    '/saltstraw/open-account', '/saltstraw/open-account', '/saltstraw/sign-in-screen'
  ]);
  assert.deepEqual(writes[3].body, first);
  assert.deepEqual(writes[4].body, first);
  assert.deepEqual(writes[5].body, { ...first, action: 'auto' });
  assert.equal(await page.locator('[data-page-scroller]').last().evaluate(el => el.scrollTop), 0);

  signInId = 'new-mail';
  await button('Check inbox').click();
  await button('Single scoop').click();
  await button('End').click();
  await page.getByText(/Check the cart/).waitFor();
  assert.deepEqual(writes.slice(6).map(w => w.body.action ?? w.body.message_id), ['new-mail','cards','add_card','scoop','cart']);
  signInId = '';

  // Reopening an assigned account preserves its app screen even without the helper.
  helper = false;
  spare.salt_straw_installed = false;
  accounts.push({ email: 'older@example.test', device: clone.id, device_reset_ms: 1 });
  await page.reload();
  await active(clone);
  await button(accounts[2].email).click();
  await page.getByText('No phone available.', { exact: false }).waitFor();
  assert.equal(await reopen.count(), 0);
  await button(accounts[1].email).click();
  await button('Open app').click();
  await active(salt);
  assert.equal(writes.length, 12);
  assert.deepEqual(writes.at(-1), { api: '/saltstraw/open-account', query: '', body: {
    email: accounts[1].email, device: salt.id, device_reset_ms: 20
  } });
  page.once('dialog', d => d.accept());
  await button('New account').click();
  await page.getByLabel('First name').waitFor();
  assert.equal(writes.at(-1).api, '/android/instances/salt/reset');
  assert.deepEqual(errors, []);
  console.log('Saved email selection, retry, sign-in navigation and occupied phones passed.');
  console.log('Salt & Straw phone selection, confirmation, live swaps, reload and background reset passed.');
} finally {
  await browser.close();
}
