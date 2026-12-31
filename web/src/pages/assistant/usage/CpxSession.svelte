<script lang="ts">
  import { onMount } from 'svelte';
  import type { Terminal } from '@xterm/xterm';
  import '@xterm/xterm/css/xterm.css';
  import { api, getTarget, wsUrl } from '$lib/core/api';
  import { dashboardKeys, navigation, swapKeys, type Action } from './cpx';

  let { action, requested, publicKey }: { action: Action; requested: string; publicKey: string } = $props();
  const tui = $derived(['dashboard','swap','new'].includes(action));
  const prompt = $derived(['unlock','password','test_login'].includes(action));
  const results: Record<string, string> = {
    launch_failed: 'Couldn’t start CPX. Check its installation on this computer.',
    failed: 'CPX reported an error.', busy: 'Another CPX session is running.',
    expired: 'Session closed after 15 minutes without input.',
    input_failed: 'CPX stopped accepting input.', done: 'CPX finished.',
  };

  let term: Terminal | undefined;
  let socket: WebSocket | undefined;
  let host = $state<HTMLDivElement>()!;
  let width = $state(0);
  let size = $state({ width: 0, height: 0 });
  let zoom = $state(false);
  const scale = $derived(zoom || !size.width ? 1 : Math.min(1, width / size.width));
  let status = $state('Connecting…');
  let ended = $state(false);
  let ready = $state(false);
  let text = $state('');
  let value = $state('');
  let selected = $state('');
  let deviceCode = $state('');
  let canSubmit = $state(false);
  let more = $state(false);
  let copied = $state(false);

  function send(data: string) {
    if (socket?.readyState === WebSocket.OPEN && !ended) socket.send(data);
  }

  function inspectScreen() {
    if (!term || ended) return;
    const buffer = term.buffer.active;
    const screen = Array.from({ length: term.rows }, (_, i) => buffer.getLine(buffer.viewportY+i)?.translateToString(true) ?? '').join('\n');
    selected = screen.match(/│\s*Email\s+([^\s│]+@[^\s│]+)/)?.[1] ?? '';
    const nextCode = screen.match(/One-time device code:\s*([A-Z0-9-]{6,20})\b/i)?.[1] ?? '';
    if (nextCode !== deviceCode) copied = false;
    deviceCode = nextCode;
    ready = true;
  }

  function submit() {
    if (prompt) {
      if (!canSubmit) return;
      send(value + '\r');
      canSubmit = false;
    } else if (value) {
      term?.paste(value);
    }
    value = '';
  }

  function finish(message: string) {
    ended = true;
    status = message;
    value = deviceCode = selected = '';
  }

  onMount(() => {
    const target = getTarget();
    const decoder = new TextDecoder();
    let disposed = false;
    async function start() {
      if (tui) {
        const { Terminal } = await import('@xterm/xterm');
        if (disposed) return;
        term = new Terminal({
          cols: 84, rows: 36, scrollback: 0, fontSize: 14, fontFamily: 'Menlo, Consolas, monospace',
          theme: { background: '#0b111b' }, allowProposedApi: false,
        });
        term.open(host);
        const screen = host.querySelector<HTMLElement>('.xterm-screen')!;
        size = { width: screen.offsetWidth, height: screen.offsetHeight };
        term.onData(send);
        term.attachCustomKeyEventHandler((event) => {
          if (event.key === 'Escape' || event.key === 'Tab') event.stopPropagation();
          return true;
        });
      }
      if (target !== getTarget()) return finish('Computer changed. Reopen CPX.');
      const { ticket } = await api.post<{ticket: string}>('/usage/cpx',
        action === 'pair' ? { action, public_key: publicKey } : { action }, { retries: 0 });
      if (disposed) return;
      if (!ticket || target !== getTarget()) return finish('Reopen CPX on the selected computer.');
      const ws = socket = new WebSocket(wsUrl('/usage/cpx/session', undefined, target));
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => { send(ticket); status = 'Running CPX…'; };
      ws.onmessage = ({ data }) => {
        if (disposed) return;
        if (typeof data === 'string') {
          finish(results[data] ?? 'Session closed.');
        } else if (term) {
          status = 'Connected';
          term.write(new Uint8Array(data), inspectScreen);
        } else {
          text = (text + decoder.decode(data, {stream:true})).slice(-65536).replace(/\r/g,'');
          canSubmit = prompt && /[:?]\s*$/.test(text);
        }
      };
      ws.onclose = () => {
        if (!disposed && !ended) finish('Connection lost. Check the result on the computer before retrying.');
      };
    }
    start().catch(e => finish(e instanceof Error ? e.message : 'Couldn’t connect to CPX.'));
    return () => {
      disposed = true;
      socket?.close();
      term?.dispose();
      value = text = deviceCode = selected = '';
    };
  });
</script>

<div class="line">
  <span role="status">{status}</span>
  {#if tui}<button onclick={() => zoom = !zoom}>{zoom ? 'Fit screen' : 'Zoom in'}</button>{/if}
</div>
{#if tui}
  {#if requested}<p>Choose the account matching {requested}.</p>{/if}
  <div class="view" class:zoom bind:clientWidth={width} style:height="{Math.ceil(size.height * scale)}px">
    <div class="terminal" bind:this={host} style:width="{size.width || 756}px" style:transform="scale({scale})"></div>
  </div>
  {#if ready && !ended}
    {#if deviceCode}
      <div class="line">
        <button onclick={async () => { try { await navigator.clipboard.writeText(deviceCode); copied = true; } catch { copied = false; } }}>
          {copied ? 'Copied' : 'Copy'} {deviceCode}
        </button>
        <a href="https://auth.openai.com/codex/device" target="_blank" rel="noreferrer">Sign in at OpenAI</a>
      </div>
    {:else if action === 'swap'}
      <div class="line">
        <strong>{selected || 'Selected account'}</strong>
        <button class="device" onclick={() => send('d')}>Device sign-in</button>
      </div>
    {/if}
    <div class="keys">
      {#each navigation as [label, key]}<button onclick={() => send(key)}>{label}</button>{/each}
    </div>
    {#if action !== 'new'}
      <div class="choices">
        {#each (action === 'swap' ? swapKeys : dashboardKeys).slice(0, more ? undefined : 3) as [label, key]}
          <button class:local={action === 'swap'} onclick={() => send(key)}>{label}</button>
        {/each}
        <button onclick={() => more = !more}>{more ? 'Fewer keys' : 'More keys'}</button>
      </div>
    {/if}
  {/if}
{:else if text}
  <pre>{text}</pre>
{/if}

{#if !ended && ((tui && ready) || canSubmit)}
  <form onsubmit={(event) => { event.preventDefault(); submit(); }}>
    <input type="password" maxlength="2048" autocomplete="off" autocapitalize="off" spellcheck="false"
      placeholder={prompt ? 'Enter response' : 'Type or paste into selected field'} aria-label="Private input" bind:value />
    <button type="submit">{prompt ? 'Submit' : 'Insert'}</button>
  </form>
{/if}
{#if !ended}
  <p>Keep this sheet open until CPX finishes. Closing it stops the session. Changes already saved will remain.</p>
{/if}

<style>
  .line, form { display:flex; align-items:center; justify-content:space-between; gap:8px; }
  .line, p { font-size:var(--fs-footnote); color:var(--label-2); line-height:1.45; }
  .view { overflow:auto; border-radius:10px; background:#0b111b; max-height:52dvh; }
  .terminal { transform-origin:top left; }
  .view:not(.zoom) { overflow-x:hidden; }
  .terminal :global(textarea) { font-size:16px; }
  button, a { color:var(--accent); font-size:var(--fs-subhead); font-weight:var(--w-semibold); min-height:40px; }
  a { display:flex; align-items:center; }
  .keys, .choices { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:6px; }
  .choices { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .keys button, .choices button { background:var(--fill-2); border-radius:10px; }
  .keys button { color:var(--label); }
  .device { flex:none; padding:0 12px; color:var(--on-accent); background:var(--accent); border-radius:12px; }
  strong { color:var(--label); }
  .choices button:first-child:not(.local) { color:var(--on-accent); background:var(--accent); }
  strong, pre { overflow-wrap:anywhere; user-select:text; -webkit-user-select:text; font-size:var(--fs-subhead); }
  pre { white-space:pre-wrap; background:var(--fill-2); border-radius:12px; padding:14px; margin:0; line-height:1.6; }
  input { flex:1; min-width:0; border-radius:10px; background:var(--fill-2); padding:12px; font-size:16px; }
</style>
