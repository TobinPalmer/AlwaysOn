// Phone ⇄ PC clipboard for remote control.
//   pasteFromPhone(): phone clipboard → POST /clipboard → Ctrl+V on the PC
//   copyFromPc():     Ctrl+C on the PC → GET /clipboard → phone clipboard
// iOS only allows clipboard writes inside the tap, so copyFromPc hands navigator.clipboard.write a
// ClipboardItem whose content is a promise (resolved once the PC answers).

import { api } from '$lib/core/api';
import type { ClipboardContent } from '$lib/types/desktop';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const canReadPhoneClipboard = () => typeof navigator !== 'undefined' && !!navigator.clipboard?.readText;

/** Returns the pasted text. Throws with a friendly message when the clipboard can't be read. */
export async function pasteFromPhone(sendKey: (key: string, mods: string[]) => void, text?: string): Promise<string> {
  let t = text;
  if (t == null) {
    try {
      t = await navigator.clipboard.readText();
    } catch {
      throw new Error('Allow clipboard access to paste from this phone');
    }
  }
  if (!t) throw new Error("There's nothing on this phone's clipboard");
  await api.post('/clipboard', { text: t });
  await wait(80);
  sendKey('v', ['ctrl']);
  return t;
}

/** Copies the PC's current selection to this phone. Returns the text. */
export async function copyFromPc(sendKey: (key: string, mods: string[]) => void): Promise<string> {
  const text = (async () => {
    sendKey('c', ['ctrl']);
    await wait(260);
    const c = await api.get<ClipboardContent>('/clipboard');
    if (c.kind === 'image') throw new Error("The PC copied an image — open Clipboard to save it");
    if (c.kind !== 'text' || !c.text) throw new Error('Nothing was copied on the PC — select some text first');
    return c.text;
  })();
  const clip = navigator.clipboard;
  if (typeof ClipboardItem !== 'undefined' && clip?.write) {
    try {
      await clip.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]);
      return await text;
    } catch (e) {
      // a PC-side failure surfaces as the write rejecting — report that, not a permission error
      const t = await text; // rethrows PC errors
      if (clip.writeText) {
        await clip.writeText(t);
        return t;
      }
      throw e;
    }
  }
  const t = await text;
  if (!clip?.writeText) throw new Error("This browser can't write to the clipboard");
  await clip.writeText(t);
  return t;
}
