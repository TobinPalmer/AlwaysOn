<!--
  Miner settings: every everyday `[miner]` option, applied immediately (shared coalesced PUT, rolled
  back on error — see configStore). Crash recovery, start/stop actions, legacy import and BzMiner
  plumbing live one level down on miner/advanced.
  Deep links: #/miner/config?section=mining|rules|thermal|power|coins  ·  &coin=erg (highlights that
  coin and opens its sheet)  ·  section=recovery|hooks|legacy|advanced → redirects to miner/advanced.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { duration } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { MinerHistory, MinerScheduleWindow, MinerStatus } from '$lib/types/miner';
  import NumStep from './NumStep.svelte';
  import ThermalBar from './ThermalBar.svelte';
  import PriceField from './PriceField.svelte';
  import TouSheet from './TouSheet.svelte';
  import AppPicker from './AppPicker.svelte';
  import AppTile from './AppTile.svelte';
  import { minerCfg, type MinerConfigX } from './configStore.svelte';
  import { suggestWindow } from './ruleSuggest';
  import { DAYS, daysText, hmText, coinColor, holdIcon, holdText, minToHm } from './shared';

  let { params }: PageProps = $props();

  const st = topic<MinerStatus>('miner');
  const cfg = $derived(minerCfg.cfg);
  const save = (mut: (c: MinerConfigX) => void, delay = 0) => minerCfg.save(mut, delay);
  $effect(() => {
    minerCfg.load();
  });

  const COIN_META: Record<string, { name: string; device: 'gpu' | 'cpu' }> = { prl: { name: 'Pearl', device: 'gpu' }, erg: { name: 'Ergo', device: 'gpu' }, xmr: { name: 'Monero', device: 'cpu' } };
  const coinName = (id: string) => st.value?.coins.find((c) => c.id === id)?.name ?? COIN_META[id]?.name ?? id.toUpperCase();
  const deviceOf = (id: string) => st.value?.coins.find((c) => c.id === id)?.device ?? COIN_META[id]?.device ?? 'gpu';
  const hostOf = (pool: string) => pool.replace(/^stratum\+?\w*:\/\//, '');

  // ----- deep links
  const ADVANCED = ['recovery', 'restart', 'hooks', 'actions', 'notifications', 'legacy', 'advanced', 'engine'];
  let didLink = false;
  function flash(el: Element | null | undefined) {
    if (!el) return;
    el.classList.remove('flash');
    void (el as HTMLElement).offsetWidth;
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 2000);
  }
  $effect(() => {
    const sec = params.section;
    if (sec && ADVANCED.includes(sec)) {
      nav.replace('miner/advanced', { section: sec });
      return;
    }
    const c = cfg;
    if (!c || didLink) return;
    didLink = true;
    const coin = params.coin && c.coins[params.coin] ? params.coin : null;
    if (!sec && !coin) return;
    tick().then(() => {
      const section = document.getElementById(`sec-${coin ? 'coins' : sec}`);
      const row = coin ? document.querySelector(`[data-coin="${coin}"]`)?.closest('.lrow') : null;
      (row ?? section)?.scrollIntoView({ block: row ? 'center' : 'start', behavior: 'auto' });
      flash(section);
      if (row) {
        flash(row);
        setTimeout(() => openCoin(coin!), 900);
      }
    });
  });

  // ----- live rules state + "mine anyway"
  type Rules = MinerStatus['rules'] & { override_until_ms?: number | null };
  const rules = $derived(st.value?.rules as Rules | undefined);
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(t);
  });
  const overrideUntil = $derived(rules?.override_until_ms && rules.override_until_ms > now ? rules.override_until_ms : null);
  const clockOf = (ms: number) => {
    const d = new Date(ms);
    return hmText(minToHm(d.getHours() * 60 + d.getMinutes()));
  };
  let overriding = $state(false);
  async function mineAnyway(minutes: number) {
    overriding = true;
    try {
      await api.post('/miner/override', { minutes });
      haptic(minutes ? 'success' : 'light');
      now = Date.now();
      if (minutes) toast.show(`Mining for the next hour — rules resume at ${clockOf(Date.now() + minutes * 60e3)}`, { icon: 'bolt' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      overriding = false;
    }
  }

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
  function removeWindow(i: number) {
    if (!cfg) return;
    const removed = $state.snapshot(cfg.rules.windows[i]) as MinerScheduleWindow;
    save((c) => c.rules.windows.splice(i, 1));
    winOpen = false;
    toast.undo('Time window removed', () => save((c) => c.rules.windows.splice(i, 0, removed)));
  }
  const crossesMidnight = $derived(winDraft.end <= winDraft.start);

  // ----- schedule suggestion from the last 30 days
  const DISMISS_KEY = 'ao.miner.suggest.dismissed';
  let hist = $state<MinerHistory | null>(null);
  let dismissed = $state(typeof localStorage !== 'undefined' ? localStorage.getItem(DISMISS_KEY) : null);
  $effect(() => {
    api
      .get<MinerHistory>('/miner/history', { query: { range: '30d' } })
      .then((h) => (hist = h))
      .catch(() => {});
  });
  const suggestion = $derived(hist && cfg ? suggestWindow(hist, cfg.rules.enabled ? cfg.rules.windows : []) : null);
  const showSuggest = $derived(!!suggestion && dismissed !== `${suggestion.from}-${suggestion.to}`);
  const spanText = (from: string, to: string) => `${hmText(from)}–${hmText(to)}`;
  function applySuggestion() {
    if (!cfg || !suggestion) return;
    const prev = { enabled: cfg.rules.enabled, windows: $state.snapshot(cfg.rules.windows) as MinerScheduleWindow[] };
    const s = suggestion;
    haptic('success');
    save((c) => {
      c.rules.enabled = true;
      c.rules.windows = structuredClone(s.windows);
    });
    toast.undo(`Mining now skips ${spanText(s.from, s.to)}`, () =>
      save((c) => {
        c.rules.enabled = prev.enabled;
        c.rules.windows = prev.windows;
      }),
    );
  }
  function dismissSuggestion() {
    if (!suggestion) return;
    haptic('light');
    dismissed = `${suggestion.from}-${suggestion.to}`;
    localStorage.setItem(DISMISS_KEY, dismissed);
  }

  // ----- pause-for apps
  interface InstalledApp {
    name: string;
    exe: string;
    source: string;
    icon_url: string | null;
  }
  let pickerOpen = $state(false);
  let installed = $state<Record<string, InstalledApp>>({});
  $effect(() => {
    // names + icons for the list (backend gap: GET /apps/installed?kind=game)
    api
      .get<{ apps: InstalledApp[] }>('/apps/installed', { query: { kind: 'game' } })
      .then((r) => (installed = Object.fromEntries(r.apps.map((a) => [a.exe.toLowerCase(), a]))))
      .catch(() => {});
  });
  const SRC: Record<string, string> = { steam: 'Steam', xbox: 'Xbox', epic: 'Epic Games' };
  const appOf = (exe: string) => installed[exe.toLowerCase()];
  const appName = (exe: string) => appOf(exe)?.name ?? exe.replace(/\.exe$/i, '').replace(/^./, (ch) => ch.toUpperCase());
  const appSub = (exe: string) => (appOf(exe) ? `${SRC[appOf(exe).source] ?? 'Game'} · ${exe}` : exe);
  function setApp(exe: string, on: boolean) {
    if (!cfg) return;
    const lc = exe.toLowerCase();
    const has = cfg.rules.pause_processes.some((p) => p.toLowerCase() === lc);
    if (on && !has) save((c) => c.rules.pause_processes.push(exe));
    if (!on && has) save((c) => (c.rules.pause_processes = c.rules.pause_processes.filter((p) => p.toLowerCase() !== lc)));
  }
  function removeApp(exe: string) {
    if (!cfg) return;
    const i = cfg.rules.pause_processes.indexOf(exe);
    haptic('light');
    save((c) => c.rules.pause_processes.splice(i, 1));
    toast.undo(`${appName(exe)} removed`, () => save((c) => c.rules.pause_processes.splice(Math.min(i, c.rules.pause_processes.length), 0, exe)));
  }

  // ----- power
  let touOpen = $state(false);
  const tou = $derived(cfg?.tou_rates ?? []);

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
  function setCoinEnabled(id: string, v: boolean) {
    haptic('select');
    save((c) => (c.coins[id].enabled = v));
  }

  // ----- default coins
  let defOpen = $state(false);
  function toggleDefault(id: string) {
    haptic('select');
    save((c) => (c.default_coins = c.default_coins.includes(id) ? c.default_coins.filter((x) => x !== id) : [...c.default_coins, id]));
  }

  const g = $derived(st.value?.gpu);
  const unsupported = $derived(caps.known && !caps.has('miner'));
  const deg = (v: number) => `${v}°`;
  const secs = (v: number) => (v >= 120 ? duration(v, 2) : `${v}s`);
</script>

<Page title="Miner Settings" large={false}>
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
      <Skeleton h="200px" r="var(--r-card)" />
      <Skeleton h="260px" r="var(--r-card)" delay={80} />
      <Skeleton h="200px" r="var(--r-card)" delay={160} />
    </div>
  {:else}
    <div class="stack">
      <!-- ============================================================ mining -->
      <section id="sec-mining">
        <ListGroup header="Mining" footer="Start Automatically mines your default coins whenever AlwaysOn starts with the PC. Resume After Restart picks up where it left off after an update or crash.">
          <ListRow title="Miner Enabled" icon="miner" iconTint="warn" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.enabled} label="Miner enabled" onchange={(v) => save((c) => (c.enabled = v))} />{/snippet}
          </ListRow>
          <ListRow title="Start Automatically" subtitle="Resume mining when AlwaysOn starts" icon="power" iconTint="good" chevron={false} disabled={!cfg.enabled}>
            {#snippet accessory()}<Switch checked={cfg!.auto_start} disabled={!cfg!.enabled} label="Start Automatically" onchange={(v) => save((c) => (c.auto_start = v))} />{/snippet}
          </ListRow>
          <ListRow title="Resume After Restart" subtitle="If it was mining before" icon="restart" iconTint="cool" chevron={false} disabled={!cfg.enabled}>
            {#snippet accessory()}<Switch checked={cfg!.resume_after_restart} disabled={!cfg!.enabled} label="Resume after restart" onchange={(v) => save((c) => (c.resume_after_restart = v))} />{/snippet}
          </ListRow>
          <ListRow title="Default Coins" value={cfg.default_coins.length ? cfg.default_coins.map((id) => coinName(id)).join(', ') : 'None'} icon="coin" iconTint="warn" chevron onclick={() => (defOpen = true)} />
        </ListGroup>
      </section>

      <!-- ============================================================ rules -->
      <section id="sec-rules">
        <ListGroup header="When to Mine" footer={cfg.rules.enabled ? 'Mining pauses on its own when any rule says no, and resumes after the delay once they all say yes.' : 'Turn on to mine only on a schedule, when idle, on AC power or when no game is running.'}>
          <ListRow title="Use Rules" icon="calendar" iconTint="bad" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.rules.enabled} label="Use rules" onchange={(v) => save((c) => (c.rules.enabled = v))} />{/snippet}
          </ListRow>
          {#if cfg.rules.enabled}
            {#if overrideUntil}
              <ListRow title="Mining Anyway" subtitle={`Rules resume at ${clockOf(overrideUntil)}`} icon="bolt" iconTint="warn" chevron={false}>
                {#snippet accessory()}<Button size="sm" variant="gray" loading={overriding} onclick={() => mineAnyway(0)}>End</Button>{/snippet}
              </ListRow>
            {:else if rules && !rules.allowed}
              <ListRow title={holdText(rules.hold_reason)} subtitle="Your rules are holding the miner" icon={holdIcon(rules.hold_reason)} iconTint="neutral" chevron={false}>
                {#snippet accessory()}<Button size="sm" variant="tinted" loading={overriding} onclick={() => mineAnyway(60)}>Mine 1 h</Button>{/snippet}
              </ListRow>
            {:else if rules}
              <ListRow title="Mining Allowed Now" subtitle="Every rule says yes" icon="check-circle" iconTint="good" chevron={false} />
            {/if}
            {#each cfg.rules.windows as w, i (i)}
              <ContextMenu
                items={[
                  { label: 'Edit', icon: 'edit', run: () => editWindow(i) },
                  { label: 'Delete', icon: 'trash', destructive: true, run: () => removeWindow(i) },
                ]}
              >
                <ListRow title={`${hmText(w.start)} – ${hmText(w.end)}`} subtitle={daysText(w.days)} icon="clock" iconTint="cool" chevron onclick={() => editWindow(i)} />
              </ContextMenu>
            {/each}
            <ListRow title={cfg.rules.windows.length ? 'Add Time Window' : 'Any Time — Add a Schedule'} icon="plus" iconTint="good" chevron={false} onclick={() => editWindow(null)} />
          {/if}
        </ListGroup>
      </section>

      {#if showSuggest && suggestion}
        <div class="suggest" role="note">
          <span class="sicon"><Icon name="sparkle" size={18} stroke={2} /></span>
          <div class="stext">
            <p class="stitle">Mining keeps stopping {spanText(suggestion.from, suggestion.to)}</p>
            <p class="sbody">On {suggestion.days} of the last {suggestion.total} days — probably while you game. Leave that time out of the schedule so it stops getting in your way?</p>
            <div class="sacts">
              <Button size="sm" variant="filled" icon="plus" onclick={applySuggestion}>Skip {spanText(suggestion.from, suggestion.to)}</Button>
              <Button size="sm" variant="plain" onclick={dismissSuggestion}>Not Now</Button>
            </div>
          </div>
        </div>
      {/if}

      {#if cfg.rules.enabled}
        <ListGroup>
          <ListRow title="Only When Idle" subtitle="Pause while you're using the PC" icon="moon" iconTint="cool" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.rules.require_idle} label="Only when idle" onchange={(v) => save((c) => (c.rules.require_idle = v))} />{/snippet}
          </ListRow>
          {#if cfg.rules.require_idle}
            <ListRow title="Idle For" subtitle="No mouse or keyboard input" icon="clock" iconTint="neutral" chevron={false}>
              {#snippet accessory()}<NumStep label="Idle minutes" value={cfg!.rules.idle_minutes} min={1} max={120} format={(v) => `${v} min`} onchange={(v) => save((c) => (c.rules.idle_minutes = v), 600)} />{/snippet}
            </ListRow>
          {/if}
          <ListRow title="Plugged In Only" subtitle="Pause on battery" icon="battery-charging" iconTint="good" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.rules.require_ac_power} label="Plugged in only" onchange={(v) => save((c) => (c.rules.require_ac_power = v))} />{/snippet}
          </ListRow>
          <ListRow title="Pause When GPU Busy" subtitle={cfg.rules.gpu_busy_pct ? 'Other apps above this load' : 'Off'} icon="gpu" iconTint="accent" chevron={false}>
            {#snippet accessory()}<NumStep label="GPU busy threshold" value={cfg!.rules.gpu_busy_pct} min={0} max={95} step={5} format={(v) => (v ? `${v}%` : 'Off')} onchange={(v) => save((c) => (c.rules.gpu_busy_pct = v), 600)} />{/snippet}
          </ListRow>
          <ListRow title="Resume Delay" subtitle="After every rule says yes" icon="history" iconTint="neutral" chevron={false}>
            {#snippet accessory()}<NumStep label="Resume delay" value={cfg!.rules.resume_delay_seconds} min={0} max={900} step={15} format={secs} onchange={(v) => save((c) => (c.rules.resume_delay_seconds = v), 600)} />{/snippet}
          </ListRow>
        </ListGroup>

        <section id="sec-apps">
          <ListGroup header="Pause for These Apps" footer="Mining stops while any of these run — games, video editors, anything that needs the GPU. Long-press to remove.">
            {#each cfg.rules.pause_processes as p (p)}
              <ContextMenu items={[{ label: 'Remove', icon: 'trash', destructive: true, run: () => removeApp(p) }]}>
                <ListRow title={appName(p)} subtitle={appSub(p)} chevron={false}>
                  {#snippet leading()}<AppTile name={p} src={appOf(p)?.icon_url} size={30} />{/snippet}
                  {#snippet accessory()}
                    <button class="rm press" aria-label="Remove {appName(p)}" onclick={() => removeApp(p)}><span><Icon name="close" size={12} stroke={2.8} /></span></button>
                  {/snippet}
                </ListRow>
              </ContextMenu>
            {/each}
            <ListRow title={cfg.rules.pause_processes.length ? 'Add Apps…' : 'Choose Apps…'} subtitle="Running apps, installed games or any .exe" icon="plus" iconTint="good" chevron onclick={() => (pickerOpen = true)} />
          </ListGroup>
        </section>
      {/if}

      <!-- ============================================================ thermal -->
      <section id="sec-thermal">
        <ListGroup header="Thermal Guard" footer={`Above "ease off" for ${cfg.thermal.sustain_seconds}s the guard duty-cycles mining; at "stop" it pauses for ${secs(cfg.thermal.cooldown_seconds)} and resumes once ${cfg.thermal.resume_margin_c}° cooler. Drag the marks on the bar or use the steppers.`}>
          <ListRow title="Thermal Guard" icon="shield" iconTint="good" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.thermal.enabled} label="Thermal guard" onchange={(v) => save((c) => (c.thermal.enabled = v))} />{/snippet}
          </ListRow>
          {#if cfg.thermal.enabled}
            <div class="preview">
              <ThermalBar
                label="GPU now"
                icon="gpu"
                value={g?.temp_c}
                warnAt={cfg.thermal.gpu_reduce_c}
                badAt={cfg.thermal.gpu_stop_c}
                max={100}
                detail={g?.hotspot_c != null ? `Hotspot ${Math.round(g.hotspot_c)}°` : undefined}
                onlimits={(w, b) =>
                  save((c) => {
                    c.thermal.gpu_reduce_c = w;
                    c.thermal.gpu_stop_c = b;
                  })}
              />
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
            <ListRow title="Sustained For" icon="clock" iconTint="neutral" chevron={false}>
              {#snippet accessory()}<NumStep label="Sustain seconds" value={cfg!.thermal.sustain_seconds} min={5} max={120} step={5} format={secs} onchange={(v) => save((c) => (c.thermal.sustain_seconds = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="Cool-Down" icon="fan" iconTint="cool" chevron={false}>
              {#snippet accessory()}<NumStep label="Cooldown seconds" value={cfg!.thermal.cooldown_seconds} min={15} max={900} step={15} format={secs} onchange={(v) => save((c) => (c.thermal.cooldown_seconds = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="Resume When Cooler By" icon="thermometer" iconTint="good" chevron={false}>
              {#snippet accessory()}<NumStep label="Resume margin" value={cfg!.thermal.resume_margin_c} min={2} max={20} format={deg} onchange={(v) => save((c) => (c.thermal.resume_margin_c = v), 700)} />{/snippet}
            </ListRow>
          {/if}
        </ListGroup>
      </section>

      <!-- ============================================================ power -->
      <section id="sec-power">
        <ListGroup header="Power & Cost" footer="Used for the after-electricity numbers. Extra watts covers the rest of the system kept awake by mining (screen off, fans, chipset).">
          <ListRow title={tou.length ? 'Standard Rate' : 'Electricity Price'} subtitle={tou.length ? 'Outside time-of-use windows' : undefined} icon="dollar" iconTint="good" chevron={false}>
            {#snippet accessory()}<PriceField value={cfg!.electricity_usd_per_kwh} label="Electricity price" onchange={(v) => save((c) => (c.electricity_usd_per_kwh = v))} />{/snippet}
          </ListRow>
          <ListRow title="Time-of-Use Rates" subtitle={tou.length ? undefined : 'Peak and off-peak prices'} value={tou.length ? `${tou.length} ${tou.length === 1 ? 'rate' : 'rates'}` : 'Off'} icon="clock" iconTint="cool" chevron onclick={() => (touOpen = true)} />
          <ListRow title="Extra Watts" icon="bolt" iconTint="warn" chevron={false}>
            {#snippet accessory()}<NumStep label="Extra watts" value={cfg!.extra_watts} min={0} max={200} step={5} format={(v) => `${v} W`} onchange={(v) => save((c) => (c.extra_watts = v), 700)} />{/snippet}
          </ListRow>
        </ListGroup>
      </section>

      <!-- ============================================================ coins -->
      <section id="sec-coins">
        <ListGroup header="Coins" footer="Pool, wallet and tuning per coin. Changing these restarts that coin if it's mining.">
          {#each Object.entries(cfg.coins) as [id, c] (id)}
            <ContextMenu
              title={coinName(id)}
              items={[
                { label: 'Edit…', icon: 'edit', run: () => openCoin(id) },
                { label: c.enabled ? 'Turn Off' : 'Turn On', icon: c.enabled ? 'pause' : 'play', disabled: !c.wallet, run: () => setCoinEnabled(id, !c.enabled) },
              ]}
            >
              <ListRow
                title={coinName(id)}
                subtitle={`${hostOf(c.pool)} · ${deviceOf(id).toUpperCase()}`}
                value={!c.wallet ? 'No Wallet' : c.enabled ? 'On' : 'Off'}
                icon="coin"
                iconTint={id === 'prl' ? 'warn' : id === 'erg' ? 'good' : 'cool'}
                chevron
                onclick={() => openCoin(id)}
              >
                <span hidden data-coin={id}></span>
              </ListRow>
            </ContextMenu>
          {/each}
        </ListGroup>
      </section>

      <!-- ============================================================ advanced -->
      <ListGroup>
        <ListRow title="Advanced" subtitle="Crash recovery, start & stop actions, legacy import" icon="sliders" iconTint="neutral" to="miner/advanced" />
      </ListGroup>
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
      {#if winIdx != null}<Button variant="plain" full onclick={() => removeWindow(winIdx!)}><span class="del">Delete Window</span></Button>{/if}
    </div>
  </div>
</Sheet>

<!-- coin -->
<Sheet bind:open={coinOpen} title={coinName(coinId)} subtitle={cc ? hostOf(cc.pool) : undefined} detents={['large']}>
  {#if cc && cfg}
    <div class="sheet" style="--cc:{coinColor(coinId)}">
      <ListGroup footer={cc.wallet ? undefined : 'Add a wallet address below to mine this coin.'}>
        <ListRow title="Enabled" chevron={false}>
          {#snippet accessory()}<Switch checked={cc.enabled} disabled={!cc.wallet && !cc.enabled} label="Coin enabled" onchange={(v) => setCoinEnabled(coinId, v)} />{/snippet}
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
        <ListRow title="API Port" value={String(cc.api_port)} icon="network" iconTint="neutral" chevron={false} />
        {#if cc.extra_args.length}<ListRow title="Extra Arguments" value={cc.extra_args.join(' ')} mono icon="terminal" iconTint="neutral" chevron={false} />{/if}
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

{#if cfg}
  <AppPicker bind:open={pickerOpen} selected={cfg.rules.pause_processes} ontoggle={setApp} />
  <TouSheet bind:open={touOpen} rates={tou} standard={cfg.electricity_usd_per_kwh} onchange={(r) => save((c) => (c.tou_rates = r), 400)} />
{/if}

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
  /* deep-link highlight: a ring around the section + a tint over the linked row (opacity only) */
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
  .stack :global(.lrow.flash) {
    position: relative;
  }
  .stack :global(.lrow.flash)::after {
    content: '';
    position: absolute;
    inset: 0;
    background: var(--accent-soft);
    pointer-events: none;
    animation: ring 2s var(--ease-out) forwards;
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
    section:global(.flash)::after,
    .stack :global(.lrow.flash)::after {
      animation-duration: 2.4s;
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
  .preview {
    padding: var(--sp-3) var(--card-pad) var(--sp-2);
    border-bottom: 0.5px solid var(--separator);
  }

  /* schedule suggestion */
  .suggest {
    display: flex;
    gap: var(--sp-3);
    padding: var(--sp-4) var(--card-pad);
    border-radius: var(--r-card);
    background: var(--surface);
    animation: ao-fade-in 0.3s var(--ease-out);
  }
  .sicon {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
  }
  .stext {
    flex: 1;
    min-width: 0;
  }
  .stitle {
    margin: 4px 0 2px;
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .sbody {
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.35;
  }
  .sacts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }

  /* pause-for apps: 44 px remove target around a small filled circle */
  .rm {
    width: 44px;
    height: 44px;
    margin: -6px -10px -6px 0;
    border: 0;
    padding: 0;
    background: none;
    display: grid;
    place-items: center;
    cursor: pointer;
    color: var(--label-2);
  }
  .rm span {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
  }
  .rm:hover span {
    background: var(--fill-1, var(--fill));
    color: var(--label);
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
    font-size: var(--fs-subhead);
  }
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
