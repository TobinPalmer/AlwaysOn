<!-- Trusted Wi-Fi for a "connect IPVanish away from home" automation (trigger `network.ssid != A`, plus one
     `network.ssid != B` condition per extra network). Tap a network to trust/untrust it; saved straight to the
     automation (PUT /automations/{id}, partial body) and rolled back if the PC says no. Candidates come from
     GET /network/wifi (current + saved + in range); a 404/501 there just leaves the trusted list. --><script lang="ts" module>
  import type { Automation, AutomationCondition } from '$lib/types/extras';

  const isSsid = (path: string) => /(^|\.)ssid$/.test(path);
  /** the networks a "connect away from…" rule treats as safe, trigger first */
  export function trustedOf(a: Automation): string[] {
    const out: string[] = [];
    if (a.trigger.type === 'metric' && isSsid(a.trigger.path) && a.trigger.op === '!=') out.push(String(a.trigger.value));
    for (const c of a.conditions) if (c.type === 'metric' && isSsid(c.path) && c.op === '!=' && !out.includes(String(c.value))) out.push(String(c.value));
    return out;
  }
  /** the automation patch that makes `list` the trusted set (first one stays the trigger) */
  export function trustedPatch(a: Automation, list: string[]): Pick<Automation, 'trigger' | 'conditions'> {
    const path = a.trigger.type === 'metric' ? a.trigger.path : 'network.ssid';
    const rest = a.conditions.filter((c) => !(c.type === 'metric' && isSsid(c.path) && c.op === '!='));
    const extra: AutomationCondition[] = list.slice(1).map((ssid) => ({ type: 'metric', path, op: '!=', value: ssid }));
    return { trigger: { ...(a.trigger as Extract<Automation['trigger'], { type: 'metric' }>), value: list[0] }, conditions: [...rest, ...extra] };
  }
</script>

<script lang="ts">
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';

  interface Props {
    open?: boolean;
    automation: Automation | null;
    onsaved: (next: Automation) => void;
  }
  let { open = $bindable(false), automation, onsaved }: Props = $props();

  interface Net {
    ssid: string;
    signal_pct?: number;
    secure?: boolean;
    known?: boolean;
    current?: boolean;
  }
  let wifi = $state<{ current: { ssid: string } | null; networks: Net[] } | null | undefined>(undefined);
  async function loadWifi() {
    try {
      wifi = await api.get<{ current: { ssid: string } | null; networks: Net[] }>('/network/wifi', { timeoutMs: 12000, retries: 0 });
    } catch {
      // 404 = older agent, 501 = no Wi-Fi adapter: the trusted list still works on its own
      wifi = null;
    }
  }
  $effect(() => {
    if (open && wifi === undefined) loadWifi();
  });

  /** optimistic list while a save is in flight */
  let local = $state<string[] | null>(null);
  let busy = $state<string | null>(null);
  const trusted = $derived(local ?? (automation ? trustedOf(automation) : []));
  const here = $derived(wifi?.current?.ssid ?? null);
  const rows = $derived.by(() => {
    const seen = new Set<string>();
    const out: (Net & { trusted: boolean })[] = [];
    const add = (n: Net) => {
      if (!n.ssid || seen.has(n.ssid)) return;
      seen.add(n.ssid);
      out.push({ ...n, current: n.current || n.ssid === here, trusted: trusted.includes(n.ssid) });
    };
    if (here) add({ ssid: here, current: true });
    for (const t of trusted) add(wifi?.networks.find((n) => n.ssid === t) ?? { ssid: t });
    for (const n of wifi?.networks ?? []) if (n.known) add(n);
    return out;
  });
  const nearby = $derived(new Set((wifi?.networks ?? []).map((n) => n.ssid)));
  const sub = (n: Net & { trusted: boolean }) =>
    n.current ? 'Connected now' : nearby.has(n.ssid) ? (n.known ? 'Saved on the PC · in range' : 'In range') : n.known ? 'Saved on the PC' : wifi ? 'Not in range' : undefined;

  async function toggle(ssid: string) {
    if (!automation || busy) return;
    const on = trusted.includes(ssid);
    if (on && trusted.length === 1) {
      haptic('warning');
      return void toast.warning('Keep at least one trusted network — or turn the rule off');
    }
    const next = on ? trusted.filter((s) => s !== ssid) : [...trusted, ssid];
    local = next;
    busy = ssid;
    haptic('select');
    try {
      const r = await api.put<Automation>(`/automations/${automation.id}`, trustedPatch(automation, next));
      onsaved(r);
    } catch (e) {
      haptic('error');
      toast.error(e instanceof Error ? `Couldn’t update trusted networks: ${e.message}` : e);
    } finally {
      local = null;
      busy = null;
    }
  }

  const forS = $derived(automation?.trigger.type === 'metric' ? (automation.trigger.for_s ?? 0) : 0);
  const footer = $derived(
    `IPVanish connects ${forS ? `${forS} s after` : 'as soon as'} the PC joins any network that isn’t ticked${automation?.enabled ? '' : ' — once the rule is on'}.`,
  );
</script>

<Sheet bind:open title="Trusted Networks" subtitle={automation ? `For “${automation.name}”` : undefined}>
  {#if here && automation && !trusted.includes(here)}
    <div class="warn" role="note">
      <strong>The PC is on “{here}” right now</strong>
      <span>It isn’t trusted, so this rule treats it like a café hotspot. Tick it if it’s your home network.</span>
    </div>
  {/if}
  {#if wifi === undefined && open}
    <ListGroup>
      {#each [0, 1, 2] as i (i)}
        <div class="sk"><Skeleton w={30} h={30} r="8px" /><Skeleton w={140 - i * 20} h={16} r="6px" /></div>
      {/each}
    </ListGroup>
  {:else}
    <ListGroup header="Don’t Connect On" {footer}>
      {#each rows as n (n.ssid)}
        <ListRow
          title={n.ssid}
          subtitle={sub(n)}
          icon={n.secure === false ? 'unlock' : 'wifi'}
          iconTint={n.trusted ? 'accent' : 'neutral'}
          checked={n.trusted}
          disabled={!!busy && busy !== n.ssid}
          onclick={() => toggle(n.ssid)}
        >
          {#snippet accessory()}{#if busy === n.ssid}<Spinner size={18} />{/if}{/snippet}
        </ListRow>
      {/each}
    </ListGroup>
    {#if wifi === null}
      <p class="note t-footnote">Couldn’t list the PC’s Wi-Fi networks, so only the trusted ones are shown.</p>
    {/if}
  {/if}
</Sheet>

<style>
  .warn {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0 0 var(--sp-4);
    padding: var(--sp-3) var(--card-pad);
    border-radius: var(--r-card);
    background: var(--warn-bg);
    color: var(--label);
    font-size: var(--fs-footnote);
    line-height: 1.35;
  }
  .warn strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .warn span {
    color: var(--label-2);
  }
  .sk {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: var(--row-h);
    padding: 0 var(--card-pad);
  }
  .note {
    color: var(--label-3);
    margin: var(--sp-3) var(--sp-4) 0;
  }
</style>
