// Serve the production PWA from disk and intercept agent HTTP requests.
// Tests provide only the service-specific responses. No external HTTP is allowed.
export const origin = 'https://alwayson.test';

export function mockAgent(page, handle) {
  return page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/v1/')) {
      return route.fulfill({ path: 'dist' + (url.pathname === '/' ? '/index.html' : url.pathname) });
    }
    const api = url.pathname.slice('/api/v1'.length);
    const send = json => route.fulfill({ json });
    if (api === '/info' || api === '/health') {
      return send({ ok: true, name: 'Test', platform: 'macos', machine_id: 'test', caps: {} });
    }
    return handle({ route, request, url, api, send });
  });
}
