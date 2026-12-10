<!--
  AI Usage → Advanced: the diagnostics behind the main page. Reply speed (avg / first word / cold-start
  share, plus a strip of the last requests: warm and cold bars on a y-scale fitted to real replies,
  failures as short red ticks at the baseline), Recent requests (request text, then
  "feature · model · time"), Instant replies (warm sessions + what's loaded), By model (requests,
  tokens and an estimated API-equivalent cost) and Reset statistics.
  Data: the shared usage store (GET /ai/status polled, /ai/settings, /ai/usage/history), POST /ai/warm,
  PUT /ai/settings, POST /ai/usage/reset (backend gap).
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { hub } from '$lib/core/live.svelte.js';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { duration } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import { coldSecs, coldStartOf, effortLabel, tok } from '../models';
  import { PRICE_NOTE, THIN, agoShort, estCost, feature, fmtMs, fmtUsd, leftTint, poolLabel, poolOfModel } from '../usage';
  import { usageData as U, type Call } from './data.svelte.js';
  import CallSheet from './CallSheet.svelte';

  let { params }: PageProps = $props();

  const hasAi = $derived(!caps.known || caps.has('ai'));
  onMount(() => U.start());
  const refresh = () => U.refreshAll(true);

  const now = $derived(U.now);
  const st = $derived(U.st);
  const cfg = $derived(U.cfg);
  const recent = $derived(U.recent);
  const offline = $derived(hub.status === 'offline' || hub.status === 'reconnecting');

  // ------------------------------------------------------------------ reply speed
  const okLat = $derived(recent.filter((c) => c.ok).map((c) => c.latency_ms));
  /** y-scale fitted to the replies that came back (warm + cold); failures don't stretch it */
  const latMax = $derived(Math.max(1000, ...(okLat.length ? okLat : [1000])) * 1.08);
  const gridStep = $derived([1000, 2000, 5000, 10000, 20000, 30000, 60000].find((s) => latMax / s <= 3.2) ?? 60000);
  const gridLines = $derived(Array.from({ length: Math.floor(latMax / gridStep) }, (_, i) => (i + 1) * gridStep));
  let sel = $state<number | null>(null);
  const selCall = $derived(sel != null && recent.length ? recent[Math.min(sel, recent.length - 1)] : null);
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
    const cur = sel ?? recent.length;
    if (e.key === 'ArrowLeft') sel = Math.max(0, cur - 1);
    else if (e.key === 'ArrowRight') sel = Math.min(recent.length - 1, sel == null ? recent.length - 1 : cur + 1);
    else if (e.key === 'Enter' && selCall) openCall(selCall);
    else if (e.key === 'Escape') sel = null;
    else return;
    e.preventDefault();
  }
  // first-words time of the last cold starts: the same measured value the model sheet and Usage quote
  const coldStart = $derived(coldStartOf(recent));
  const speed = $derived.by(() => {
    const ok = recent.filter((c) => c.ok);
    const firsts = ok.filter((c) => c.first_delta_ms != null);
    const warm = ok.filter((c) => c.warm);
    const cold = ok.filter((c) => !c.warm);
    const avg = (xs: Call[]) => (xs.length ? xs.reduce((a, c) => a + c.latency_ms, 0) / xs.length : null);
    return {
      avg: avg(ok),
      first: firsts.length ? firsts.reduce((a, c) => a + (c.first_delta_ms ?? 0), 0) / firsts.length : null,
      cold: recent.length ? recent.filter((c) => !c.warm).length / recent.length : null,
      warmAvg: avg(warm),
      coldAvg: avg(cold),
      failed: recent.filter((c) => !c.ok).length,
    };
  });

  // ------------------------------------------------------------------ recent list + call sheet
  let showAll = $state(false);
  const recentList = $derived([...recent].reverse().slice(0, showAll ? 40 : 6));
  let callOpen = $state(false);
  let callSel = $state<Call | null>(null);
  function openCall(c: Call) {
    callSel = c;
    callOpen = true;
  }
  function askWhy(c: Call) {
    callOpen = false;
    nav.push('assistant', { ask: `Why did my ${feature(c.feature).label.toLowerCase()} request on ${U.fullName(c.model)} fail with “${c.error ?? 'an error'}”, and how do I avoid it?` });
  }

  // ------------------------------------------------------------------ instant replies (warm sessions)
  /** same meaning as the main page's "Keep warm" switch: a session per model, kept 2 h after use */
  const instantOn = $derived(!!cfg && cfg.warm_per_model > 0 && cfg.warm_keepalive_min >= 120);
  async function setInstant(on: boolean) {
    if (!cfg) return;
    const ok = await U.saveCfg(on ? { warm_per_model: Math.max(1, cfg.warm_per_model), warm_keepalive_min: Math.max(120, cfg.warm_keepalive_min) } : { warm_per_model: 0 }, on ? 'Instant replies on' : 'Instant replies off');
    if (ok && on) {
      haptic('success');
      const m = cfg.fast_model || cfg.chat_model;
      if (m) api.post('/ai/warm', { model: m }).catch(() => {});
      setTimeout(() => U.loadStatus(), 3000);
    }
  }

  // ------------------------------------------------------------------ per model (last 7 days)
  const perModel = $derived.by(() => {
    const m = new Map<string, { id: string; calls: number; errors: number; tokens: number; input: number; output: number }>();
    for (const d of U.days?.slice(-7) ?? [])
      for (const [id, t] of Object.entries(d.models ?? {})) {
        const e = m.get(id) ?? { id, calls: 0, errors: 0, tokens: 0, input: 0, output: 0 };
        e.calls += t.calls;
        e.errors += t.errors;
        e.input += t.input_tokens;
        e.output += t.output_tokens;
        e.tokens += t.input_tokens + t.output_tokens;
        m.set(id, e);
      }
    if (!m.size && st)
      for (const [id, s] of Object.entries(st.runner.stats)) m.set(id, { id, calls: s.calls, errors: s.errors, input: s.input_tokens, output: s.output_tokens, tokens: s.input_tokens + s.output_tokens });
    return [...m.values()].map((x) => ({ ...x, usd: estCost(x.id, x.input, x.output) })).sort((a, b) => b.calls - a.calls || b.tokens - a.tokens);
  });
  const perModelRange = $derived(U.days?.some((d) => d.models && Object.keys(d.models).length) ? 'Last 7 days' : 'Since the agent started');
  const totalUsd = $derived(perModel.reduce((a, m) => a + m.usd, 0));
  const maxModelCalls = $derived(Math.max(1, ...perModel.map((m) => m.calls)));
  let modelOpen = $state(false);
  let modelSel = $state<string | null>(null);
  const modelStats = $derived(modelSel ? perModel.find((m) => m.id === modelSel) : undefined);
  const modelRunner = $derived(modelSel ? st?.runner.stats[modelSel] : undefined);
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
      toast.show(`Loading ${U.nameOf(id)}`, { icon: 'bolt' });
      setTimeout(() => U.loadStatus(), 3000);
    } catch (e) {
      toast.error(e);
    } finally {
      warming = false;
    }
  }

  // ------------------------------------------------------------------ reset statistics
  let resetOpen = $state(false);
  let resetting = $state(false);
  async function resetStats() {
    resetting = true;
    try {
      await api.post('/ai/usage/reset');
      haptic('success');
      toast.show('Statistics reset', { icon: 'check' });
      resetOpen = false;
      sel = null;
      await U.refreshAll();
    } catch (e) {
      haptic('error');
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) toast.error('Update AlwaysOn on the PC to reset statistics');
      else toast.error(e);
    } finally {
      resetting = false;
    }
  }

  // ------------------------------------------------------------------ deep links (?sheet=call|fail|model|reset)
  let linked = false;
  $effect(() => {
    if (linked || !params?.sheet) return;
    const s = params.sheet;
    if (s === 'reset') {
      linked = true;
      resetOpen = true;
    } else if ((s === 'call' || s === 'fail') && recent.length) {
      linked = true;
      const list = [...recent].reverse();
      openCall((s === 'fail' ? list.find((c) => !c.ok) : list.find((c) => !c.warm && c.ok)) ?? list[0]);
    } else if (s === 'model' && perModel.length) {
      linked = true;
      modelSel = perModel[0].id;
      modelOpen = true;
    }
  });

  const fmtInt = (n: number) => Math.round(n).toLocaleString();
  const fmtPct = (n: number) => `${Math.round(n)}%`;
</script>

<Page title="Advanced" subtitle={offline ? 'Offline' : undefined} large={false} class="usage-adv" onrefresh={hasAi ? refresh : undefined}>
  {#if !hasAi}
    <div class="empty">
      <EmptyState icon="chart" title="Not available" body="This PC’s agent doesn’t run the assistant. Update AlwaysOn on the PC to see reply times and models here." />
    </div>
  {:else if !st && U.stErr}
    <div class="empty">
      <EmptyState icon="warning" tone="bad" title="Couldn’t reach the assistant" body={U.stErr}>
        {#snippet action()}<Button variant="tinted" onclick={() => U.refreshAll()}>Try Again</Button>{/snippet}
      </EmptyState>
    </div>
  {:else}
    <div class="stack">
      {#if offline}
        <div class="banner" role="status"><Icon name="cloud" size={16} />Offline. Showing the last numbers we saw.</div>
      {/if}

      <!-- reply speed -->
      <Card title="Reply speed" icon="clock" tint="cool" meta={recent.length ? `Last ${recent.length} requests` : undefined}>
        {#if !st}
          <div class="tots"><Skeleton w="56px" h="30px" /><Skeleton w="56px" h="30px" delay={60} /><Skeleton w="56px" h="30px" delay={120} /></div>
          <Skeleton h="124px" r="12px" />
        {:else if !recent.length}
          <EmptyState compact icon="clock" title="Nothing recent" body="Reply times for the last 40 requests appear here." />
        {:else}
          <div class="tots">
            <div class="tot"><span class="tv metric"><NumberRoll value={speed.avg} format={fmtMs} /></span><span class="tl">Avg reply</span></div>
            <div class="tot"><span class="tv metric"><NumberRoll value={speed.first} format={fmtMs} /></span><span class="tl">First word</span></div>
            <div class="tot"><span class="tv metric" class:warnc={(speed.cold ?? 0) > 0.3}><NumberRoll value={speed.cold == null ? null : speed.cold * 100} format={fmtPct} /></span><span class="tl">Cold starts</span></div>
          </div>
          <p class="selcap num" aria-live="polite">
            {#if selCall}
              <b class:bad={!selCall.ok}>{selCall.ok ? fmtMs(selCall.latency_ms) : 'Failed'}</b>
              · {feature(selCall.feature).label}{selCall.ok && !selCall.warm ? ' · cold start' : ''} · {agoShort(selCall.ts, now)}
              <Pressable class="open" feedback="scale" onclick={() => openCall(selCall)} label="Open request details">Details</Pressable>
            {:else if speed.warmAvg != null && speed.coldAvg != null}
              Warm {fmtMs(speed.warmAvg)} · cold start {fmtMs(speed.coldAvg)}{speed.failed ? ` · ${speed.failed} failed` : ''}
            {:else}
              Drag across the bars to see each request.
            {/if}
          </p>
          <div
            class="strip"
            bind:this={strip}
            role="slider"
            tabindex="0"
            aria-label="Reply time of recent requests. Enter opens details."
            aria-valuemin={1}
            aria-valuemax={recent.length}
            aria-valuenow={(sel ?? recent.length - 1) + 1}
            aria-valuetext={selCall ? `${feature(selCall.feature).label}, ${selCall.ok ? fmtMs(selCall.latency_ms) : 'failed'}` : undefined}
            onpointerdown={scrub}
            onpointermove={scrub}
            onkeydown={stripKey}
          >
            <div class="grid" aria-hidden="true">
              {#each gridLines as v (v)}
                <span style="bottom:{(v / latMax) * 100}%">{Math.round(v / 1000)}{THIN}s</span>
              {/each}
            </div>
            {#each recent as c, i (c.ts + ':' + i)}
              <span class="col" class:on={i === sel} class:dim={sel != null && i !== sel}>
                {#if c.ok}
                  <span class="b" class:cold={!c.warm} style="--s:{Math.max(0.04, Math.min(1, c.latency_ms / latMax))}; --i:{i}"></span>
                {:else}
                  <span class="x" style="--i:{i}"></span>
                {/if}
              </span>
            {/each}
          </div>
          <div class="legend">
            <span><i class="k"></i>Warm</span>
            <span><i class="k cold"></i>Cold start</span>
            <span><i class="k err"></i>Failed</span>
          </div>
        {/if}
      </Card>

      <!-- recent requests -->
      {#if recentList.length}
        <ListGroup header="Recent requests">
          {#snippet action()}
            {#if recent.length > 6}
              <Button variant="plain" size="sm" onclick={() => (showAll = !showAll)}>{showAll ? 'Show Less' : 'Show All'}</Button>
            {/if}
          {/snippet}
          {#each recentList as c, i (c.ts + ':' + i)}
            {@const f = feature(c.feature)}
            <Pressable class="rrow" feedback="highlight" onclick={() => openCall(c)} label="{c.summary ?? f.label}, {f.label}, {c.ok ? fmtMs(c.latency_ms) : 'failed'}{c.warm ? '' : ', cold start'}. Open details">
              <span class="ri tint-{c.ok ? f.tint : 'bad'}"><Icon name={c.ok ? f.icon : 'warning'} size={16} /></span>
              <span class="rmain">
                <span class="rt">{c.summary ?? `${f.label} request`}</span>
                <span class="rsub num"><span class="seg">{f.label} ·</span> <span class="seg">{U.nameOf(c.model)} ·</span> <span class="seg">{agoShort(c.ts, now)}</span></span>
              </span>
              <span class="rend">
                <span class="rv num" class:bad={!c.ok}>{c.ok ? fmtMs(c.latency_ms) : 'Failed'}</span>
                {#if !c.warm && c.ok}<Badge tone="warn">Cold</Badge>{/if}
              </span>
              <Icon name="chevron-right" size={14} />
            </Pressable>
          {/each}
        </ListGroup>
      {/if}

      <!-- instant replies -->
      {#if st && cfg}
        <ListGroup header="Instant replies" footer="Keeps a session per model loaded for 2 hours after each use. Uses a little memory on the PC, no quota.">
          <ListRow title="Instant replies" subtitle={coldStart?.warmMs != null ? `First words in ~${coldSecs(coldStart.warmMs)} instead of ~${coldSecs(coldStart.coldMs)} (your last ${coldStart.n} cold starts)` : 'Replies start in about a second'} icon="bolt" iconTint="warn" haptic={false}>
            {#snippet accessory()}
              <Switch checked={instantOn} disabled={U.savingCfg} label="Instant replies" onchange={setInstant} />
            {/snippet}
          </ListRow>
          <ListRow title="Status" value={st.ready ? 'Ready' : st.enabled ? 'Starting' : 'Off'} icon="power" iconTint={st.ready ? 'good' : 'neutral'} haptic={false} />
          {#if st.runner.busy || st.runner.queued || st.runner.spawning}
            <ListRow title="Working now" value="{st.runner.busy} busy{st.runner.queued ? `, ${st.runner.queued} waiting` : ''}{st.runner.spawning ? `, ${st.runner.spawning} starting` : ''}" icon="activity" iconTint="accent" haptic={false} />
          {/if}
          {#each st.runner.sessions as s (s.id)}
            <ListRow title={U.fullName(s.model)} subtitle="{s.turns} {s.turns === 1 ? 'turn' : 'turns'} · up {duration(s.age_s, 1)} · idle {duration(s.idle_s, 1)}" icon="sparkle" iconTint="none" haptic={false}>
              {#snippet accessory()}
                <Badge tone={s.state === 'busy' ? 'accent' : 'good'} dot live={s.state === 'busy'} />
                <span class="state">{s.state === 'busy' ? 'Busy' : 'Idle'}</span>
              {/snippet}
            </ListRow>
          {:else}
            <ListRow title="No sessions loaded" subtitle="The next request starts one." icon="sparkle" iconTint="none" haptic={false} />
          {/each}
        </ListGroup>
      {/if}

      <!-- per model -->
      {#if perModel.length}
        <ListGroup header="By model" footer="{perModelRange}. Est. cost: {PRICE_NOTE}">
          {#each perModel as m (m.id)}
            {@const mm = U.modelOf(m.id)}
            <Pressable
              class="mrow"
              feedback="highlight"
              onclick={() => {
                modelSel = m.id;
                modelOpen = true;
              }}
              label="{U.nameOf(m.id)}: {m.calls} requests, {tok(m.tokens)} tokens, estimated {fmtUsd(m.usd)}"
            >
              <div class="mtop">
                <span class="mname">{U.nameOf(m.id)}{#if mm?.effort}<span class="meff">{effortLabel(mm.effort)}</span>{/if}</span>
                <span class="mval num">{fmtInt(m.calls)} <span class="t-tertiary">req</span></span>
                <Icon name="chevron-right" size={14} />
              </div>
              <div class="mbar"><span class="fill" style="transform:scaleX({m.calls / maxModelCalls})"></span></div>
              <span class="msub num">{tok(m.tokens)} tokens · {poolLabel(poolOfModel(m.id))}{m.errors ? ` · ${m.errors} failed` : ''}<span class="usd">≈{fmtUsd(m.usd)}</span></span>
            </Pressable>
          {/each}
          {#if totalUsd > 0}
            <div class="mtotal num"><span>Estimated API cost</span><b>≈{fmtUsd(totalUsd)}</b></div>
          {/if}
        </ListGroup>
      {:else if !st}
        <div class="skgroup"><Skeleton lines={4} /></div>
      {/if}

      <ListGroup footer="Clears request counts, reply times and history on the PC. Your quota and settings aren’t affected.">
        <ListRow title="Reset Statistics" icon="trash" iconTint="bad" destructive onclick={() => (resetOpen = true)} />
      </ListGroup>
    </div>
  {/if}
</Page>

<!-- model detail -->
<Sheet bind:open={modelOpen} title={modelSel ? U.nameOf(modelSel) : 'Model'} subtitle={modelSel ? [effortLabel(U.modelOf(modelSel)?.effort), modelSel].filter(Boolean).join(' · ') : undefined}>
  {#if modelSel && modelStats}
    {@const q = U.modelOf(modelSel)?.quota_remaining}
    <div class="sheetbody">
      <div class="stats sheet-tiles">
        <div class="stat"><span class="tv metric"><NumberRoll value={modelStats.calls} format={fmtInt} /></span><span class="tl">Requests</span></div>
        <div class="stat"><span class="tv metric"><NumberRoll value={modelStats.input} format={tok} /></span><span class="tl">Tokens in</span></div>
        <div class="stat"><span class="tv metric"><NumberRoll value={modelStats.output} format={tok} /></span><span class="tl">Tokens out</span></div>
        <div class="stat"><span class="tv metric"><NumberRoll value={modelRunner?.avg_latency_ms} format={fmtMs} /></span><span class="tl">Avg reply</span></div>
        <div class="stat"><span class="tv metric"><NumberRoll value={modelRunner?.avg_first_delta_ms} format={fmtMs} /></span><span class="tl">First word</span></div>
        <div class="stat"><span class="tv metric" class:bad={modelStats.errors > 0}><NumberRoll value={modelStats.errors} format={fmtInt} /></span><span class="tl">Failed</span></div>
      </div>
      <ListGroup footer="{perModelRange}. Reply times are from requests since the agent started. {PRICE_NOTE}">
        <ListRow title="Est. API cost" value="≈{fmtUsd(modelStats.usd)}" icon="dollar" iconTint="neutral" haptic={false} />
        {#if modelRunner}<ListRow title="Cold starts" value="{modelRunner.cold_starts} of {modelRunner.calls}" icon="clock" iconTint="warn" haptic={false} />{/if}
        {#if q != null}<ListRow title="Quota left" value="{Math.round(q * 100)}%" icon="gauge" iconTint={leftTint(q * 100)} haptic={false} />{/if}
        <ListRow title="Used for" value={modelRoles.length ? modelRoles.join(', ') : 'Picked in chat'} icon="sparkle" iconTint="accent" haptic={false} />
        <ListRow title="Session" value={modelWarm ? 'Ready' : 'Not loaded'} icon="bolt" iconTint={modelWarm ? 'good' : 'neutral'} haptic={false} />
      </ListGroup>
      {#if !modelWarm}
        <Button variant="tinted" icon="bolt" loading={warming} onclick={() => warmUp(modelSel!)}>Load Now for Instant Replies</Button>
      {/if}
    </div>
  {/if}
</Sheet>

<CallSheet bind:open={callOpen} call={callSel} modelName={U.fullName} {now} onask={askWhy} />

<!-- reset confirm -->
<Sheet bind:open={resetOpen} title="Reset statistics?">
  <div class="sheetbody">
    <p class="confirm">This clears request counts, reply times and the usage history on the PC. Your quota and settings aren’t affected.</p>
    <HoldButton label="Hold to Reset" holdingLabel="Keep holding…" icon="trash" tone="bad" busy={resetting} onconfirm={resetStats} />
    <Button variant="plain" full onclick={() => (resetOpen = false)}>Cancel</Button>
  </div>
</Sheet>

<style>
  /* Until the shared nav material is thick enough (shared issue), make the collapsed bar opaque here:
     at 94% rows still ghosted through behind the title. Remove once Page's .nav-bg is fixed. */
  :global(.usage-adv .nav.solid .nav-bg) {
    background: var(--bg-grouped, var(--bg));
  }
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
  .banner {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 44px;
    padding: var(--sp-2) var(--sp-4);
    border-radius: var(--r-control);
    background: var(--fill-2);
    color: var(--label-2);
    font-size: var(--fs-footnote);
  }
  .bad {
    color: var(--bad);
  }
  .warnc {
    color: var(--warn);
  }

  /* totals */
  .tots {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-2) var(--sp-5);
    margin: 0 0 var(--sp-2);
  }
  .tot {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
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
  }
  .selcap {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 28px;
    margin: 0 0 var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
  }
  .selcap b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .selcap b.bad {
    color: var(--bad);
  }
  .selcap :global(.open) {
    margin-left: auto;
    padding: 4px 0 4px var(--sp-3);
    min-height: 28px;
    font-weight: var(--w-semibold);
    color: var(--accent);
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
    border-bottom: 0.5px solid var(--separator);
    /* gutter for the grid labels, so they never sit on a bar */
    padding-right: 30px;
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
    color: var(--label-3);
    line-height: 1;
    padding-top: 2px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .col {
    position: relative;
    flex: 1;
    height: 100%;
    display: flex;
    align-items: flex-end;
    transition: opacity var(--dur-fast, 160ms) ease;
  }
  .col.dim {
    opacity: 0.45;
  }
  .b {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 3px 3px 1px 1px;
    background: var(--accent);
    opacity: 0.7;
    transform: scaleY(var(--s));
    transform-origin: bottom;
    transition: transform 480ms var(--ease-spring, cubic-bezier(0.34, 1.3, 0.64, 1));
    animation: rise 520ms var(--ease-spring, cubic-bezier(0.34, 1.3, 0.64, 1)) both;
    animation-delay: calc(var(--i) * 10ms);
  }
  .b.cold {
    background: var(--warn);
  }
  /* failed: a short red tick on the baseline, so it reads as "no reply", not as the slowest */
  .x {
    display: block;
    width: 100%;
    height: 5px;
    border-radius: 2px;
    background: var(--bad);
    animation: pop 320ms var(--ease-out, ease) both;
    animation-delay: calc(var(--i) * 10ms);
  }
  .col.on .b {
    opacity: 1;
  }
  .col.on::after {
    content: '';
    position: absolute;
    left: 50%;
    bottom: -7px;
    width: 4px;
    height: 4px;
    margin-left: -2px;
    border-radius: 50%;
    background: var(--label);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: scaleY(calc(var(--s) * 0.6));
    }
  }
  @keyframes pop {
    from {
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .b,
  :global([data-motion='reduce']) .x {
    animation: none;
    transition: none;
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
    height: 4px;
    background: var(--bad);
  }

  /* recent rows */
  .stack :global(.rrow) {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 60px;
    padding: var(--sp-3) var(--sp-4);
    text-align: left;
    color: var(--label-3);
  }
  .stack :global(.rrow + .rrow) {
    border-top: 0.5px solid var(--separator);
  }
  .rmain {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .rt {
    font-size: var(--fs-body);
    color: var(--label);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    line-height: 1.3;
  }
  .rsub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }
  .rsub .seg {
    white-space: nowrap;
  }
  .rend {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 3px;
  }
  .rv {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    white-space: nowrap;
  }
  .rv.bad {
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .ri {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    flex: none;
    border-radius: var(--r-sm);
    background: var(--fill);
    color: var(--label-2);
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
  .tint-bad {
    background: var(--bad-bg, color-mix(in srgb, var(--bad) 16%, transparent));
    color: var(--bad);
  }
  .state {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    margin-left: 6px;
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
  .stack :global(.mrow + .mrow),
  .mtotal {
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
    position: relative;
    display: block;
    height: 6px;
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
  .msub {
    display: flex;
    gap: var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .usd {
    margin-left: auto;
    padding-right: 22px;
    color: var(--label-2);
  }
  .mtotal {
    display: flex;
    justify-content: space-between;
    align-items: center;
    min-height: 44px;
    padding: var(--sp-2) var(--sp-4);
    padding-right: calc(var(--sp-4) + 22px);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .mtotal b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .skgroup {
    padding: var(--sp-4);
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
  .sheet-tiles {
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .confirm {
    margin: 0;
    font-size: var(--fs-body);
    color: var(--label-2);
    line-height: 1.45;
  }
</style>
