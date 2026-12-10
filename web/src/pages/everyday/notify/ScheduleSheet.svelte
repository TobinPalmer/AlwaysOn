<!--
  "Send later" sheet: quick times (In 15 Minutes, In 1 Hour, Tonight, Tomorrow Morning) or your own
  time — typed the way you'd say it ("at 9", "friday 7pm", "every weekday at 8") or picked — with an
  optional repeat. The agent holds the job (`/notify/schedule`) so it fires even when this phone is
  off. The message is always shown as an editable preview: prefilled from the composer (or the
  scheduled item being edited), so a tweak doesn't mean closing the sheet. Opened on a scheduled item
  it edits it (Save · Send Now · Delete).
-->
<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { REPEATS, alignRepeat, fmtTime, fmtWhen, parseWhen, repeatLabel, type Repeat } from './when';

  interface Props {
    open: boolean;
    /** what kind of send this is, e.g. "Notification to Zephyrus" (header of the preview) */
    summary: string;
    tone: string;
    pcName: string;
    /** the message (bindable; prefilled by the page, editable here) */
    text?: string;
    /** notifications: an optional title above the message (bindable) */
    title?: string;
    titled?: boolean;
    /** placeholder for the message field */
    placeholder?: string;
    /** sent when the message is left empty (attention's "Over here!"); empty is then fine */
    fallback?: string;
    /** icon in the preview header */
    icon?: Snippet;
    /** attention alerts are loud: confirm with a hold */
    hold?: boolean;
    /** offer Once / Daily / Weekdays / Weekly */
    repeatable?: boolean;
    /** open on this time (natural-language chip, editing) */
    initial?: { at: number; repeat?: Repeat } | null;
    /** editing an existing scheduled send */
    editing?: boolean;
    onconfirm: (at: number, repeat: Repeat) => Promise<void> | void;
    onsendnow?: () => Promise<void> | void;
    ondelete?: () => Promise<void> | void;
  }
  let {
    open = $bindable(false),
    summary,
    tone,
    pcName,
    text = $bindable(''),
    title = $bindable(''),
    titled = false,
    placeholder = 'Message',
    fallback = '',
    icon,
    hold = false,
    repeatable = false,
    initial = null,
    editing = false,
    onconfirm,
    onsendnow,
    ondelete,
  }: Props = $props();

  const MIN = 60_000;
  const at = (base: Date, h: number, m = 0, addDays = 0) => {
    const d = new Date(base);
    d.setDate(d.getDate() + addDays);
    d.setHours(h, m, 0, 0);
    return d.getTime();
  };
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateVal = (t: number) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const timeVal = (t: number) => {
    const d = new Date(t);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  interface Preset {
    id: string;
    label: string;
    icon: IconName;
    at: number;
  }
  let now = $state(Date.now());
  const presets = $derived.by<Preset[]>(() => {
    const n = new Date(now);
    const tonight = at(n, 21);
    const out: Preset[] = [
      { id: '15m', label: 'In 15 Minutes', icon: 'clock', at: Math.ceil((now + 15 * MIN) / MIN) * MIN },
      { id: '1h', label: 'In 1 Hour', icon: 'clock', at: Math.ceil((now + 60 * MIN) / MIN) * MIN },
    ];
    if (tonight - now > 30 * MIN) out.push({ id: 'tonight', label: 'Tonight', icon: 'moon' as IconName, at: tonight });
    out.push({ id: 'morning', label: 'Tomorrow Morning', icon: 'sun', at: at(n, 8, 0, 1) });
    return out;
  });

  let pick = $state<string>('tonight');
  let date = $state('');
  let time = $state('21:00');
  let said = $state('');
  let repeat = $state<Repeat>('none');
  let busy = $state(false);

  // fresh state each time it opens
  $effect(() => {
    if (!open) return;
    untrack(() => {
      now = Date.now();
      said = '';
      const init = initial;
      repeat = init?.repeat ?? 'none';
      const t = init?.at ?? at(new Date(now), 21);
      date = dateVal(t);
      time = timeVal(t);
      if (init) pick = 'custom';
      else if (!presets.some((p) => p.id === pick) || pick === 'custom') pick = presets.some((p) => p.id === 'tonight') ? 'tonight' : presets[presets.length - 1].id;
    });
  });

  const parsed = $derived(said.trim() ? parseWhen(said, now) : null);
  function applySaid() {
    if (!parsed) return;
    date = dateVal(parsed.at);
    time = timeVal(parsed.at);
    if (parsed.repeat !== 'none') repeat = parsed.repeat;
  }

  const custom = $derived.by(() => {
    const [y, mo, d] = date.split('-').map(Number);
    const [h, m] = time.split(':').map(Number);
    if (![y, mo, d, h].every(Number.isFinite)) return null;
    return new Date(y, mo - 1, d, h, m || 0, 0, 0).getTime();
  });
  const chosen = $derived.by(() => {
    const t = pick === 'custom' ? custom : (presets.find((p) => p.id === pick) ?? presets[0])?.at ?? null;
    return t === null ? null : alignRepeat(t, repeat);
  });
  const past = $derived(chosen !== null && chosen <= now + 30_000);
  const empty = $derived(!text.trim() && !(titled && title.trim()) && !fallback);
  const ready = $derived(chosen !== null && !past && !empty);
  const when = $derived(chosen !== null ? fmtWhen(chosen, now).replace(/^Today at/, 'at') : '');
  const label = $derived(
    editing ? 'Save Changes' : chosen === null ? 'Schedule' : repeat !== 'none' ? `Send ${repeatLabel(repeat, chosen).replace(/^Every/, 'every')} at ${fmtTime(chosen)}` : `Send ${when}`,
  );

  async function confirm() {
    if (!ready || chosen === null || busy) return;
    busy = true;
    try {
      await onconfirm(chosen, repeat);
      open = false;
    } finally {
      busy = false;
    }
  }

  async function sendNow() {
    if (busy || empty) return;
    busy = true;
    try {
      await onsendnow?.();
      open = false;
    } finally {
      busy = false;
    }
  }

  async function del() {
    if (busy) return;
    busy = true;
    try {
      await ondelete?.();
      open = false;
    } finally {
      busy = false;
    }
  }

  function autosize(node: HTMLTextAreaElement, _v: string) {
    const fit = () => {
      node.style.height = 'auto';
      node.style.height = `${Math.min(node.scrollHeight, 132)}px`;
    };
    requestAnimationFrame(fit);
    return { update: () => requestAnimationFrame(fit) };
  }

  const ids = $derived([...presets.map((p) => p.id), 'custom']);
  function onKey(e: KeyboardEvent) {
    const d = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!d || (e.target as HTMLElement).closest('.cust')) return;
    e.preventDefault();
    const i = Math.max(0, ids.indexOf(pick));
    pick = ids[(i + d + ids.length) % ids.length];
    const box = e.currentTarget as HTMLElement;
    queueMicrotask(() => box.querySelector<HTMLElement>(`[data-id="${pick}"]`)?.focus());
  }
</script>

<Sheet bind:open title={editing ? 'Edit Scheduled' : 'Send Later'} subtitle="Your PC sends it — this phone can be off" detents={['auto']}>
  <div class="sch">
    <div class="msg surface" style="--tone:{tone}">
      <div class="mhd">
        <span class="wic" aria-hidden="true">{#if icon}{@render icon()}{:else}<Icon name="text" size={15} stroke={2.2} />{/if}</span>
        <span class="mlb t-footnote">{summary}</span>
      </div>
      {#if titled}
        <input class="min mtt" bind:value={title} placeholder="Title (optional)" aria-label="Title" maxlength="120" enterkeyhint="next" autocomplete="off" />
      {/if}
      <textarea
        class="min marea"
        bind:value={text}
        use:autosize={text}
        placeholder={fallback || placeholder}
        aria-label="Message"
        rows="1"
        maxlength="1000"
        enterkeyhint="done"
      ></textarea>
    </div>

    <!-- svelte-ignore a11y_interactive_supports_focus -->
    <div class="opts surface" role="listbox" aria-label="When" tabindex="-1" onkeydown={onKey}>
      {#each presets as p (p.id)}
        <Pressable class="opt" role="option" selected={pick === p.id} haptic={pick === p.id ? false : 'select'} feedback="highlight" onclick={() => (pick = p.id)}>
          <span class="row" data-id={p.id}>
            <span class="oic" aria-hidden="true"><Icon name={p.icon} size={18} stroke={2} /></span>
            <span class="olb">{p.label}</span>
            <span class="otm">{fmtTime(p.at)}</span>
            <span class="ock" aria-hidden="true">{#if pick === p.id}<Icon name="check" size={17} stroke={2.6} />{/if}</span>
          </span>
        </Pressable>
      {/each}
      <Pressable class="opt" role="option" selected={pick === 'custom'} haptic={pick === 'custom' ? false : 'select'} feedback="highlight" onclick={() => (pick = 'custom')}>
        <span class="row" data-id="custom">
          <span class="oic" aria-hidden="true"><Icon name="calendar" size={18} stroke={2} /></span>
          <span class="olb">Pick a Time</span>
          <span class="otm">{pick === 'custom' && custom !== null ? fmtWhen(custom, now) : ''}</span>
          <span class="ock" aria-hidden="true">{#if pick === 'custom'}<Icon name="check" size={17} stroke={2.6} />{/if}</span>
        </span>
      </Pressable>
      {#if pick === 'custom'}
        <div class="cust">
          <form class="say" onsubmit={(e) => (e.preventDefault(), applySaid())}>
            <input class="cin" bind:value={said} oninput={applySaid} placeholder="Type it: “at 9”, “Friday 7pm”" aria-label="When, in your words" enterkeyhint="done" autocomplete="off" />
          </form>
          {#if said.trim()}
            <p class="parsed t-footnote" class:miss={!parsed}>
              {parsed ? `${fmtWhen(parsed.at, now)}${parsed.repeat !== 'none' ? ` · ${repeatLabel(parsed.repeat, parsed.at)}` : ''}` : 'Try “in 20 min”, “at 9”, “tomorrow 7:30am”'}
            </p>
          {/if}
          <div class="pick">
            <input class="cin" type="date" bind:value={date} min={dateVal(now)} aria-label="Day" />
            <input class="cin" type="time" bind:value={time} aria-label="Time" />
          </div>
        </div>
      {/if}
    </div>

    {#if repeatable}
      <div class="rep">
        <span class="rlb t-footnote">Repeat</span>
        <Segmented size="sm" label="Repeat" value={repeat} options={REPEATS} onchange={(v) => (repeat = v as Repeat)} />
      </div>
    {/if}

    {#if past}
      <p class="warn t-footnote" role="alert">That time has already passed — pick a later one.</p>
    {:else if empty}
      <p class="hint t-footnote">Type a message to schedule it.</p>
    {/if}

    {#if hold && !editing}
      <HoldButton full tone="warn" icon="clock" label={label} holdingLabel="Keep holding…" disabled={!ready} busy={busy} onconfirm={confirm} />
    {:else}
      <Button full size="lg" icon={editing ? 'check' : 'clock'} loading={busy} disabled={!ready} class="go" onclick={confirm}>{label}</Button>
    {/if}
    {#if editing}
      <div class="edits">
        <Button variant="gray" icon="send" disabled={busy || empty} onclick={sendNow}>Send Now</Button>
        <Button variant="destructive" icon="trash" disabled={busy} onclick={del}>Delete</Button>
      </div>
    {/if}
    <p class="foot t-footnote">Arrives on {pcName} even if this phone is off. {editing ? '' : 'Change or cancel it any time from Scheduled.'}</p>
  </div>
</Sheet>

<style>
  .sch {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
  .msg {
    display: flex;
    flex-direction: column;
    padding: 10px var(--card-pad) 4px;
    border-radius: var(--r-card);
    transition: box-shadow var(--dur-fast) var(--ease-out);
  }
  .mhd {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .mlb {
    min-width: 0;
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* keyboard / switch-control focus: the ring goes around the whole card (the fields are
     borderless). Browsers without :has() ring the field instead. */
  .msg:has(.min:focus-visible) {
    box-shadow: 0 0 0 2px var(--focus);
  }
  .min:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
    border-radius: 6px;
  }
  /* transparent, not removed: forced-colors (High Contrast) still draws it */
  @supports selector(:has(*)) {
    .min:focus-visible {
      outline-color: transparent;
    }
  }
  .min {
    display: block;
    width: 100%;
    min-height: 44px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
  }
  .mtt {
    font-weight: var(--w-semibold);
    border-bottom: 0.5px solid var(--separator);
  }
  .marea {
    resize: none;
    padding: 11px 0;
    line-height: 1.35;
    overflow-y: auto;
  }
  .min::placeholder {
    color: var(--label-3);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .wic {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    border-radius: 7px;
    background: color-mix(in oklch, var(--tone) 16%, transparent);
    color: var(--tone);
  }
  .opts {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .opts :global(.opt) {
    position: relative;
  }
  .opts :global(.opt:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
    border-radius: var(--r-card);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 50px;
    padding: 0 var(--card-pad);
    color: var(--label);
  }
  .opts :global(.opt + .opt)::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--card-pad) + 30px);
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  .oic {
    width: 18px;
    color: var(--label-2);
    display: grid;
    place-items: center;
  }
  .olb {
    white-space: nowrap;
    flex: 1;
  }
  .otm {
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .ock {
    width: 18px;
    color: var(--accent);
    display: grid;
    place-items: center;
  }
  .cust {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: 4px var(--card-pad) 12px calc(var(--card-pad) + 30px);
  }
  .say {
    display: contents;
  }
  .pick {
    display: flex;
    gap: var(--sp-2);
  }
  .pick .cin {
    flex: 1;
    min-width: 0;
  }
  .cin {
    min-height: 44px;
    padding: 0 12px;
    border: 0;
    border-radius: var(--r-sm);
    background: var(--fill);
    color: var(--label);
    font: inherit;
    font-variant-numeric: tabular-nums;
    color-scheme: light dark;
  }
  .cin::placeholder {
    color: var(--label-3);
  }
  .cin:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 1px;
  }
  .parsed {
    margin: 0;
    color: var(--accent);
  }
  .parsed.miss {
    color: var(--label-2);
  }
  .rep {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 0 var(--sp-2);
  }
  .rlb {
    color: var(--label-2);
  }
  .rep :global(> :last-child) {
    flex: 1;
    min-width: 0;
  }
  .edits {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-2);
  }
  .sch :global(.go.off.disabled) {
    opacity: 1;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .warn {
    margin: 0 var(--sp-2);
    color: var(--bad);
  }
  .hint {
    margin: 0 var(--sp-2);
    color: var(--label-2);
    text-align: center;
  }
  .foot {
    margin: 0 var(--sp-2);
    color: var(--label-2);
    text-align: center;
  }
</style>
