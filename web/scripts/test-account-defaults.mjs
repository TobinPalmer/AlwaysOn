import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, devices } from 'playwright-core';
import { findChromium } from './chromium.mjs';
import { origin, mockAgent } from './mock-agent.mjs';

const browser = await chromium.launch({ executablePath: findChromium() });
try {
  const page = await browser.newPage({ ...devices['iPhone 13'], serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  let profile = JSON.parse(readFileSync('src/lib/core/account-defaults.json'));
  await page.routeWebSocket('**/*', () => {});
  await mockAgent(page, ({ api, request, send }) => {
    if (api === '/account-defaults') {
      if (request.method() === 'PUT') profile = request.postDataJSON();
      return send(profile);
    }
    if (api === '/mail/settings') return send({ provider: 'duckmail' });
    if (api === '/android/instances') return send({ instances: [{id:'test', name:'Test phone', last_reset_ms:1, running:true}] });
    if (api === '/devices') return send({ devices: [] });
    return send({ defaults: profile, accounts: [] });
  });
  await page.goto(origin + '/#/settings');
  await page.getByText('Account defaults', { exact: true }).click();
  const first = page.getByLabel('First name');
  await first.fill('Alex');
  await page.getByPlaceholder('AlexP').fill('alex_01');
  await page.getByRole('switch', { name: 'Rent a US number' }).click();
  await page.getByLabel('Calling code').selectOption('+44');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Account defaults saved').waitFor();
  assert.equal(profile.username, 'alex_01');
  await page.reload();
  assert.equal(await first.inputValue(), 'Alex');
  await page.getByText('Restore defaults').click();
  assert.equal(await first.inputValue(), 'Tobin');
  assert.equal(profile.first_name, 'Alex');
  for (const path of ['coffeebean', 'insomnia']) {
    await page.goto(origin + '/#/' + path);
    await page.getByText('Alex P', { exact: true }).first().waitFor();
    if (path === 'insomnia') assert.equal(await page.getByLabel('Country code').inputValue(), '+44');
  }
  console.log('Account defaults, reload, restore and signup prefills passed.');
} finally { await browser.close(); }
