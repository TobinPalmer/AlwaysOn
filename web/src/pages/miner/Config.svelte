<!--
  Miner settings: every everyday `[miner]` option, applied immediately (shared coalesced PUT, rolled
  back on error — see configStore). Crash recovery, start/stop actions, legacy import and BzMiner
  plumbing live one level down on miner/advanced.
  Deep links: #/miner/config?section=mining|rules|thermal|power|coins  ·  &coin=prl (highlights that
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
  import { api, ApiError } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps, session } from '$lib/core/session.svelte.js';
  import { duration, money } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import type { VpnTopic } from '$lib/types/extras';
  import type { MinerHistory, MinerScheduleWindow, MinerStatus } from '$lib/types/miner';
  import NumStep from './NumStep.svelte';
  import ThermalBar from './ThermalBar.svelte';
  import PriceField from './PriceField.svelte';
  import TouSheet from './TouSheet.svelte';
  import AppPicker from './AppPicker.svelte';
  import AppTile from './AppTile.svelte';
  import { minerCfg, setPowerLimit, GPU_PL, type MinerConfigX } from './configStore.svelte.js';
  import { suggestWindow, allowedMask } from './ruleSuggest';
  import { DAYS, daysText, hmText, coinColor, holdIcon, holdText, minToHm, joinMeta } from './shared';
  import { loadInstalled, appOf, appName, appIcon } from './apps.svelte.js';
  import { walletError, walletHint, poolError } from './wallet';
  import WalletScan from './WalletScan.svelte';
  import CoinBadge from './CoinBadge.svelte';

  let { params }: PageProps = $props();

  const st = topic<MinerStatus>('miner');
  const cfg = $derived(minerCfg.cfg);
  const save = (mut: (c: MinerConfigX) => void, delay = 0) => minerCfg.save(mut, delay);
  $effect(() => {
    minerCfg.load();
  });

  // names and devices come from the agent's coin list (status topic), so a new coin needs no UI change
  const coinSym = (id: string) => st.value?.coins.find((c) => c.id === id)?.symbol ?? id.toUpperCase();
  const coinName = (id: string) => st.value?.coins.find((c) => c.id === id)?.name ?? id.toUpperCase();
  const deviceOf = (id: string) => st.value?.coins.find((c) => c.id === id)?.device ?? 'gpu';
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
  const reduceMotion = () =>
    document.documentElement.dataset.motion === 'reduce' || (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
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
  // ----- profit floor (backend gap rules.profit_floor): hold while projected net < min $/day
  const pf = $derived(cfg?.rules.profit_floor);
  const netNowText = $derived.by(() => {
    const n = st.value?.earnings?.net_daily_usd;
    if (n == null) return 'Gross at current prices minus power at the current rate';
    const holding = /profit/i.test(rules?.hold_reason ?? '');
    return `${holding ? 'Paused · ' : ''}Now ${n < 0 ? '−' : ''}${money(Math.abs(n))}/day net`;
  });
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
  let anywayMenu = $state<ContextMenu>();
  const durText = (min: number) => (min < 60 ? `${min} min` : `${Math.round((min / 60) * 10) / 10} h`);
  /** minutes from now until 8 AM tomorrow (for "Until Morning") */
  const untilMorning = () => {
    const d = new Date();
    const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + (d.getHours() >= 8 ? 1 : 0), 8, 0, 0, 0);
    return Math.max(30, Math.round((t.getTime() - d.getTime()) / 60e3));
  };
  const anywayItems = $derived([
    { label: 'For 30 Minutes', icon: 'clock' as const, run: () => mineAnyway(30) },
    { label: 'For 1 Hour', icon: 'clock' as const, run: () => mineAnyway(60) },
    { label: 'For 3 Hours', icon: 'clock' as const, run: () => mineAnyway(180) },
    { label: `Until ${hmText('08:00')}`, icon: 'moon' as const, run: () => mineAnyway(untilMorning(), true) },
  ]);
  async function mineAnyway(minutes: number, morning = false) {
    overriding = true;
    try {
      await api.post('/miner/override', { minutes });
      haptic(minutes ? 'success' : 'light');
      now = Date.now();
      if (minutes)
        toast.show(`Mining anyway ${morning ? `until ${clockOf(Date.now() + minutes * 60e3)}` : `for ${durText(minutes)} — rules resume at ${clockOf(Date.now() + minutes * 60e3)}`}`, {
          icon: 'bolt',
        });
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
  const suggestion = $derived(hist && cfg ? suggestWindow(hist, cfg.rules.enabled ? cfg.rules.windows : [], cfg.rules.pause_processes) : null);
  const showSuggest = $derived(!!suggestion && dismissed !== `${suggestion.from}-${suggestion.to}`);
  const spanText = (from: string, to: string) => `${hmText(from)}–${hmText(to)}`;
  // 24 h preview: today's schedule with how often mining stopped, and the schedule after the change
  const strip = $derived.by(() => {
    if (!suggestion || !cfg) return null;
    const before = allowedMask(cfg.rules.enabled ? cfg.rules.windows : []);
    const after = allowedMask(suggestion.windows);
    return before.map((on, i) => ({ on, after: after[i], off: suggestion.profile[i] ?? 0, skip: on && !after[i] }));
  });
  function applySuggestion() {
    if (!cfg || !suggestion) return;
    if (suggestion.kind === 'app' && suggestion.exe) {
      const exe = suggestion.exe;
      const wasOn = cfg.rules.enabled;
      haptic('success');
      save((c) => {
        c.rules.enabled = true;
        if (!c.rules.pause_processes.some((p) => p.toLowerCase() === exe)) c.rules.pause_processes.push(exe);
      });
      tick().then(() => document.getElementById('sec-apps')?.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' }));
      toast.undo(`Mining now pauses while ${appName(exe)} runs`, () =>
        save((c) => {
          c.rules.enabled = wasOn;
          c.rules.pause_processes = c.rules.pause_processes.filter((p) => p.toLowerCase() !== exe);
        }),
      );
      return;
    }
    const prev = { enabled: cfg.rules.enabled, windows: $state.snapshot(cfg.rules.windows) as MinerScheduleWindow[] };
    const s = suggestion;
    haptic('success');
    save((c) => {
      c.rules.enabled = true;
      c.rules.windows = structuredClone(s.windows);
    });
    // show the result in place: highlight the window rows the change created (or reshaped)
    const key = (w: MinerScheduleWindow) => `${w.start}-${w.end}-${w.days.join(',')}`;
    const before = new Set(prev.enabled ? prev.windows.map(key) : []);
    const changed = s.windows.map((w, i) => (before.has(key(w)) ? -1 : i)).filter((i) => i >= 0);
    tick().then(() => {
      const rows = changed.map((i) => document.querySelector(`[data-win="${i}"]`)?.closest('.lrow')).filter((el): el is Element => !!el);
      rows[0]?.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
      rows.forEach(flash);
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

  // ----- pause-for apps (names + icons from GET /apps/installed, shared with the picker)
  let pickerOpen = $state(false);
  $effect(() => {
    loadInstalled();
  });
  const SRC: Record<string, string> = { steam: 'Steam', xbox: 'Xbox', epic: 'Epic Games', gog: 'GOG', battlenet: 'Battle.net', ea: 'EA app', ubisoft: 'Ubisoft Connect' };
  const appSub = (exe: string) => {
    const a = appOf(exe);
    return a ? joinMeta(SRC[a.source] ?? 'Game', exe) : exe;
  };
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

  // ----- mining VPN
  const vpn = topic<VpnTopic>('vpn');
  let vpnSheet = $state(false);
  const vpnChoices = $derived.by(() => {
    const names = new Set<string>(['CyberGhost']);
    if (vpn.value?.ipvanish?.installed) names.add('IPVanish');
    for (const p of vpn.value?.profiles ?? []) if (p.name) names.add(p.name);
    return [...names];
  });
  const miningVpn = $derived(cfg?.vpn_on_start_name || 'CyberGhost');

  // ----- coin sheet
  let coinOpen = $state(false);
  let coinId = $state<string>('prl');
  let reveal = $state(false);
  type Field = 'wallet' | 'pool' | 'worker' | 'backup';
  let drafts = $state<Record<Field, string>>({ wallet: '', pool: '', worker: '', backup: '' });
  let errs = $state<Partial<Record<Field, string | null>>>({});
  let scanOpen = $state(false);
  function openCoin(id: string) {
    if (!cfg) return;
    coinId = id;
    reveal = false;
    const c = cfg.coins[id];
    drafts = { wallet: c.wallet, pool: c.pool, worker: c.worker, backup: c.backup_pool ?? '' };
    errs = {};
    tests = {};
    coinOpen = true;
  }
  const cc = $derived(cfg?.coins[coinId]);
  const savedOf = (k: Field) => (k === 'backup' ? (cfg?.coins[coinId].backup_pool ?? '') : (cfg?.coins[coinId][k] ?? ''));
  function fieldError(k: Field, v: string): string | null {
    if (k === 'wallet') return walletError(coinId, v);
    if (k === 'pool') return v ? poolError(v) : 'A pool address is required.';
    if (k === 'backup') return v && v === drafts.pool.trim() ? 'Use a different pool than the main one.' : poolError(v);
    if (!v) return 'A worker name is required.';
    return /[\s"'\\]/.test(v) ? 'Use letters, numbers, dashes or dots only.' : null;
  }
  function commitField(k: Field) {
    if (!cfg) return;
    const v = drafts[k].trim();
    const err = fieldError(k, v);
    errs[k] = err;
    if (err) {
      haptic('error');
      return;
    }
    if (v === savedOf(k)) return;
    const id = coinId;
    if (k === 'backup') save((c) => (v ? (c.coins[id].backup_pool = v) : delete c.coins[id].backup_pool));
    else save((c) => (c.coins[id][k] = v));
    if (k === 'pool' || k === 'backup') tests[k] = undefined;
  }
  function onScanned(addr: string) {
    drafts.wallet = addr;
    reveal = true;
    haptic('success');
    commitField('wallet');
  }

  // pool reachability (backend gap: POST /miner/pool/test {url} → {ok, latency_ms, error?})
  type PoolTest = { state: 'testing' | 'ok' | 'fail'; ms?: number | null; tls?: boolean; error?: string | null };
  let tests = $state<Partial<Record<'pool' | 'backup', PoolTest>>>({});
  let testGone = $state(false);
  async function testPool(k: 'pool' | 'backup') {
    const url = drafts[k].trim();
    const err = fieldError(k, url) ?? (url ? null : 'Enter a pool address first.');
    if (err) {
      errs[k] = err;
      haptic('error');
      return;
    }
    haptic('light');
    tests[k] = { state: 'testing' };
    try {
      const r = await api.post<{ ok: boolean; latency_ms: number | null; tls?: boolean; error?: string | null }>('/miner/pool/test', { url }, { retries: 0 });
      tests[k] = { state: r.ok ? 'ok' : 'fail', ms: r.latency_ms, tls: r.tls, error: r.error };
      haptic(r.ok ? 'success' : 'warning');
    } catch (e) {
      if (e instanceof ApiError && [404, 405, 501].includes(e.status)) {
        testGone = true;
        tests[k] = undefined;
        toast.show('Testing pools needs a newer agent on your PC', { icon: 'info' });
        return;
      }
      tests[k] = { state: 'fail', error: e instanceof Error ? e.message : 'Couldn’t reach your PC' };
      haptic('error');
    }
  }
  const testText = (t: PoolTest) =>
    t.state === 'testing' ? 'Connecting…' : t.state === 'ok' ? joinMeta('Connected', t.ms != null ? `${t.ms} ms` : null, t.tls ? 'TLS' : null) : (t.error ?? 'Couldn’t connect');
  const masked = (w: string) => (w.length > 14 ? `${w.slice(0, 6)}••••••${w.slice(-6)}` : w ? '••••••' : '');
  function setCoinEnabled(id: string, v: boolean) {
    haptic('select');
    save((c) => (c.coins[id].enabled = v));
  }

  const g = $derived(st.value?.gpu);
  const unsupported = $derived(caps.known && !caps.has('miner'));
  const deg = (v: number) => `${v}°`;
  let thermalHelp = $state(false);
  const secs = (v: number) => (v >= 120 ? duration(v, 2) : `${v}s`);

  // ----- GPU power limit (gpu_oc is a proposed agent field — rows hide when the agent omits it)
  const ocOn = $derived(cfg?.gpu_oc !== undefined);
  const plW = $derived(cfg?.gpu_oc?.power_limit_w ?? GPU_PL.max);
  const clocksSet = $derived(cfg?.gpu_oc?.core_lock_mhz != null || cfg?.gpu_oc?.mem_offset_mhz != null);
  /** Live draw + power cost under the cap: the agent's estimate, projected down to the new cap
   *  while the status topic catches up (the cap only clips — it never raises draw). */
  const powerEst = $derived.by(() => {
    const s = st.value;
    const w = s?.gpu.power_w;
    if (!s || w == null || w < 20) return null;
    const draw = Math.min(plW, w);
    const E = s.earnings;
    return { w: Math.round(draw), day: Math.max(0, E.electricity_daily_usd + ((draw - w) * 24 * E.electricity_usd_per_kwh) / 1000) };
  });
</script>

<Page title="Miner Settings">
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
        <ListGroup header="Mining" footer="Start Automatically mines Pearl when AlwaysOn starts with the PC. Resume After Restart picks up where it left off after an update or crash.">
          <ListRow title="Miner Enabled" icon="miner" iconTint="warn" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.enabled} label="Miner enabled" onchange={(v) => save((c) => (c.enabled = v))} />{/snippet}
          </ListRow>
          <ListRow title="Start Automatically" subtitle="Resume mining when AlwaysOn starts" icon="power" iconTint="good" chevron={false} disabled={!cfg.enabled}>
            {#snippet accessory()}<Switch checked={cfg!.auto_start} disabled={!cfg!.enabled} label="Start Automatically" onchange={(v) => save((c) => (c.auto_start = v))} />{/snippet}
          </ListRow>
          <ListRow title="Resume After Restart" subtitle="If it was mining before" icon="restart" iconTint="cool" chevron={false} disabled={!cfg.enabled}>
            {#snippet accessory()}<Switch checked={cfg!.resume_after_restart} disabled={!cfg!.enabled} label="Resume after restart" onchange={(v) => save((c) => (c.resume_after_restart = v))} />{/snippet}
          </ListRow>
          {#if !session.info?.os || session.info.os === 'windows'}
            <ListRow title="Auto-Connect VPN Before Mining" subtitle="Connect and verify VPN before starting Pearl" icon="vpn" iconTint="accent" chevron={false}>
              {#snippet accessory()}
                <Switch checked={!!cfg!.cyberghost_on_start} label="Auto-connect VPN before mining" onchange={(v) => save((c) => (c.cyberghost_on_start = v))} />
              {/snippet}
            </ListRow>
            {#if cfg!.cyberghost_on_start}
              <ListRow title="Mining VPN" value={miningVpn} icon="shield" iconTint="good" onclick={() => (vpnSheet = true)} />
            {/if}
            <ListRow title="CyberGhost & VPN Settings" subtitle="Credentials, OpenVPN profile, and tunnel check" icon="sliders" iconTint="neutral" onclick={() => nav.push('vpn', { sheet: 'cyberghost' })} />
          {/if}
        </ListGroup>
      </section>

      <!-- ============================================================ rules -->
      <section id="sec-rules">
        {#snippet rulesFoot()}
          {#if cfg!.rules.enabled && rules && rules.allowed && !overrideUntil}
            <span class="rstat"><Icon name="check-circle" size={14} stroke={2.4} />Mining allowed now — every rule says yes.</span>
          {/if}
          {cfg!.rules.enabled ? 'Mining pauses on its own when any rule says no, and resumes after the delay once they all say yes.' : 'Turn on to mine only on a schedule, when idle, on AC power or when no game is running.'}
        {/snippet}
        <ListGroup header="When to Mine" footer={rulesFoot}>
          <ListRow title="Use Rules" icon="calendar" iconTint="accent" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.rules.enabled} label="Use rules" onchange={(v) => save((c) => (c.rules.enabled = v))} />{/snippet}
          </ListRow>
          {#if cfg.rules.enabled}
            {#if overrideUntil}
              <ListRow title="Mining Anyway" subtitle={`Rules resume at ${clockOf(overrideUntil)}`} icon="bolt" iconTint="warn" chevron={false}>
                {#snippet accessory()}<Button size="sm" variant="gray" loading={overriding} onclick={() => mineAnyway(0)}>End</Button>{/snippet}
              </ListRow>
            {:else if rules && !rules.allowed}
              <ListRow title={holdText(rules.hold_reason)} subtitle="Your rules are holding the miner" icon={holdIcon(rules.hold_reason)} iconTint="neutral" chevron={false}>
                {#snippet accessory()}
                  <ContextMenu bind:this={anywayMenu} title="Mine Anyway" items={anywayItems}>
                    <Button size="sm" variant="tinted" loading={overriding} onclick={() => anywayMenu?.show()}>Mine Anyway…</Button>
                  </ContextMenu>
                {/snippet}
              </ListRow>
            {/if}
            {#each cfg.rules.windows as w, i (i)}
              <ContextMenu
                items={[
                  { label: 'Edit', icon: 'edit', run: () => editWindow(i) },
                  { label: 'Delete', icon: 'trash', destructive: true, run: () => removeWindow(i) },
                ]}
              >
                <ListRow title={`${hmText(w.start)} – ${hmText(w.end)}`} subtitle={daysText(w.days)} icon="clock" iconTint="cool" chevron onclick={() => editWindow(i)}>
                  <span hidden data-win={i}></span>
                </ListRow>
              </ContextMenu>
            {/each}
            <ListRow title={cfg.rules.windows.length ? 'Add Time Window' : 'Any Time — Add a Schedule'} icon="plus" iconTint="good" chevron={false} onclick={() => editWindow(null)} />
          {/if}
        </ListGroup>
      </section>

      {#if showSuggest && suggestion}
        <div class="suggest" role="note">
          <!-- deterministic heuristic (ruleSuggest.ts): a neutral glyph, never the Gemini sparkle -->
          <span class="sicon"><Icon name={suggestion.kind === 'app' ? 'pause' : 'calendar'} size={18} stroke={2} /></span>
          <div class="stext">
            {#if suggestion.kind === 'app' && suggestion.exe}
              {@const an = appName(suggestion.exe)}
              <p class="stitle">Mining keeps stopping while {an} is open</p>
              <p class="sbody">
                You stopped it around <span class="nw">{spanText(suggestion.from, suggestion.to)}</span> on {suggestion.days} of the last {suggestion.total} days, with {an} in front. Pause for it automatically instead of carving that time out every day.
              </p>
              <p class="scost num">
                {suggestion.costDays ? `≈ −${money(suggestion.costDay)}/day on the ${suggestion.costDays} days ${an} was open while mining` : `No cost — it only pauses while ${an} runs`}
              </p>
            {:else}
              <p class="stitle">Mining keeps stopping <span class="nw">{spanText(suggestion.from, suggestion.to)}</span></p>
              <p class="sbody">
                It stopped then on {suggestion.days} of the last {suggestion.total} days, and no rule explains it.{#if suggestion.explained}
                  {` Stops your app rules already handle (${suggestion.explained} more days) aren't counted.`}{/if}
              </p>
              <p class="scost num">≈ −{money(suggestion.costDay)}/day on days you mine then ({suggestion.costDays} of {suggestion.total})</p>
            {/if}
            {#if strip && suggestion.kind === 'window'}
              <div class="strips" role="img" aria-label={`Schedule preview: mining would skip ${spanText(suggestion.from, suggestion.to)} every day`}>
                <span class="slab">Now</span>
                <div class="strip">
                  {#each strip as c, i (i)}<span class="cell" class:on={c.on} class:stop={c.on && c.off >= 0.3} style="--o:{Math.max(0.25, c.off)}"></span>{/each}
                </div>
                <span class="slab">After</span>
                <div class="strip">
                  {#each strip as c, i (i)}<span class="cell" class:on={c.after} class:skip={c.skip}></span>{/each}
                </div>
                <span></span>
                <div class="hours" aria-hidden="true"><span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span><span>12 AM</span></div>
              </div>
              <div class="skeys" aria-hidden="true">
                <span><i class="k on"></i>Mining</span>
                <span><i class="k stop"></i>Often stopped</span>
                <span><i class="k skip"></i>Skipped</span>
              </div>
            {/if}
            <div class="sacts">
              <Button size="sm" variant="filled" icon={suggestion.kind === 'app' ? 'plus' : 'check'} onclick={applySuggestion}>{suggestion.kind === 'app' ? `Pause for ${appName(suggestion.exe ?? '')}` : 'Update Schedule'}</Button>
              <Button size="sm" variant="plain" onclick={dismissSuggestion}>Not Now</Button>
            </div>
          </div>
        </div>
      {/if}

      {#if cfg.rules.enabled}
        <ListGroup footer={`Idle means no mouse or keyboard input. GPU Limit pauses mining while other apps push the GPU past that load. Resume Delay waits ${secs(cfg.rules.resume_delay_seconds)} after every rule says yes.`}>
          <ListRow title="Only When Idle" icon="moon" iconTint="cool" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.rules.require_idle} label="Only when idle" onchange={(v) => save((c) => (c.rules.require_idle = v))} />{/snippet}
          </ListRow>
          {#if cfg.rules.require_idle}
            <ListRow title="Idle For" icon="clock" iconTint="neutral" chevron={false}>
              {#snippet accessory()}<NumStep label="Idle minutes" value={cfg!.rules.idle_minutes} min={1} max={120} format={(v) => `${v} min`} onchange={(v) => save((c) => (c.rules.idle_minutes = v), 600)} />{/snippet}
            </ListRow>
          {/if}
          <ListRow title="Plugged In Only" icon="battery-charging" iconTint="good" chevron={false}>
            {#snippet accessory()}<Switch checked={cfg!.rules.require_ac_power} label="Plugged in only" onchange={(v) => save((c) => (c.rules.require_ac_power = v))} />{/snippet}
          </ListRow>
          <ListRow title="GPU Limit" icon="gpu" iconTint="accent" chevron={false}>
            {#snippet accessory()}<NumStep label="GPU busy threshold" value={cfg!.rules.gpu_busy_pct} min={0} max={95} step={5} format={(v) => (v ? `${v}%` : 'Off')} onchange={(v) => save((c) => (c.rules.gpu_busy_pct = v), 600)} />{/snippet}
          </ListRow>
          <ListRow title="Only When Profitable" subtitle={pf?.enabled ? `Pauses when net drops below ${money(pf.min_usd_day)}/day` : 'Pause when power costs more than it earns'} icon="coin" iconTint="good" chevron={false}>
            {#snippet accessory()}<Switch checked={!!pf?.enabled} label="Only when profitable" onchange={(v) => save((c) => (c.rules.profit_floor = { enabled: v, min_usd_day: c.rules.profit_floor?.min_usd_day ?? 0 }))} />{/snippet}
          </ListRow>
          {#if pf?.enabled}
            <ListRow title="Minimum Net" subtitle={netNowText} icon="chart" iconTint="neutral" chevron={false}>
              {#snippet accessory()}<NumStep label="Minimum net per day" value={pf.min_usd_day} min={0} max={5} step={0.05} format={(v) => (v ? `${money(v)}/day` : 'Break-even')} onchange={(v) => save((c) => (c.rules.profit_floor = { enabled: true, min_usd_day: v }), 600)} />{/snippet}
            </ListRow>
          {/if}
          <ListRow title="Resume Delay" icon="history" iconTint="neutral" chevron={false}>
            {#snippet accessory()}<NumStep label="Resume delay" value={cfg!.rules.resume_delay_seconds} min={0} max={900} step={15} format={secs} onchange={(v) => save((c) => (c.rules.resume_delay_seconds = v), 600)} />{/snippet}
          </ListRow>
        </ListGroup>

        <section id="sec-apps">
          <ListGroup header="Pause for These Apps" footer="Mining stops while any of these run — games, video editors, anything that needs the GPU.">
            {#each cfg.rules.pause_processes as p (p)}
              <ContextMenu items={[{ label: 'Remove', icon: 'trash', destructive: true, run: () => removeApp(p) }]}>
                <ListRow title={appName(p)} subtitle={appSub(p)} chevron={false}>
                  {#snippet leading()}<AppTile name={p} src={appIcon(p)} size={30} />{/snippet}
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
        <ListGroup header="Thermal Guard">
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
            <ListRow title="Pause At" icon="pause" iconTint="bad" chevron={false}>
              {#snippet accessory()}<NumStep label="GPU pause temperature" value={cfg!.thermal.gpu_stop_c} min={cfg!.thermal.gpu_reduce_c + 1} max={95} format={deg} onchange={(v) => save((c) => (c.thermal.gpu_stop_c = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="Resume At" icon="play" iconTint="good" chevron={false}>
              {#snippet accessory()}
                <NumStep
                  label="GPU resume temperature"
                  value={cfg!.thermal.gpu_reduce_c - cfg!.thermal.resume_margin_c}
                  min={cfg!.thermal.gpu_reduce_c - 20}
                  max={cfg!.thermal.gpu_reduce_c - 2}
                  format={deg}
                  onchange={(v) => save((c) => (c.thermal.resume_margin_c = c.thermal.gpu_reduce_c - v), 700)}
                />
              {/snippet}
            </ListRow>
          {/if}
          <ListRow
            title="Customize…"
            subtitle={cfg.thermal.enabled ? joinMeta(`Ease off ${deg(cfg.thermal.gpu_reduce_c)}`, 'CPU', 'timing') : 'Limits, timing, GPU clocks'}
            icon="sliders"
            iconTint="neutral"
            to="miner/config/thermal"
          />
        </ListGroup>
        <p class="gfoot">
          Eases off when hot, pauses at the stop mark, then resumes once cooler.
          <button class="more press" onclick={() => { haptic('light'); thermalHelp = true; }}>Learn More</button>
        </p>
      </section>

      <!-- ============================================================ power -->
      <section id="sec-power">
        <ListGroup
          header="Power & Cost"
          footer={ocOn
            ? 'A lower GPU power limit runs cooler and cheaper for a small hashrate loss — applied live, no restart. Extra Watts covers the rest of the PC kept awake by mining (screen off, fans, chipset).'
            : 'Used for the after-electricity numbers. Extra Watts covers the rest of the PC kept awake by mining (screen off, fans, chipset).'}
        >
          <ListRow title={tou.length ? 'Standard Rate' : 'Electricity Price'} subtitle={tou.length ? 'Outside time-of-use windows' : undefined} icon="dollar" iconTint="good" chevron={false}>
            {#snippet accessory()}<PriceField value={cfg!.electricity_usd_per_kwh} label="Electricity price" onchange={(v) => save((c) => (c.electricity_usd_per_kwh = v))} />{/snippet}
          </ListRow>
          <ListRow title="Time-of-Use Rates" subtitle={tou.length ? undefined : 'Peak and off-peak prices'} value={tou.length ? `${tou.length} ${tou.length === 1 ? 'rate' : 'rates'}` : 'Off'} icon="clock" iconTint="cool" chevron onclick={() => (touOpen = true)} />
          <ListRow title="Extra Watts" icon="bolt" iconTint="warn" chevron={false}>
            {#snippet accessory()}<NumStep label="Extra watts" value={cfg!.extra_watts} min={0} max={200} step={5} format={(v) => `${v} W`} onchange={(v) => save((c) => (c.extra_watts = v), 700)} />{/snippet}
          </ListRow>
          {#if ocOn}
            <ListRow title="GPU Power Limit" subtitle={powerEst ? `~${powerEst.w} W · ${money(powerEst.day)}/day` : `Board default ${GPU_PL.max} W`} icon="gpu" iconTint="accent" chevron={false}>
              {#snippet accessory()}<NumStep label="GPU power limit" value={plW} min={GPU_PL.min} max={GPU_PL.max} step={GPU_PL.step} format={(v) => (v >= GPU_PL.max ? 'Default' : `${v} W`)} onchange={(v) => setPowerLimit(v, 700)} />{/snippet}
            </ListRow>
            <ListRow title="Clocks & Memory" value={clocksSet ? 'Custom' : 'Default'} icon="gauge" iconTint="neutral" to="miner/config/thermal" params={{ section: 'gpu' }} />
          {/if}
        </ListGroup>
      </section>

      <!-- ============================================================ coins -->
      <section id="sec-coins">
        <ListGroup header="Pearl" footer="Changing the pool, wallet or tuning restarts Pearl if it’s mining.">
          {#each Object.entries(cfg.coins).filter(([id]) => id === 'prl') as [id, c] (id)}
            <ContextMenu
              title={coinName(id)}
              items={[
                { label: 'Edit…', icon: 'edit', run: () => openCoin(id) },
                { label: c.enabled ? 'Turn Off' : 'Turn On', icon: c.enabled ? 'pause' : 'play', disabled: !c.wallet, run: () => setCoinEnabled(id, !c.enabled) },
              ]}
            >
              <ListRow
                title={coinName(id)}
                subtitle={joinMeta(hostOf(c.pool), deviceOf(id).toUpperCase())}
                value={!c.wallet ? 'No Wallet' : c.enabled ? 'On' : 'Off'}
                chevron
                onclick={() => openCoin(id)}
              >
                {#snippet leading()}<CoinBadge {id} symbol={coinSym(id)} off={!c.wallet || !c.enabled} size={30} />{/snippet}
                <span hidden data-coin={id}></span>
              </ListRow>
            </ContextMenu>
          {/each}
        </ListGroup>
      </section>

      <!-- ============================================================ advanced -->
      <ListGroup>
        <ListRow title="Advanced" subtitle="Crash recovery, actions, import" icon="sliders" iconTint="neutral" to="miner/advanced" />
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
        <div class="frow" class:bad={!!errs.wallet}>
          <span>Wallet</span>
          {#if reveal}
            <input class="mono" bind:value={drafts.wallet} oninput={() => (errs.wallet = null)} onblur={() => commitField('wallet')} onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} placeholder={walletHint(coinId)} aria-label="Wallet address" aria-invalid={!!errs.wallet} autocapitalize="off" autocomplete="off" spellcheck="false" />
          {:else}
            <button class="masked mono" onclick={() => (reveal = true)}>{masked(cc.wallet) || 'Add wallet address'}</button>
          {/if}
          <Button round size="sm" variant="plain" icon="qr" label="Scan wallet QR code" onclick={() => { haptic('light'); scanOpen = true; }} />
          <Button round size="sm" variant="plain" icon={reveal ? 'eye-off' : 'eye'} label={reveal ? 'Hide wallet' : 'Show wallet'} onclick={() => (reveal = !reveal)} />
        </div>
        {#if errs.wallet}<p class="ferr" role="alert"><Icon name="warning" size={13} stroke={2.4} />{errs.wallet}</p>{/if}
        <label class="frow" class:bad={!!errs.worker}>
          <span>Worker</span>
          <input class="mono" bind:value={drafts.worker} oninput={() => (errs.worker = null)} onblur={() => commitField('worker')} onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} aria-invalid={!!errs.worker} autocapitalize="off" autocomplete="off" spellcheck="false" />
        </label>
        {#if errs.worker}<p class="ferr" role="alert"><Icon name="warning" size={13} stroke={2.4} />{errs.worker}</p>{/if}
      </ListGroup>
      <ListGroup header="Pool" footer={`If the main pool goes quiet for ${cfg.restart.disconnect_seconds}s, mining switches to the backup and you get a notification. It moves back once the main pool answers again.`}>
        {#each [{ k: 'pool', label: 'Main', ph: 'stratum+tcp://host:port' }, { k: 'backup', label: 'Backup', ph: 'Optional' }] as const as f (f.k)}
          {@const t = tests[f.k]}
          <div class="prow" class:bad={!!errs[f.k]}>
            <div class="phead">
              <label for="pool-{f.k}">{f.label}</label>
              {#if !testGone && drafts[f.k].trim()}
                {#if t}
                  <button class="tres press {t.state}" onclick={() => testPool(f.k)} aria-live="polite" disabled={t.state === 'testing'} aria-label="Test again">
                    {#if t.state === 'testing'}<Spinner size={14} />{:else}<Icon name={t.state === 'ok' ? 'check-circle' : 'warning'} size={15} stroke={2.2} />{/if}
                    <span>{testText(t)}</span>
                  </button>
                {:else}
                  <Button size="sm" variant="tinted" icon="speedtest" onclick={() => testPool(f.k)}>Test Connection</Button>
                {/if}
              {/if}
            </div>
            <input id="pool-{f.k}" bind:value={drafts[f.k]} oninput={() => { errs[f.k] = null; tests[f.k] = undefined; }} onblur={() => commitField(f.k)} onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} placeholder={f.ph} aria-invalid={!!errs[f.k]} autocapitalize="off" autocomplete="off" spellcheck="false" inputmode="url" />
            {#if errs[f.k]}<p class="perr" role="alert"><Icon name="warning" size={13} stroke={2.4} />{errs[f.k]}</p>{/if}
          </div>
        {/each}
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
        <ListRow title="API Port" subtitle="Set on the PC agent" value={String(cc.api_port)} icon="network" iconTint="neutral" chevron={false} />
        {#if cc.extra_args.length}<ListRow title="Extra Arguments" value={cc.extra_args.join(' ')} mono icon="terminal" iconTint="neutral" chevron={false} />{/if}
      </ListGroup>
    </div>
  {/if}
</Sheet>

<!-- default coins -->
<WalletScan bind:open={scanOpen} coin={coinId} coinName={coinName(coinId)} onscan={onScanned} />

<!-- thermal guard explainer -->
<Sheet bind:open={thermalHelp} title="How Thermal Guard Works">
  {#if cfg}
    <div class="sheet">
      <ul class="explain">
        <li><span class="xi warn"><Icon name="thermometer" size={17} stroke={2.2} /></span><div><b>Ease Off</b><p>After {secs(cfg.thermal.sustain_seconds)} above the ease-off mark, mining runs in short bursts so the GPU or CPU can cool.</p></div></li>
        <li><span class="xi bad"><Icon name="pause" size={17} stroke={2.2} /></span><div><b>Stop</b><p>At the stop mark mining pauses for at least {secs(cfg.thermal.cooldown_seconds)}.</p></div></li>
        <li><span class="xi good"><Icon name="play" size={17} stroke={2.2} /></span><div><b>Resume</b><p>It starts again once the temperature is back under {deg(cfg.thermal.gpu_reduce_c - cfg.thermal.resume_margin_c)} on the GPU ({cfg.thermal.resume_margin_c}° below the ease-off mark).</p></div></li>
      </ul>
      <p class="hint">Drag the marks on the bar or use the steppers. The guard watches the GPU hotspot too when the driver reports it.</p>
      <Button variant="filled" size="lg" full onclick={() => (thermalHelp = false)}>Done</Button>
    </div>
  {/if}
</Sheet>

{#if cfg}
  <AppPicker bind:open={pickerOpen} selected={cfg.rules.pause_processes} ontoggle={setApp} />
  <TouSheet bind:open={touOpen} rates={tou} standard={cfg.electricity_usd_per_kwh} onchange={(r) => save((c) => (c.tou_rates = r), 400)} />
  <Sheet bind:open={vpnSheet} title="Mining VPN">
    <div class="sheet">
      <ListGroup footer="AlwaysOn connects this VPN automatically before starting Pearl whenever Auto-Connect VPN Before Mining is turned on.">
        {#each vpnChoices as name (name)}
          <ListRow
            title={name}
            subtitle={name === 'CyberGhost' ? 'Verifies Windows + WSL tunnel route' : 'Connects Windows VPN profile'}
            icon={name === 'CyberGhost' ? 'shield' : 'vpn'}
            iconTint={name === miningVpn ? 'accent' : 'neutral'}
            chevron={false}
            onclick={() => {
              haptic('light');
              save((c) => (c.vpn_on_start_name = name));
              vpnSheet = false;
            }}
          >
            {#snippet accessory()}
              {#if name === miningVpn}<Icon name="check" size={18} stroke={2.4} />{/if}
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
      <Button
        variant="tinted"
        size="lg"
        full
        icon="sliders"
        onclick={() => {
          vpnSheet = false;
          nav.push('vpn', { sheet: 'cyberghost' });
        }}
      >
        Open CyberGhost & VPN Settings
      </Button>
    </div>
  </Sheet>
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
  .rstat {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-bottom: 3px;
    color: var(--good);
    font-weight: var(--w-semibold);
  }
  .rstat :global(svg) {
    flex: none;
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
  .scost {
    margin: 2px 0 0;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .sacts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .nw {
    white-space: nowrap;
  }
  .strips {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    column-gap: var(--sp-2);
    row-gap: 5px;
    margin-top: var(--sp-3);
  }
  .slab {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .strip {
    display: grid;
    grid-template-columns: repeat(48, 1fr);
    gap: 1px;
    height: 14px;
    border-radius: 4px;
    overflow: hidden;
  }
  .cell {
    position: relative;
    background: var(--fill-2);
  }
  .cell.on {
    background: var(--accent);
    opacity: 0.85;
  }
  .cell.stop {
    background: var(--warn);
    opacity: var(--o);
  }
  .cell.skip {
    background: var(--label-3);
    opacity: 0.55;
  }
  .hours {
    display: flex;
    justify-content: space-between;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .skeys {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    margin-top: 6px;
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .skeys span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
  }
  .k {
    width: 10px;
    height: 10px;
    border-radius: 3px;
  }
  .k.on {
    background: var(--accent);
  }
  .k.stop {
    background: var(--warn);
  }
  .k.skip {
    background: var(--label-3);
    opacity: 0.55;
  }

  /* thermal footer with a Learn More link (ListGroup footers are text-only) */
  .gfoot {
    margin: calc(7px - var(--sp-6)) 0 var(--sp-6);
    padding: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-wrap: pretty;
  }
  .more {
    border: 0;
    background: none;
    padding: 6px 0;
    margin: -6px 0;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
  }
  .explain {
    list-style: none;
    margin: 0;
    padding: var(--sp-2) var(--card-pad);
    background: var(--surface);
    border-radius: var(--r-card);
  }
  .explain li {
    display: flex;
    gap: var(--sp-3);
    padding: 11px 0;
  }
  .explain li + li {
    border-top: 0.5px solid var(--separator);
  }
  .explain b {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .explain p {
    margin: 2px 0 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.35;
  }
  .xi {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #fff;
  }
  .xi.warn {
    background: var(--warn);
  }
  .xi.bad {
    background: var(--bad);
  }
  .xi.good {
    background: var(--good);
  }

  /* coin sheet: inline validation + pool test */
  .frow.bad input {
    outline: 1.5px solid var(--bad);
  }
  .ferr {
    display: flex;
    align-items: flex-start;
    gap: 5px;
    margin: 0;
    padding: 6px var(--card-pad) 8px calc(var(--card-pad) + 76px + var(--sp-3));
    font-size: var(--fs-footnote);
    color: var(--bad);
    border-bottom: 0.5px solid var(--separator);
    line-height: 1.3;
  }
  .ferr :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  /* pool: stacked so the whole stratum URL fits */
  .prow {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 2px var(--card-pad) 11px;
    border-bottom: 0.5px solid var(--separator);
  }
  .prow:last-child {
    border-bottom: 0;
  }
  .phead {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 44px;
  }
  .phead label {
    color: var(--label);
    font-size: var(--fs-body);
  }
  .prow input {
    width: 100%;
    height: 40px;
    border: 0;
    background: var(--fill-3);
    border-radius: var(--r-sm);
    padding: 0 10px;
    color: var(--label);
    font-size: calc(var(--fs-subhead) - 1px);
  }
  .prow input:focus {
    outline: 2px solid var(--accent-soft);
  }
  .prow.bad input {
    outline: 1.5px solid var(--bad);
  }
  .perr {
    display: flex;
    align-items: flex-start;
    gap: 5px;
    margin: 2px 0 0;
    font-size: var(--fs-footnote);
    color: var(--bad);
    line-height: 1.3;
  }
  .perr :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .tres {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    min-width: 0;
    border: 0;
    background: none;
    padding: 0;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    cursor: pointer;
    text-align: right;
  }
  .tres.ok {
    color: var(--good);
  }
  .tres.fail {
    color: var(--bad);
  }
  .tres span {
    font-weight: var(--w-regular, 400);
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
    width: 76px;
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
