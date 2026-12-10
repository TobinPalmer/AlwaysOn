<!--
  Event detail sheet (replaces the inline slide-down): what happened, the device, deterministic quick
  fixes for problems (fixes.ts — always there, no AI: the primary one filled, or hold-to-confirm when
  dangerous, with a one-line note; the rest tinted beside Mark reviewed), an AI explanation that
  correlates the ±10 min around it with the current system state and may propose more actions
  (ProposalChips), what else happened around then, and Open page / Copy / Mute.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { mdStream } from '../streammd';
  import { api } from '$lib/core/api';
  import { getTimeline } from '$lib/core/timeline';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago, dayDate, timeOfDay } from '$lib/core/format';
  import type { SystemSample } from '$lib/types/system';
  import { AiText, explainSource } from './ai.svelte.js';
  import { compact, deviceIcon, norm, src, startOfDay, type Ev } from './model';
  import { primaryFix, type Fix } from './fixes';

  interface Props {
    open: boolean;
    e: Ev | null;
    /** already-loaded events, used if the window fetch fails */
    pool: Ev[];
    now: number;
    reviewed: boolean;
    attention: boolean;
    muted: boolean;
    aiOn: boolean;
    /** start the explanation as soon as it opens (swipe-left / menu Explain / ?explain=1) */
    explainNow: boolean;
    onclose: () => void;
    onreview: () => void;
    onunreview: () => void;
    onmute: () => void;
    onunmute: () => void;
    oncopy: () => void;
    onpage: () => void;
    onjump: (id: string) => void;
    /** deterministic quick fixes for this event (empty for routine ones) */
    fixes: Fix[];
    /** id of the fix that's running */
    busy: string | null;
    onfix: (f: Fix) => void;
  }
  let { open = $bindable(), e, pool, now, reviewed, attention, muted, aiOn, explainNow, onclose, onreview, onunreview, onmute, onunmute, oncopy, onpage, onjump, fixes, busy, onfix }: Props = $props();

  const primary = $derived(primaryFix(fixes));
  const rest = $derived(fixes.filter((f) => f !== primary));
  /** "It's mine" stands in for Mark reviewed */
  const hasReviewFix = $derived(fixes.some((f) => f.run.kind === 'review'));
  /** secondary fix labels: two per row only while every label fits half a row (~14 chars), else stacked */
  const gridLabels = $derived([...rest.map((f) => f.label), ...(attention && !hasReviewFix ? ['Mark reviewed'] : [])]);
  const stacked = $derived(gridLabels.some((l) => l.length > 14));
  const holdLabel = (f: Fix) => `Hold to ${f.label.charAt(0).toLowerCase()}${f.label.slice(1)}`;

  const WINDOW = 10 * 60_000;
  const ai = new AiText();
  let around = $state.raw<Ev[]>([]);
  let forId = '';

  const s = $derived(e ? src(e.source) : null);

  // ±10 min around the event (server window, else what's loaded)
  async function loadAround(ev: Ev): Promise<Ev[]> {
    try {
      const list = await getTimeline({ since: ev.ts - WINDOW, before: ev.ts + WINDOW, limit: 40 });
      return list.map((x) => norm(x)).filter((x) => x.id !== ev.id);
    } catch {
      return pool.filter((x) => x.id !== ev.id && Math.abs(x.ts - ev.ts) <= WINDOW);
    }
  }

  $effect(() => {
    const ev = e;
    if (!open || !ev || forId === ev.id) return;
    forId = ev.id;
    ai.reset();
    around = pool.filter((x) => x.id !== ev.id && Math.abs(x.ts - ev.ts) <= WINDOW);
    loadAround(ev).then((list) => {
      if (forId === ev.id) around = list.sort((a, b) => a.ts - b.ts);
      if (explainNow && aiOn && forId === ev.id) explain();
    });
  });
  $effect(() => {
    if (!open) {
      ai.cancel();
      forId = '';
    }
  });

  async function system(): Promise<Record<string, unknown> | null> {
    try {
      const s = await api.get<SystemSample>('/system', { timeoutMs: 2500, retries: 0 });
      const g = s.gpu?.[0];
      return {
        cpu_pct: Math.round(s.cpu?.usage ?? 0),
        cpu_temp_c: s.cpu?.temp_c ?? null,
        mem_pct: Math.round(s.mem?.percent ?? 0),
        gpu_pct: g?.usage ?? null,
        gpu_temp_c: g?.temp_c ?? null,
        gpu_power_w: g?.power_w ?? null,
        battery_pct: s.battery?.percent ?? null,
        plugged: s.battery?.plugged ?? null,
        idle_s: s.idle_s ?? null,
        top_cpu: (s.top?.cpu ?? []).slice(0, 3).map((p) => ({ name: p.name, cpu: Math.round(p.cpu) })),
      };
    } catch {
      return null;
    }
  }

  async function explain() {
    const ev = e;
    if (!ev) return;
    haptic('light');
    const body = {
      id: ev.id,
      window_ms: WINDOW,
      event: compact(ev),
      around: around.map((a) => ({ ...compact(a), offset_min: Math.round((a.ts - ev.ts) / 60_000) })),
      system: await system(),
    };
    const q = `Explain “${ev.rawTitle}” in plain English. Use data.around (events within 10 minutes) and data.system (the PC right now) to say what caused it and whether it matters. If something should change, propose it as an action. Under 120 words.`;
    if (forId !== ev.id) return;
    await ai.run(explainSource(body, q, ev.rawTitle));
  }

  const whenFull = $derived.by(() => {
    if (!e) return '';
    // never in the future (clock skew between PC and phone)
    const ts = Math.min(e.ts, now, Date.now());
    const d = Math.round((startOfDay(now) - startOfDay(ts)) / 86_400_000);
    const day = d === 0 ? 'Today' : d === 1 ? 'Yesterday' : dayDate(ts);
    // the relative time only adds something within the hour ("Today at 9:41 AM · 12 min ago")
    return `${day} at ${timeOfDay(ts)}${now - ts < 3_600_000 ? ` · ${ago(ts, now)}` : ''}`;
  });
  const offset = (a: Ev) => {
    const m = Math.round((a.ts - (e?.ts ?? 0)) / 60_000);
    return m === 0 ? 'same min' : m > 0 ? `+${m} min` : `−${-m} min`;
  };
  const lvl = $derived(e?.level === 'error' ? 'Problem' : e?.level === 'warning' ? 'Needs attention' : e?.level === 'success' ? 'Done' : '');
  const typing = $derived(ai.typing);
</script>

<Sheet bind:open title={s?.label ?? 'Event'} subtitle={whenFull} detents={['medium', 'large']} {onclose}>
  {#if e && s}
    <div class="wrap">
      <section class="hero surface">
        <span class="hdot tint-{reviewed && (e.level === 'warning' || e.level === 'error') ? 'neutral' : e.tint}" aria-hidden="true"><Icon name={e.icon} size={22} stroke={2} /></span>
        <div class="ht">
          {#if lvl}
            <span class="hl lv-{e.level}" class:rv={reviewed}>
              {#if reviewed && (e.level === 'warning' || e.level === 'error')}<Icon name="check" size={12} stroke={3} /> Reviewed{:else}{lvl}{/if}
            </span>
          {/if}
          <h2 class="htitle">{e.rawTitle}</h2>
          {#if e.rawDetail}<p class="hdetail">{e.rawDetail}</p>{/if}
          {#if e.device}
            <span class="dev" class:unknown={e.device.kind === 'unknown'}>
              <Icon name={deviceIcon(e.device.kind)} size={13} stroke={2.2} />
              <span class="dd">{e.device.dir}</span>
              {e.device.kind === 'unknown' ? `Unknown device · ${e.device.name}` : e.device.name}
            </span>
          {/if}
        </div>
        {#if primary}
          <div class="hact">
            {#if primary.danger}
              <HoldButton label={holdLabel(primary)} holdingLabel="Keep holding…" icon={primary.icon} tone="warn" full busy={busy === primary.id} onconfirm={() => onfix(primary!)} />
            {:else}
              <Button variant="filled" icon={primary.icon} full loading={busy === primary.id} disabled={!!busy && busy !== primary.id} onclick={() => onfix(primary!)}>{primary.label}</Button>
            {/if}
            {#if primary.note}<p class="fnote">{primary.note}</p>{/if}
            {#if rest.length || (attention && !hasReviewFix)}
              <div class="fgrid" class:stacked class:odd={!stacked && gridLabels.length % 2 === 1}>
                {#each rest as f (f.id)}
                  <Button variant={f.run.kind === 'review' ? 'gray' : 'tinted'} icon={f.icon} full loading={busy === f.id} disabled={!!busy && busy !== f.id} onclick={() => onfix(f)}><span class="fl" title={f.label}>{f.label}</span></Button>
                {/each}
                {#if attention && !hasReviewFix}
                  <Button variant="gray" icon="check-circle" full onclick={onreview}><span class="fl">Mark reviewed</span></Button>
                {/if}
              </div>
            {/if}
            {#if reviewed && (e.level === 'warning' || e.level === 'error')}
              <Button variant="plain" size="sm" onclick={onunreview}>Mark as not reviewed</Button>
            {/if}
          </div>
        {:else if attention}
          <div class="hact">
            <Button variant="filled" icon="check-circle" full onclick={onreview}>Mark reviewed</Button>
          </div>
        {:else if reviewed && (e.level === 'warning' || e.level === 'error')}
          <div class="hact">
            <Button variant="gray" size="sm" onclick={onunreview}>Mark as not reviewed</Button>
          </div>
        {/if}
      </section>

      {#if aiOn}
        <section class="ai surface">
          <header class="aih">
            <span class="aic"><Icon name="sparkle" size={15} stroke={2.2} /></span>
            <span class="ait">What happened</span>
            {#if ai.finishedAt && !typing}
              <Button variant="plain" size="sm" round icon="refresh" label="Explain again" onclick={explain} />
            {/if}
          </header>
          {#if ai.error}
            <div class="err" role="alert">
              <Icon name="warning" size={16} stroke={2} />
              <span>{ai.error}</span>
              <Button variant="plain" size="sm" onclick={explain}>Try again</Button>
            </div>
          {:else if ai.tw.shown}
            <div class="answer" class:typing aria-live="polite">{@html mdStream(ai.tw.shown, !typing)}</div>
            {#if !typing && ai.actions.length}
              <ProposalChips actions={ai.actions} onran={(a) => toast.success(a.title)} onerror={(_a, m) => toast.error(m)} class="chips" />
            {/if}
          {:else if ai.running}
            <div class="shimmer" aria-label="Thinking" aria-busy="true"><span style="width:94%"></span><span style="width:80%"></span><span style="width:52%"></span></div>
          {:else}
            <p class="hint">Looks at the {around.length ? `${around.length} event${around.length === 1 ? '' : 's'}` : 'events'} within 10 minutes and how your PC is doing now, then suggests what to do.</p>
            <Button variant="tinted" icon="sparkle" full onclick={explain}>Explain this</Button>
          {/if}
        </section>
      {/if}

      {#if around.length}
        <section class="around">
          <h3 class="t-eyebrow ah">Around this time</h3>
          <ul class="alist surface">
            {#each around.slice(0, 8) as a (a.id)}
              <li>
                <button class="arow" onclick={() => (haptic('tick'), onjump(a.id))}>
                  <span class="adot tint-{a.tint}" aria-hidden="true"><Icon name={a.icon} size={13} stroke={2.2} /></span>
                  <span class="atitle">{a.rawTitle}</span>
                  <span class="aoff num">{offset(a)}</span>
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      <ul class="acts surface">
        {#if s.to && s.open}
          <li><button class="act" onclick={onpage}><Icon name="external" size={18} stroke={2} /><span>{s.open}</span><Icon name="chevron-right" size={14} stroke={2.4} /></button></li>
        {/if}
        <li><button class="act" onclick={oncopy}><Icon name="copy" size={18} stroke={2} /><span>Copy event</span></button></li>
        <li>
          {#if muted}
            <button class="act" onclick={onunmute}><Icon name="bell" size={18} stroke={2} /><span>Unmute this kind of event</span></button>
          {:else}
            <button class="act" onclick={onmute}><Icon name="bell-off" size={18} stroke={2} /><span>Mute this kind of event</span></button>
          {/if}
        </li>
      </ul>
    </div>
  {/if}
</Sheet>

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .hero {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card, 14px);
  }
  .hdot {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: var(--dot-bg);
    color: var(--dot-fg);
  }
  .ht {
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
  .hl {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .hl.lv-warning {
    color: var(--warn);
  }
  .hl.lv-error {
    color: var(--bad);
  }
  .hl.lv-success {
    color: var(--good);
  }
  .hl.rv {
    color: var(--label-3);
  }
  .htitle {
    margin: 0;
    font-size: var(--fs-title3, 20px);
    font-weight: var(--w-semibold);
    line-height: 1.25;
    color: var(--label);
    text-wrap: pretty;
  }
  .hdetail {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.45;
    color: var(--label-2);
    overflow-wrap: anywhere;
  }
  .hact {
    grid-column: 1 / -1;
    margin-top: var(--sp-1, 4px);
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .fnote {
    margin: -2px 0 0;
    padding: 0 var(--sp-1, 4px);
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
    text-align: center;
    text-wrap: pretty;
  }
  /* secondary fixes: two per row; an odd last one spans the row */
  .fgrid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-2);
    margin-top: var(--sp-1, 4px);
  }
  .fgrid.stacked {
    grid-template-columns: minmax(0, 1fr);
  }
  .fgrid.odd > :global(:last-child) {
    grid-column: 1 / -1;
  }
  /* a label never spills out of its button: the button and its text box may shrink, the label ellipsizes */
  .fgrid :global(.btn) {
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
  }
  .fgrid :global(.btn .inner) {
    min-width: 0;
  }
  .fgrid :global(.btn .inner svg) {
    flex: none;
  }
  .fgrid :global(.btn .text) {
    min-width: 0;
    overflow: hidden;
  }
  .fl {
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dev {
    margin-top: 4px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 10px 0 8px;
    border-radius: var(--r-pill);
    background: var(--fill);
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .dev :global(svg) {
    color: var(--label-2);
  }
  .dd {
    font-weight: 400;
    color: var(--label-2);
  }
  .dev.unknown {
    background: color-mix(in oklch, var(--warn) 16%, transparent);
  }
  .dev.unknown :global(svg) {
    color: var(--warn);
  }

  .ai {
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    border-radius: var(--r-card, 14px);
  }
  .aih {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 36px;
    margin-bottom: var(--sp-2);
  }
  .aic {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 7px;
    background: color-mix(in oklch, var(--accent) 16%, transparent);
    color: var(--accent);
  }
  .ait {
    flex: 1;
    font-weight: var(--w-semibold);
    font-size: var(--fs-subhead);
  }
  .hint {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-subhead);
    line-height: 1.45;
    color: var(--label-2);
  }
  .answer {
    font-size: var(--fs-body);
    line-height: 1.5;
    color: var(--label);
    text-wrap: pretty;
  }
  .answer :global(p + p),
  .answer :global(p + ul),
  .answer :global(ul + p) {
    margin-top: 0.65em;
  }
  .answer :global(ul) {
    padding-left: 1.2em;
  }
  .answer :global(strong) {
    font-weight: var(--w-semibold);
  }
  /* inline caret at the end of the last text, also inside a trailing list */
  .answer.typing > :global(:last-child:not(ul):not(ol))::after,
  .answer.typing > :global(:is(ul, ol):last-child > li:last-child)::after {
    content: '';
    display: inline-block;
    width: 2px;
    height: 1.05em;
    margin-left: 2px;
    vertical-align: -0.15em;
    border-radius: 1px;
    background: var(--accent);
    animation: blink 1s steps(2, jump-none) infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0;
    }
  }
  .ai :global(.chips) {
    margin-top: var(--sp-3);
  }
  .err {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--warn);
    font-size: var(--fs-subhead);
  }
  .err span {
    flex: 1;
    color: var(--label-2);
  }
  .shimmer {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 4px 0;
  }
  .shimmer span {
    height: 13px;
    border-radius: 6px;
    background: var(--skeleton, var(--fill));
    animation: ao-pulse 1.4s ease-in-out infinite;
  }

  .ah {
    padding: 0 var(--sp-4) var(--sp-2);
  }
  .alist,
  .acts {
    list-style: none;
    margin: 0;
    padding: 0;
    border-radius: var(--r-card, 14px);
    overflow: hidden;
  }
  .arow,
  .act {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 44px;
    padding: 0 var(--sp-4);
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    text-align: left;
    -webkit-tap-highlight-color: transparent;
    position: relative;
  }
  .arow:active,
  .act:active {
    background: var(--fill);
  }
  li + li .arow::before,
  li + li .act::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--sp-4) + 30px);
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .adot {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--dot-bg);
    color: var(--dot-fg);
  }
  .atitle {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-subhead);
  }
  .aoff {
    flex: none;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .act {
    min-height: 48px;
    color: var(--accent);
  }
  .act span {
    flex: 1;
    color: var(--label);
  }
  .act :global(svg:last-child:not(:first-child)) {
    color: var(--label-3);
  }
  .tint-accent {
    --dot-fg: var(--accent);
    --dot-bg: color-mix(in oklch, var(--accent) 16%, transparent);
  }
  .tint-good {
    --dot-fg: var(--good);
    --dot-bg: color-mix(in oklch, var(--good) 16%, transparent);
  }
  .tint-warn {
    --dot-fg: var(--warn);
    --dot-bg: color-mix(in oklch, var(--warn) 18%, transparent);
  }
  .tint-bad {
    --dot-fg: var(--bad);
    --dot-bg: color-mix(in oklch, var(--bad) 16%, transparent);
  }
  .tint-cool {
    --dot-fg: var(--cool);
    --dot-bg: color-mix(in oklch, var(--cool) 16%, transparent);
  }
  .tint-neutral {
    --dot-fg: var(--label-2);
    --dot-bg: var(--fill);
  }
  :global([data-motion='reduce']) .shimmer span {
    animation: none;
  }
</style>
