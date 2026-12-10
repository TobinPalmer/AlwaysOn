<!--
  "Suggested for You": automations proposed from usage patterns, with the evidence ("seen 9× in 2
  weeks"). Create opens the editor prefilled (nothing is saved until the user confirms there);
  dismiss is permanent (server + localStorage).
  API (backend gap, mocked): GET /automations/suggestions → {suggestions: Suggestion[]}
                             POST /automations/suggestions/{id}/dismiss
  Older agents: a local heuristic over GET /timeline (shortcut runs that repeat at the same hour).
-->
<script lang="ts" module>
  import type { AutomationInput } from '$lib/types/extras';
  export interface Suggestion {
    id: string;
    title: string;
    why: string;
    evidence: { count: number; days: number; label: string };
    icon?: string;
    color?: string;
    input: AutomationInput;
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { fade, fly } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import type { Shortcut, Weekday } from '$lib/types/extras';
  import type { IconName } from '$lib/ui/icons';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { getTimeline } from '$lib/core/timeline';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import { swatchFor } from './catalog';

  interface Props {
    /** names of existing automations: matching suggestions are hidden */
    existing: string[];
    oncreate: (input: AutomationInput & { icon?: string; color?: string }, s: Suggestion) => void;
    max?: number;
  }
  let { existing, oncreate, max = 2 }: Props = $props();

  const KEY = 'ao.automations.dismissedSuggestions';
  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
  let all = $state<Suggestion[]>([]);
  let dismissed = $state<Set<string>>(new Set(readDismissed()));

  function readDismissed(): string[] {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? '[]');
    } catch {
      return [];
    }
  }

  const shown = $derived(
    all
      .filter((s) => !dismissed.has(s.id))
      .filter((s) => !existing.some((n) => n.trim().toLowerCase() === s.title.toLowerCase() || n.trim().toLowerCase() === s.input.name.toLowerCase()))
      .slice(0, max),
  );

  onMount(() => {
    const ctrl = new AbortController();
    api
      .get<{ suggestions: Suggestion[] }>('/automations/suggestions', { signal: ctrl.signal })
      .then((r) => (all = r.suggestions ?? []))
      .catch((e) => {
        if (e instanceof ApiError && (e.status === 404 || e.status === 501)) void fromTimeline(ctrl.signal);
      });
    return () => ctrl.abort();
  });

  /** Fallback: shortcuts run by hand ≥ 4× in 2 weeks at about the same hour → a schedule. */
  async function fromTimeline(signal: AbortSignal) {
    try {
      const since = Date.now() - 14 * 86400_000;
      const [entries, sc] = await Promise.all([getTimeline({ source: 'shortcuts', since, limit: 500 }, signal), api.get<{ shortcuts: Shortcut[] }>('/shortcuts', { signal }).then((r) => r.shortcuts)]);
      const groups = new Map<string, { name: string; hour: number; days: Set<number>; n: number }>();
      for (const e of entries) {
        const m = /^Shortcut [“"](.+?)[”"] ran/.exec(e.title);
        if (!m) continue;
        const d = new Date(e.ts);
        const k = `${m[1]}@${d.getHours()}`;
        const g = groups.get(k) ?? { name: m[1], hour: d.getHours(), days: new Set<number>(), n: 0 };
        g.n++;
        g.days.add(d.getDay());
        groups.set(k, g);
      }
      const WD: Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      all = [...groups.values()]
        .filter((g) => g.n >= 4)
        .sort((a, b) => b.n - a.n)
        .flatMap((g) => {
          const s = sc.find((x) => x.name === g.name);
          if (!s) return [];
          const weekdays = g.days.size >= 6 ? [] : [...g.days].sort().map((i) => WD[i]);
          const time = `${String(g.hour).padStart(2, '0')}:00`;
          const h12 = `${g.hour % 12 || 12} ${g.hour >= 12 ? 'PM' : 'AM'}`;
          // the title says exactly what the evidence found: 'Movie night Fri & Sat at 8 PM'
          const NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
          const daysTxt = !weekdays.length ? 'daily' : weekdays.join() === 'mon,tue,wed,thu,fri' ? 'weekdays' : [...g.days].sort().map((i) => NAMES[i]).join(' & ');
          return [
            {
              id: `tl-${s.id}-${g.hour}`,
              title: `${s.name} ${daysTxt} at ${h12}`,
              why: `You run “${s.name}” around ${h12}${weekdays.length ? ` on ${daysTxt}` : ' most days'}.`,
              evidence: { count: g.n, days: 14, label: `seen ${g.n}× in 2 weeks` },
              icon: s.icon,
              color: s.color,
              input: { name: `${s.name} ${daysTxt} at ${h12}`, trigger: { type: 'schedule', time, weekdays }, actions: [{ action: 'shortcut.run', args: { id: s.id } }] },
            } satisfies Suggestion,
          ];
        });
    } catch {
      /* no suggestions */
    }
  }

  function dismiss(s: Suggestion) {
    haptic('light');
    dismissed = new Set([...dismissed, s.id]);
    try {
      localStorage.setItem(KEY, JSON.stringify([...dismissed].slice(-100)));
    } catch {
      /* private mode */
    }
    api.post(`/automations/suggestions/${encodeURIComponent(s.id)}/dismiss`).catch(() => {});
  }

  function create(s: Suggestion) {
    haptic('light');
    oncreate({ ...structuredClone($state.snapshot(s.input) as AutomationInput), ...(s.icon ? { icon: s.icon } : {}), ...(s.color ? { color: s.color } : {}) }, s);
  }

  /** suggestion colours may be hex or a palette key; icons may be anything the server sends */
  const iconOf = (s: Suggestion) => (s.icon ?? 'sparkle') as IconName;
  const tintOf = (s: Suggestion) => swatchFor(s.color ?? 'blue');
</script>

{#if shown.length}
  <div in:fly={{ y: 8, duration: dur(260) }} out:fade={{ duration: dur(180) }}>
    <ListGroup header="Suggested for You" footer="Based on what you’ve done on this PC over the last 2 weeks.">
      {#each shown as s (s.id)}
        {@const sw = tintOf(s)}
        <div class="sg" animate:flip={{ duration: dur(240) }} out:fade={{ duration: dur(160) }}>
          <span class="chip" class:ink={sw.ink} style:--sw={sw.hex}><Icon name={iconOf(s)} size={17} stroke={2.1} /></span>
          <span class="txt">
            <span class="nm">{s.title}</span>
            <span class="why">{s.why}</span>
            <span class="foot">
              <span class="ev"><Icon name="sparkle" size={11} stroke={2.2} />{s.evidence.label}</span>
              <Button size="sm" variant="tinted" onclick={() => create(s)}>Create</Button>
            </span>
          </span>
          <button type="button" class="x" aria-label="Don’t suggest “{s.title}” again" onclick={() => dismiss(s)}><Icon name="close" size={14} stroke={2.4} /></button>
        </div>
      {/each}
    </ListGroup>
  </div>
{/if}

<style>
  .sg {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: 14px;
    padding: 12px 16px 12px 16px;
  }
  .sg + .sg::before {
    content: '';
    position: absolute;
    top: 0;
    left: 60px;
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .chip {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    margin-top: 1px;
    border-radius: 8px;
    background: var(--sw);
    color: #fff;
  }
  .chip.ink {
    color: #1d1503;
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .nm {
    font-size: 17px;
    font-weight: var(--w-regular);
    letter-spacing: -0.01em;
    line-height: 1.25;
    color: var(--label);
  }
  .why {
    font-size: 14px;
    line-height: 1.3;
    color: var(--label-2);
    text-wrap: pretty;
  }
  .ev {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 13px;
    color: var(--accent);
    font-variant-numeric: tabular-nums;
  }
  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 6px;
  }
  .x {
    flex: none;
    margin: -10px -2px 0 -8px;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--label-3);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .x:hover {
    color: var(--label-2);
  }
  .x:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
  }
</style>
