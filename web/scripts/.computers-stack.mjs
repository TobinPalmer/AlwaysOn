// scratch (computers agent): find what spins the main thread — pause via CDP and dump stacks
import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
const route = process.argv[2] || 'more';
const browser = await chromium.launch({ executablePath: await findChromium() });
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('pageerror', e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send('Debugger.enable');
let n = 0;
cdp.on('Debugger.paused', async (ev) => {
  n++;
  console.log(`--- pause ${n} reason=${ev.reason}`);
  for (const f of ev.callFrames.slice(0, 25)) console.log(`  ${f.functionName || '(anon)'}  ${f.url.replace(/^.*5173/, '')}:${f.location.lineNumber + 1}`);
  await cdp.send('Debugger.resume');
});
await page.goto(`http://localhost:5173/?mock=1#/${route}`, { waitUntil: 'commit', timeout: 60000 });
await new Promise((r) => setTimeout(r, Number(process.argv[3] || 15000)));
for (let i = 0; i < 4; i++) {
  await cdp.send('Debugger.pause');
  await new Promise((r) => setTimeout(r, 2500));
}
await browser.close();
process.exit(0);
