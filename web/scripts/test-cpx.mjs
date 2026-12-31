// Run after pnpm build. All requests, including CPX terminal frames, stay in the fixture.
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright-core';
import { findChromium } from './chromium.mjs';

const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage({ ...devices['iPhone 13'], serviceWorkers:'block' });
const origin = 'https://alwayson.test';
const writes = [], keys = [], errors = [];
let action;
const button = name => page.getByRole('button', { name, exact:true });
const sheet = page.getByRole('dialog');
async function close() {
  await sheet.getByRole('button', {name:'Close',exact:true}).click();
  await sheet.waitFor({state:'detached'});
}
try {
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket('**/*', ws => {
    if (!ws.url().includes('/usage/cpx/session')) return;
    ws.onMessage(input => {
      if (input === 'ticket') {
        if (action === 'sync_vault') {
          ws.send(Buffer.from('Vault is current.\r\n'));
          ws.send('done');
        } else if (action === 'swap') {
          ws.send(Buffer.from('│ Email      robin@example.test'));
        } else ws.send(Buffer.from('Enter to add an account'));
      } else {
        keys.push(input);
        if (input === 'd') ws.send(Buffer.from('\r\nOne-time device code: TEST-CODE'));
      }
    });
  });
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/v1/')) return route.fulfill({ path:'dist'+(url.pathname === '/' ? '/index.html' : url.pathname) });
    const api = url.pathname.slice(7);
    const json = data => route.fulfill({ json:data });
    if (api === '/info' || api === '/health') return json({ok:true, platform:'macos', name:'Test',machine_id:'test',caps:{usage:true}});
    if (api === '/usage/codex/accounts') return json({accounts:[
      {label:'1 · rob…@example.test',handle:'opaque',state:'http_401'},
      {label:'2 · jay…@example.test',handle:'other',state:'ready'},
    ],checked_ms:Date.now(),attempted:0});
    if (req.method() === 'POST' && api.startsWith('/usage/c')) {
      const data = req.postDataJSON();
      writes.push(data);
      if (api === '/usage/codex/reconnect') return route.fulfill({status:400,json:{error:'Session refresh failed.'}});
      action = data.action;
      return json({ticket:'ticket'});
    }
    if (api === '/usage/cpx') return json({available:true});
    if (api === '/actions') return json([]);
    return json({});
  });
  await page.goto(origin+'/#/usage');
  await page.getByText('HTTP 401',{exact:true}).waitFor();
  assert.deepEqual(writes, []);
  await button('Retry session').click();
  await page.getByText('Session refresh failed.').waitFor();
  assert.deepEqual(writes, [{handle:'opaque'}]);
  await button('Sign in again').click();
  await sheet.getByText('robin@example.test',{exact:true}).last().waitFor();
  await button('Device sign-in').click();
  await button('Copy TEST-CODE').waitFor();
  assert.deepEqual(keys,['d']);
  await close();
  await button('Sync vault').click();
  assert.equal(writes.length,2);
  await sheet.getByRole('button',{name:'Sync vault'}).click();
  await sheet.getByText('Vault is current.').waitFor();
  await close();
  await button('Add account').click();
  await button('Enter').click();
  await close();
  assert.deepEqual(writes.slice(1), [{action:'swap'}, {action:'sync_vault'}, {action:'new'}]);
  assert.deepEqual(keys,['d','\r']);
  assert.deepEqual(errors,[]);
  console.log('CPX phone controls passed');
} catch (error) {
  console.error(errors, (await page.locator('body').innerText()).slice(0,800));
  throw error;
} finally { await browser.close(); }
