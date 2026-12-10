// One-shot AI description of a still (snapshot / clip poster) via /ai/vision, streamed so the caption
// types in. Returns the full text ('' on failure).
//   const text = await describe(blob, (t) => (draft = t), signal);

import { sse } from '$lib/core/sse';
import { blobToBase64 } from '../stream.svelte.js';

export const DESCRIBE_PROMPT = 'Describe this camera snapshot in one or two short sentences: who or what is there and what is happening.';

export async function describe(blob: Blob, onpartial: (text: string) => void, signal?: AbortSignal): Promise<string> {
  const body = { source: 'image', data_base64: await blobToBase64(blob), prompt: DESCRIBE_PROMPT };
  let text = '';
  for await (const ev of sse('/ai/vision', body, { signal })) {
    const j = ev.json as Record<string, unknown> | string | undefined;
    if (ev.event === 'delta') {
      const t = typeof j === 'string' ? j : ((j as { text?: string; delta?: string })?.text ?? (j as { delta?: string })?.delta);
      if (t) onpartial((text += t));
    } else if (ev.event === 'error') {
      throw new Error(((j as { error?: string })?.error as string) || ev.data || 'The assistant ran into a problem');
    } else if (ev.event === 'done') {
      const d = j as { text?: string } | undefined;
      if (!text && d?.text) onpartial((text = d.text));
      break;
    } else if (ev.event === 'message' && typeof ev.data === 'string' && ev.data) {
      const t = (j as { text?: string; answer?: string })?.text ?? (j as { answer?: string })?.answer ?? ev.data;
      onpartial((text += t));
    }
  }
  return text.trim();
}
