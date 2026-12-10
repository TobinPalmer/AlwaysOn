<!--
  AI Usage: how much the assistant costs you. Quota left in each agy pool (Gemini Pro / Flash /
  Claude & GPT), Codex 5-hour + weekly windows, totals since the agent started, a scrubbable latency
  strip of the last calls (warm vs cold), per-model and per-feature breakdowns, the warm session
  pool, and the background-AI switches (briefing interval, anomaly watch) that drive most traffic.
  Data: topic `usage.ai` (fallback GET /usage/ai), GET /ai/status (polled), GET/PUT /ai/settings,
  POST /usage/ai/refresh, POST /ai/warm.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { topic, hub } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { ago, duration } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { AgyPool, UsageAiTopic } from '$lib/types/extras';
  import type { AiModel, AiRecentCall, AiSettings, AiStatus } from '$lib/types/ai';
  import { loadModels, shortName, effortLabel, tok, secs } from './assistant/models';
  import { byFeature, feature, isBackground, leftTone, resetText, totals, until, usedTone } from './assistant/usage';

  let { params: _params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const allowed = $derived(has('usage') || has('ai'));
  const hasAi = $derived(has('ai'));

  // ------------------------------------------------------------------ data
  const usageT = topic<UsageAiTopic>('usage.ai');
  let fetched = $state<UsageAiTopic | null>(null);
  const usage = $derived<UsageAiTopic | null>(usageT.value ?? fetched);
  let usageErr = $state<string | null>(null);

  let st = $state<AiStatus | null>(null);
  let stErr = $state<string | null>(null);
  let cfg = $state<AiSettings | null>(null);
  let models = $state<AiModel[]>([]);
  let now = $state(Date.now());

  async function loadUsage() {
    try {
      const u = await api.get<UsageAiTopic>('/usage/ai');
      fetched = u;
      usageErr = null;
    } catch (e) {
      if (!usageT.value) usageErr = (e as Error).message || 'Couldn’t load usage';
    }
  }
  async function loadStatus(quota = false) {
    if (!hasAi) return;
    try {
      st = await api.get<AiStatus>('/ai/status', { query: { warm: 0, ...(quota ? { quota: 1 } : {}) } });
      stErr = null;
    } catch (e) {
      if (!st) stErr = (e as Error).message || 'Couldn’t reach the assistant';
    }
  }
  async function loadSettings() {
    if (!hasAi) return;
    try {
      cfg = await api.get<AiSettings>('/ai/settings');
    } catch {
      /* the section just stays hidden */
    }
  }

  onMount(() => {
    if (!usageT.value) loadUsage();
    loadStatus();
    loadSettings();
    loadModels()
      .then((r) => (models = r.models))
      .catch(() => {});
    const poll = setInterval(() => {
      now = Date.now();
      if (document.visibilityState === 'visible') loadStatus();
    }, 15000);
    return () => clearInterval(poll);
  });

  async function refresh() {
    const [u] = await Promise.allSettled([api.post<UsageAiTopic>('/usage/ai/refresh'), loadStatus(true), loadSettings()]);
    now = Date.now();
    if (u.status === 'fulfilled' && u.value && 'codex' in u.value) {
      fetched = u.value;
      usageErr = null;
    } else if (u.status === 'rejected') toast.error(u.reason);
  }
  const retry = () => {
    usageErr = stErr = null;
    loadUsage();
    loadStatus();
  };

  const modelOf = (id: string) => models.find((m) => m.id === id);
  const nameOf = (id: string) => shortName(modelOf(id), id);
  /** "Gemini 3.8 Flash (Medium)": tells apart variants of one model */
  const fullName = (id: string) => {
    const e = modelOf(id)?.effort ?? id.match(/-(low|medium|high|xhigh|max)$/)?.[1];
    return e ? `${nameOf(id)} (${effortLabel(e)})` : nameOf(id);
  };

  // ------------------------------------------------------------------ quota pools
  type PoolKey = 'gemini_pro' | 'gemini_flash' | 'claude_gpt';
  const POOLS: { key: PoolKey; label: string; group: string }[] = [
    { key: 'gemini_pro', label: 'Gemini Pro', group: 'Gemini Pro' },
    { key: 'gemini_flash', label: 'Gemini Flash', group: 'Gemini Flash' },
    { key: 'claude_gpt', label: 'Claude & GPT', group: 'Claude & GPT' },
  ];
  const agy = $derived(usage?.antigravity);
  const pools = $derived(POOLS.map((p) => ({ ...p, pool: (agy?.pools?.[p.key] ?? null) as AgyPool | null })).filter((p) => p.pool));
  const tightest = $derived(pools.length ? pools.reduce((a, b) => (b.pool!.remaining_pct < a.pool!.remaining_pct ? b : a)) : null);
  const quotaHeadline = $derived.by(() => {
    if (!tightest) return '';
    const left = tightest.pool!.remaining_pct;
    if (left < 10) return `${tightest.label} is almost used up`;
    if (left < 35) return `${tightest.label} is getting low`;
    return 'Plenty of quota left';
  });

  let poolOpen = $state(false);
  let poolSel = $state<(typeof POOLS)[number] | null>(null);
  const poolGroup = $derived(poolSel ? agy?.groups?.find((g) => g.name.toLowerCase() === poolSel!.group.toLowerCase()) : undefined);
  function openPool(p: (typeof POOLS)[number]) {
    poolSel = p;
    poolOpen = true;
  }

  // ------------------------------------------------------------------ codex
  const codex = $derived(usage?.codex);
  const codexWindows = $derived(
    codex?.available
      ? [
          { key: 'hourly', label: '5-hour window', w: codex.hourly },
          { key: 'weekly', label: 'Weekly', w: codex.weekly },
        ].filter((x) => x.w && x.w.used_percent != null)
      : [],
  );

  // ------------------------------------------------------------------ totals + latency strip
  const tot = $derived(totals(st?.runner.stats));
  const recent = $derived<AiRecentCall[]>(st ? [...st.runner.recent].sort((a, b) => a.ts - b.ts) : []);
  const latMax = $derived.by(() => {
    const ok = recent.filter((c) => c.ok).map((c) => c.latency_ms);
    return Math.max(1000, ...(ok.length ? ok : [1000])) * 1.08;
  });
  let sel = $state<number | null>(null);
  const selCall = $derived(recent.length ? recent[sel == null ? recent.length - 1 : Math.min(sel, recent.length - 1)] : null);
  let strip = $state<HTMLDivElement>();
  function scrub(e: PointerEvent) {
    if (!strip || !recent.length) return;
    if (e.type === 'pointermove' && e.pointerType === 'mouse' && e.buttons === 0) return;
    const r = strip.getBoundingClientRect();
    const i = Math.max(0, Math.min(recent.length - 1, Math.floor(((e.clientX - r.left) / r.width) * recent.length)));
    if (i !== sel) {
      sel = i;
      haptic('select', true);
    }
  }
  function stripKey(e: KeyboardEvent) {
    if (!recent.length) return;
    const cur = sel ?? recent.length - 1;
    if (e.key === 'ArrowLeft') sel = Math.max(0, cur - 1);
    else if (e.key === 'ArrowRight') sel = Math.min(recent.length - 1, cur + 1);
    else return;
    e.preventDefault();
  }
  const coldShare = $derived(recent.length ? recent.filter((c) => !c.warm).length / recent.length : 0);

  // ------------------------------------------------------------------ per model
  const perModel = $derived(
    st
      ? Object.entries(st.runner.stats)
          .map(([id, s]) => ({ id, ...s, tokens: s.input_tokens + s.output_tokens }))
          .sort((a, b) => b.calls - a.calls || b.tokens - a.tokens)
      : [],
  );
  const maxModelCalls = $derived(Math.max(1, ...perModel.map((m) => m.calls)));
  let modelOpen = $state(false);
  let modelSel = $state<string | null>(null);
  const modelStats = $derived(modelSel ? perModel.find((m) => m.id === modelSel) : undefined);
  const modelWarm = $derived(!!(modelSel && st?.runner.warm_keys.some((k) => k === modelSel || k.startsWith(modelSel + ':'))));
  const modelRoles = $derived.by(() => {
    if (!modelSel || !st) return [] as string[];
    return Object.entries(st.defaults.features)
      .filter(([, m]) => m === modelSel)
      .map(([f]) => feature(f).label);
  });
  let warming = $state(false);
  async function warmUp(id: string) {
    warming = true;
    haptic('medium');
    try {
      await api.post('/ai/warm', { model: id });
      toast.show(`Warming up ${nameOf(id)}`, { icon: 'bolt' });
      setTimeout(() => loadStatus(), 3000);
    } catch (e) {
      toast.error(e);
    } finally {
      warming = false;
    }
  }

  // ------------------------------------------------------------------ per feature
  const features = $derived(byFeature(recent));
  const maxFeat = $derived(Math.max(1, ...features.map((f) => f.calls)));
  const bgShare = $derived(recent.length ? recent.filter((c) => isBackground(c.feature)).length / recent.length : 0);

  // ------------------------------------------------------------------ background AI settings
  const INTERVALS = [
    { value: '0', label: 'Off' },
    { value: '15', label: '15 min' },
    { value: '30', label: '30 min' },
    { value: '60', label: '1 hour' },
  ];
  let interval = $state('30');
  let savingCfg = $state(false);
  $effect(() => {
    if (cfg && !savingCfg) interval = INTERVALS.some((o) => o.value === String(cfg!.briefing_interval_min)) ? String(cfg.briefing_interval_min) : String(cfg.briefing_interval_min);
  });
  const intervalOpts = $derived.by(() => {
    if (!cfg || INTERVALS.some((o) => o.value === String(cfg!.briefing_interval_min))) return INTERVALS;
    const v = cfg.briefing_interval_min;
    return [...INTERVALS, { value: String(v), label: v >= 60 ? `${Math.round(v / 60)} h` : `${v} min` }].sort((a, b) => Number(a.value) - Number(b.value));
  });
  const perDay = $derived.by(() => {
    if (!cfg) return null;
    const n = Number(interval);
    return n > 0 ? Math.round(1440 / Math.max(5, n)) : 0;
  });

  async function saveCfg(patch: Partial<AiSettings>, msg: string) {
    if (!cfg) return;
    const prev = cfg;
    savingCfg = true;
    cfg = { ...cfg, ...patch };
    haptic('medium');
    try {
      cfg = await api.put<AiSettings>('/ai/settings', patch);
      toast.show(msg, { icon: 'check' });
    } catch (e) {
      cfg = prev;
      interval = String(prev.briefing_interval_min);
      haptic('error');
      toast.error(e);
    } finally {
      savingCfg = false;
    }
  }

  // ------------------------------------------------------------------ recent list
  let showAll = $state(false);
  const recentList = $derived([...recent].reverse().slice(0, showAll ? 40 : 6));

  // ------------------------------------------------------------------ misc
  const updatedMs = $derived(usage?.updated_ms ?? null);
  const subtitle = $derived(updatedMs ? `Updated ${ago(updatedMs, now)}` : undefined);
  const offline = $derived(hub.status === 'offline' || hub.status === 'reconnecting');
  const loading = $derived(!usage && !st && !usageErr && !stErr);
  const failed = $derived(!usage && !st && (!!usageErr || !!stErr) && !loading);

  const aiData = $derived({
    pools: Object.fromEntries(pools.map((p) => [p.label, `${Math.round(p.pool!.remaining_pct)}% left, ${resetText(p.pool!.reset) || 'reset unknown'}`])),
    codex: codex?.available ? { plan: codex.plan, five_hour_used: codex.hourly?.used_percent, weekly_used: codex.weekly?.used_percent } : 'not available',
    totals: tot ? { calls: tot.calls, errors: tot.errors, cold_starts: tot.cold, input_tokens: tot.input, output_tokens: tot.output, avg_latency_ms: Math.round(tot.avgLatency ?? 0) } : null,
    by_model: perModel.slice(0, 6).map((m) => ({ model: m.id, calls: m.calls, tokens: m.tokens })),
    by_feature: features.slice(0, 8).map((f) => ({ feature: f.id, calls: f.calls })),
    briefing_interval_min: cfg?.briefing_interval_min,
    anomalies_enabled: cfg?.anomalies_enabled,
    uptime_h: st ? Math.round(st.uptime_s / 3600) : null,
  });

  const fmtInt = (n: number) => Math.round(n).toLocaleString();
  const fmtTok = (n: number) => tok(n);
  const fmtSecs = (n: number) => (n < 1000 ? `${Math.round(n)}ms` : `${(n / 1000).toFixed(1)}s`);
  const fmtPct = (n: number) => `${Math.round(n)}%`;
</script>

<Page title="AI Usage" {subtitle} onrefresh={allowed ? refresh : undefined}>
  {#if !allowed}
    <div class="empty">
      <EmptyState icon="chart" title="Not available" body="This PC’s agent doesn’t report AI usage. Update AlwaysOn on the PC to see quota and requests here." />
    </div>
  {:else if failed}
    <div class="empty">
      <EmptyState icon="warning" tone="bad" title="Couldn’t load usage" body={usageErr ?? stErr ?? undefined}>
        {#snippet action()}<Button variant="tinted" onclick={retry}>Try Again</Button>{/snippet}
      </EmptyState>
    </div>
  {:else}
    <div class="stack">
      {#if offline}
        <div class="banner" role="status"><Icon name="cloud" size={16} />Offline. Showing the last numbers we saw.</div>
      {/if}
      {#if st && !st.enabled}
        <Pressable class="banner warn" onclick={() => nav.push('settings/agent')} label="Assistant is off. Open agent settings">
          <Icon name="info" size={16} /><span>The assistant is turned off on this PC, so nothing new is being used.</span><Icon name="chevron-right" size={14} />
        </Pressable>
      {/if}

      <!-- quota -->
      <Card title="Quota" icon="gauge" tint={tightest ? (tightest.pool!.remaining_pct < 15 ? 'bad' : tightest.pool!.remaining_pct < 35 ? 'warn' : 'good') : 'accent'} stale={usageT.value ? usageT.stale : false} meta={agy?.available ? 'Antigravity' : undefined} ai={{ topic: 'usage', title: 'AI usage', data: aiData }}>
        {#if !usage}
          <div class="rings">
            {#each [0, 1, 2] as i (i)}
              <div class="ringcell"><Skeleton w="84px" h="84px" r="50%" delay={i * 80} /><Skeleton w="64px" h="12px" /></div>
            {/each}
          </div>
        {:else if !agy?.available || !pools.length}
          <EmptyState compact icon="gauge" title="Quota unavailable" body={agy?.error ?? 'The agent couldn’t read quota from agy. Sign in to Antigravity on the PC, then pull to refresh.'} />
        {:else}
          <p class="headline t-headline">{quotaHeadline}</p>
          <div class="rings">
            {#each pools as p, i (p.key)}
              {@const left = p.pool!.remaining_pct}
              <Pressable class="ringcell" onclick={() => openPool(p)} label="{p.label}: {Math.round(left)}% left. Show models">
                <Ring value={left / 100} size={84} stroke={9} color={leftTone(left)} label="{p.label} {Math.round(left)}% left">
                  <span class="ringval metric" style="--d:{i * 60}ms"><NumberRoll value={Math.round(left)} /><small>%</small></span>
                </Ring>
                <span class="ringlbl">{p.label}</span>
                <span class="ringsub num">{resetText(p.pool!.reset, now).replace(/^Resets in /, 'Resets ') || 'left'}</span>
              </Pressable>
            {/each}
          </div>
          {#if agy.description}<p class="note">{agy.description}</p>{/if}
        {/if}
      </Card>

      <!-- codex -->
      {#if codexWindows.length}
        <Card title="Codex" icon="terminal" tint="neutral" stale={usageT.value ? usageT.stale : false} meta={codex?.as_of ? `as of ${ago(Date.parse(codex.as_of), now)}` : undefined}>
          {#snippet accessory()}
            {#if codex?.plan}<Badge tone="accent">{codex.plan.toUpperCase()}</Badge>{/if}
          {/snippet}
          <div class="windows">
            {#each codexWindows as x (x.key)}
              {@const used = x.w!.used_percent ?? 0}
              <div class="win">
                <div class="winhead">
                  <span class="winlbl">{x.label}</span>
                  <span class="winval num"><b style="color:{usedTone(used)}">{Math.round(used)}%</b> used</span>
                </div>
                <div class="bar" role="meter" aria-label="{x.label} used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used)}>
                  <span class="fill" style="transform:scaleX({Math.min(1, used / 100)});background:{usedTone(used)}"></span>
                </div>
                {#if x.w!.resets_at_ms}<span class="winsub num">Resets {until(x.w!.resets_at_ms, now)}</span>{/if}
              </div>
            {/each}
          </div>
          {#if codex?.limit_reached}
            <p class="note bad"><Icon name="warning" size={14} /> Limit reached: {codex.limit_reached}</p>
          {/if}
          {#if codex?.credits && !codex.credits.unlimited}
            <p class="note">Credits: {codex.credits.has_credits ? codex.credits.balance : 'none'}</p>
          {/if}
        </Card>
      {/if}

      {#if hasAi}
        <!-- totals -->
        <Card title="Since the agent started" icon="activity" tint="accent" meta={st ? duration(st.uptime_s, 2) + ' ago' : undefined}>
          {#if !tot}
            <div class="stats">
              {#each [0, 1, 2, 3, 4, 5] as i (i)}
                <div class="stat"><Skeleton w="56px" h="24px" delay={i * 50} /><Skeleton w="72px" h="11px" /></div>
              {/each}
            </div>
          {:else if tot.calls === 0}
            <EmptyState compact icon="sparkle" title="No AI calls yet" body="Ask the assistant something and the numbers show up here." />
          {:else}
            <div class="stats">
              <div class="stat">
                <span class="tv metric"><NumberRoll value={tot.calls} format={fmtInt} /></span>
                <span class="tl">Requests</span>
              </div>
              <div class="stat">
                <span class="tv metric"><NumberRoll value={tot.input + tot.output} format={fmtTok} /></span>
                <span class="tl">Tokens</span>
              </div>
              <div class="stat">
                <span class="tv metric" class:bad={tot.errors / tot.calls > 0.1}><NumberRoll value={tot.errors} format={fmtInt} /></span>
                <span class="tl">Errors</span>
              </div>
              <div class="stat">
                <span class="tv metric"><NumberRoll value={tot.avgLatency} format={fmtSecs} /></span>
                <span class="tl">Avg reply</span>
              </div>
              <div class="stat">
                <span class="tv metric"><NumberRoll value={tot.avgFirst} format={fmtSecs} /></span>
                <span class="tl">First word</span>
              </div>
              <div class="stat">
                <span class="tv metric" class:warnc={(tot.warmRate ?? 1) < 0.7}><NumberRoll value={tot.warmRate == null ? null : tot.warmRate * 100} format={fmtPct} /></span>
                <span class="tl">Warm starts</span>
              </div>
            </div>
          {/if}
        </Card>

        <!-- latency strip -->
        <Card title="Recent replies" icon="clock" tint="cool" meta={recent.length ? `Last ${recent.length}` : undefined}>
          {#if !st}
            <Skeleton h="124px" r="12px" />
          {:else if !recent.length}
            <EmptyState compact icon="clock" title="Nothing recent" body="Reply times for the last 40 requests appear here." />
          {:else}
            <div
              class="strip"
              bind:this={strip}
              role="slider"
              tabindex="0"
              aria-label="Reply time of recent requests"
              aria-valuemin={1}
              aria-valuemax={recent.length}
              aria-valuenow={(sel ?? recent.length - 1) + 1}
              aria-valuetext={selCall ? `${feature(selCall.feature).label}, ${secs(selCall.latency_ms)}` : undefined}
              onpointerdown={scrub}
              onpointermove={scrub}
              onkeydown={stripKey}
            >
              <div class="grid" aria-hidden="true">
                <span style="bottom:{(5000 / latMax) * 100}%" class:hide={5000 > latMax}>5s</span>
                <span style="bottom:{(10000 / latMax) * 100}%" class:hide={10000 > latMax}>10s</span>
              </div>
              {#each recent as c, i (c.ts + ':' + i)}
                <span class="col" class:on={i === (sel ?? recent.length - 1)}>
                  <span
                    class="b"
                    class:cold={!c.warm}
                    class:err={!c.ok}
                    style="transform:scaleY({c.ok ? Math.max(0.03, Math.min(1, c.latency_ms / latMax)) : 1}); --i:{i}"
                  ></span>
                </span>
              {/each}
            </div>
            <div class="legend">
              <span><i class="k warm"></i>Warm</span>
              <span><i class="k cold"></i>Cold start</span>
              <span><i class="k err"></i>Failed</span>
              <span class="spacer"></span>
              <span class="num t-tertiary">{Math.round(coldShare * 100)}% cold</span>
            </div>
            {#if selCall}
              {@const f = feature(selCall.feature)}
              <div class="callinfo">
                <span class="ci-icon tint-{f.tint}"><Icon name={f.icon} size={16} /></span>
                <div class="ci-text">
                  <span class="ci-title">{f.label}</span>
                  <span class="ci-sub">{fullName(selCall.model)} · {ago(selCall.ts, now)}{selCall.warm ? '' : ' · cold start'}</span>
                  <span class="ci-sub num">
                    {#if selCall.ok}
                      {secs(selCall.latency_ms)}{selCall.first_delta_ms != null ? ` (first word ${secs(selCall.first_delta_ms)})` : ''} · {tok(selCall.input_tokens)} in, {tok(selCall.output_tokens)} out
                    {:else}
                      <span class="bad">{selCall.error ?? 'Failed'}</span>
                    {/if}
                  </span>
                </div>
              </div>
            {/if}
          {/if}
        </Card>

        <!-- per model -->
        {#if perModel.length}
          <ListGroup header="By model" footer="Tap a model for details. Counts are since the agent started.">
            {#each perModel as m (m.id)}
              {@const mm = modelOf(m.id)}
              <Pressable
                class="mrow"
                onclick={() => {
                  modelSel = m.id;
                  modelOpen = true;
                }}
                label="{nameOf(m.id)}: {m.calls} requests, {tok(m.tokens)} tokens"
              >
                <div class="mtop">
                  <span class="mname">{nameOf(m.id)}{#if mm?.effort}<span class="meff">{effortLabel(mm.effort)}</span>{/if}</span>
                  <span class="mval num">{m.calls} <span class="t-tertiary">req</span></span>
                  <Icon name="chevron-right" size={14} />
                </div>
                <div class="mbar"><span class="fill" style="transform:scaleX({m.calls / maxModelCalls})"></span></div>
                <span class="msub num">{tok(m.tokens)} tokens · {secs(m.avg_latency_ms)} avg{m.errors ? ` · ${m.errors} failed` : ''}</span>
              </Pressable>
            {/each}
          </ListGroup>
        {:else if !st}
          <div class="skgroup"><Skeleton lines={3} /></div>
        {/if}

        <!-- per feature -->
        {#if features.length}
          <Card title="What uses it" icon="chart" tint="neutral" meta="Last {recent.length} requests">
            <div class="feats">
              {#each features as f (f.id)}
                {@const fm = feature(f.id)}
                <div class="feat">
                  <span class="fi tint-{fm.tint}"><Icon name={fm.icon} size={14} /></span>
                  <span class="fl">{fm.label}{#if isBackground(f.id)}<span class="bgtag">auto</span>{/if}</span>
                  <span class="fbar"><span class="fill" style="transform:scaleX({f.calls / maxFeat})"></span></span>
                  <span class="fv num">{f.calls}</span>
                </div>
              {/each}
            </div>
            {#if bgShare > 0.3}
              <p class="note">{Math.round(bgShare * 100)}% of recent requests ran in the background. Change how often below if you want to save quota.</p>
            {/if}
          </Card>
        {/if}

        <!-- background AI -->
        {#if cfg}
          <Card title="Background AI" icon="sparkle" tint="accent">
            <div class="setrow">
              <div class="setlbl">
                <span>Home briefing</span>
                <span class="setsub">{perDay ? `About ${perDay} a day on ${nameOf(cfg.fast_model)}` : 'Off. The Home summary updates only when you ask.'}</span>
              </div>
            </div>
            <Segmented options={intervalOpts} bind:value={interval} onchange={(v) => saveCfg({ briefing_interval_min: Number(v) }, Number(v) ? `Briefing every ${intervalOpts.find((o) => o.value === v)?.label}` : 'Briefing turned off')} label="Briefing interval" size="sm" />
            <div class="sep"></div>
            <div class="setrow">
              <div class="setlbl">
                <span>Anomaly watch</span>
                <span class="setsub">Spots unusual temps, fans and processes{cfg.anomalies_enabled ? `, up to ${cfg.anomaly_max_per_hour} checks an hour` : ''}.</span>
              </div>
              <Switch checked={cfg.anomalies_enabled} disabled={savingCfg} label="Anomaly watch" onchange={(v) => saveCfg({ anomalies_enabled: v }, v ? 'Anomaly watch on' : 'Anomaly watch off')} />
            </div>
          </Card>
        {/if}

        <!-- recent list -->
        {#if recentList.length}
          <ListGroup header="Recent requests">
            {#snippet action()}
              {#if recent.length > 6}
                <Button variant="plain" size="sm" onclick={() => (showAll = !showAll)}>{showAll ? 'Show less' : 'Show all'}</Button>
              {/if}
            {/snippet}
            {#each recentList as c, i (c.ts + ':' + i)}
              {@const f = feature(c.feature)}
              <ListRow
                title={f.label}
                subtitle={c.ok ? `${nameOf(c.model)} · ${ago(c.ts, now)}${c.warm ? '' : ' · cold start'}` : (c.error ?? 'Failed')}
                value={c.ok ? secs(c.latency_ms) : 'Failed'}
                icon={c.ok ? f.icon : 'warning'}
                iconTint={c.ok ? f.tint : 'bad'}
              />
            {/each}
          </ListGroup>
        {/if}

        <!-- runner -->
        {#if st}
          <ListGroup header="Warm sessions" footer="Warm sessions keep a model loaded so replies start in about a second instead of eight.">
            <ListRow title="Status" value={st.ready ? 'Ready' : st.enabled ? 'Starting' : 'Off'} icon="power" iconTint={st.ready ? 'good' : 'neutral'} />
            <ListRow title="Sessions" value="{st.runner.sessions.length} of {st.runner.max_processes}" icon="bolt" iconTint="warn" />
            {#if st.runner.busy || st.runner.queued || st.runner.spawning}
              <ListRow title="Working now" value="{st.runner.busy} busy{st.runner.queued ? `, ${st.runner.queued} waiting` : ''}{st.runner.spawning ? `, ${st.runner.spawning} starting` : ''}" icon="activity" iconTint="accent" />
            {/if}
            {#each st.runner.sessions as s (s.id)}
              <ListRow title={fullName(s.model)} subtitle="{s.turns} {s.turns === 1 ? 'turn' : 'turns'} · up {duration(s.age_s, 1)} · idle {duration(s.idle_s, 1)}" icon="sparkle" iconTint="none">
                {#snippet accessory()}
                  <Badge tone={s.state === 'busy' ? 'accent' : 'good'} dot live={s.state === 'busy'} />
                  <span class="state">{s.state === 'busy' ? 'Busy' : 'Idle'}</span>
                {/snippet}
              </ListRow>
            {/each}
          </ListGroup>
        {/if}
      {/if}

      <div class="cta">
        <Button variant="tinted" icon="assistant" onclick={() => nav.tab('assistant')}>Open Assistant</Button>
      </div>
    </div>
  {/if}
</Page>

<!-- pool detail -->
<Sheet bind:open={poolOpen} title={poolSel?.label ?? 'Quota'} subtitle={poolSel ? resetText(agy?.pools?.[poolSel.key]?.reset, now) || undefined : undefined}>
  {#if poolSel}
    {@const p = agy?.pools?.[poolSel.key]}
    <div class="sheetbody">
      {#if p}
        <div class="poolhero">
          <Ring value={p.remaining_pct / 100} size={112} stroke={11} color={leftTone(p.remaining_pct)} label="{Math.round(p.remaining_pct)}% left">
            <span class="ringval big metric">{Math.round(p.remaining_pct)}<small>%</small></span>
          </Ring>
          <div>
            <p class="t-headline">{Math.round(p.remaining_pct)}% left</p>
            <p class="t-subhead t-secondary">{p.models} {p.models === 1 ? 'model shares' : 'models share'} this quota{poolGroup?.description ? `. ${poolGroup.description}.` : '.'}</p>
          </div>
        </div>
      {/if}
      {#if poolGroup?.buckets.length}
        <ListGroup header="Models">
          {#each poolGroup.buckets as b (b.id)}
            <div class="bucket">
              <div class="winhead">
                <span class="winlbl">{b.name}</span>
                <span class="winval num"><b style="color:{leftTone(b.remaining_pct)}">{Math.round(b.remaining_pct)}%</b> left</span>
              </div>
              <div class="bar"><span class="fill" style="transform:scaleX({Math.min(1, b.remaining_pct / 100)});background:{leftTone(b.remaining_pct)}"></span></div>
            </div>
          {/each}
        </ListGroup>
      {/if}
    </div>
  {/if}
</Sheet>

<!-- model detail -->
<Sheet bind:open={modelOpen} title={modelSel ? nameOf(modelSel) : 'Model'} subtitle={modelSel ? [effortLabel(modelOf(modelSel)?.effort), modelSel].filter(Boolean).join(' · ') : undefined}>
  {#if modelSel && modelStats}
    {@const q = modelOf(modelSel)?.quota_remaining}
    <div class="sheetbody">
      <div class="stats sheet-tiles">
        <div class="stat"><span class="tv metric">{modelStats.calls}</span><span class="tl">Requests</span></div>
        <div class="stat"><span class="tv metric">{tok(modelStats.input_tokens)}</span><span class="tl">Tokens in</span></div>
        <div class="stat"><span class="tv metric">{tok(modelStats.output_tokens)}</span><span class="tl">Tokens out</span></div>
        <div class="stat"><span class="tv metric">{secs(modelStats.avg_latency_ms)}</span><span class="tl">Avg reply</span></div>
        <div class="stat"><span class="tv metric">{secs(modelStats.avg_first_delta_ms)}</span><span class="tl">First word</span></div>
        <div class="stat"><span class="tv metric" class:bad={modelStats.errors > 0}>{modelStats.errors}</span><span class="tl">Failed</span></div>
      </div>
      <ListGroup>
        <ListRow title="Cold starts" value="{modelStats.cold_starts} of {modelStats.calls}" icon="clock" iconTint="warn" />
        {#if q != null}<ListRow title="Quota left" value="{Math.round(q * 100)}%" icon="gauge" iconTint={q < 0.15 ? 'bad' : q < 0.35 ? 'warn' : 'good'} />{/if}
        <ListRow title="Used for" value={modelRoles.length ? modelRoles.join(', ') : 'Picked in chat'} icon="sparkle" iconTint="accent" />
        <ListRow title="Session" value={modelWarm ? 'Warm' : 'Cold'} icon="bolt" iconTint={modelWarm ? 'good' : 'neutral'} />
      </ListGroup>
      {#if !modelWarm}
        <Button variant="tinted" icon="bolt" loading={warming} onclick={() => warmUp(modelSel!)}>Warm up now</Button>
      {/if}
    </div>
  {/if}
</Sheet>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
    padding-bottom: var(--sp-6);
  }
  .stack > :global(.group) {
    margin-bottom: 0;
    margin-top: var(--sp-3);
  }
  .empty {
    padding-top: 15vh;
  }

  .stack :global(.banner) {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 44px;
    padding: var(--sp-2) var(--sp-4);
    border-radius: var(--r-control);
    background: var(--fill-2);
    color: var(--label-2);
    font-size: var(--fs-footnote);
    text-align: left;
  }
  .stack :global(.banner.warn) {
    background: var(--warn-bg);
    color: var(--label);
  }
  .stack :global(.banner.warn > span) {
    flex: 1;
  }

  .headline {
    margin: 0 0 var(--sp-3);
  }
  .rings {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .rings :global(.ringcell) {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: var(--sp-2) 0;
    border-radius: var(--r-inner);
    min-height: 44px;
  }
  .ringval {
    display: inline-flex;
    align-items: baseline;
    font-size: 1.45rem;
    line-height: 1;
  }
  .ringval small {
    font-size: 0.62em;
    color: var(--label-2);
    margin-left: 1px;
  }
  .ringval.big {
    font-size: 2rem;
  }
  .ringlbl {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
    margin-top: 2px;
  }
  .ringsub {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    margin-top: -4px;
  }

  .note {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.45;
  }
  .note.bad,
  .bad {
    color: var(--bad);
  }
  .warnc {
    color: var(--warn);
  }

  /* codex + buckets */
  .windows {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .win,
  .bucket {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .bucket {
    padding: var(--sp-3) var(--sp-4);
  }
  .bucket + .bucket {
    border-top: 0.5px solid var(--separator);
  }
  .winhead {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: var(--sp-2);
  }
  .winlbl {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .winval {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .winval b {
    font-weight: var(--w-semibold);
  }
  .winsub {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .bar,
  .mbar,
  .fbar {
    position: relative;
    height: 8px;
    border-radius: var(--r-pill);
    background: var(--fill);
    overflow: hidden;
  }
  .fill {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--accent);
    transform-origin: left center;
    transition: transform var(--dur-ui) var(--ease-out, ease);
  }

  /* totals */
  .stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    row-gap: var(--sp-4);
  }
  .stat {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 0 var(--sp-2);
    min-width: 0;
  }
  .stat:not(:nth-child(3n + 1)) {
    border-left: 0.5px solid var(--separator);
    padding-left: var(--sp-3);
  }
  .stat:nth-child(3n + 1) {
    padding-left: 0;
  }
  .tv {
    font-size: var(--fs-title2);
    line-height: 1.1;
    white-space: nowrap;
  }
  .tl {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* latency strip */
  .strip {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 124px;
    padding-top: 6px;
    touch-action: pan-y;
    cursor: crosshair;
    outline: none;
    border-radius: var(--r-xs);
  }
  .strip:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .grid {
    position: absolute;
    inset: 6px 0 0;
    pointer-events: none;
  }
  .grid span {
    position: absolute;
    left: 0;
    right: 0;
    border-top: 0.5px dashed var(--separator);
    font-size: 10px;
    color: var(--label-4);
    line-height: 1;
    padding-top: 2px;
    text-align: right;
  }
  .grid span.hide {
    display: none;
  }
  .col {
    position: relative;
    flex: 1;
    height: 100%;
    display: flex;
    align-items: flex-end;
  }
  .b {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 3px 3px 1px 1px;
    background: var(--accent);
    opacity: 0.55;
    transform-origin: bottom;
    transition:
      transform var(--dur-ui) var(--ease-out, ease),
      opacity var(--dur-fast) ease;
    animation: grow 520ms var(--ease-out, ease) both;
    animation-delay: calc(var(--i) * 12ms);
  }
  .b.cold {
    background: var(--warn);
  }
  .b.err {
    background: var(--bad);
    opacity: 0.3;
  }
  .col.on .b {
    opacity: 1;
  }
  .col.on::after {
    content: '';
    position: absolute;
    left: 50%;
    bottom: -6px;
    width: 4px;
    height: 4px;
    margin-left: -2px;
    border-radius: 50%;
    background: var(--label);
  }
  @keyframes grow {
    from {
      transform: scaleY(0);
    }
  }
  :global([data-motion='reduce']) .b {
    animation: none;
  }
  .legend {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .legend .spacer {
    flex: 1;
  }
  .k {
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: var(--accent);
  }
  .k.cold {
    background: var(--warn);
  }
  .k.err {
    background: var(--bad);
  }
  .callinfo {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    min-height: 44px;
  }
  .ci-icon,
  .fi {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    flex: none;
    border-radius: var(--r-sm);
    background: var(--fill);
    color: var(--label-2);
  }
  .fi {
    width: 24px;
    height: 24px;
    border-radius: var(--r-xs);
  }
  .tint-accent {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tint-cool {
    background: color-mix(in srgb, var(--cool) 16%, transparent);
    color: var(--cool);
  }
  .tint-warn {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .tint-good {
    background: var(--good-bg);
    color: var(--good);
  }
  .ci-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .ci-title {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ci-sub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .ci-icon {
    align-self: flex-start;
    margin-top: 2px;
  }

  /* per model */
  .stack :global(.mrow) {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 100%;
    padding: var(--sp-3) var(--sp-4);
    text-align: left;
    min-height: 44px;
  }
  .stack :global(.mrow + .mrow) {
    border-top: 0.5px solid var(--separator);
  }
  .mtop {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--label-3);
  }
  .mname {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-body);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .meff {
    margin-left: 6px;
    padding: 1px 6px;
    border-radius: var(--r-pill);
    background: var(--fill);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    vertical-align: 2px;
  }
  .mval {
    font-size: var(--fs-subhead);
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .mval .t-tertiary {
    font-weight: var(--w-regular);
  }
  .mbar {
    height: 6px;
  }
  .msub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .skgroup {
    padding: var(--sp-4);
  }

  /* per feature */
  .feats {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .feat {
    display: grid;
    grid-template-columns: 24px minmax(0, 9.5rem) 1fr 2.2rem;
    align-items: center;
    gap: var(--sp-2);
  }
  .fl {
    font-size: var(--fs-subhead);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bgtag {
    margin-left: 5px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .fbar {
    height: 6px;
  }
  .fv {
    text-align: right;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }

  /* settings */
  .setrow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 44px;
    margin-bottom: var(--sp-2);
  }
  .setrow:last-child {
    margin-bottom: 0;
  }
  .setlbl {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-body);
  }
  .setsub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.35;
  }
  .sep {
    height: 0.5px;
    background: var(--separator);
    margin: var(--sp-4) 0 var(--sp-2);
  }
  .state {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    margin-left: 6px;
  }

  .cta {
    display: flex;
    justify-content: center;
    margin-top: var(--sp-4);
  }

  /* sheets */
  .sheetbody {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .sheetbody > :global(.group) {
    margin: 0;
  }
  .poolhero {
    display: flex;
    align-items: center;
    gap: var(--sp-5);
  }
  .poolhero p {
    margin: 0 0 4px;
  }
  .sheet-tiles {
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  @media (min-width: 700px) {
    .feat {
      grid-template-columns: 24px minmax(0, 12rem) 1fr 2.6rem;
    }
  }
</style>
