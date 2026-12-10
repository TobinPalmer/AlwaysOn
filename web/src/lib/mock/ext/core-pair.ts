// Mock data for pairing + paired-device management (Pair, Settings → Devices).
//
// Ext routes are matched before lib/mock/index.ts's own, so these replace the basic GET/DELETE
// /devices there with richer data, and add the endpoints the agent doesn't have yet (backend gaps):
// POST /pair/invite → {code, expires_in, url}, a GeoIP `last_location` per device (the agent sends
// `last_location: null` today) and `security: {rotation_days, stale_days}` on GET /devices.
// GET /health (name/hostname/addr, restart window, `?noname=1`) lives in core-settings.ts.
//
// Addresses match the rest of the mock: the PC is 192.168.1.42 on "Lighthouse 5G" (network topic)
// and 100.101.4.12 on the tailnet (GET /vpn/tailscale).
import { fail, sleep, type MockRoute } from '$lib/mock/ext';
import type { PairedDevice, Invite } from '$pages/core/pair/devices';

const now = () => Date.now();
const MIN = 60e3;
const HOUR = 3600e3;
const DAY = 86400e3;

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
  pixel: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.102 Mobile Safari/537.36',
  tab: 'Mozilla/5.0 (Linux; Android 15; SM-X920) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.102 Safari/537.36',
  work: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.3537.71',
};

let devices: PairedDevice[] = [
  { id: 'd_iphone', name: 'iPhone', created: now() - 34 * DAY, last_seen: now(), user_agent: UA.iphone, current: true, last_ip: '192.168.1.37', last_network: 'lan' },
  { id: 'd_ipad', name: 'iPad Pro', created: now() - 21 * DAY, last_seen: now() - 2 * MIN, user_agent: UA.ipad, current: false, last_ip: '100.101.4.22', last_network: 'tailscale', last_location: 'Portland, OR' },
  { id: 'd_mac', name: 'MacBook Air', created: now() - 9 * DAY, last_seen: now() - 5 * HOUR, user_agent: UA.mac, current: false, last_ip: '192.168.1.57', last_network: 'lan' },
  { id: 'd_pixel', name: 'Pixel 9', created: now() - 62 * DAY, last_seen: now() - 3 * DAY, user_agent: UA.pixel, current: false, last_ip: '100.88.17.140', last_network: 'tailscale', last_location: 'San Francisco, CA' },
  { id: 'd_work', name: 'Work Laptop', created: now() - 140 * DAY, last_seen: now() - 47 * DAY, user_agent: UA.work, current: false, last_ip: '203.0.113.18', last_network: 'remote', last_location: 'Seattle, WA' },
  { id: 'd_old', name: 'iPhone 12', created: now() - 410 * DAY, last_seen: now() - 96 * DAY, user_agent: UA.iphone, current: false, last_ip: '192.168.1.31', last_network: 'lan' },
];

let invite: (Invite & { at: number }) | null = null;

export const routes: MockRoute[] = [
  [
    'GET',
    /^\/devices$/,
    () => {
      // demo: someone uses the open invite ~14s after it was created (Add Device sheet celebrates)
      if (invite && now() - invite.at > 14e3 && now() - invite.at < invite.expires_in * 1000) {
        devices = [...devices, { id: `d_${invite.code}`, name: 'Galaxy Tab S10', created: now(), last_seen: now(), user_agent: UA.tab, current: false, last_ip: '192.168.1.66', last_network: 'lan' }];
        invite = null;
      }
      return { devices: devices.map((d) => (d.current ? { ...d, last_seen: now() } : d)), security: { rotation_days: 30, stale_days: 30 } };
    },
  ],
  [
    'PATCH',
    /^\/devices\/([^/]+)$/,
    async (b, m) => {
      await sleep(250);
      const name = String(b.name ?? '').trim();
      if (!name) fail(400, 'Name can’t be empty');
      if (name.length > 40) fail(400, 'Use 40 characters or fewer');
      const d = devices.find((x) => x.id === decodeURIComponent(m[1]));
      if (!d) return fail(404, 'Device not found');
      d.name = name;
      return d;
    },
  ],
  [
    'DELETE',
    /^\/devices\/([^/]+)$/,
    (_b, m) => {
      devices = devices.filter((d) => d.id !== decodeURIComponent(m[1]));
      return { ok: true };
    },
  ],
  [
    'POST',
    /^\/pair\/invite$/,
    async () => {
      await sleep(350);
      const code = String(Math.floor(100000 + Math.random() * 900000));
      invite = { code, expires_in: 300, url: `http://192.168.1.42:7777/#/pair?code=${code}`, at: now() };
      return { code: invite.code, expires_in: invite.expires_in, url: invite.url };
    },
  ],
  [
    'DELETE',
    /^\/pair\/invite$/,
    () => {
      invite = null;
      return { ok: true };
    },
  ],
];
