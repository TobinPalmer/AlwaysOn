<!--
  Miner settings: every `[miner]` option, applied immediately (coalesced PUT of the full config,
  rolled back on error). Deep links: #/miner/config?section=rules|thermal|power|coins|…&coin=prl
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
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { duration, num } from '$lib/core/format';
  import type { PageProps } from '$lib/router/routes';
  import type { MinerActionHook, MinerConfig, MinerConfigSaved, MinerLegacyImport, MinerScheduleWindow, MinerStatus } from '$lib/types/miner';
  import NumStep from './NumStep.svelte';
  import ThermalBar from './ThermalBar.svelte';
  import { DAYS, daysText, hmText, coinColor } from './shared';
  import { legacyResult, saveLegacyResult } from './prefs.svelte';

  let { params }: PageProps = $props();

  const st = topic<MinerStatus>('miner');

  let cfg = $state<MinerConfig | null>(null);
  let saved: MinerConfig | null = null;
  let err = $state<string | null>(null);
  let saving = $state(false);
  let justSaved = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;

  async function load() {
    err = null;
    try {
      const c = await api.get<MinerConfig>('/miner/config');
      saved = structuredClone(c);
      cfg = c;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  $effect(() => {
    load();
  });

  /** Mutate the config now; persist after `delay` ms (coalesces stepper bursts / typing). */
  function save(mut: (c: MinerConfig) => void, delay = 0) {
    if (!cfg) return;
    mut(cfg);
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  }
  async function flush() {
    if (!cfg) return;
    pending = false;
    const body = $state.snapshot(cfg) as MinerConfig;
    saving = true;
    try {
      const r = await api.put<MinerConfigSaved>('/miner/config', body);
      saved = structuredClone(r.config);
      if (!pending) cfg = r.config;
      justSaved = true;
      setTimeout(() => (justSaved = false), 1400);
      if (r.restarted?.length) {
        toast.show(`Restarted ${r.restarted.map((id) => coinName(id)).join(' and ')} with the new settings`, { icon: 'restart' });
      }
    } catch (e) {
      if (saved) cfg = structuredClone(saved);
      haptic('error');
      toast.error(e);
    } finally {
      saving = false;
    }
  }

  const coinName = (id: string) => st.value?.coins.find((c) => c.id === id)?.name ?? COIN_META[id]?.name ?? id.toUpperCase();
  const COIN_META: Record<string, { name: string; device: 'gpu' | 'cpu' }> = { prl: { name: 'Pearl', device: 'gpu' }, erg: { name: 'Ergo', device: 'gpu' }, xmr: { name: 'Monero', device: 'cpu' } };
  const deviceOf = (id: string) => st.value?.coins.find((c) => c.id === id)?.device ?? COIN_META[id]?.device ?? 'gpu';
  const hostOf = (pool: string) => pool.replace(/^stratum\+?\w*:\/\//, '');

  // ----- deep links
  let didScroll = false;
  $effect(() => {
    const sec = params.section;
    if (!cfg || didScroll) return;
    didScroll = true;
    if (params.coin && cfg.coins[params.coin]) openCoin(params.coin);
    if (!sec) return;
    tick().then(() => {
      const el = document.getElementById(`sec-${sec}`);
      el?.scrollIntoView({ block: 'start', behavior: 'auto' });
      el?.classList.add('flash');
      setTimeout(() => el?.classList.remove('flash'), 1400);
    });
  });

  // ----- schedule windows
  let winOpen = $state(false);
  let winIdx = $state<number | null>(null);
  let winDraft = $state<MinerScheduleWindow>({ days: [], start: '22:00', end: '07:00' });
  function editWindow(i: number | null) {
    if (!cfg) return;
    winIdx = i;
    winDraft = i == null ? { days: [], start: '22:00', end: '07:00' } : structuredClone($state.snapshot(cfg.rules.windows[i]));
    winOpen = true;
  }
  function toggleDay(d: string) {
    haptic('select');
    const has = winDraft.days.includes(d);
    winDraft.days = has ? winDraft.days.filter((x) => x !== d) : DAYS.filter((x) => x === d || winDraft.days.includes(x));
    if (winDraft.days.length === 7) winDraft.days = [];
  }
  function commitWindow() {
    const w = $state.snapshot(winDraft) as MinerScheduleWindow;
    if (!/^\d\d:\d\d$/.test(w.start) || !/^\d\d:\d\d$/.test(w.end)) {
      toast.warning('Pick a start and end time');
      return;
    }
    save((c) => {
      if (winIdx == null) c.rules.windows.push(w);
      else c.rules.windows[winIdx] = w;
    });
    haptic('success');
    winOpen = false;
  }
  function deleteWindow() {
    if (winIdx == null || !cfg) return;
    const i = winIdx;
    const removed = $state.snapshot(cfg.rules.windows[i]) as MinerScheduleWindow;
    save((c) => c.rules.windows.splice(i, 1));
    winOpen = false;
    toast.undo('Time window removed', () => save((c) => c.rules.windows.splice(i, 0, removed)));
  }
  const crossesMidnight = $derived(winDraft.end <= winDraft.start);

  // ----- pause-for apps
  let appDraft = $state('');
  function addApp() {
    const v = appDraft.trim();
    if (!v || !cfg) return;
    const name = /\.\w+$/.test(v) ? v : `${v}.exe`;
    if (cfg.rules.pause_processes.some((p) => p.toLowerCase() === name.toLowerCase())) {
      toast.warning(`${name} is already on the list`);
      return;
    }
    haptic('light');
    save((c) => c.rules.pause_processes.push(name));
    appDraft = '';
  }
  function removeApp(p: string) {
    haptic('light');
    save((c) => (c.rules.pause_processes = c.rules.pause_processes.filter((x) => x !== p)));
  }

  // ----- coin sheet
  let coinOpen = $state(false);
  let coinId = $state<string>('prl');
  let reveal = $state(false);
  let drafts = $state({ wallet: '', pool: '', worker: '' });
  function openCoin(id: string) {
    if (!cfg) return;
    coinId = id;
    reveal = false;
    const c = cfg.coins[id];
    drafts = { wallet: c.wallet, pool: c.pool, worker: c.worker };
    coinOpen = true;
  }
  const cc = $derived(cfg?.coins[coinId]);
  function commitField(k: 'wallet' | 'pool' | 'worker') {
    if (!cfg) return;
    const v = drafts[k].trim();
    if (v === cfg.coins[coinId][k]) return;
    if (k === 'pool' && !/^stratum(\+(tcp|ssl))?:\/\/[^\s:/]+:\d+$/.test(v)) {
      toast.warning('Pool should look like stratum+tcp://host:port');
      drafts.pool = cfg.coins[coinId].pool;
      return;
    }
    if ((k === 'worker' && !v) || /[\s"'\\]/.test(v)) {
      toast.warning(`That ${k} has characters BzMiner can't use`);
      drafts[k] = cfg.coins[coinId][k];
      return;
    }
    const id = coinId;
    save((c) => (c.coins[id][k] = v));
  }
  const masked = (w: string) => (w.length > 14 ? `${w.slice(0, 6)}••••••${w.slice(-6)}` : w ? '••••••' : '');

  // ----- default coins
  let defOpen = $state(false);
  function toggleDefault(id: string) {
    haptic('select');
    save((c) => (c.default_coins = c.default_coins.includes(id) ? c.default_coins.filter((x) => x !== id) : [...c.default_coins, id]));
  }

  // ----- hooks
  const HOOKS: { label: string; hook: MinerActionHook | null }[] = [
    { label: 'Do Nothing', hook: null },
    { label: 'Silent Mode', hook: { id: 'perf.set_mode', args: { mode: 'silent' } } },
    { label: 'Balanced Mode', hook: { id: 'perf.set_mode', args: { mode: 'balanced' } } },
    { label: 'Turbo Mode', hook: { id: 'perf.set_mode', args: { mode: 'turbo' } } },
  ];
  const hookKey = (h: MinerActionHook | null) => (h ? `${h.id}:${JSON.stringify(h.args)}` : 'none');
  function hookLabel(h: MinerActionHook | null) {
    if (!h) return 'Nothing';
    return HOOKS.find((x) => hookKey(x.hook) === hookKey(h))?.label ?? h.id;
  }
  let hookOpen = $state<null | 'on_start_action' | 'on_stop_action'>(null);
  let hookSheet = $state(false);
  function pickHook(h: MinerActionHook | null) {
    const k = hookOpen;
    if (!k) return;
    haptic('select');
    save((c) => (c[k] = h ? structuredClone(h) : null));
    hookSheet = false;
  }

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
      await load();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      importing = false;
    }
  }

  // ----- text fields (advanced)
  let adv = $state({ bzminer_path: '', api_host: '' });
  $effect(() => {
    if (cfg && !pending) adv = { bzminer_path: cfg.bzminer_path, api_host: cfg.api_host };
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

  const g = $derived(st.value?.gpu);
  const unsupported = $derived(caps.known && !caps.has('miner'));
  const deg = (v: number) => `${v}°`;
  const secs = (v: number) => (v >= 120 ? duration(v, 2) : `${v}s`);
</script>

<Page title="Miner Settings" large={false}>
  {#snippet actions()}
    <span class="saving" aria-live="polite">
      {#if saving}<Spinner size={16} />{:else if justSaved}<span class="ok"><Icon name="check" size={16} stroke={2.6} /> Saved</span>{/if}
    </span>
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="No Miner on This PC" body="The agent on this PC doesn't include the miner module." />
  {:else if err && !cfg}
    <EmptyState icon="warning" tone="bad" title="Couldn't Load Settings" body={err}>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={load}>Try Again</Button>{/snippet}
    </EmptyState>
  {:else if !cfg}
    <div class="stack">
      <Skeleton h="150px" r="var(--r-card)" />
      <Skeleton h="260px" r="var(--r-card)" />
      <Skeleton h="200px" r="var(--r-card)" />
    </div>
  {:else}
    <div class="stack">
      <!-- ============================================================ mining -->
      <section id="sec-mining">
        <ListGroup header="Mining" footer="The miner starts with your default coins when the PC boots, and picks up where it left off after the agent restarts.">
          <ListRow title="Miner Enabled" icon="miner" iconTint="warn" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.enabled} label="Miner enabled" onchange={(v) => save((c) => (c.enabled = v))} />{/snippet}
          </ListRow>
          <ListRow title="Start Automatically" subtitle="When the PC starts" icon="power" iconTint="good" chevron={false} disabled={!cfg.enabled}>
            {#snippet accessory()}<Switch checked={cfg!.auto_start} disabled={!cfg!.enabled} label="Start automatically" onchange={(v) => save((c) => (c.auto_start = v))} />{/snippet}
          </ListRow>
          <ListRow title="Resume After Restart" subtitle="If it was mining before" icon="restart" iconTint="cool" chevron={false} disabled={!cfg.enabled}>
            {#snippet accessory()}<Switch checked={cfg!.resume_after_restart} disabled={!cfg!.enabled} label="Resume after restart" onchange={(v) => save((c) => (c.resume_after_restart = v))} />{/snippet}
          </ListRow>
          <ListRow title="Default Coins" value={cfg.default_coins.length ? cfg.default_coins.map((id) => coinName(id)).join(', ') : 'None'} icon="coin" iconTint="warn" onclick={() => (defOpen = true)} />
        </ListGroup>
      </section>

      <!-- ============================================================ rules -->
      <section id="sec-rules">
        <ListGroup header="When to Mine" footer={cfg.rules.enabled ? 'Mining pauses on its own when any rule says no, and resumes after the delay once they all say yes. Idle detection works on Windows.' : 'Turn on to mine only on a schedule, when idle, on AC power or when no game is running.'}>
          <ListRow title="Use Rules" icon="calendar" iconTint="bad" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.rules.enabled} label="Use rules" onchange={(v) => save((c) => (c.rules.enabled = v))} />{/snippet}
          </ListRow>
          {#if cfg.rules.enabled}
            {#each cfg.rules.windows as w, i (i)}
              <ListRow title={`${hmText(w.start)} – ${hmText(w.end)}`} subtitle={daysText(w.days)} icon="clock" iconTint="none" onclick={() => editWindow(i)} />
            {/each}
            <ListRow title={cfg.rules.windows.length ? 'Add Time Window' : 'Any Time — Add a Schedule'} icon="plus" iconTint="none" chevron={false} onclick={() => editWindow(null)} />
          {/if}
        </ListGroup>
      </section>

      {#if cfg.rules.enabled}
        <ListGroup>
          <ListRow title="Only When Idle" subtitle={cfg.rules.require_idle ? `After ${cfg.rules.idle_minutes} min without input` : 'Mine even while you use the PC'} icon="moon" iconTint="cool" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.rules.require_idle} label="Only when idle" onchange={(v) => save((c) => (c.rules.require_idle = v))} />{/snippet}
          </ListRow>
          {#if cfg.rules.require_idle}
            <ListRow title="Idle For" chevron={false}>
              {#snippet accessory()}<NumStep label="Idle minutes" value={cfg!.rules.idle_minutes} min={1} max={120} format={(v) => `${v} min`} onchange={(v) => save((c) => (c.rules.idle_minutes = v), 600)} />{/snippet}
            </ListRow>
          {/if}
          <ListRow title="Plugged In Only" subtitle="Pause on battery" icon="battery-charging" iconTint="good" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.rules.require_ac_power} label="Plugged in only" onchange={(v) => save((c) => (c.rules.require_ac_power = v))} />{/snippet}
          </ListRow>
          <ListRow title="Pause When GPU Busy" subtitle={cfg.rules.gpu_busy_pct ? 'Other apps using the GPU above this' : 'Off'} icon="gpu" iconTint="accent" chevron={false}>
            {#snippet accessory()}<NumStep label="GPU busy threshold" value={cfg!.rules.gpu_busy_pct} min={0} max={95} step={5} format={(v) => (v ? `${v}%` : 'Off')} onchange={(v) => save((c) => (c.rules.gpu_busy_pct = v), 600)} />{/snippet}
          </ListRow>
          <ListRow title="Resume Delay" icon="history" iconTint="neutral" chevron={false}>
            {#snippet accessory()}<NumStep label="Resume delay" value={cfg!.rules.resume_delay_seconds} min={0} max={900} step={15} format={secs} onchange={(v) => save((c) => (c.rules.resume_delay_seconds = v), 600)} />{/snippet}
          </ListRow>
        </ListGroup>

        <ListGroup header="Pause for These Apps" footer="Mining stops while any of these are running — games, video editors, anything that needs the GPU.">
          <div class="apps">
            {#each cfg.rules.pause_processes as p (p)}
              <span class="app">
                <span class="mono">{p}</span>
                <button class="x" aria-label="Remove {p}" onclick={() => removeApp(p)}><Icon name="close" size={12} stroke={2.6} /></button>
              </span>
            {/each}
            <form
              class="addapp"
              onsubmit={(e) => {
                e.preventDefault();
                addApp();
              }}
            >
              <input bind:value={appDraft} placeholder="Add app, e.g. eldenring.exe" aria-label="App to pause for" autocapitalize="off" autocomplete="off" spellcheck="false" />
              <Button size="sm" variant="tinted" icon="plus" label="Add app" disabled={!appDraft.trim()} onclick={addApp} />
            </form>
          </div>
        </ListGroup>
      {/if}

      <!-- ============================================================ thermal -->
      <section id="sec-thermal">
        <ListGroup header="Thermal Guard" footer={`Above "ease off" for ${cfg.thermal.sustain_seconds}s the guard duty-cycles mining; at "stop" it pauses for ${secs(cfg.thermal.cooldown_seconds)} and resumes once ${cfg.thermal.resume_margin_c}° cooler.`}>
          <ListRow title="Thermal Guard" icon="shield" iconTint="good" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.thermal.enabled} label="Thermal guard" onchange={(v) => save((c) => (c.thermal.enabled = v))} />{/snippet}
          </ListRow>
          {#if cfg.thermal.enabled}
            <div class="preview">
              <ThermalBar label="GPU now" icon="gpu" value={g?.temp_c} warnAt={cfg.thermal.gpu_reduce_c} badAt={cfg.thermal.gpu_stop_c} max={100} detail={g?.hotspot_c != null ? `Hotspot ${Math.round(g.hotspot_c)}°` : undefined} />
            </div>
            <ListRow title="GPU Eases Off At" icon="thermometer" iconTint="warn" chevron={false}>
              {#snippet accessory()}<NumStep label="GPU ease off temperature" value={cfg!.thermal.gpu_reduce_c} min={60} max={cfg!.thermal.gpu_stop_c - 1} format={deg} onchange={(v) => save((c) => (c.thermal.gpu_reduce_c = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="GPU Stops At" icon="thermometer" iconTint="bad" chevron={false}>
              {#snippet accessory()}<NumStep label="GPU stop temperature" value={cfg!.thermal.gpu_stop_c} min={cfg!.thermal.gpu_reduce_c + 1} max={95} format={deg} onchange={(v) => save((c) => (c.thermal.gpu_stop_c = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="CPU Eases Off At" icon="cpu" iconTint="warn" chevron={false}>
              {#snippet accessory()}<NumStep label="CPU ease off temperature" value={cfg!.thermal.cpu_reduce_c} min={60} max={cfg!.thermal.cpu_stop_c - 1} format={deg} onchange={(v) => save((c) => (c.thermal.cpu_reduce_c = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="CPU Stops At" icon="cpu" iconTint="bad" chevron={false}>
              {#snippet accessory()}<NumStep label="CPU stop temperature" value={cfg!.thermal.cpu_stop_c} min={cfg!.thermal.cpu_reduce_c + 1} max={100} format={deg} onchange={(v) => save((c) => (c.thermal.cpu_stop_c = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="Sustained For" chevron={false}>
              {#snippet accessory()}<NumStep label="Sustain seconds" value={cfg!.thermal.sustain_seconds} min={5} max={120} step={5} format={secs} onchange={(v) => save((c) => (c.thermal.sustain_seconds = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="Cool-Down" chevron={false}>
              {#snippet accessory()}<NumStep label="Cooldown seconds" value={cfg!.thermal.cooldown_seconds} min={15} max={900} step={15} format={secs} onchange={(v) => save((c) => (c.thermal.cooldown_seconds = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="Resume When Cooler By" chevron={false}>
              {#snippet accessory()}<NumStep label="Resume margin" value={cfg!.thermal.resume_margin_c} min={2} max={20} format={deg} onchange={(v) => save((c) => (c.thermal.resume_margin_c = v), 700)} />{/snippet}
            </ListRow>
          {/if}
        </ListGroup>
      </section>

      <!-- ============================================================ power -->
      <section id="sec-power">
        <ListGroup header="Power & Cost" footer="Used for the after-electricity numbers. Extra watts covers the rest of the system kept awake by mining (screen off, fans, chipset).">
          <ListRow title="Electricity Price" icon="dollar" iconTint="good" chevron={false}>
            {#snippet accessory()}<NumStep label="Electricity price per kWh" value={cfg!.electricity_usd_per_kwh} min={0} max={1} step={0.01} format={(v) => `$${v.toFixed(2)}`} onchange={(v) => save((c) => (c.electricity_usd_per_kwh = v), 700)} />{/snippet}
          </ListRow>
          <ListRow title="Extra Watts" icon="bolt" iconTint="warn" chevron={false}>
            {#snippet accessory()}<NumStep label="Extra watts" value={cfg!.extra_watts} min={0} max={200} step={5} format={(v) => `${v} W`} onchange={(v) => save((c) => (c.extra_watts = v), 700)} />{/snippet}
          </ListRow>
        </ListGroup>
      </section>

      <!-- ============================================================ coins -->
      <section id="sec-coins">
        <ListGroup header="Coins" footer="Pool, wallet and tuning per coin. Changing these restarts that coin if it's mining.">
          {#each Object.entries(cfg.coins) as [id, c] (id)}
            <ListRow
              title={coinName(id)}
              subtitle={`${hostOf(c.pool)} · ${deviceOf(id).toUpperCase()}`}
              value={!c.wallet ? 'No Wallet' : c.enabled ? 'On' : 'Off'}
              icon="coin"
              iconTint={id === 'prl' ? 'warn' : id === 'erg' ? 'good' : 'cool'}
              onclick={() => openCoin(id)}
            />
          {/each}
        </ListGroup>
      </section>

      <!-- ============================================================ recovery -->
      <section id="sec-recovery">
        <ListGroup header="Crash Recovery" footer={`After a crash the miner retries with growing waits (${secs(cfg.restart.base_seconds)} → ${secs(cfg.restart.max_seconds)}) and gives up after ${cfg.restart.limit} tries. ${secs(cfg.restart.healthy_reset_seconds)} of healthy mining resets the count.`}>
          <ListRow title="Restart Attempts" icon="restart" iconTint="accent" chevron={false}>
            {#snippet accessory()}<NumStep label="Restart attempts" value={cfg!.restart.limit} min={0} max={20} format={(v) => (v ? String(v) : 'Never')} onchange={(v) => save((c) => (c.restart.limit = v), 600)} />{/snippet}
          </ListRow>
          <ListRow title="First Wait" chevron={false}>
            {#snippet accessory()}<NumStep label="First retry wait" value={cfg!.restart.base_seconds} min={5} max={120} step={5} format={secs} onchange={(v) => save((c) => (c.restart.base_seconds = v), 600)} />{/snippet}
          </ListRow>
          <ListRow title="Longest Wait" chevron={false}>
            {#snippet accessory()}<NumStep label="Longest retry wait" value={cfg!.restart.max_seconds} min={60} max={3600} step={60} format={secs} onchange={(v) => save((c) => (c.restart.max_seconds = v), 600)} />{/snippet}
          </ListRow>
          <ListRow title="Pool Silence Restart" subtitle="No pool contact for this long" chevron={false}>
            {#snippet accessory()}<NumStep label="Disconnect restart" value={cfg!.restart.disconnect_seconds} min={30} max={900} step={30} format={secs} onchange={(v) => save((c) => (c.restart.disconnect_seconds = v), 600)} />{/snippet}
          </ListRow>
          <ListRow title="Healthy Reset" chevron={false}>
            {#snippet accessory()}<NumStep label="Healthy reset" value={cfg!.restart.healthy_reset_seconds} min={60} max={3600} step={60} format={secs} onchange={(v) => save((c) => (c.restart.healthy_reset_seconds = v), 600)} />{/snippet}
          </ListRow>
        </ListGroup>
      </section>

      <!-- ============================================================ hooks -->
      <section id="sec-hooks">
        <ListGroup header="Automation" footer="Run an action whenever mining starts or stops — for example switch to Silent mode so the fans calm down when you're done.">
          <ListRow
            title="When Mining Starts"
            value={hookLabel(cfg.on_start_action)}
            icon="play"
            iconTint="good"
            onclick={() => {
              hookOpen = 'on_start_action';
              hookSheet = true;
            }}
          />
          <ListRow
            title="When Mining Stops"
            value={hookLabel(cfg.on_stop_action)}
            icon="pause"
            iconTint="neutral"
            onclick={() => {
              hookOpen = 'on_stop_action';
              hookSheet = true;
            }}
          />
          <ListRow title="Desktop Notifications" subtitle="Thermal stops, crashes, payouts" icon="bell" iconTint="bad" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.notify_desktop} label="Desktop notifications" onchange={(v) => save((c) => (c.notify_desktop = v))} />{/snippet}
          </ListRow>
        </ListGroup>
      </section>

      <!-- ============================================================ legacy -->
      <section id="sec-legacy">
        <ListGroup header="Legacy Pearl Setup" footer={legacy ? `Last import: ${legacy.fields} settings${legacy.mining_seconds ? `, ${duration(legacy.mining_seconds, 2)} of mining time` : ''}${legacy.history_points ? `, ${num(legacy.history_points)} history points` : ''}.` : 'Wallets, pool, mining time and history from the old pearl scripts.'}>
          <ListRow title="Folder" value={cfg.legacy.dir || 'Not found'} mono icon="folder" iconTint="neutral" chevron={false} />
          <ListRow title="Status" value={cfg.legacy.imported ? 'Imported' : 'Not imported'} icon={cfg.legacy.imported ? 'check-circle' : 'info'} iconTint={cfg.legacy.imported ? 'good' : 'neutral'} chevron={false} />
          <div class="holdrow">
            <HoldButton label={cfg.legacy.imported ? 'Hold to Re-import' : 'Hold to Import'} holdingLabel="Keep holding…" icon="download" tone="warn" full busy={importing} onconfirm={reimport} />
            <span>Re-importing overwrites coin settings with the legacy values.</span>
          </div>
        </ListGroup>
      </section>

      <!-- ============================================================ advanced -->
      <section id="sec-advanced">
        <ListGroup header="Advanced">
          <label class="frow">
            <span>BzMiner Path</span>
            <input class="mono" bind:value={adv.bzminer_path} onblur={() => commitAdv('bzminer_path')} onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} autocapitalize="off" autocomplete="off" spellcheck="false" />
          </label>
          <label class="frow">
            <span>API Host</span>
            <input class="mono" bind:value={adv.api_host} onblur={() => commitAdv('api_host')} onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} autocapitalize="off" autocomplete="off" spellcheck="false" />
          </label>
          <ListRow title="Pool Refresh" chevron={false}>
            {#snippet accessory()}<NumStep label="Pool refresh" value={cfg!.pool_refresh_seconds} min={30} max={1800} step={30} format={secs} onchange={(v) => save((c) => (c.pool_refresh_seconds = v), 600)} />{/snippet}
          </ListRow>
          <ListRow title="Price Refresh" chevron={false}>
            {#snippet accessory()}<NumStep label="Price refresh" value={cfg!.market_refresh_seconds} min={60} max={3600} step={60} format={secs} onchange={(v) => save((c) => (c.market_refresh_seconds = v), 600)} />{/snippet}
          </ListRow>
        </ListGroup>
      </section>
    </div>
  {/if}
</Page>

<!-- schedule window -->
<Sheet bind:open={winOpen} title={winIdx == null ? 'New Time Window' : 'Time Window'}>
  <div class="sheet">
    <div class="times">
      <label>
        <span>From</span>
        <input type="time" bind:value={winDraft.start} />
      </label>
      <Icon name="chevron-right" size={18} class="arrow" />
      <label>
        <span>Until</span>
        <input type="time" bind:value={winDraft.end} />
      </label>
    </div>
    {#if crossesMidnight}<p class="hint">Runs past midnight, ending the next morning.</p>{/if}
    <div class="days" role="group" aria-label="Days">
      {#each DAYS as d (d)}
        <button class="day press" class:on={!winDraft.days.length || winDraft.days.includes(d)} aria-pressed={!winDraft.days.length || winDraft.days.includes(d)} onclick={() => toggleDay(d)}>
          {d.slice(0, 1).toUpperCase()}{d.slice(1, 2)}
        </button>
      {/each}
    </div>
    <p class="hint">{daysText(winDraft.days)}</p>
    <div class="sheetacts">
      <Button variant="filled" size="lg" full onclick={commitWindow}>{winIdx == null ? 'Add Window' : 'Save'}</Button>
      {#if winIdx != null}<Button variant="plain" full onclick={deleteWindow}><span class="del">Delete Window</span></Button>{/if}
    </div>
  </div>
</Sheet>

<!-- coin -->
<Sheet bind:open={coinOpen} title={coinName(coinId)} subtitle={cc ? hostOf(cc.pool) : undefined} detents={['large']}>
  {#if cc && cfg}
    <div class="sheet" style="--cc:{coinColor(coinId)}">
      <ListGroup>
        <ListRow title="Enabled" chevron={false}>
          {#snippet accessory()}<Switch checked={cc.enabled} label="Coin enabled" onchange={(v) => save((c) => (c.coins[coinId].enabled = v))} />{/snippet}
        </ListRow>
      </ListGroup>
      <ListGroup header="Account" footer="Wallet addresses stay on your PC and are redacted from logs.">
        <div class="frow">
          <span>Wallet</span>
          {#if reveal}
            <input class="mono" bind:value={drafts.wallet} onblur={() => commitField('wallet')} placeholder="Paste address" autocapitalize="off" autocomplete="off" spellcheck="false" />
          {:else}
            <button class="masked mono" onclick={() => (reveal = true)}>{masked(cc.wallet) || 'Add wallet address'}</button>
          {/if}
          <Button round size="sm" variant="plain" icon={reveal ? 'eye' : 'edit'} label={reveal ? 'Hide wallet' : 'Edit wallet'} onclick={() => (reveal = !reveal)} />
        </div>
        <label class="frow">
          <span>Worker</span>
          <input class="mono" bind:value={drafts.worker} onblur={() => commitField('worker')} onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} autocapitalize="off" autocomplete="off" spellcheck="false" />
        </label>
        <label class="frow">
          <span>Pool</span>
          <input class="mono" bind:value={drafts.pool} onblur={() => commitField('pool')} onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} autocapitalize="off" autocomplete="off" spellcheck="false" inputmode="url" />
        </label>
      </ListGroup>
      <ListGroup header="Tuning" footer={deviceOf(coinId) === 'gpu' ? 'Lower intensity runs cooler and quieter at some hashrate cost. Default lets BzMiner decide.' : 'Reserve threads keep the PC responsive while mining on the CPU.'}>
        {#if deviceOf(coinId) === 'gpu'}
          <ListRow title="GPU Intensity" icon="gpu" iconTint="accent" chevron={false}>
            {#snippet accessory()}<NumStep label="GPU intensity" value={cc.gpu_intensity} min={0} max={30} format={(v) => (v ? String(v) : 'Default')} onchange={(v) => save((c) => (c.coins[coinId].gpu_intensity = v), 800)} />{/snippet}
          </ListRow>
        {:else}
          <ListRow title="CPU Threads" icon="cpu" iconTint="accent" chevron={false}>
            {#snippet accessory()}<NumStep label="CPU threads" value={cc.cpu_threads} min={0} max={64} format={(v) => (v ? String(v) : 'Auto')} onchange={(v) => save((c) => (c.coins[coinId].cpu_threads = v), 800)} />{/snippet}
          </ListRow>
          <ListRow title="Keep Free" icon="cpu" iconTint="neutral" chevron={false}>
            {#snippet accessory()}<NumStep label="Reserve threads" value={cc.cpu_reserve_threads} min={0} max={32} format={(v) => `${v} thr`} onchange={(v) => save((c) => (c.coins[coinId].cpu_reserve_threads = v), 800)} />{/snippet}
          </ListRow>
        {/if}
        <ListRow title="API Port" value={String(cc.api_port)} chevron={false} />
        {#if cc.extra_args.length}<ListRow title="Extra Arguments" value={cc.extra_args.join(' ')} mono chevron={false} />{/if}
      </ListGroup>
    </div>
  {/if}
</Sheet>

<!-- default coins -->
<Sheet bind:open={defOpen} title="Default Coins" subtitle="Mined when the miner starts on its own">
  {#if cfg}
    <div class="sheet">
      <ListGroup>
        {#each Object.keys(cfg.coins) as id (id)}
          <ListRow title={coinName(id)} subtitle={cfg.coins[id].wallet ? deviceOf(id).toUpperCase() : 'No wallet yet'} checked={cfg.default_coins.includes(id)} disabled={!cfg.coins[id].wallet} haptic={false} onclick={() => toggleDefault(id)} />
        {/each}
      </ListGroup>
    </div>
  {/if}
</Sheet>

<!-- hooks -->
<Sheet bind:open={hookSheet} title={hookOpen === 'on_start_action' ? 'When Mining Starts' : 'When Mining Stops'}>
  {#if cfg && hookOpen}
    <div class="sheet">
      <ListGroup>
        {#each HOOKS as h (h.label)}
          <ListRow title={h.label} checked={hookKey(cfg[hookOpen]) === hookKey(h.hook)} haptic={false} onclick={() => pickHook(h.hook)} />
        {/each}
        {#if cfg[hookOpen] && !HOOKS.some((h) => hookKey(h.hook) === hookKey(cfg![hookOpen!]))}
          <ListRow title={cfg[hookOpen]!.id} subtitle="Set in config.toml" checked chevron={false} />
        {/if}
      </ListGroup>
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
    scroll-margin-top: calc(var(--safe-top) + var(--nav-h) + 8px);
    border-radius: var(--r-card);
  }
  section:global(.flash) :global(.group),
  section:global(.flash) {
    animation: flash 1.4s var(--ease-out);
  }
  @keyframes flash {
    0%,
    40% {
      box-shadow: 0 0 0 3px var(--accent-soft);
    }
    100% {
      box-shadow: 0 0 0 3px transparent;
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
  .preview {
    padding: var(--sp-3) var(--card-pad) var(--sp-2);
    border-bottom: 0.5px solid var(--separator);
  }
  .apps {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    padding: var(--sp-3) var(--card-pad);
  }
  .app {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 32px;
    padding: 0 4px 0 12px;
    border-radius: var(--r-pill);
    background: var(--fill-2);
    color: var(--label);
    font-size: var(--fs-footnote);
  }
  .x {
    width: 26px;
    height: 26px;
    border-radius: 50%;
    border: 0;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label-2);
    cursor: pointer;
  }
  .addapp {
    display: flex;
    gap: var(--sp-2);
    width: 100%;
    margin-top: var(--sp-1);
  }
  .addapp input,
  .frow input {
    flex: 1;
    min-width: 0;
    height: 36px;
    border: 0;
    background: var(--fill-3);
    border-radius: var(--r-sm);
    padding: 0 10px;
    color: var(--label);
    font-size: var(--fs-subhead);
  }
  .addapp input:focus,
  .frow input:focus {
    outline: 2px solid var(--accent-soft);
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
  .frow input.mono {
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
  }
  .masked {
    flex: 1;
    min-width: 0;
    text-align: left;
    border: 0;
    background: none;
    color: var(--label-2);
    font-size: var(--fs-footnote);
    padding: 8px 0;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
  .times {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .times label {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
    background: var(--surface);
    border-radius: var(--r-card);
    padding: var(--sp-3) var(--card-pad);
  }
  .times span {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .times input {
    border: 0;
    background: none;
    color: var(--label);
    font-size: var(--fs-title2);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    padding: 0;
    width: 100%;
    color-scheme: light dark;
  }
  .times :global(.arrow) {
    color: var(--label-4);
  }
  .days {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 6px;
  }
  .day {
    height: 44px;
    border-radius: var(--r-control);
    border: 0;
    background: var(--fill-2);
    color: var(--label-2);
    font-weight: var(--w-semibold);
    font-size: var(--fs-subhead);
    cursor: pointer;
  }
  .day.on {
    background: var(--accent);
    color: var(--on-accent);
  }
  .hint {
    margin: -4px 2px 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .sheetacts {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }
  .del {
    color: var(--bad);
  }
</style>
