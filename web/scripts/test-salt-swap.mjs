// After pnpm build, run node scripts/test-salt-swap.mjs [webkit] from web/.
// Only local assets and simulated API responses are used.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit, devices } from 'playwright-core';
import { findChromium } from './chromium.mjs';

const useWebKit = process.argv[2] === 'webkit';
const browser = useWebKit ? await webkit.launch() : await chromium.launch({ executablePath: findChromium() });
try {
  const page = await browser.newPage({ ...devices['iPhone 13'], serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  const origin = 'https://alwayson.test';
  const clone = { id: 'clone', name: 'Android clone 1', last_reset_ms: 10, running: true,
    salt_straw_installed: true, salt_straw_only: false, idle_reset: { state: 'waiting', at_ms: Date.now() + 1800000 } };
  const salt = { ...clone, id: 'salt', name: 'Salt & Straw', last_reset_ms: 20,
    running: false, salt_straw_only: true, idle_reset: { state: 'off' } };
  const spare = { ...clone, id: 'spare', name: 'Android clone 2', running: false, idle_reset: { state: 'off' } };
  const instances = [spare, salt, clone];
  const accounts = [{ email: 'first@example.test', device: clone.id, device_reset_ms: 10 }];
  const writes = [], streams = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket('**/*', ws => {
    const id = ws.url().match(/instances\/([^/]+)\/stream/)?.[1];
    if (!id) return;
    streams.push(id);
    ws.send(readFileSync('dist/icons/icon-192.png'));
  });
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (!path.startsWith('/api/v1/')) {
      return route.fulfill({ path: 'dist' + (path === '/' ? '/index.html' : path) });
    }
    const api = path.slice(7);
    const json = data => route.fulfill({ json: data });
    if (request.method() !== 'GET') writes.push({ api, query: url.search, body: request.postDataJSON() });
    if (api === '/info' || api === '/health') return json({ ok: true, platform: 'macos', name: 'Test', machine_id: 'test', caps: {} });
    if (api === '/android/instances') return json({ instances });
    if (api === '/android/instances/salt/start') {
      salt.running = true;
      return json(salt);
    }
    if (api === '/saltstraw') return json({ accounts, archived_sessions: [], domain: 'example.test', next_number: 2 });
    if (api === '/saltstraw/signup') {
      const account = { email: 'second@example.test', device: salt.id, device_reset_ms: 20 };
      accounts.push(account);
      return json({ account, next_number: 3, domain: 'example.test' });
    }
    if (api === '/saltstraw/apk') {
      salt.idle_reset = { ...clone.idle_reset };
      return json(salt);
    }
    if (api === '/saltstraw/inbox') return json({ complete: true, messages: [] });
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
  await sheet.getByRole('button', { name: 'Create account & open app' }).click();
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
  assert.deepEqual(errors, []);
  console.log('Salt & Straw phone selection, confirmation, live swaps, reload and background reset passed.');
} finally {
  await browser.close();
}
