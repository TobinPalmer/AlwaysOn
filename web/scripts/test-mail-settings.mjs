// Run after building the PWA. Only mocked agent responses are used.
import { origin, mockAgent } from './mock-agent.mjs';
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright-core';
import { findChromium } from './chromium.mjs';

const browser = await chromium.launch({ executablePath: findChromium() });
try {
  const page = await browser.newPage({ ...devices['iPhone 13'], serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  let provider = 'duckmail';
  let full = true;
  await page.routeWebSocket('**/*', () => {});
  await mockAgent(page, ({ api, request, route, send }) => {
    if (api === '/devices') return send({ devices: [] });
    if (api === '/mail/settings') {
      if (request.method() === 'PUT') {
        const next = request.postDataJSON().provider;
        if (next === 'agentmail' && full) return route.fulfill({status:409,json:{error:'Inbox limit reached (3/3).'}});
        provider = next;
      }
      return send({ provider });
    }
    return send({});
  });
  await page.goto(origin + '/#/settings');
  const dialog = page.getByRole('dialog', { name: 'Mail provider' });
  const open = async name => {
    await page.getByText(name, { exact: true }).waitFor();
    await page.getByText('Mail provider', { exact: true }).click();
    await dialog.waitFor();
  };
  const choose = name => dialog.getByText(name, { exact: true }).click();
  await open('DuckMail');
  await choose('DropMail');
  await dialog.waitFor({state:'hidden'});
  assert.equal(provider, 'dropmail');
  await page.reload();
  await open('DropMail');
  await choose('AgentMail');
  await dialog.getByText(/Inbox limit reached/).waitFor();
  assert.equal(provider, 'dropmail');
  full = false;
  await choose('AgentMail');
  await dialog.waitFor({state:'hidden'});
  await open('AgentMail');
  await choose('DuckMail');
  await dialog.waitFor({state:'hidden'});
  assert.equal(provider,'duckmail');
  console.log('All provider selections, reload and quota failure passed.');
} finally { await browser.close(); }
