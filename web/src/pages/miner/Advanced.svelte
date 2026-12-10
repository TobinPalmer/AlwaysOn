<!--
  Miner Settings › Advanced: start/stop actions (any action, Shortcut or Automation), crash recovery,
  the legacy pearl import and BzMiner plumbing. Shares the config store with Miner Settings.
  Deep links: #/miner/advanced?section=hooks|notifications|recovery|legacy|engine
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { duration, num } from '$lib/core/format';
  import type { PageProps } from '$lib/router/routes';
  import type { MinerActionHook, MinerLegacyImport } from '$lib/types/miner';
  import type { AutomationsTopic, ShortcutsTopic, Shortcut, Automation } from '$lib/types/extras';
  import NumStep from './NumStep.svelte';
  import { minerCfg, type MinerConfigX } from './configStore.svelte.js';
  import { legacyResult, saveLegacyResult } from './prefs.svelte.js';

  let { params }: PageProps = $props();

  const cfg = $derived(minerCfg.cfg);
  const save = (mut: (c: MinerConfigX) => void, delay = 0) => minerCfg.save(mut, delay);
  $effect(() => {
    minerCfg.load();
  });

  // ----- deep links
  const ALIAS: Record<string, string> = { restart: 'recovery', actions: 'hooks', advanced: 'engine' };
  let didScroll = false;
  $effect(() => {
    const raw = params.section;
    if (!cfg || didScroll || !raw) return;
    didScroll = true;
    const sec = ALIAS[raw] ?? raw;
    tick().then(() => {
      const el = document.getElementById(`sec-${sec}`);
      el?.scrollIntoView({ block: 'start', behavior: 'auto' });
      el?.classList.add('flash');
      setTimeout(() => el?.classList.remove('flash'), 2000);
    });
  });

  // ----- start / stop actions
  let shortcuts = $state<Shortcut[] | null>(null);
  let automations = $state<Automation[] | null>(null);
  const canPerf = $derived(!caps.known || caps.has('perf'));
  const canShortcuts = $derived(!caps.known || caps.has('shortcuts'));
  const canAutomations = $derived(!caps.known || caps.has('automations'));
  $effect(() => {
    if (canShortcuts)
      api
        .get<ShortcutsTopic>('/shortcuts')
        .then((r) => (shortcuts = [...r.shortcuts].sort((a, b) => a.order - b.order)))
        .catch(() => (shortcuts = []));
    if (canAutomations)
      api
        .get<AutomationsTopic>('/automations')
        .then((r) => (automations = r.automations))
        .catch(() => (automations = []));
  });

  type Which = 'on_start_action' | 'on_stop_action';
  interface Choice {
    label: string;
    sub?: string;
    icon: IconName;
    tint: 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral';
    hook: (w: Which) => MinerActionHook;
    key: string;
  }
  const MODES: Choice[] = [
    { label: 'Silent Mode', icon: 'moon', tint: 'cool', key: 'perf.set_mode:silent', hook: () => ({ id: 'perf.set_mode', args: { mode: 'silent' } }) },
    { label: 'Balanced Mode', icon: 'sliders', tint: 'good', key: 'perf.set_mode:balanced', hook: () => ({ id: 'perf.set_mode', args: { mode: 'balanced' } }) },
    { label: 'Turbo Mode', icon: 'bolt', tint: 'warn', key: 'perf.set_mode:turbo', hook: () => ({ id: 'perf.set_mode', args: { mode: 'turbo' } }) },
    { label: 'Reset Fan Curves', sub: 'Back to the default curve', icon: 'fan', tint: 'neutral', key: 'perf.reset_fan_curve:', hook: () => ({ id: 'perf.reset_fan_curve', args: { fan: 'all' } }) },
  ];
  const ACTIONS: Choice[] = [
    { label: 'Send Me a Notification', icon: 'bell', tint: 'bad', key: 'alert.send:', hook: (w) => ({ id: 'alert.send', args: { title: w === 'on_start_action' ? 'Mining started' : 'Mining stopped', level: 'info' } }) },
    { label: 'Turn Display Off', icon: 'display-off', tint: 'neutral', key: 'power.display_off:', hook: () => ({ id: 'power.display_off', args: {} }) },
    { label: 'Pause Media', icon: 'pause', tint: 'accent', key: 'media.pause:', hook: () => ({ id: 'media.pause', args: {} }) },
  ];
  function keyOf(h: MinerActionHook | null | undefined): string {
    if (!h) return 'none';
    const a = (h.args ?? {}) as Record<string, unknown>;
    if (h.id === 'perf.set_mode') return `${h.id}:${a.mode}`;
    if (h.id === 'shortcut.run' || h.id === 'automation.run') return `${h.id}:${a.id}`;
    if (h.id === 'perf.reset_fan_curve' || h.id === 'alert.send' || h.id === 'power.display_off' || h.id === 'media.pause') return `${h.id}:`;
    return `${h.id}:${JSON.stringify(a)}`;
  }
  function hookLabel(h: MinerActionHook | null | undefined): string {
    if (!h) return 'Nothing';
    const k = keyOf(h);
    const a = (h.args ?? {}) as Record<string, unknown>;
    const fixed = [...MODES, ...ACTIONS].find((c) => c.key === k);
    if (fixed) return fixed.label.replace('Send Me a Notification', 'Notify Me');
    if (h.id === 'shortcut.run') return shortcuts?.find((s) => s.id === a.id)?.name ?? 'Shortcut';
    if (h.id === 'automation.run') return automations?.find((s) => s.id === a.id)?.name ?? 'Automation';
    return h.id;
  }
  function hookIcon(h: MinerActionHook | null | undefined): IconName | null {
    if (!h) return null;
    if (h.id === 'shortcut.run') return 'shortcut';
    if (h.id === 'automation.run') return 'automation';
    return null;
  }

  let hookFor = $state<Which>('on_start_action');
  let hookSheet = $state(false);
  function openHooks(w: Which) {
    hookFor = w;
    hookSheet = true;
  }
  function pick(h: MinerActionHook | null) {
    const w = hookFor;
    haptic('select');
    save((c) => (c[w] = h ? structuredClone(h) : null));
    hookSheet = false;
  }
  const current = $derived(cfg ? keyOf(cfg[hookFor]) : 'none');
  const known = $derived(
    current === 'none' ||
      [...MODES, ...ACTIONS].some((c) => c.key === current) ||
      (shortcuts ?? []).some((s) => current === `shortcut.run:${s.id}`) ||
      (automations ?? []).some((s) => current === `automation.run:${s.id}`),
  );

  // ----- legacy
  let legacy = $state(legacyResult());
  let importing = $state(false);
  async function reimport() {
    importing = true;
    try {
      const r = await api.post<MinerLegacyImport>('/miner/import-legacy', { force: true });
      if (!r.found) {
        haptic('warning');
        toast.warning('No legacy pearl setup found on this PC');
        return;
      }
      saveLegacyResult(r);
      legacy = legacyResult();
      haptic('success');
      toast.success(`Imported ${r.fields} setting${r.fields === 1 ? '' : 's'}${r.history_points ? ` and ${num(r.history_points)} history points` : ''}`);
      await minerCfg.load();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      importing = false;
    }
  }

  // ----- text fields
  let adv = $state({ bzminer_path: '', api_host: '' });
  $effect(() => {
    if (cfg && !minerCfg.pending) adv = { bzminer_path: cfg.bzminer_path, api_host: cfg.api_host };
  });
  function commitAdv(k: 'bzminer_path' | 'api_host') {
    if (!cfg) return;
    const v = adv[k].trim();
    if (!v) {
      adv[k] = cfg[k];
      return;
    }
    if (v !== cfg[k]) save((c) => (c[k] = v));
  }

  const unsupported = $derived(caps.known && !caps.has('miner'));
  /** 45s · 2m · 2m 30s · 1h · 1h 30m (no "0s" tails) */
  const secs = (v: number) => {
    if (v < 120) return `${v}s`;
    const h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60), s = v % 60;
    if (h) return m ? `${h}h ${m}m` : `${h}h`;
    return s ? `${m}m ${s}s` : `${m}m`;
  };
</script>

<Page title="Advanced" large={false}>
  {#snippet actions()}
    <span class="saving" aria-live="polite">
      {#if minerCfg.saving}<Spinner size={16} />{:else if minerCfg.justSaved}<span class="ok"><Icon name="check" size={16} stroke={2.6} /> Saved</span>{/if}
    </span>
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="No Miner on This PC" body="The agent on this PC doesn't include the miner module." />
  {:else if minerCfg.err && !cfg}
    <EmptyState icon="warning" tone="bad" title="Couldn't Load Settings" body={minerCfg.err}>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={() => minerCfg.load()}>Try Again</Button>{/snippet}
    </EmptyState>
  {:else if !cfg}
    <div class="stack">
      <Skeleton h="150px" r="var(--r-card)" />
      <Skeleton h="320px" r="var(--r-card)" delay={80} />
      <Skeleton h="200px" r="var(--r-card)" delay={160} />
    </div>
  {:else}
    <div class="stack">
      <!-- ============================================================ hooks -->
      <section id="sec-hooks">
        <ListGroup header="Start & Stop Actions" footer="Run an action, Shortcut or Automation whenever mining starts or stops — for example Silent mode when it stops, so the fans calm down.">
          <ListRow title="When Mining Starts" value={hookLabel(cfg.on_start_action)} icon="play" iconTint="good" chevron onclick={() => openHooks('on_start_action')} />
          <ListRow title="When Mining Stops" value={hookLabel(cfg.on_stop_action)} icon="pause" iconTint="neutral" chevron onclick={() => openHooks('on_stop_action')} />
        </ListGroup>
      </section>

      <section id="sec-notifications">
        <ListGroup header="Notifications">
          <ListRow title="Desktop Notifications" subtitle="Thermal stops, crashes, payouts" icon="bell" iconTint="bad" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.notify_desktop} label="Desktop notifications" onchange={(v) => save((c) => (c.notify_desktop = v))} />{/snippet}
          </ListRow>
        </ListGroup>
      </section>

      <!-- ============================================================ recovery -->
      <section id="sec-recovery">
        <ListGroup
          header="Crash Recovery"
          footer={cfg.restart.limit
            ? `After a crash the miner retries with growing waits (${secs(cfg.restart.base_seconds)} → ${secs(cfg.restart.max_seconds)}) and gives up after ${cfg.restart.limit} ${cfg.restart.limit === 1 ? 'try' : 'tries'}${cfg.restart.safe_fallback ? ', plus one last try at lower intensity' : ''}. Pool Silence restarts it (or switches to a backup pool) after ${secs(cfg.restart.disconnect_seconds)} without pool contact. ${secs(cfg.restart.healthy_reset_seconds)} of healthy mining resets the count.`
            : `The miner stays stopped after a crash until you start it again. Pool Silence restarts it (or switches to a backup pool) after ${secs(cfg.restart.disconnect_seconds)} without pool contact.`}
        >
          <ListRow title="Restart Attempts" icon="restart" iconTint="accent" chevron={false}>
            {#snippet accessory()}<NumStep label="Restart attempts" value={cfg!.restart.limit} min={0} max={20} format={(v) => (v ? String(v) : 'Never')} onchange={(v) => save((c) => (c.restart.limit = v), 600)} />{/snippet}
          </ListRow>
          {#if cfg.restart.limit}
            <ListRow title="First Wait" icon="clock" iconTint="neutral" chevron={false}>
              {#snippet accessory()}<NumStep label="First retry wait" value={cfg!.restart.base_seconds} min={5} max={120} step={5} format={secs} onchange={(v) => save((c) => (c.restart.base_seconds = v), 600)} />{/snippet}
            </ListRow>
            <ListRow title="Longest Wait" icon="history" iconTint="neutral" chevron={false}>
              {#snippet accessory()}<NumStep label="Longest retry wait" value={cfg!.restart.max_seconds} min={60} max={3600} step={60} format={secs} onchange={(v) => save((c) => (c.restart.max_seconds = v), 600)} />{/snippet}
            </ListRow>
          {/if}
          <ListRow title="Pool Silence" icon="network" iconTint="cool" chevron={false}>
            {#snippet accessory()}<NumStep label="Disconnect restart" value={cfg!.restart.disconnect_seconds} min={30} max={900} step={30} format={secs} onchange={(v) => save((c) => (c.restart.disconnect_seconds = v), 600)} />{/snippet}
          </ListRow>
          <ListRow title="Healthy Reset" icon="check-circle" iconTint="good" chevron={false}>
            {#snippet accessory()}<NumStep label="Healthy reset" value={cfg!.restart.healthy_reset_seconds} min={60} max={3600} step={60} format={secs} onchange={(v) => save((c) => (c.restart.healthy_reset_seconds = v), 600)} />{/snippet}
          </ListRow>
        </ListGroup>
      </section>

      <ListGroup header="When It Gives Up" footer="The safe fallback restarts once at about 70% intensity — enough to ride out an unstable overclock or a driver hiccup. The diagnosis comes from Log Doctor reading the last crash.">
        <ListRow title="Try a Safe Fallback" subtitle="Once, at lower intensity" icon="shield" iconTint="good" chevron={false}>
          {#snippet accessory()}<Switch checked={!!cfg!.restart.safe_fallback} label="Try a safe fallback (lower intensity) once before giving up" onchange={(v) => save((c) => (c.restart.safe_fallback = v))} />{/snippet}
        </ListRow>
        <ListRow title="Notify Me with a Diagnosis" subtitle="What went wrong and what to try" icon="bell" iconTint="bad" chevron={false}>
          {#snippet accessory()}<Switch checked={!!cfg!.restart.notify_diagnosis} label="Notify me with a diagnosis" onchange={(v) => save((c) => (c.restart.notify_diagnosis = v))} />{/snippet}
        </ListRow>
      </ListGroup>

      <!-- ============================================================ legacy -->
      <section id="sec-legacy">
        <ListGroup header="Legacy Pearl Setup" footer={legacy ? `Last import: ${legacy.fields} settings${legacy.mining_seconds ? `, ${duration(legacy.mining_seconds, 2)} of mining time` : ''}${legacy.history_points ? `, ${num(legacy.history_points)} history points` : ''}.` : 'Wallets, pool, mining time and history from the old pearl scripts.'}>
          <ListRow title="Folder" value={cfg.legacy.dir ? cfg.legacy.dir.replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~').replace(/^\/(home|Users)\/[^/]+/, '~') : 'Not found'} mono icon="folder" iconTint="neutral" chevron={false} />
          <ListRow title="Status" value={cfg.legacy.imported ? 'Imported' : 'Not imported'} icon={cfg.legacy.imported ? 'check-circle' : 'info'} iconTint={cfg.legacy.imported ? 'good' : 'neutral'} chevron={false} />
          <div class="holdrow">
            <HoldButton label={cfg.legacy.imported ? 'Hold to Re-import' : 'Hold to Import'} holdingLabel="Keep holding…" icon="download" tone="warn" full busy={importing} onconfirm={reimport} />
            <span>Re-importing overwrites coin settings with the legacy values.</span>
          </div>
        </ListGroup>
      </section>

      <!-- ============================================================ engine -->
      <section id="sec-engine">
        <ListGroup header="BzMiner" footer="Where the miner binary lives and how often pool stats and coin prices refresh.">
          <label class="frow">
            <span>Path</span>
            <input class="mono" bind:value={adv.bzminer_path} onblur={() => commitAdv('bzminer_path')} onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} autocapitalize="off" autocomplete="off" spellcheck="false" />
          </label>
          <label class="frow">
            <span>API Host</span>
            <input class="mono" bind:value={adv.api_host} onblur={() => commitAdv('api_host')} onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} autocapitalize="off" autocomplete="off" spellcheck="false" />
          </label>
          <ListRow title="Pool Refresh" icon="refresh" iconTint="cool" chevron={false}>
            {#snippet accessory()}<NumStep label="Pool refresh" value={cfg!.pool_refresh_seconds} min={30} max={1800} step={30} format={secs} onchange={(v) => save((c) => (c.pool_refresh_seconds = v), 600)} />{/snippet}
          </ListRow>
          <ListRow title="Price Refresh" icon="dollar" iconTint="good" chevron={false}>
            {#snippet accessory()}<NumStep label="Price refresh" value={cfg!.market_refresh_seconds} min={60} max={3600} step={60} format={secs} onchange={(v) => save((c) => (c.market_refresh_seconds = v), 600)} />{/snippet}
          </ListRow>
        </ListGroup>
      </section>
    </div>
  {/if}
</Page>

<!-- action picker -->
<Sheet bind:open={hookSheet} title={hookFor === 'on_start_action' ? 'When Mining Starts' : 'When Mining Stops'} detents={['large']}>
  {#if cfg}
    <div class="sheet">
      <ListGroup>
        <ListRow title="Do Nothing" icon="close" iconTint="neutral" checked={current === 'none'} haptic={false} onclick={() => pick(null)} />
        {#if !known}
          <ListRow title={hookLabel(cfg[hookFor])} subtitle="Set in config.toml" icon={hookIcon(cfg[hookFor]) ?? 'settings'} iconTint="neutral" checked chevron={false} />
        {/if}
      </ListGroup>

      {#if canPerf}
        <ListGroup header="Performance">
          {#each MODES as c (c.key)}
            <ListRow title={c.label} subtitle={c.sub} icon={c.icon} iconTint={c.tint} checked={current === c.key} haptic={false} onclick={() => pick(c.hook(hookFor))} />
          {/each}
        </ListGroup>
      {/if}

      <ListGroup header="Actions">
        {#each ACTIONS as c (c.key)}
          <ListRow title={c.label} subtitle={c.sub} icon={c.icon} iconTint={c.tint} checked={current === c.key} haptic={false} onclick={() => pick(c.hook(hookFor))} />
        {/each}
      </ListGroup>

      {#if canShortcuts}
        <ListGroup header="Shortcuts" footer="Need several steps? Build a Shortcut, then pick it here. Shortcuts with risky actions need you to confirm, so they can't run on their own.">
          {#if shortcuts == null}
            <div class="sk"><Skeleton lines={2} /></div>
          {:else}
            {#each shortcuts as s (s.id)}
              <ListRow
                title={s.name}
                subtitle={s.dangerous ? 'Needs confirmation to run' : `${s.actions.length} ${s.actions.length === 1 ? 'step' : 'steps'}`}
                disabled={s.dangerous}
                checked={current === `shortcut.run:${s.id}`}
                haptic={false}
                onclick={() => pick({ id: 'shortcut.run', args: { id: s.id } })}
              >
                {#snippet leading()}<span class="sc" style="--c:{s.color}"><Icon name="shortcut" size={17} stroke={2.2} /></span>{/snippet}
              </ListRow>
            {/each}
            <ListRow title={shortcuts.length ? 'Manage Shortcuts' : 'Create a Shortcut'} icon="plus" iconTint="good" to="shortcuts" />
          {/if}
        </ListGroup>
      {/if}

      {#if canAutomations}
        <ListGroup header="Automations" footer="Runs the automation's actions right away, regardless of its own trigger.">
          {#if automations == null}
            <div class="sk"><Skeleton lines={2} /></div>
          {:else if automations.length}
            {#each automations as a (a.id)}
              <ListRow
                title={a.name}
                subtitle={a.description || `${a.actions.length} ${a.actions.length === 1 ? 'action' : 'actions'}`}
                icon="automation"
                iconTint="accent"
                checked={current === `automation.run:${a.id}`}
                haptic={false}
                onclick={() => pick({ id: 'automation.run', args: { id: a.id } })}
              />
            {/each}
          {:else}
            <ListRow title="Create an Automation" icon="plus" iconTint="good" to="automations" />
          {/if}
        </ListGroup>
      {/if}
    </div>
  {/if}
</Sheet>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-bottom: var(--sp-6);
  }
  section {
    position: relative;
    scroll-margin-top: calc(var(--safe-top) + var(--nav-h) + 8px);
  }
  section::after {
    content: '';
    position: absolute;
    inset: -4px;
    border-radius: calc(var(--r-card) + 4px);
    box-shadow: 0 0 0 3px var(--accent-soft);
    opacity: 0;
    pointer-events: none;
  }
  section:global(.flash)::after {
    animation: ring 1.8s var(--ease-out);
  }
  @keyframes ring {
    0% {
      opacity: 0;
    }
    15%,
    55% {
      opacity: 1;
    }
    100% {
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    section:global(.flash)::after {
      animation-timing-function: steps(1, end);
    }
  }
  .saving {
    display: inline-flex;
    align-items: center;
    min-width: 64px;
    justify-content: flex-end;
    padding-right: 8px;
    color: var(--label-3);
  }
  .ok {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--good);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    animation: ao-fade-in 0.2s var(--ease-out);
  }
  .frow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 6px var(--card-pad);
    border-bottom: 0.5px solid var(--separator);
  }
  .frow > span {
    width: 92px;
    flex: none;
    color: var(--label);
    font-size: var(--fs-body);
  }
  .frow input {
    flex: 1;
    min-width: 0;
    height: 36px;
    border: 0;
    background: var(--fill-3);
    border-radius: var(--r-sm);
    padding: 0 10px;
    color: var(--label);
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
  }
  .frow input:focus {
    outline: 2px solid var(--accent-soft);
  }
  .holdrow {
    padding: var(--sp-3) var(--card-pad) var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .holdrow > span {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
  }
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-bottom: var(--sp-5);
  }
  .sk {
    padding: var(--sp-3) var(--card-pad);
  }
  .sc {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    background: var(--c, var(--accent));
    color: #fff;
  }
</style>
