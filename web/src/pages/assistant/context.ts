// PC context for a chat message: running apps, recent errors, a file's text, or the PC clipboard.
// Each fetcher returns an `Attachment` ({kind:'context', ctx}) that the store folds into the message
// (see withContext in store.svelte.ts). Text is capped at CTX_MAX characters so a huge log or
// clipboard can't blow up the prompt; the summary line is what the composer chip shows.

import { api, ApiError } from '$lib/core/api';
import { bytes } from '$lib/core/format';
import type { TimelineEntry } from '$lib/types/core';
import type { ClipboardContent } from '$lib/types/desktop';
import type { FileEntry, ProcessList } from '$lib/types/system';
import type { Attachment, ContextType } from './store.svelte.js';
import { thumbOf } from './images';

/** Max characters of context text per attachment (matches the store's cut). */
export const CTX_MAX = 6000;

const uid = () => `ctx-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function cap(text: string): { text: string; cut: boolean } {
  if (text.length <= CTX_MAX) return { text, cut: false };
  // cut on a line break near the limit so the model never sees half a line
  const at = text.lastIndexOf('\n', CTX_MAX);
  return { text: text.slice(0, at > CTX_MAX * 0.7 ? at : CTX_MAX) + '\n… (cut to fit)', cut: true };
}

function ctxAtt(type: ContextType, name: string, summary: string, text: string): Attachment {
  return { id: uid(), kind: 'context', name, ctx: { type, summary, text: cap(text).text } };
}

const pad = (s: string, n: number) => (s.length >= n ? s.slice(0, n - 1) + '…' : s + ' '.repeat(n - s.length));
const lpad = (s: string, n: number) => ' '.repeat(Math.max(0, n - s.length)) + s;
const nice = (exe: string) => exe.replace(/\.exe$/i, '');
const time = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// ---------------------------------------------------------------- running apps

export async function runningApps(pc: string): Promise<Attachment> {
  const r = await api.get<ProcessList>('/processes', { query: { sort: 'cpu', order: 'desc', group: true, limit: 30 } });
  const groups = r.grouped ? r.groups : r.processes.map((p) => ({ name: p.name, count: 1, cpu: p.cpu, mem: p.mem, pids: [p.pid], exe: p.exe, user: p.user }));
  if (!groups.length) throw new Error('No running apps were reported.');
  const rows = groups.map((g) => `${pad(g.name, 28)}${lpad(String(g.count), 5)}${lpad(`${g.cpu.toFixed(1)}%`, 8)}${lpad(bytes(g.mem), 10)}`);
  const text = [`Running on ${pc}: ${r.total} processes, top ${groups.length} apps by CPU`, '', `${pad('NAME', 28)}${lpad('PROCS', 5)}${lpad('CPU', 8)}${lpad('MEMORY', 10)}`, ...rows].join('\n');
  const top = groups[0];
  return ctxAtt('processes', 'Running apps', `${groups.length} apps · ${nice(top.name)} busiest (${Math.round(top.cpu)}% CPU)`, text);
}

// ---------------------------------------------------------------- recent errors

/** Windows Event Log entry (`GET /system/eventlog`, see the report's backend gap). */
interface EventLogEntry {
  ts: number;
  level: 'critical' | 'error' | 'warning' | 'information' | string;
  log: string;
  source: string;
  event_id: number | null;
  message: string;
}

export async function recentErrors(): Promise<Attachment> {
  let lines: string[] = [];
  let errors = 0;
  let warnings = 0;
  let from = 'Windows Event Log';
  try {
    const r = await api.get<{ entries: EventLogEntry[] }>('/system/eventlog', { query: { level: 'critical,error,warning', hours: 24, limit: 40 }, retries: 0 });
    for (const e of r.entries) {
      if (e.level === 'warning') warnings++;
      else errors++;
      lines.push(`${time(e.ts)}  ${e.level.toUpperCase()}  ${e.log}/${e.source}${e.event_id != null ? ` (ID ${e.event_id})` : ''}: ${e.message.replace(/\s+/g, ' ').trim()}`);
    }
  } catch (err) {
    // older agents: no Event Log endpoint, fall back to the agent's own timeline
    if (!(err instanceof ApiError) || !(err.status === 404 || err.unsupported)) throw err;
    from = 'AlwaysOn timeline';
    const r = await api.get<{ entries: TimelineEntry[] }>('/timeline', { query: { level: 'error,warning', limit: 40 } });
    lines = r.entries.map((e) => {
      if (e.level === 'warning') warnings++;
      else errors++;
      return `${time(e.ts)}  ${e.level.toUpperCase()}  ${e.source}: ${e.title}${e.detail ? ` — ${e.detail.replace(/\s+/g, ' ')}` : ''}`;
    });
  }
  if (!lines.length) throw new Error('No errors or warnings in the last 24 hours. Nice.');
  const parts = [errors && `${errors} error${errors === 1 ? '' : 's'}`, warnings && `${warnings} warning${warnings === 1 ? '' : 's'}`].filter(Boolean);
  return ctxAtt('events', 'Recent errors', `${parts.join(' · ')} · last 24 h`, [`${from}, last 24 hours (newest first):`, '', ...lines].join('\n'));
}

// ---------------------------------------------------------------- clipboard

/** Text → a context attachment; an image → an image attachment; empty → an error. */
export async function pcClipboard(): Promise<Attachment> {
  const c = await api.get<ClipboardContent>('/clipboard');
  if (c.kind === 'image') return { id: uid(), kind: 'image', name: 'PC clipboard', data: c.image, thumb: await thumbOf(c.image).catch(() => c.image) };
  if (c.kind !== 'text' || !c.text.trim()) throw new Error('The PC clipboard is empty.');
  const t = c.text.trim();
  const first = t.split('\n')[0].slice(0, 48);
  const summary = t.length > 60 ? `${t.length.toLocaleString()} characters · “${first}…”` : `“${t}”`;
  return ctxAtt('clipboard', 'PC clipboard', summary, c.truncated ? `${t}\n… (the PC cut this clip short)` : t);
}

// ---------------------------------------------------------------- a file

const TEXT_EXT =
  /^(txt|md|markdown|log|json|jsonc|toml|ya?ml|csv|tsv|ini|cfg|conf|config|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|svelte|vue|py|rs|go|java|kt|c|h|cpp|hpp|cs|rb|php|sh|bash|zsh|ps1|psm1|bat|cmd|reg|sql|env|gitignore|gitconfig|wslconfig|bashrc|editorconfig|properties|srt|vtt|nfo|tex)$/;
const IMAGE_EXT = /^(jpe?g|png|webp|gif|bmp|heic|heif)$/;

export const isTextFile = (e: FileEntry) => e.kind === 'file' && (!!e.mime?.startsWith('text/') || TEXT_EXT.test(e.ext ?? '') || /json|xml|yaml|toml|javascript/.test(e.mime ?? ''));
export const isImageFile = (e: FileEntry) => e.kind === 'file' && (!!e.mime?.startsWith('image/') || IMAGE_EXT.test(e.ext ?? ''));
export const canAttachFile = (e: FileEntry) => isTextFile(e) || isImageFile(e);

const blobToDataUrl = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('That file couldn’t be read.'));
    r.readAsDataURL(b);
  });

export async function pcFile(e: FileEntry, signal?: AbortSignal): Promise<Attachment> {
  if (isImageFile(e)) {
    const r = await api.get<Response>('/files/thumb', { query: { path: e.path, size: 1024 }, raw: true, signal });
    const data = await blobToDataUrl(await r.blob());
    return { id: uid(), kind: 'image', name: e.name, data, thumb: await thumbOf(data).catch(() => data) };
  }
  if (!isTextFile(e)) throw new Error(`${e.name} isn’t a text file, so the assistant can’t read it.`);
  // only the first ~24 KB: plenty for CTX_MAX characters
  const r = await api.get<Response>('/files/download', { query: { path: e.path }, raw: true, headers: { Range: 'bytes=0-24575' }, signal, timeoutMs: 30_000 });
  const raw = await r.text();
  if (raw.includes('\u0000')) throw new Error(`${e.name} looks like a binary file.`);
  const partial = (e.size ?? 0) > raw.length;
  const { text, cut } = cap(raw);
  const size = e.size != null ? bytes(e.size) : '';
  const summary = [size, cut || partial ? `first ${Math.round(text.length / 100) / 10}k characters` : `${raw.split('\n').length} lines`].filter(Boolean).join(' · ');
  return { id: uid(), kind: 'context', name: e.name, ctx: { type: 'file', summary, text: `${e.path}\n\n${text}` } };
}
