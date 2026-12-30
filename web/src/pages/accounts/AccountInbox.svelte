<script lang="ts">
  import { onMount } from 'svelte';
  import DOMPurify from 'dompurify';
  import { api } from '$lib/core/api';
  import Button from '$lib/ui/Button.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';

  type Message = {
    id: string;
    subject?: string;
    from?: string | { name?: string; address?: string };
    received_at?: string;
    html?: string;
    text?: string;
    verification_link?: string;
  };
  let { service, email }: { service: string; email: string } = $props();
  let rows = $state<Message[]>([]);
  let message = $state<Message | null>(null);
  let open = $state(false);
  let images = $state(false);
  let busy = $state(false);
  let warning = $state('');
  let error = $state('');
  let request = 0;

  function sender(m: Message) {
    return typeof m.from === 'string' ? m.from : m.from?.name || m.from?.address || 'Unknown sender';
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    warning = '';
    try {
      const data = await api.get<{messages: Message[]; complete: boolean}>(`/${service}/inbox`, {
        query: { email }, timeoutMs: 60000, retries: 0
      });
      rows = data.messages;
      if (!data.complete) warning = 'Showing saved messages. Some mail could not be synced.';
    } catch {
      warning = 'Could not refresh this inbox. Try again.';
    } finally {
      busy = false;
    }
  }

  async function view(row: Message) {
    const current = ++request;
    message = null;
    error = '';
    images = false;
    open = true;
    try {
      const detail = await api.get<Message>(`/${service}/inbox`, { query: {email, id: row.id} });
      if (current === request) message = detail;
    } catch {
      if (current === request) error = 'Could not open this message. Refresh the inbox and try again.';
    }
  }

  function documentFor(html: string, loadImages: boolean) {
    const body = DOMPurify.sanitize(html, {
      USE_PROFILES: {html: true}, RETURN_DOM: true,
      FORBID_TAGS: ['form','input','button','textarea','select','video','audio','source','base','meta','link'],
      FORBID_ATTR: ['srcset','ping','download','autofocus']
    });
    if (!body) return 'Unable to display this email.';
    for (const link of body.querySelectorAll('a')) {
      if (!/^https?:\/\//i.test(link.getAttribute('href') ?? '')) link.removeAttribute('href');
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    const policy = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; img-src data:" + (loadImages ? ' https:' : '');
    return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}">
      <meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width">
      <style>body{font:16px/1.45 system-ui;overflow-wrap:anywhere;margin:12px;color:#222;background:#fff}
      img,table,div{max-width:100%!important}img{height:auto!important}pre{white-space:pre-wrap}</style>
      </head><body>${body.innerHTML}</body></html>`;
  }
  onMount(() => { void refresh(); });
</script>

<div class="inbox">
  <div class="heading">
    <strong>Inbox · {rows.length}</strong>
    <Button size="sm" variant="tinted" label="Refresh" icon="refresh" loading={busy} disabled={busy} onclick={refresh} />
  </div>
  {#if warning}<p role="status">{warning}</p>{/if}
  {#each rows as row (row.id)}
    <button class="message" onclick={() => view(row)}>
      <strong>{row.subject || '(No subject)'}</strong>
      <span>{sender(row)} {row.received_at ? '· ' + new Date(row.received_at).toLocaleString() : ''}</span>
    </button>
  {:else}
    {#if !warning}<p>{busy ? 'Checking for messages…' : 'No messages yet'}</p>{/if}
  {/each}
</div>

<Sheet bind:open title="Message" subtitle={email} detents={['large']} onclose={() => { request++; message = null; }}>
  {#if message}
    <div class="summary">
      <strong>{message.subject || '(No subject)'}</strong>
      <span>{sender(message)} {message.received_at ? '· ' + new Date(message.received_at).toLocaleString() : ''}</span>
      {#if message.verification_link?.startsWith('https://')}
        <a href={message.verification_link} target="_blank" rel="noopener noreferrer">Open verification link ↗</a>
      {/if}
      {#if message.html && !images}
        <Button size="sm" variant="tinted" label="Load remote images" onclick={() => images = true} />
      {/if}
    </div>
    {#if message.html}
      <iframe title="Email content" sandbox="allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" srcdoc={documentFor(message.html, images)}></iframe>
    {:else}
      <pre>{message.text || 'This message has no readable body.'}</pre>
    {/if}
  {:else}
    <p>{error || 'Opening message…'}</p>
  {/if}
</Sheet>

<style>
  .inbox { padding: 4px 16px 10px; }
  .heading { display: flex; justify-content: space-between; align-items: center; padding: 8px 0; }
  .message, .summary { display: grid; gap: 6px; text-align: left; padding: 14px 0; overflow-wrap: anywhere; }
  .message { width: 100%; color: var(--label); font: inherit; background: transparent; border: 0; border-top: 1px solid var(--separator); }
  .message:active { background: var(--fill-1); }
  .summary { justify-items: start; }
  span, p { color: var(--label-2); font-size: var(--fs-subhead); }
  a { color: var(--accent); padding: 8px 0; }
  iframe { width: 100%; height: 62dvh; background: white; border: none; border-radius: 10px; }
  pre { white-space: pre-wrap; font: inherit; overflow-wrap: anywhere; }
</style>
