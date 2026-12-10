<!--
  Startup Apps (#/processes/startup): the programs Windows launches at sign-in, the same list as
  Task Manager's Startup tab, with how much each one slowed the last sign-in.

  - GET /startup → { items: StartupItem[] }; POST /startup/{id} { enabled } → StartupItem.
    The switches flip immediately and roll back (with a haptic and a toast) if the PC says no.
  - Sorted by impact (High → Not measured), then by measured delay, so the worst offenders lead.
  - "Which can I turn off?" streams an answer through /ai/ask (topic 'startup') and ends in chips:
    "Turn off Steam", "Turn off Discord" and one "Turn off Steam & Discord". They come from the AI's
    `startup.set_enabled` proposals when it sends them, else from a local rule (enabled, high impact,
    not essential). A chip flips the switches straight away, with one undo toast for the batch.
  - The AlwaysOn agent's own entry is locked on: turning it off would cut remote access after a
    restart.
  - 404/405/501 → a calm "not available on this PC yet" state instead of an error.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import type { ProposedAction } from '$lib/core/ai';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import AiAnswer from '../AiAnswer.svelte';
  import { AiStream } from '../stream.svelte.js';
  import AppIcon from './AppIcon.svelte';
  import { shortPublisher } from './signatures';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  type Impact = 'high' | 'medium' | 'low' | 'none';
  interface StartupItem {
    id: string;
    name: string;
    publisher: string | null;
    command: string;
    location: 'registry' | 'folder' | 'task';
    enabled: boolean;
    impact: Impact;
    /** how long it delayed the last sign-in, ms (null = not measured / didn't run) */
    delay_ms: number | null;
  }

  const RANK: Record<Impact, number> = { high: 0, medium: 1, low: 2, none: 3 };
  const IMPACT: Record<Impact, { label: string; tone: string }> = {
    high: { label: 'High impact', tone: 'bad' },
    medium: { label: 'Medium impact', tone: 'warn' },
    low: { label: 'Low impact', tone: 'good' },
    none: { label: 'Not measured', tone: 'none' },
  };
  // short enough that "ASUSTeK · Task" never truncates; the long form is in the aria label
  const WHERE: Record<StartupItem['location'], string> = { registry: 'Registry', folder: 'Folder', task: 'Task' };
  const WHERE_LONG: Record<StartupItem['location'], string> = { registry: 'Registry', folder: 'Startup folder', task: 'Scheduled task' };

  let items = $state<StartupItem[] | null>(null);
  let error = $state<string | null>(null);
  let unsupported = $state(false);
  const busy = $state<Record<string, boolean>>({});

  const missing = (e: unknown) => e instanceof ApiError && (e.unsupported || e.status === 404 || e.status === 405 || e.status === 501);

  async function load() {
    try {
      const r = await api.get<{ items: StartupItem[] }>('/startup');
      items = r.items;
      error = null;
    } catch (e) {
      if (missing(e)) unsupported = true;
      else error = e instanceof ApiError && e.offline ? "Couldn't reach your PC." : ((e as Error)?.message ?? 'Something went wrong.');
    }
  }
  void load();

  const sorted = $derived(
    (items ?? []).slice().sort((a, b) => RANK[a.impact] - RANK[b.impact] || (b.delay_ms ?? -1) - (a.delay_ms ?? -1) || a.name.localeCompare(b.name)),
  );
  const on = $derived(sorted.filter((x) => x.enabled));
  const delay = $derived(on.reduce((s, x) => s + (x.delay_ms ?? 0), 0));
  const heavy = $derived(on.filter((x) => x.impact === 'high'));

  const secs = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const locked = (x: StartupItem) => /alwayson/i.test(x.id) || /alwayson/i.test(x.command);
  /** the program the entry launches, for its icon: `Update.exe --processStart Discord.exe` → discord.exe */
  function exeOf(cmd: string) {
    const m = cmd.match(/[^\\/"\s]+\.exe/gi);
    return m ? m[m.length - 1].toLowerCase() : cmd.toLowerCase();
  }

  async function toggle(x: StartupItem, enabled: boolean) {
    if (busy[x.id]) return;
    x.enabled = enabled;
    busy[x.id] = true;
    try {
      const r = await api.post<StartupItem>(`/startup/${encodeURIComponent(x.id)}`, { enabled });
      x.enabled = r.enabled ?? enabled;
      haptic('success');
      if (!enabled) toast.undo(`${x.name} won't open at sign-in`, () => void toggle(x, true), { icon: 'power' });
      else toast.show(`${x.name} will open at sign-in`, { icon: 'power' });
    } catch (e) {
      x.enabled = !enabled;
      haptic('error');
      if (missing(e)) toast.warning("This PC's agent can't change startup apps yet.");
      else toast.error(e instanceof ApiError ? e.message : `Couldn't change ${x.name}`);
    } finally {
      busy[x.id] = false;
    }
  }

  const stream = new AiStream();
  function ask() {
    if (!items) return;
    haptic('light');
    aiIds = null;
    picked = null;
    turnedOff = 0;
    chipStatus = {};
    void stream.start('/ai/ask', {
      topic: 'startup',
      question: 'Which startup apps can I turn off?',
      data: {
        total_delay_ms: delay,
        items: items.map((x) => ({ name: x.name, publisher: x.publisher, enabled: x.enabled, impact: x.impact, delay_ms: x.delay_ms, location: x.location, required: locked(x) })),
      },
    });
  }
  $effect(() => () => stream.cancel());

  // ------------------------------------------------------------------ "turn off" chips
  /** apps nobody should switch off from here: remote access, security, input / audio drivers */
  const ESSENTIAL = /alwayson|tailscale|security|defender|antivirus|realtek|synaptics|audio|touchpad/i;
  const suggestable = (x: StartupItem) => x.enabled && x.impact === 'high' && !locked(x) && !ESSENTIAL.test(`${x.id} ${x.name} ${x.command}`);

  /** ids from the AI's `startup.set_enabled` proposals (null = it sent none) */
  let aiIds = $state<string[] | null>(null);
  $effect(() => {
    const ps = stream.proposals;
    const mine = ps.filter((p) => p.action === 'startup.set_enabled' && p.args?.enabled === false && typeof p.args?.id === 'string');
    if (!mine.length) return;
    aiIds = [...new Set([...(untrack(() => aiIds) ?? []), ...mine.map((p) => p.args.id as string)])];
    // These render below as our own chips (batched, with one undo). Taking them out of the stream
    // keeps AiAnswer from drawing a second, undo-less set of buttons for the same actions.
    stream.proposals = ps.filter((p) => !mine.includes(p));
  });

  /** the answer's candidates, frozen when it finishes so chips don't reshuffle as you act on them */
  let picked = $state<string[] | null>(null);
  const answered = $derived(!!stream.finishedAt && !stream.error && stream.tw.done);
  $effect(() => {
    if (!answered || picked || !items) return;
    picked = aiIds?.length ? aiIds : sorted.filter(suggestable).map((x) => x.id);
  });
  const pending = $derived((picked ?? []).map((id) => items?.find((x) => x.id === id)).filter((x): x is StartupItem => !!x && x.enabled && !locked(x)));
  let turnedOff = $state(0);
  let chipStatus = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  const ALL = 'off:*';
  const chips = $derived.by<ProposedAction[]>(() => {
    const out: ProposedAction[] = pending.map((x) => ({
      id: `off:${x.id}`,
      action: 'startup.set_enabled',
      title: `Turn off ${x.name}`,
      reason: x.delay_ms != null ? `${IMPACT[x.impact].label}, adds ${secs(x.delay_ms)}` : IMPACT[x.impact].label,
    }));
    if (pending.length > 1)
      out.push({
        id: ALL,
        action: 'startup.set_enabled',
        title: pending.length === 2 ? `Turn off ${pending[0].name} & ${pending[1].name}` : `Turn off all ${pending.length}`,
      });
    return out;
  });

  /** flip several entries at once; returns the ones the PC accepted (the rest roll back) */
  async function setMany(list: StartupItem[], enabled: boolean): Promise<StartupItem[]> {
    for (const x of list) {
      x.enabled = enabled;
      busy[x.id] = true;
    }
    const res = await Promise.allSettled(list.map((x) => api.post<StartupItem>(`/startup/${encodeURIComponent(x.id)}`, { enabled })));
    const ok: StartupItem[] = [];
    let err: unknown = null;
    res.forEach((r, i) => {
      const x = list[i];
      busy[x.id] = false;
      if (r.status === 'fulfilled') {
        x.enabled = r.value?.enabled ?? enabled;
        if (x.enabled === enabled) ok.push(x);
      } else {
        x.enabled = !enabled;
        err ??= r.reason;
      }
    });
    if (!ok.length && err) throw new Error(missing(err) ? "This PC's agent can't change startup apps yet." : err instanceof ApiError ? err.message : "Couldn't change startup apps");
    return ok;
  }
  const names = (list: StartupItem[]) => (list.length === 1 ? list[0].name : list.length === 2 ? `${list[0].name} and ${list[1].name}` : `${list.length} apps`);

  async function runChip(a: ProposedAction) {
    const list = a.id === ALL ? pending.slice() : pending.filter((x) => `off:${x.id}` === a.id);
    if (!list.length) return;
    const done = await setMany(list, false);
    turnedOff += done.length;
    toast.undo(
      `${names(done)} won't open at sign-in`,
      async () => {
        try {
          const back = await setMany(done, true);
          turnedOff = Math.max(0, turnedOff - back.length);
          chipStatus = {};
          haptic('success');
          toast.show(`${names(back)} will open at sign-in again`, { icon: 'power' });
        } catch (e) {
          haptic('error');
          toast.error((e as Error).message);
        }
      },
      { icon: 'power' },
    );
  }

  const subtitle = $derived(items ? `${on.length} of ${items.length} open at sign-in` : undefined);
</script>

<Page title="Startup Apps" {subtitle} onrefresh={load}>
  {#if unsupported}
    <EmptyState icon="power" title="Not available yet" body="This PC's agent can't manage startup apps yet. Update AlwaysOn on the PC to turn them on and off from here." />
  {:else if error && !items}
    <EmptyState icon="wifi-off" tone="bad" title="Couldn't load startup apps" body={error} action={{ label: 'Try again', icon: 'refresh', onclick: () => void load() }} />
  {:else if !items}
    <div class="sk" aria-busy="true" aria-label="Loading startup apps">
      <Skeleton h={112} r="var(--r-card)" />
      <Skeleton h={300} r="var(--r-card)" delay={260} />
    </div>
  {:else}
    <section class="hero surface" aria-label="Sign-in time">
      <div class="hnum">
        <span class="big tnum">{secs(delay)}</span>
        <span class="t-footnote cap">added to your last sign-in</span>
      </div>
      {#if heavy.length}
        <span class="hpill tone-bad tnum">{heavy.length} high-impact {heavy.length === 1 ? 'app' : 'apps'}</span>
        <p class="t-subhead lead">{heavy.map((x) => x.name).join(' and ')} {heavy.length === 1 ? 'slows' : 'slow'} sign-in the most.</p>
      {:else}
        <p class="t-subhead lead calm"><Icon name="check-circle" size={16} stroke={2} />Nothing heavy opens at sign-in.</p>
      {/if}
      {#if !stream.started}
        <Button variant="tinted" icon="sparkle" full onclick={ask}>Which can I turn off?</Button>
      {/if}
    </section>

    {#if stream.started}
      <section class="ai surface" aria-label="Suggestion">
        <h3 class="t-eyebrow ah"><Icon name="sparkle" size={14} stroke={2} />Suggestion</h3>
        <AiAnswer {stream} onretry={ask} lines={4} />
        {#if answered && chips.length}
          <ProposalChips class="offchips" actions={chips} bind:status={chipStatus} runner={runChip} />
        {:else if answered && picked && turnedOff > 0}
          <p class="done t-subhead"><Icon name="check-circle" size={16} stroke={2} />Done. {turnedOff === 1 ? 'It' : 'They'} won't open next time you sign in.</p>
        {/if}
      </section>
    {/if}

    <ListGroup footer="Changes apply next time you sign in to Windows.">
      {#each sorted as x (x.id)}
        {@const imp = IMPACT[x.impact]}
        <div class="srow" class:off={!x.enabled}>
          <span class="ic"><AppIcon name={exeOf(x.command)} title={x.name} size={34} /></span>
          <div class="main">
            <div class="text">
              <span class="name">{x.name}</span>
              <span class="sub" aria-label="{x.publisher ?? 'Unknown publisher'}, {WHERE_LONG[x.location]}">{shortPublisher(x.publisher) ?? 'Unknown publisher'} · {WHERE[x.location]}</span>
              <span class="meta">
                <span class="pill tone-{imp.tone}">{imp.label}</span>
                {#if locked(x)}
                  <span class="note"><Icon name="lock" size={12} stroke={2} />Needed for remote access</span>
                {:else if x.enabled && x.delay_ms != null}
                  <span class="note tnum">Adds {secs(x.delay_ms)}</span>
                {:else if !x.enabled}
                  <span class="note">Off</span>
                {/if}
              </span>
            </div>
            <Switch
              checked={x.enabled}
              disabled={locked(x)}
              label={x.enabled ? `Stop ${x.name} opening at sign-in` : `Open ${x.name} at sign-in`}
              onchange={(v) => void toggle(x, v)}
            />
          </div>
        </div>
      {/each}
    </ListGroup>
  {/if}
</Page>

<style>
  .sk {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .hero,
  .ai {
    border-radius: var(--r-card);
    padding: var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    margin-bottom: var(--sp-5);
  }
  .hnum {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .big {
    font-size: 34px;
    line-height: 1.05;
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
  }
  .cap {
    color: var(--label-2);
  }
  .hpill {
    align-self: flex-start;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    line-height: 1;
    padding: 6px 10px;
    border-radius: var(--r-pill);
    margin-bottom: calc(-1 * var(--sp-1));
  }
  .done {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--good);
  }
  .ai > :global(.pc.offchips) {
    margin-top: 0;
  }
  .lead {
    margin: 0;
    color: var(--label-2);
    text-wrap: pretty;
  }
  .calm {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--good);
  }
  .ah {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--accent);
  }

  .srow {
    display: flex;
    align-items: center;
    padding-left: var(--sp-4);
    min-height: 76px;
  }
  .ic {
    flex: none;
    display: flex;
    transition: opacity 0.2s;
  }
  .main {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-left: var(--sp-3);
    padding: 10px var(--sp-4) 10px 0;
    min-height: 76px;
  }
  .srow + .srow .main::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .name {
    font-size: 17px;
    font-weight: var(--w-medium);
    color: var(--label);
    line-height: 1.25;
    overflow-wrap: anywhere;
    transition: color 0.2s;
  }
  .sub {
    font-size: 13px;
    color: var(--label-2);
    line-height: 1.3;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 8px;
    margin-top: 3px;
  }
  .pill {
    font-size: 12px;
    font-weight: var(--w-semibold);
    line-height: 1;
    padding: 4px 8px;
    border-radius: var(--r-pill);
    white-space: nowrap;
  }
  .tone-bad {
    color: var(--bad);
    background: var(--bad-bg);
  }
  .tone-warn {
    color: var(--warn);
    background: var(--warn-bg);
  }
  .tone-good {
    color: var(--good);
    background: var(--good-bg);
  }
  .tone-none {
    color: var(--label-3);
    background: var(--fill-3);
  }
  .note {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    color: var(--label-3);
  }
  /* off: the icon and the impact pill step back; the name stays at full contrast so the list
     reads in light mode too */
  .ic {
    transition: opacity 0.2s, filter 0.2s;
  }
  .off .ic {
    opacity: 0.45;
    filter: grayscale(1);
  }
  .off .pill {
    opacity: 0.5;
  }
  @media (prefers-reduced-motion: reduce) {
    .ic,
    .name {
      transition: none;
    }
  }
</style>
