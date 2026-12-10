<!--
  Setup card for phone-side triggers (leave/arrive home, phone battery, Focus). The phone tells the PC through a
  one-time iOS Shortcuts automation that POSTs to the PC's phone webhook; the agent re-publishes it on the hub
  topic `phone`, which the automation's event trigger listens to.
  GET /automations/hooks/phone → { url } (backend gap: mocked until the agent ships the endpoint).
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';

  interface Props {
    /** location | battery | focus */
    source: string;
    /** the event text the trigger matches ("left home", "below 20%", "Work on") */
    event: string;
  }
  let { source, event }: Props = $props();

  let url = $state<string | null>(null);
  let failed = $state(false);

  $effect(() => {
    let live = true;
    api
      .get<{ url: string }>('/automations/hooks/phone')
      .then((r) => live && (url = r.url))
      .catch(() => live && (failed = true));
    return () => (live = false);
  });

  const body = $derived(JSON.stringify({ source, event }));

  const steps = $derived.by(() => {
    if (source === 'battery') {
      const pct = /(\d+)\s*%/.exec(event)?.[1] ?? '20';
      return [`Open Shortcuts › Automation › New Automation › Battery Level.`, `Choose “Falls Below ${pct}%” and Run Immediately.`];
    }
    if (source === 'focus') {
      const m = /^(.*?)\s+(on|off)$/i.exec(event);
      return [`Open Shortcuts › Automation › New Automation › Focus.`, `Pick ${m?.[1] || 'a Focus'}, choose “When Turning ${m?.[2]?.toLowerCase() === 'off' ? 'Off' : 'On'}” and Run Immediately.`];
    }
    const arrive = /arriv/i.test(event);
    return [`Open Shortcuts › Automation › New Automation › ${arrive ? 'Arrive' : 'Leave'}.`, `Choose your Home location and Run Immediately.`];
  });

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      haptic('success');
      toast.show(`${what} copied`, { icon: 'copy' });
    } catch {
      haptic('error');
      toast.warning('Couldn’t copy');
    }
  }
</script>

<div class="ph">
  <div class="ph-h"><Icon name="phone" size={15} stroke={2.2} /> Set up on your iPhone</div>
  {#if failed}
    <p class="ph-note"><Icon name="info" size={13} stroke={2.2} /> This PC can’t receive phone events yet. It needs an AlwaysOn agent update.</p>
  {:else}
    <ol>
      {#each steps as s, i (i)}<li>{s}</li>{/each}
      <li>Add “Get Contents of URL” with this URL, Method POST, Request Body JSON:</li>
    </ol>
    <div class="ph-row">
      {#if url}
        <code class="ph-code">{url}</code>
        <button type="button" class="ph-copy" aria-label="Copy webhook URL" onclick={() => copy(url!, 'URL')}><Icon name="copy" size={16} stroke={2} /></button>
      {:else}
        <Skeleton w="100%" h={20} />
      {/if}
    </div>
    <div class="ph-row">
      <code class="ph-code">{body}</code>
      <button type="button" class="ph-copy" aria-label="Copy request body" onclick={() => copy(body, 'Body')}><Icon name="copy" size={16} stroke={2} /></button>
    </div>
  {/if}
</div>

<style>
  .ph {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-3);
    border-radius: var(--r-control);
    background: var(--fill-3);
  }
  .ph-h {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .ph-h :global(svg) {
    color: var(--label-3);
  }
  ol {
    margin: 0;
    padding-left: 1.3em;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .ph-row {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 44px;
    padding-left: var(--sp-3);
    border-radius: var(--r-sm);
    background: var(--fill-3);
  }
  .ph-code {
    flex: 1;
    min-width: 0;
    font-family: var(--font-mono);
    font-size: 13px;
    color: var(--label);
    overflow-wrap: anywhere;
    padding: var(--sp-2) 0;
  }
  .ph-copy {
    width: 44px;
    height: 44px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border: 0;
    background: none;
    color: var(--accent);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .ph-copy:active {
    opacity: 0.5;
  }
  .ph-note {
    margin: 0;
    display: flex;
    gap: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .ph-note :global(svg) {
    color: var(--warn);
    flex-shrink: 0;
    margin-top: 2px;
  }
</style>
