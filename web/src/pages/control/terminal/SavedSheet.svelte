<script lang="ts">
  // Edit a saved command: name, command (with `{placeholders}` you fill in each run), and put it to work —
  // on a schedule (an automation with a `shell.run` step), as a Shortcut, or as a link for iOS Shortcuts.
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { hrefFor, nav } from '$lib/router/router.svelte.js';
  import { fillParams, isDangerous, loadParamValues, paramsOf, savedLabel, SHELLS, shellMeta, type Saved } from '../term';
  import DangerNote from './DangerNote.svelte';
  import type { ShellKind } from '$lib/types/extras';

  interface Props {
    open?: boolean;
    item: Saved | null;
    canSchedule: boolean;
    canShortcut: boolean;
    onsave: (s: Saved) => void;
    ondelete: (s: Saved) => void;
  }
  let { open = $bindable(false), item, canSchedule, canShortcut, onsave, ondelete }: Props = $props();

  let name = $state('');
  let cmd = $state('');
  let sh = $state<ShellKind>('powershell');
  $effect(() => {
    if (!open || !item) return;
    name = item.label ?? '';
    cmd = item.command;
    sh = item.shell;
  });
  const params = $derived(paramsOf(cmd));
  const draft = $derived<Saved>({ ...(item ?? { id: '' }), shell: sh, command: cmd.trim(), label: name.trim() || undefined } as Saved);
  const shellOpts = SHELLS.map((s) => ({ value: s.value, label: s.label }));

  function save(close = true) {
    if (!item || !cmd.trim()) return;
    onsave($state.snapshot(draft));
    if (close) open = false;
  }

  // ------------------------------------------------------------------ schedule → automation
  type Every = 'day' | 'weekdays' | 'week';
  let every = $state<Every>('day');
  let time = $state('09:00');
  let day = $state('mon');
  let notify = $state(true);
  let scheduling = $state(false);
  const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const filledCmd = $derived.by(() => {
    const mem = loadParamValues();
    return fillParams(cmd.trim(), mem);
  });
  const missing = $derived(paramsOf(filledCmd));

  async function schedule() {
    if (!item || missing.length) return;
    save(false);
    scheduling = true;
    const weekdays = every === 'weekdays' ? DAYS.slice(0, 5) : every === 'week' ? [day] : undefined;
    try {
      await api.post('/automations', {
        name: `Run “${name.trim() || savedLabel(draft)}”`,
        enabled: true,
        allow_dangerous: true,
        notify,
        trigger: { type: 'schedule', time, ...(weekdays ? { weekdays } : {}) },
        actions: [{ action: 'shell.run', args: { shell: sh, command: filledCmd, ...(item.cwd ? { cwd: item.cwd } : {}) } }],
      });
      haptic('success');
      const when = every === 'day' ? 'every day' : every === 'weekdays' ? 'on weekdays' : `every ${day.charAt(0).toUpperCase()}${day.slice(1)}`;
      toast.success(`Scheduled ${when} at ${time}`, { icon: 'calendar', action: { label: 'Open', run: () => nav.push('automations') } });
      open = false;
    } catch (e) {
      haptic('error');
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t create the automation');
    } finally {
      scheduling = false;
    }
  }

  // ------------------------------------------------------------------ shortcuts
  let adding = $state(false);
  async function addShortcut() {
    if (!item) return;
    save(false);
    adding = true;
    try {
      await api.post('/shortcuts', {
        name: name.trim() || savedLabel(draft),
        icon: 'terminal',
        color: 'gray',
        actions: [{ action: 'shell.run', args: { shell: sh, command: filledCmd, ...(item.cwd ? { cwd: item.cwd } : {}) } }],
      });
      haptic('success');
      toast.success('Added to Shortcuts', { icon: 'shortcut', action: { label: 'Open', run: () => nav.push('shortcuts') } });
    } catch (e) {
      haptic('error');
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t add the shortcut');
    } finally {
      adding = false;
    }
  }
  const link = $derived(location.origin + location.pathname + hrefFor('terminal', { command: cmd.trim(), shell: sh, cwd: item?.cwd ?? undefined, from: 'shortcuts' }));
  async function copyLink() {
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        await navigator.share({ title: name.trim() || savedLabel(draft), url: link });
        return;
      }
      await navigator.clipboard.writeText(link);
      haptic('success');
      toast.success('Link copied', { icon: 'link', detail: 'Paste it into an “Open URL” step in iOS Shortcuts.' });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast.error('This browser blocked clipboard access');
    }
  }
</script>

<Sheet bind:open title="Saved Command" subtitle={shellMeta(sh).name} detents={['large']}>
  {#snippet trailing()}
    <Button variant="plain" size="sm" disabled={!cmd.trim()} onclick={() => save()}>Done</Button>
  {/snippet}
  {#if item}
    <div class="ss">
      <section class="sec">
        <label class="f">
          <span class="l">Name</span>
          <input bind:value={name} placeholder={savedLabel({ ...draft, label: undefined })} autocomplete="off" />
        </label>
        <label class="f">
          <span class="l">Command</span>
          <textarea bind:value={cmd} rows="2" class="mono" autocapitalize="off" autocomplete="off" spellcheck="false"></textarea>
        </label>
        <Segmented options={shellOpts} bind:value={sh} label="Shell" size="sm" />
        <p class="hint">
          {#if params.length}
            <Icon name="edit" size={13} /> Asks for {params.map((p) => `“${p}”`).join(', ')} each time it runs.
          {:else}
            <Icon name="info" size={13} /> Type <code>{'{name}'}</code> where a value should be asked for each run, like <code>ping {'{host}'}</code>.
          {/if}
        </p>
        {#if isDangerous(cmd)}<DangerNote command={cmd} showCommand={false} />{/if}
      </section>

      {#if canSchedule}
        <section class="sec">
          <h3><Icon name="calendar" size={16} /> Run on a Schedule</h3>
          <Segmented
            options={[
              { value: 'day', label: 'Every Day' },
              { value: 'weekdays', label: 'Weekdays' },
              { value: 'week', label: 'Weekly' },
            ]}
            bind:value={every}
            label="How often"
            size="sm"
          />
          <div class="row">
            {#if every === 'week'}
              <select bind:value={day} aria-label="Day of the week">
                {#each DAYS as d (d)}<option value={d}>{d.charAt(0).toUpperCase() + d.slice(1)}</option>{/each}
              </select>
            {/if}
            <input type="time" bind:value={time} aria-label="Time" />
          </div>
          <div class="sw">
            <span>Notify me with the result</span>
            <Switch bind:checked={notify} label="Notify me with the result" tint="accent" />
          </div>
          {#if missing.length}
            <p class="hint warn"><Icon name="warning" size={13} /> Run it once to fill in {missing.map((p) => `“${p}”`).join(', ')}; the schedule uses those values.</p>
          {/if}
          <Button variant="tinted" icon="calendar" full loading={scheduling} disabled={!cmd.trim() || missing.length > 0} onclick={schedule}>Create Automation</Button>
        </section>
      {/if}

      <section class="sec">
        <h3><Icon name="shortcut" size={16} /> Shortcuts</h3>
        {#if canShortcut}
          <Button variant="gray" icon="plus" full loading={adding} disabled={!cmd.trim() || missing.length > 0} onclick={addShortcut}>Add to Shortcuts</Button>
        {/if}
        <Button variant="gray" icon="link" full disabled={!cmd.trim()} onclick={copyLink}>Copy Link for iOS Shortcuts</Button>
        <p class="hint"><Icon name="info" size={13} /> The link opens Terminal ready to run this command; you confirm on the phone.</p>
      </section>

      <Button
        variant="plain"
        full
        icon="trash"
        class="del"
        onclick={() => {
          open = false;
          ondelete(item);
        }}>Remove Saved Command</Button
      >
    </div>
  {/if}
</Sheet>

<style>
  .ss {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .sec {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--card-pad);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  h3 {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  h3 :global(svg) {
    color: var(--accent);
  }
  .f {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .l {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  input,
  textarea,
  select {
    min-height: 46px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    /* ≥16px so iOS doesn't zoom on focus */
    font-size: max(16px, var(--fs-body));
    outline: none;
  }
  textarea {
    padding: 12px 14px;
    resize: vertical;
    line-height: 1.4;
  }
  input:focus,
  textarea:focus,
  select:focus {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .mono {
    font-family: var(--font-mono);
  }
  .row {
    display: flex;
    gap: var(--sp-2);
  }
  .row > * {
    flex: 1;
  }
  .sw {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 44px;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .hint {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-3);
  }
  .hint :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .hint.warn {
    color: var(--warn);
  }
  .hint code {
    padding: 0 4px;
    border-radius: var(--r-xs);
    background: var(--fill-3);
    font-family: var(--font-mono);
    color: var(--label-2);
  }
  .ss :global(.del) {
    color: var(--bad);
  }
</style>
