// Run after pnpm build. All requests, including CPX terminal frames, stay in the fixture.
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright-core';
import { findChromium } from './chromium.mjs';

const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage({ ...devices['iPhone 13'], serviceWorkers:'block' });
const origin = 'https://alwayson.test';
const writes = [], keys = [], errors = [];
let action;
const sample = {email:'robin@example.test', provider:'codex', id:'a', plan:'Plus', match:true, disabled:false,
  priority:100, login:'Saved', status:'HTTP 401', success:21, failed:2, credits:0, windows:[], cooldowns:[]};
const overview = {vault:'Unlocked',paired:true,retry:true,limits:[],traffic:[{time:'1pm',success:3,failed:1},{time:'2pm',success:7,failed:0}],
  health:{models:12,total:12,latency:3,up:true,t3:12,strategy:'fill-first'},entries:[{email:'new@example.test',login:'Saved'}],
  accounts:[sample,{...sample,match:false,email:'jay@example.test',id:'b',priority:90,status:'Ready',
    windows:[{label:'5h',left:75,reset:3600},{label:'wk',left:14,reset:7200}]},
    {...sample,match:false,email:'alex@example.test',id:'c',priority:80,disabled:true,status:'Disabled'}]};
const snap = async name => {
  if (!process.env.CPX_SHOTS) return;
  await page.waitForTimeout(450);
  await page.screenshot({path:process.env.CPX_SHOTS+'/'+name+'.png'});
};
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
    const send = frame => ws.send(JSON.stringify(frame));
    ws.onMessage(raw => {
      const input = JSON.parse(raw);
      if (input.event === 'cancel') return;
      keys.push(input);
      if(input.event==='code') return send({result:{message:'Connected.'}});
      if(input.event==='phone') return send({progress:'Enter the code',prompt:'code'});
      assert.equal(input.ticket,'ticket');
      if(action==='overview') return send({result:overview});
      if(action==='login') return send({progress:'Approve the code',code:'TEST-CODE'});
      if(action==='add') return send({progress:'Enter phone number',prompt:'phone',saved:true});
      if(action==='fix') send({step:0,progress:'Proxy',state:'Ok',ms:10});
      send({result:{message:action==='sync_vault'?'Vault is current.':'Complete.'}});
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
    if (api === '/usage/cpx') return json({available:true,gui:true,linux:false});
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
  await sheet.getByText('robin@example.test',{exact:true}).waitFor();
  assert.equal(keys[0].handle,'opaque');
  assert.equal(await sheet.locator('iframe,.xterm').count(),0);
  await snap('details');
  await sheet.getByRole('button',{name:/Device sign-in/}).click();
  await sheet.getByText('TEST-CODE').waitFor();
  assert.equal(keys.at(-1).account,'a');
  assert.equal(keys.at(-1).mode,'device');
  await close();
  await button('Sync vault').click();
  assert.equal(writes.length,3);
  await sheet.getByRole('button',{name:'Sync vault'}).click();
  await sheet.getByText('Vault is current.').waitFor();
  await close();
  await button('Add account').click();
  await sheet.getByLabel('Email').fill('demo@example.test');
  await sheet.getByLabel('Password',{exact:true}).fill('test-fixture');
  await sheet.getByLabel('Authenticator setup key').fill('A'.repeat(16));
  await snap('add');
  await button('Review login').click();
  assert.equal(writes.at(-1).action,'sync_vault');
  await button('Save and connect').click();
  await sheet.getByLabel('Phone number').fill('+12025550123');
  await button('Send code').click();
  await sheet.getByLabel('Verification code').fill('000000');
  await button('Verify').click();
  await sheet.getByText('Connected.',{exact:true}).waitFor();
  assert.equal(keys.at(-1).event,'code');
  assert(!JSON.stringify(writes).includes('test-fixture'));
  await close();
  await button('Accounts').click();
  await sheet.getByText('jay@example.test').waitFor();
  await snap('accounts');
  await sheet.getByLabel('Filter accounts').selectOption({label:'Disabled'});
  await sheet.getByText('alex@example.test').waitFor();
  await sheet.getByRole('button',{name:'Vault',exact:true}).click();
  await sheet.getByText('new@example.test').waitFor();
  await snap('vault');
  await sheet.getByRole('button',{name:'Proxy',exact:true}).click();
  await button('Manual sign-in').click();
  await sheet.getByRole('status').filter({hasText:'Complete.'}).waitFor();
  assert.equal(keys.at(-1).retry,false);
  await snap('proxy');
  await button('Fix all').click();
  await button('Fix all').click();
  await sheet.getByText('Ok 10 ms').waitFor();
  await close();
  assert.deepEqual(errors,[]);
  console.log('CPX native phone controls passed');
} catch (error) {
  console.error(errors, (await page.locator('body').innerText()).slice(0,800));
  throw error;
} finally { await browser.close(); }
