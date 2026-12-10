// Media helpers shared by the Now Playing widget, the Control tab and the Media page.
//
//   <img src={artUrl(media.value?.artwork_url)} />

import { authedUrl } from './api';

/**
 * Turn a `media.artwork_url` into something an <img> can load: data:/blob:/http(s) URLs pass
 * through; agent paths (`/api/v1/media/artwork?…` or `/media/artwork`) get the `/api/v1` prefix
 * stripped (api.url adds it back) and the auth token appended. Returns null when there's no art.
 */
export function artUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  if (/^(data:|blob:|https?:)/.test(u)) return u;
  const [path, qs] = u.replace(/^\/api\/v1(?=\/)/, '').split('?');
  const query = qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined;
  return authedUrl(path, query);
}
