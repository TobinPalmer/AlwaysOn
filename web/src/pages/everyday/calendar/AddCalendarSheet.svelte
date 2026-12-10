<!--
  "Add Calendar…": pick a kind (iCal link / Google / Outlook) → paste the address (validated as you
  type; Google & Outlook get the steps to find their secret ICS address) → name + colour → Add.
  POST /calendar/sources (backend gap). An agent without it gets the config entry to paste on the PC.
-->
<script lang="ts">
  import { tick, untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ApiError } from '$lib/core/api';
  import Swatches from './Swatches.svelte';
  import { addSource, checkLink, freshColor, nameFor, tomlOf, unsupported, type CalSource, type Provider } from './sources';

  interface Props {
    open?: boolean;
    /** existing sources (names must be unique; colours pick a fresh one) */
    sources: CalSource[];
    /** colours sources show now */
    colors: (string | undefined)[];
    onadded: (s: CalSource | null) => void;
    /** open straight on one provider's link step (deep links) */
    start?: Kind | null;
  }
  type Kind = 'ics' | 'google' | 'outlook';
  let { open = $bindable(false), sources, colors, onadded, start = null }: Props = $props();

  let step = $state<'pick' | 'link' | 'manual'>('pick');
  let kind = $state<Kind>('ics');
  let url = $state('');
  let name = $state('');
  let color = $state('#0a84ff');
  let busy = $state(false);
  let serverError = $state<string | null>(null);
  let urlEl = $state<HTMLInputElement>();

  // reset each time the sheet opens
  $effect(() => {
    if (!open) return;
    untrack(() => {
      step = start ? 'link' : 'pick';
      if (start) kind = start;
      url = '';
      name = '';
      serverError = null;
      busy = false;
      color = freshColor(colors);
    });
  });

  const KINDS: Record<Kind, { title: string; sub: string; icon: 'link' | 'calendar' | 'briefcase'; tint: string; placeholder: string; help?: { open: string; openLabel: string; steps: string[] } }> = {
    ics: {
      title: 'iCal Link',
      sub: 'Any webcal:// or .ics address — iCloud, school, sports, holidays',
      icon: 'link',
      tint: '#8e8e93',
      placeholder: 'webcal://… or https://….ics',
    },
    google: {
      title: 'Google Calendar',
      sub: 'Uses your calendar’s secret iCal address',
      icon: 'calendar',
      tint: '#1a73e8',
      placeholder: 'https://calendar.google.com/calendar/ical/…/basic.ics',
      help: {
        open: 'https://calendar.google.com/calendar/r/settings',
        openLabel: 'Open Google Calendar Settings',
        steps: [
          'Open Google Calendar settings in a browser (desktop site).',
          'Under “Settings for my calendars”, choose the calendar, then “Integrate calendar”.',
          'Copy “Secret address in iCal format” and paste it below.',
        ],
      },
    },
    outlook: {
      title: 'Outlook',
      sub: 'Outlook.com or Microsoft 365, via a published ICS link',
      icon: 'briefcase',
      tint: '#0f6cbd',
      placeholder: 'https://outlook.office365.com/owa/calendar/…/calendar.ics',
      help: {
        open: 'https://outlook.office.com/calendar/options/calendar/SharedCalendars',
        openLabel: 'Open Outlook Calendar Settings',
        steps: [
          'In Outlook on the web, open Settings → Calendar → Shared calendars.',
          'Under “Publish a calendar”, choose the calendar and “Can view all details”, then Publish.',
          'Copy the ICS link (not the HTML one) and paste it below.',
        ],
      },
    },
  };
  const K = $derived(KINDS[kind]);

  const check = $derived(checkLink(url, kind as Provider));
  const autoName = $derived(check.ok || check.provider ? nameFor(check, url) : '');
  const finalName = $derived((name || autoName).trim());
  const dup = $derived(!!finalName && sources.some((s) => s.name.toLowerCase() === finalName.toLowerCase()));
  const ready = $derived(check.ok && !!finalName && !dup && !busy);

  async function choose(k: Kind) {
    kind = k;
    step = 'link';
    serverError = null;
    await tick();
    urlEl?.focus({ preventScroll: true });
  }

  async function paste() {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (!t) return void toast.show('The clipboard is empty');
      url = t;
      serverError = null;
      haptic('select');
    } catch {
      urlEl?.focus();
      toast.show('Long-press the field and tap Paste');
    }
  }

  async function add() {
    if (!ready || !check.url) return;
    busy = true;
    serverError = null;
    try {
      const r = await addSource({ name: finalName, url: check.url, color, provider: check.provider ?? 'ics' });
      haptic('success');
      const n = r?.source?.count;
      toast.success(`Added “${finalName}”`, { icon: 'calendar', detail: n != null ? `${n} event${n === 1 ? '' : 's'} synced` : 'Syncing through your PC' });
      open = false;
      onadded(r?.source ?? null);
    } catch (e) {
      haptic('error');
      if (unsupported(e)) step = 'manual';
      else serverError = e instanceof ApiError || e instanceof Error ? e.message : 'Couldn’t add that calendar.';
    } finally {
      busy = false;
    }
  }

  async function copyToml() {
    try {
      await navigator.clipboard.writeText(tomlOf({ name: finalName, url: check.url ?? url.trim(), color }));
      haptic('success');
      toast.success('Copied for your PC');
    } catch {
      toast.warning('Couldn’t access the clipboard');
    }
  }

  const title = $derived(step === 'pick' ? 'Add Calendar' : step === 'manual' ? 'Add on Your PC' : K.title);
  const tone = $derived(serverError ? 'bad' : check.tone);
  const msg = $derived(serverError ?? check.message);
</script>

<Sheet bind:open {title} detents={['large']}>
  {#snippet leading()}
    {#if step !== 'pick'}
      <Button variant="plain" size="sm" icon="chevron-left" onclick={() => (step = step === 'manual' ? 'link' : 'pick')}>Back</Button>
    {/if}
  {/snippet}

  {#if step === 'pick'}
    <ListGroup footer="AlwaysOn subscribes from your PC and checks for changes every 10 minutes. Subscribed calendars are read-only.">
      {#each Object.entries(KINDS) as [k, v] (k)}
        <ListRow title={v.title} subtitle={v.sub} icon={v.icon} iconColor={v.tint} chevron onclick={() => choose(k as Kind)} />
      {/each}
    </ListGroup>
  {:else if step === 'link'}
    {#if K.help}
      <div class="help surface">
        <ol>
          {#each K.help.steps as s, i (i)}
            <li><span class="n num">{i + 1}</span><span>{s}</span></li>
          {/each}
        </ol>
        <a class="open" href={K.help.open} target="_blank" rel="noopener">{K.help.openLabel}<Icon name="external" size={14} stroke={2.2} /></a>
        <p class="secret">
          <Icon name="lock" size={13} stroke={2.2} />
          <span>The secret address lets anyone who has it see your events. AlwaysOn keeps it on your PC only, and you can reset it in {K.title} at any time.</span>
        </p>
      </div>
    {/if}

    <p class="cap">Address</p>
    <div class="grp surface" class:bad={tone === 'bad'}>
      <label class="row">
        <span class="sr-only">Calendar address</span>
        <input
          bind:this={urlEl}
          type="url"
          inputmode="url"
          autocapitalize="off"
          autocomplete="off"
          spellcheck="false"
          enterkeyhint="done"
          placeholder={K.placeholder}
          bind:value={url}
          oninput={() => (serverError = null)}
          aria-invalid={tone === 'bad'}
          aria-describedby="ics-msg"
        />
        {#if url}
          <Pressable class="clr" label="Clear" haptic="tick" onclick={() => ((url = ''), urlEl?.focus())}><Icon name="close" size={14} stroke={2.6} /></Pressable>
        {:else}
          <Button size="sm" variant="tinted" icon="clipboard" onclick={paste}>Paste</Button>
        {/if}
      </label>
    </div>
    <p id="ics-msg" class="msg {tone ?? ''}" aria-live="polite">
      {#if msg}
        <Icon name={tone === 'bad' ? 'error' : tone === 'warn' ? 'warning' : 'check-circle'} size={14} stroke={2.2} />
        <span>{msg}</span>
      {/if}
    </p>

    <p class="cap">Name</p>
    <div class="grp surface" class:bad={dup}>
      <label class="row">
        <span class="dot" style="background:{color}" aria-hidden="true"></span>
        <span class="sr-only">Name</span>
        <input type="text" autocomplete="off" enterkeyhint="done" placeholder={autoName || 'Calendar name'} bind:value={name} />
      </label>
    </div>
    {#if dup}<p class="msg bad"><Icon name="error" size={14} stroke={2.2} /><span>You already have a calendar named “{finalName}”.</span></p>{/if}

    <p class="cap">Colour</p>
    <div class="grp surface"><Swatches value={color} onpick={(c) => (color = c)} /></div>

    <div class="go">
      <Button full size="lg" icon="plus" loading={busy} disabled={!ready} onclick={add}>{busy ? 'Checking the link…' : 'Add Calendar'}</Button>
    </div>
  {:else}
    <div class="manual surface">
      <span class="m-ic"><Icon name="desktop" size={26} stroke={1.8} /></span>
      <p class="m-t">Your PC can’t add calendars from the phone yet</p>
      <p class="m-s">Copy this entry and paste it into the <b>[calendar]</b> section of AlwaysOn’s config on your PC. It syncs within 10 minutes. Updating AlwaysOn on the PC enables adding from here.</p>
      <pre class="toml">{tomlOf({ name: finalName, url: (check.url ?? url.trim()).replace(/(private-)[0-9a-f]{6,}/i, '$1•••'), color })}</pre>
      <Button full icon="copy" onclick={copyToml}>Copy for Your PC</Button>
    </div>
  {/if}
</Sheet>

<style>
  .help {
    border-radius: var(--r-card);
    padding: 14px var(--card-pad) 12px;
    margin-bottom: var(--sp-6);
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  li {
    display: flex;
    gap: 12px;
    font-size: var(--fs-subhead);
    line-height: 1.35;
    color: var(--label);
  }
  .n {
    flex: none;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    color: var(--accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-bold);
  }
  .open {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    margin: 4px 0 0 34px;
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    text-decoration: none;
  }
  .open:active {
    opacity: 0.5;
  }
  .secret {
    display: flex;
    gap: 8px;
    padding-top: 10px;
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }
  .secret :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .cap {
    margin: 0 var(--sp-4) 7px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .grp {
    border-radius: var(--r-card);
    margin-bottom: var(--sp-5);
    overflow: hidden;
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .grp.bad {
    box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--bad) 70%, transparent);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 52px;
    padding: 4px 10px 4px var(--card-pad);
  }
  input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: 17px;
    padding: 8px 0;
    outline: none;
  }
  input:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
    border-radius: 6px;
  }
  input::placeholder {
    color: var(--label-3);
  }
  .row :global(.clr) {
    display: grid !important;
    place-items: center;
    width: 32px;
    height: 32px;
    margin-right: -2px;
    border-radius: 50%;
    color: var(--surface);
    background: var(--label-3);
    transform: scale(0.7);
  }
  .dot {
    flex: none;
    width: 12px;
    height: 12px;
    border-radius: 50%;
  }
  .msg {
    display: flex;
    gap: 6px;
    min-height: 18px;
    margin: -10px var(--sp-4) var(--sp-5);
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-3);
  }
  .msg :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .msg:empty {
    margin-bottom: 4px;
  }
  .msg.bad {
    color: var(--bad);
  }
  .msg.warn {
    color: var(--warn);
  }
  .msg.good {
    color: var(--good);
  }
  .go {
    margin-top: var(--sp-2);
  }
  .manual {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    padding: 22px var(--card-pad) var(--card-pad);
    border-radius: var(--r-card);
    text-align: center;
  }
  .m-ic {
    display: grid;
    color: var(--accent);
  }
  .m-t {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    text-wrap: balance;
  }
  .m-s {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .toml {
    align-self: stretch;
    margin: 4px 0 6px;
    padding: 12px;
    border-radius: 10px;
    background: var(--fill-2);
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: var(--fs-caption1);
    line-height: 1.5;
    text-align: left;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
