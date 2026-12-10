// Import / export / share an automation.
//
//   exportAutomation(a)        → pretty JSON ({alwayson:'automation', version:1, automation:{…}}); ids, run stats and
//                                the protected-actions permission are stripped (the importer has to allow them again).
//   parseAutomationJson(text)  → AutomationInput (+ icon/color/match) from that JSON, a bare automation object, an AI
//                                draft (`trigger.kind` style) or a share link / `import=` param. Throws a friendly Error.
//   importLink(a)              → `<app>/#/automations?import=<base64url>` (the list page opens it in the editor)
//   shareAutomation(a)         → Web Share (link) with a clipboard fallback; copyAutomationJson(a) copies the JSON.

import type { Automation, AutomationInput } from '$lib/types/extras';
import type { AutomationDraft } from '$lib/types/ai';
import { fromDraft } from './triggers';

export type ShareableAutomation = (Automation | AutomationInput) & { icon?: string; color?: string; match?: 'all' | 'any' };
export type ImportedAutomation = AutomationInput & { icon?: string; color?: string; match?: 'all' | 'any' };

const KIND = 'automation';

function clean(a: ShareableAutomation): ImportedAutomation {
  const out: ImportedAutomation = {
    name: a.name,
    trigger: structuredClone(a.trigger),
    conditions: structuredClone(a.conditions ?? []),
    actions: structuredClone(a.actions ?? []),
    cooldown_s: a.cooldown_s ?? 60,
    notify: !!a.notify,
  };
  if (a.description) out.description = a.description;
  if (a.template) out.template = a.template;
  if (a.icon) out.icon = a.icon;
  if (a.color) out.color = a.color;
  if (a.match === 'any') out.match = 'any';
  return out;
}

export function exportAutomation(a: ShareableAutomation): string {
  return JSON.stringify({ alwayson: KIND, version: 1, automation: clean(a) }, null, 2);
}

function b64urlEncode(s: string) {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(s: string) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function importLink(a: ShareableAutomation): string {
  const compact = JSON.stringify({ alwayson: KIND, version: 1, automation: clean(a) });
  const base = typeof location !== 'undefined' ? `${location.origin}${location.pathname}` : '';
  return `${base}#/automations?import=${b64urlEncode(compact)}`;
}

/** Decode the `import` route param of a share link. */
export const decodeImportParam = (param: string): ImportedAutomation => parseAutomationJson(b64urlDecode(param.trim()));

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function parseAutomationJson(text: string): ImportedAutomation {
  const t = text.trim();
  if (!t) throw new Error('Paste an automation first.');
  // a share link (or just its param)
  const link = /[?&]import=([A-Za-z0-9_-]+)/.exec(t);
  if (link) return decodeImportParam(link[1]);
  let v: unknown;
  try {
    v = JSON.parse(t);
  } catch {
    if (/^[A-Za-z0-9_-]{40,}$/.test(t)) return decodeImportParam(t);
    throw new Error('That isn’t valid JSON.');
  }
  if (isObj(v) && isObj(v.automation)) v = v.automation;
  if (!isObj(v)) throw new Error('That JSON isn’t an automation.');
  const name = typeof v.name === 'string' ? v.name.trim() : '';
  if (!isObj(v.trigger)) throw new Error('The automation has no trigger.');
  if (!Array.isArray(v.actions) || !v.actions.length) throw new Error('The automation has no actions.');
  if (!v.actions.every((s) => isObj(s) && typeof s.action === 'string' && s.action)) throw new Error('One of its actions is malformed.');
  // AI drafts use `trigger.kind`; normalise those the same way the builder does
  const base: AutomationInput =
    'type' in v.trigger
      ? { name, trigger: v.trigger as AutomationInput['trigger'], conditions: Array.isArray(v.conditions) ? (v.conditions as AutomationInput['conditions']) : [], actions: v.actions as AutomationInput['actions'], cooldown_s: Number(v.cooldown_s ?? 60) || 0, notify: !!v.notify }
      : fromDraft({ ...(v as unknown as AutomationDraft), name } as AutomationDraft & Record<string, unknown>);
  const type = (base.trigger as { type?: string }).type;
  if (!['schedule', 'metric', 'event', 'power', 'manual'].includes(type ?? '')) throw new Error(`Unknown trigger type “${type}”.`);
  const out: ImportedAutomation = { ...base, name: name || 'Imported automation', enabled: false, allow_dangerous: false };
  if (typeof v.description === 'string') out.description = v.description;
  if (typeof v.icon === 'string') out.icon = v.icon;
  if (typeof v.color === 'string') out.color = v.color;
  if (v.match === 'any') out.match = 'any';
  return out;
}

export async function copyAutomationJson(a: ShareableAutomation): Promise<void> {
  await navigator.clipboard.writeText(exportAutomation(a));
}

/** Share a link that opens the automation in AlwaysOn; falls back to copying the link. */
export async function shareAutomation(a: ShareableAutomation): Promise<'shared' | 'copied' | 'cancelled'> {
  const url = importLink(a);
  const data = { title: a.name, text: `“${a.name}”, an AlwaysOn automation`, url };
  if (typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare(data))) {
    try {
      await navigator.share(data);
      return 'shared';
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return 'cancelled';
    }
  }
  await navigator.clipboard.writeText(url);
  return 'copied';
}
