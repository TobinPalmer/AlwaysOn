// Run in web/ after building. Exercise the real CSS with both iOS viewport conventions.
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright-core';
import { findChromium } from './chromium.mjs';

const browser = await chromium.launch({ executablePath: findChromium() });
const origin = 'https://alwayson.test';
const screen = { width: 393, height: 852 };

async function check({ name, inset, expected, reserved = 0, installed = true, device = 'iPhone 13' }) {
  const page = await browser.newPage({
    ...devices[device], screen, viewport: { ...screen, height: screen.height - reserved },
    reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  page.setDefaultTimeout(10000);
  await page.addInitScript(value => {
    Object.defineProperty(navigator, 'standalone', { value });
  }, installed);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: inset } });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      const api = url.pathname.slice(7);
      if (api === '/info' || api === '/health') {
        return route.fulfill({ json: { ok: true, platform: 'macos', name: 'Test', machine_id: 'test', caps: {} } });
      }
      return route.fulfill({ json: api === '/actions' ? [] : {} });
    }
    return route.fulfill({ path: 'dist' + (url.pathname === '/' ? '/index.html' : url.pathname) });
  });
  await page.routeWebSocket('**/*', () => {});
  const top = async selector => {
    const element = page.locator(selector).last();
    await element.waitFor({ state: 'visible' });
    return element.evaluate(el => el.getBoundingClientRect().top);
  };
  const visit = async path => {
    await page.goto(origin + '/?test=' + path + '#/' + path);
    const y = await top('.page .nav-row');
    assert.equal(y, expected, name + ' / ' + path);
    assert.equal(await top('.page [data-page-scroller]'), y + 44);
    if (['home', 'control', 'more'].includes(path)) {
      const titleY = await top('.page .nav-row .ntitle.show');
      assert.ok(titleY >= y && titleY < y + 44);
      assert.equal(await page.locator('.page .ltitle').count(), 0);
    }
  };

  await visit('more');
  await page.getByRole('button', { name: 'Ask or search anywhere' }).waitFor();
  await page.locator('[data-page-scroller]').last().evaluate(el => el.scrollTop = 180);
  assert.ok(await top('.nav.collapsed .ntitle.show') >= expected);
  assert.equal(await top('.nav-row'), expected);
  if (name === 'full height') {
    await page.getByRole('button', { name: 'Ask or search anywhere' }).click();
    assert.ok(await top('.cmd .bar') >= expected);
    await page.reload();
    await top('.nav-row');
    await page.setViewportSize({ width: 852, height: 393 });
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0 } });
    assert.equal(await top('.nav-row'), 0);
    await page.setViewportSize(screen);
    assert.equal(await top('.nav-row'), expected);
    for (const path of ['control', 'miner', 'assistant', 'settings', 'home']) {
      await visit(path);
      if (path === 'assistant') assert.ok(await top('.topbar > :first-child') >= expected);
    }
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Add widget', exact: true }).click();
    await page.locator('.sheet-root .grab-zone > .head').waitFor();
    await page.waitForFunction(y => {
      const rect = document.querySelector('.sheet-root .panel')?.getBoundingClientRect();
      return rect && Math.abs(rect.top - y) < 1 && Math.abs(rect.bottom - innerHeight) < 1;
    }, expected);
  }
  await page.close();
  console.log(name + ' passed');
}

try {
  await check({ name: 'full height', inset: 0, expected: 101 });
  await check({ name: 'reported island', inset: 59, expected: 101 });
  await check({ name: 'larger inset', inset: 68, expected: 105 });
  await check({ name: 'reserved status bar', inset: 0, reserved: 59, expected: 42 });
  await check({ name: 'browser', installed: false, inset: 0, expected: 37 });
  await check({ name: 'Android', device: 'Pixel 7', inset: 24, expected: 24 });
} finally {
  await browser.close();
}
