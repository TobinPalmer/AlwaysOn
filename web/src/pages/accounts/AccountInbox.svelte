<script lang="ts">
  import { onMount } from 'svelte';
  import { getLayer } from '$lib/router/layer';
  import { toast } from '$lib/core/toast.svelte.js';
  import ActionSheet from '../monitor/processes/ActionSheet.svelte';
  import { copyText } from '../monitor/util';
  import { copyAccountField } from './accountApi';
  import { emailCode, holdLink, prepareMail, senderKey, type MailLink, type Message } from './mailLinks';
  import { api } from '$lib/core/api';
  import Button from '$lib/ui/Button.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';

  let { service, email, waiting = false, verified = false, onSignIn, onVerification }: {
    service: string; email: string; waiting?: boolean; verified?: boolean;
    onSignIn?: (email: string, messageId: string) => void;
    onVerification?: (email: string, id: string, manual: boolean) => void;
  } = $props();
  const layer = getLayer();
  type Verification = { id: string; href: string; received_at?: string };
  let verification = $state<Verification | null>(null);
  function isVerification(href: string) {
    return service === 'coffeebean' && /^https:\/\/(?:www\.)?coffeebeanrewards\.com\/verify\//i.test(href);
  }
  function received(value?: string) {
    if (!value) return '';
    const date = new Date(value);
    const time = date.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });
    return date.toDateString() === new Date().toDateString() ? time : date.toLocaleDateString([], {month:'short', day:'numeric'}) + ' · ' + time;
  }
  let attempts = $state(0);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  let rows = $state<Message[]>([]);
  let latestCode = $state<{ value: string; row: Message }>();
  const codes = new Map<string, string | undefined>();

  async function findCode(messages: Message[]) {
    // Messages are newest first. Body reads come from the agent’s local archive.
    const time = (row: Message) => Date.parse(row.received_at ?? '') || 0;
    for (const row of [...messages].sort((a, b) => time(b) - time(a))) {
      if (stopped) return;
      if (!codes.has(row.id)) {
        try {
          const code = emailCode(row) ?? emailCode({ ...row, ...await detail(row.id) });
          codes.set(row.id, code);
        } catch { continue; }
      }
      const value = codes.get(row.id);
      if (value) return { value, row };
    }
  }

  let message = $state<Message | null>(null);
  let open = $state(false);
  let menu = $state(false);
  let target = $state<{ link: MailLink; sender: string }>();
  let rules = $state<{ sender: string; pattern: string }[]>([]);
  let indexed = $state<Record<string, MailLink[]>>({});
  let prepared = $derived(message ? prepareMail(message) : null);
  let frame = $state<HTMLIFrameElement>();
  let frameVersion = $state(0);
  const storageKey = () => 'ao.mailLinks.' + service;
  const matches = (sender: string, link: MailLink) =>
    rules.some(rule => rule.sender === sender && rule.pattern === link.pattern);
  let highlighted = $derived(target && matches(target.sender, target.link));

  function show(link: MailLink, row: Message) {
    target = {link, sender: senderKey(row)};
    menu = true;
  }

  async function copy() {
    if (!target) return;
    if (await copyText(target.link.href)) toast.success('Link copied');
    else toast.error('Could not copy link');
  }

  function toggle() {
    if (!target) return;
    const {sender, link} = target;
    const removing = highlighted;
    rules = removing
      ? rules.filter(r => r.sender !== sender || r.pattern !== link.pattern)
      : [...rules, { sender, pattern: link.pattern }];
    try { localStorage.setItem(storageKey(), JSON.stringify(rules)); }
    catch { toast.error('This selection will only last while the inbox is open.'); return; }
    toast.success(removing ? 'Highlight removed' : 'Similar links will appear in the inbox');
  }

  async function detail(id: string) {
    return api.get<Message>(`/${service}/inbox`, { query: { email, id }, signal: controller.signal });
  }

  // Only inspect previously unread bodies from senders with saved shortcuts.
  // The agent serves these reads from its local archive.
  $effect(() => {
    const pending = rows.filter(r => !indexed[r.id] && rules.some(rule => rule.sender === senderKey(r)));
    if (!pending.length) return;
    let stopped = false;
    void (async () => {
      const found: Record<string, MailLink[]> = {};
      for (const row of pending) {
        if (stopped) return;
        try { found[row.id] = prepareMail(await detail(row.id)).links; }
        catch { /* A later refresh can retry this message. */ }
      }
      if (!stopped && Object.keys(found).length) indexed = {...indexed, ...found};
    })();
    return () => { stopped = true; };
  });

  $effect(() => {
    if (!frameVersion || !message || !prepared) return;
    const doc = frame?.contentDocument;
    if (!doc) return;
    const row = message;
    const handlers: ReturnType<typeof holdLink>[] = [];
    for (const el of doc.querySelectorAll('a[data-mail-index],area[data-mail-index]')) {
      const link = prepared.links[Number(el.getAttribute('data-mail-index'))];
      if (!link || el.getAttribute('href') !== link.href) continue;
      el.toggleAttribute('data-selected', matches(senderKey(row), link));
      if (isVerification(link.href)) {
        const open = (event: Event) => {
          event.preventDefault();
          onVerification?.(email, row.id, true);
        };
        el.addEventListener('click', open);
        handlers.push({ destroy: () => el.removeEventListener('click', open) });
      }
      handlers.push(holdLink(el, () => show(link, row)));
    }
    return () => handlers.forEach(handler => handler.destroy());
  });
  let busy = $state(false);
  let warning = $state('');
  let error = $state('');
  let request = 0;

  // A slow Android boot can outlast the initial inbox checks. Start a fresh
  // interval when the user fills in the app's email field.
  export function watchForSignIn() {
    if (!onSignIn || stopped) return;
    attempts = 0;
    void refresh();
  }

  function sender(m: Message) {
    return typeof m.from === 'string' ? m.from : m.from?.name || m.from?.address || 'Unknown sender';
  }

  async function refresh() {
    if (busy || stopped) return;
    let ready = false;
    clearTimeout(timer);
    busy = true;
    warning = '';
    try {
      const data = await api.get<{messages: Message[]; complete: boolean; verification?: Verification; sign_in_id?: string}>(`/${service}/inbox`, {
        query: { email }, signal: controller.signal, timeoutMs: 60000, retries: 0
      });
      if (stopped) return;
      rows = data.messages;
      if (service === 'insomnia') latestCode = await findCode(rows);
      ready = !!(onSignIn && data.complete && data.sign_in_id);
      onSignIn?.(email, data.complete ? data.sign_in_id ?? '' : '');
      verification = service === 'coffeebean' ? data.verification ?? null : null;
      if (verification) onVerification?.(email, verification.id, false);
      if (!data.complete) warning = 'Showing saved messages. Some mail could not be synced.';
    } catch {
      warning = 'Could not refresh this inbox. Try again.';
    } finally {
      busy = false;
      if (waiting && !verification && !ready && !stopped && attempts++ < (onVerification ? 60 : onSignIn ? 30 : 12)) {
        timer = setTimeout(() => {
          if (!document.hidden && layer?.active !== false) void refresh();
        }, onVerification ? 2000 : onSignIn ? 3000 : 5000);
      }
    }
  }

  async function view(row: Message) {
    const current = ++request;
    message = null;
    error = '';

    open = true;
    try {
      const body = await detail(row.id);
      if (current === request) {
        message = body;
        indexed[row.id] = prepared?.links ?? [];
      }
    } catch {
      if (current === request) error = 'Could not open this message. Refresh the inbox and try again.';
    }
  }

  onMount(() => {
    const resume = () => {
      if (document.hidden || layer?.active === false) return;
      if (onSignIn) watchForSignIn();
      else if (service === 'insomnia' || (onVerification && waiting)) {
        attempts = 0;
        void refresh();
      }
    };
    if (onSignIn || onVerification || service === 'insomnia') document.addEventListener('visibilitychange', resume);
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey()) || '[]');
      if (Array.isArray(saved)) rules = saved.filter(r => typeof r?.sender === 'string' && typeof r?.pattern === 'string');
    } catch { /* Start with no saved shortcuts. */ }
    void refresh();
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', resume);
      controller.abort();
      clearTimeout(timer);
    };
  });
</script>

{#snippet shortcut(link: MailLink, row: Message)}
  {#if isVerification(link.href)}
    {#if !verified}
      <button class="shortcut" onclick={() => onVerification?.(email, row.id, true)}>Verify on Android</button>
    {/if}
  {:else}
  <a class="shortcut" href={link.href} target="_blank" rel="noopener noreferrer"
    title={link.host} use:holdLink={() => show(link, row)}>
    {link.label} ↗
  </a>
  {/if}
{/snippet}

<div class="inbox">
  {#if latestCode && !verified}
    {@const { value, row } = latestCode}
    <div class="code" aria-live="polite">
      <div>
        <span>Latest email code</span>
        <strong>{value}</strong>

      </div>
      <Button size="sm" variant="tinted" icon="copy" label="Copy code" onclick={() => copyAccountField('code', value)} />
    </div>
  {/if}
  <div class="heading">
    <strong>Inbox · {rows.length}</strong>
    <Button size="sm" variant="tinted" label="Refresh" icon="refresh" loading={busy} disabled={busy} onclick={refresh} />
  </div>
  {#if waiting && service === 'insomnia' && !latestCode && !warning}
    <p role="status">{attempts <= 12 ? 'Checking for an email code…' : 'No code yet. Tap Refresh to check again.'}</p>
  {/if}
  {#if verification && !verified}
    <button class="verify" onclick={() => verification && onVerification?.(email, verification.id, true)}>
      Verify your email on Android
    </button>
  {:else if waiting && !warning && service === 'coffeebean'}
    <p role="status">Waiting for the verification email. Tap Refresh to check again.</p>
  {/if}
  {#if warning}<p role="status">{warning}</p>{/if}
  {#each rows as row (row.id)}
    <button class="message" onclick={() => view(row)}>
      <strong>{row.subject || '(No subject)'}</strong>
      <span>{sender(row)}</span><time>{received(row.received_at)}</time>
    </button>
    {#each (indexed[row.id] ?? []).filter(link => matches(senderKey(row), link)) as link (link.href)}
      {@render shortcut(link, row)}
    {/each}
  {:else}
    {#if !warning && (!waiting || service === 'saltstraw')}<p>{busy ? 'Checking for messages…' : 'No messages yet'}</p>{/if}
  {/each}
</div>

<Sheet bind:open title="Message" subtitle={email} detents={['large']} onclose={() => { request++; message = null; }}>
  {#if message}
    <div class="summary">
      <strong>{message.subject || '(No subject)'}</strong>
      <span>{sender(message)} {message.received_at ? '· ' + new Date(message.received_at).toLocaleString() : ''}</span>
      {#each prepared?.links ?? [] as link (link.href)}
        {#if matches(senderKey(message), link) || link.href === message.verification_link}
          {@render shortcut(link, message)}
        {/if}
      {/each}
      {#if prepared?.links.length}<span>Hold a link to copy it or highlight similar links.</span>{/if}
    </div>
    {#if prepared}
      <iframe bind:this={frame} onload={() => frameVersion++} title="Email content"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerpolicy="no-referrer" srcdoc={prepared.html}></iframe>
    {/if}
  {:else}
    <p>{error || 'Opening message…'}</p>
  {/if}
</Sheet>

<ActionSheet bind:open={menu} title={target?.link.host} choices={[
  {label: 'Copy link', icon: 'copy', run: copy},
  {label: highlighted ? 'Stop highlighting similar links' : 'Highlight similar links', run: toggle}
]} />

<style>
  .code { display:flex; align-items:center; justify-content:space-between; gap:8px; background:color-mix(in srgb, var(--accent) 10%, var(--surface)); border-radius:var(--r-control); padding:12px; margin:10px 0 4px; }
  .code div { min-width:0; display:grid; gap:4px; overflow-wrap:anywhere; }
  .code strong { font-size:var(--fs-title2); letter-spacing:.16em; font-variant-numeric:tabular-nums; }
  .code span { font-size:var(--fs-footnote); }
  .inbox { padding: 4px 16px 10px; }
  .heading { display: flex; justify-content: space-between; align-items: center; padding: 8px 0; }
  .message, .summary { display: grid; gap: 6px; text-align: left; padding: 14px 0; overflow-wrap: anywhere; }
  .message strong { grid-column:1/-1; font-size:var(--fs-subhead); font-weight:600; }
  .message span, time { font-size:var(--fs-footnote); color:var(--label-2); }
  .message { grid-template-columns:minmax(0,1fr) auto; width: 100%; color: var(--label); font: inherit; background: transparent; border: 0; border-top: 1px solid var(--separator); }
  .message:active { background: var(--fill-1); }
  .summary { justify-items: start; }
  span, p { color: var(--label-2); font-size: var(--fs-subhead); }
  .verify { width:100%; border:0; display:flex; gap:8px; align-items:center; justify-content:center; padding:14px; margin:0 0 10px; background:#ebdeff; color:#37165d; font-weight:650; border-radius:var(--r-control); text-decoration:none; }
  .shortcut { display: inline-block; padding: 10px 12px; margin: 0 6px 10px 0; background: #ffeb94; color: #392200; border-radius: 10px; font-weight: var(--w-semibold); overflow-wrap: anywhere; max-width: 100%; -webkit-touch-callout: none; }
  iframe { width: 100%; height: 62dvh; background: white; border: none; border-radius: 10px; }
</style>
