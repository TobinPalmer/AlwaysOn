<!-- Auto-connect rules: each toggle is a real automation (POST /automations, tagged by `template`), so it shows
     up — and can be fine-tuned — in Automations. Toggles flip instantly and roll back if the PC says no.
     Every enabled rule says when it last fired on its own (GET /automations/{id}/runs, manual runs skipped), so the
     owner can tell it actually works. Other automations that connect/disconnect the VPN are listed too. Each subtitle
     says what happens in the rule's *current* state; long-press a rule to fine-tune it in Automations. A Wi-Fi rule
     (trigger `network.ssid != …`) gets its own Trusted Networks row instead of a toggle-plus-chevron hybrid. --><script lang="ts">
  import type { Automation, AutomationsTopic, RunResult } from '$lib/types/extras';
  import type { IconName } from '$lib/ui/icons';
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import TrustedNetworks, { trustedOf } from './TrustedNetworks.svelte';
  import { rulesFor, type VpnRule } from '../vpn';
  import { minerCfg } from '../../miner/configStore.svelte.js';

  interface Props {
    preferredVpn?: string;
    vpnChoices?: string[];
    cyberghostReady?: boolean;
    onOpenCyberGhost?: () => void;
  }
  let { preferredVpn = 'IPVanish', vpnChoices = [], cyberghostReady = false, onOpenCyberGhost }: Props = $props();

  const live = topic<AutomationsTopic>('automations');
  let fetched = $state<Automation[] | null>(null);
  let loadErr = $state(false);
  const list = $derived(live.value?.automations ?? fetched ?? []);
  const rules = $derived(rulesFor(preferredVpn).filter((r) => !r.cap || !caps.known || caps.has(r.cap)));
  /** keys with a request in flight — a Set so toggling two rules at once can't clobber each other */
  const busy = new SvelteSet<string>();
  /** optimistic enabled state while a request is in flight */
  let local = $state<Record<string, boolean>>({});

  async function load() {
    loadErr = false;
    try {
      fetched = (await api.get<{ automations: Automation[] }>('/automations')).automations;
    } catch {
      loadErr = !live.value;
    }
  }
  onMount(() => {
    if (!live.value) load();
    if (!caps.known || caps.has('miner')) void minerCfg.load();
  });

  let mineVpnOpen = $state(false);
  const hasMiner = $derived(!caps.known || caps.has('miner'));
  const preMineOn = $derived(!!minerCfg.cfg?.cyberghost_on_start);
  const preMineName = $derived(minerCfg.cfg?.vpn_on_start_name?.trim() || 'CyberGhost');
  const mineChoices = $derived(vpnChoices.length ? vpnChoices : [preMineName]);
  function setPreMine(on: boolean) {
    if (!minerCfg.cfg) return;
    haptic('select');
    minerCfg.save((c) => {
      c.cyberghost_on_start = on;
      if (on && !c.vpn_on_start_name) c.vpn_on_start_name = preMineName;
    });
  }
  function setPreMineName(name: string) {
    if (!minerCfg.cfg) return;
    haptic('select');
    mineVpnOpen = false;
    minerCfg.save((c) => (c.vpn_on_start_name = name));
  }

  // "Last ran 3 min ago" keeps ticking without waiting for the next automations frame
  let now = $state(Date.now());
  onMount(() => {
    const t = setInterval(() => (now = Date.now()), 30000);
    return () => clearInterval(t);
  });

  // ---------------------------------------------------------------- rows
  interface Item {
    key: string;
    title: string;
    /** what the rule does while it's on */
    sub: string;
    /** what happens instead while it's off */
    subOff: string;
    icon: IconName;
    tint: VpnRule['tint'] | 'neutral';
    a: Automation | null;
    rule: VpnRule | null;
    /** a “connect away from these networks” rule: gets a Trusted Networks row */
    wifi: boolean;
  }
  const TEMPLATES = new Set(rulesFor().map((r) => r.template));
  const vpnAction = (a: Automation) => a.actions.find((s) => s.action === 'vpn.connect' || s.action === 'vpn.disconnect')?.action ?? null;
  const isSsidRule = (a: Automation) => a.trigger.type === 'metric' && /(^|\.)ssid$/.test(a.trigger.path) && a.trigger.op === '!=' && vpnAction(a) === 'vpn.connect';
  function ownSubs(a: Automation): Pick<Item, 'sub' | 'subOff'> {
    if (isSsidRule(a)) return { sub: `${preferredVpn} turns on away from your trusted Wi-Fi`, subOff: 'Other Wi-Fi uses your normal connection' };
    const connects = vpnAction(a) === 'vpn.connect';
    return {
      sub: a.description || (connects ? `Turns ${preferredVpn} on — made in Automations` : `Turns ${preferredVpn} off — made in Automations`),
      subOff: connects ? `Won’t turn ${preferredVpn} on by itself` : `Won’t turn ${preferredVpn} off by itself`,
    };
  }
  const items = $derived<Item[]>([
    ...rules.map((r) => ({ key: r.template, title: r.title, sub: r.sub, subOff: r.subOff, icon: r.icon, tint: r.tint, a: list.find((a) => a.template === r.template) ?? null, rule: r, wifi: false })),
    // the owner's own VPN automations (made in Automations) belong here too, so every rule that touches the VPN is in one place
    ...list
      .filter((a) => !(a.template && TEMPLATES.has(a.template)) && vpnAction(a))
      .map((a) => ({
        key: a.id,
        title: a.name,
        ...ownSubs(a),
        icon: (isSsidRule(a) ? 'wifi' : 'automation') as IconName,
        tint: (isSsidRule(a) ? 'cool' : 'neutral') as Item['tint'],
        a,
        rule: null,
        wifi: isSsidRule(a),
      })),
  ]);
  const isOn = (it: Item) => local[it.key] ?? it.a?.enabled ?? false;
  const ruleOn = (template: string) => {
    const it = items.find((x) => x.key === template);
    return !!it && isOn(it);
  };

  async function setItem(it: Item, on: boolean, quiet = false) {
    if (busy.has(it.key)) return false;
    const a = it.a;
    if (!a && !it.rule) return false;
    busy.add(it.key);
    local[it.key] = on;
    try {
      let next: Automation;
      if (a) next = await api.put<Automation>(`/automations/${a.id}`, { enabled: on });
      else next = await api.post<Automation>('/automations', { ...it.rule!.build(preferredVpn), enabled: on });
      fetched = [...(fetched ?? list).filter((x) => x.id !== next.id), next];
      if (!quiet && on && !a) toast.success(`${it.title} — added to Automations`, { action: { label: 'Edit', run: () => nav.push('automations', { edit: next.id }) } });
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? `Couldn’t ${on ? 'turn on' : 'turn off'} “${it.title}”: ${e.message}` : e);
      return false;
    } finally {
      // dropping the override puts the switch back to the PC's answer (the rollback on failure)
      delete local[it.key];
      busy.delete(it.key);
    }
  }

  const PAUSED = 'ao.vpn.reconnectPaused';
  const reconnectItem = () => items.find((x) => x.key === 'vpn.reconnect');
  /** a manual disconnect would immediately trip "Reconnect if it drops": pause it until the next connect */
  export async function manualDisconnect() {
    const it = reconnectItem();
    if (!it || !isOn(it)) return;
    if (await setItem(it, false, true)) {
      localStorage.setItem(PAUSED, '1');
      toast.undo('Auto-reconnect paused until you connect again', () => {
        localStorage.removeItem(PAUSED);
        const again = reconnectItem();
        if (again) setItem(again, true, true);
      });
    }
  }
  export async function connected() {
    if (localStorage.getItem(PAUSED) !== '1') return;
    localStorage.removeItem(PAUSED);
    const it = reconnectItem();
    if (it && !isOn(it)) await setItem(it, true, true);
  }

  // ---------------------------------------------------------------- last triggered
  /** newest run each enabled rule started *by itself* (a manual "Run now" proves nothing about the trigger) */
  let fired = $state<Record<string, RunResult | null>>({});
  const seen = new Map<string, string>();
  $effect(() => {
    for (const it of items) {
      const a = it.a;
      if (!a || !a.enabled) continue;
      const sig = `${a.run_count}:${a.last_run_ms ?? 0}`;
      if (seen.get(a.id) === sig) continue;
      seen.set(a.id, sig);
      if (!a.run_count && !a.last_run_ms) {
        fired[a.id] = null;
        continue;
      }
      api
        .get<{ runs: RunResult[] }>(`/automations/${a.id}/runs?limit=20`, { timeoutMs: 10000, retries: 0 })
        .then(({ runs }) => (fired[a.id] = runs.filter((r) => !/manual/i.test(r.reason)).sort((x, y) => y.ts - x.ts)[0] ?? null))
        .catch(() => {
          // older agents: fall back to the automation's own last run
          fired[a.id] = a.last_result ?? (a.last_run_ms ? { ok: true, ts: a.last_run_ms, duration_ms: 0, reason: '', steps: [] } : null);
        });
    }
  });

  type Status = { tone: 'good' | 'warn' | 'idle'; text: string; label: string };
  function status(it: Item): Status | null {
    const a = it.a;
    if (!a || !isOn(it) || busy.has(it.key)) return null;
    const r = a.id in fired ? fired[a.id] : (a.last_result ?? null);
    if (!r) return { tone: 'idle', text: 'Hasn’t fired yet', label: 'On, hasn’t fired yet' };
    const when = ago(r.ts, now);
    if (!r.ok) return { tone: 'warn', text: `Last run failed ${when}`, label: `Last run failed ${when}` };
    return { tone: 'good', text: `Last fired ${when}`, label: `Last fired ${when}${a.run_count > 1 ? `, ${a.run_count} times in all` : ''}` };
  }

  const count = $derived(items.filter(isOn).length);
  const clash = $derived(ruleOn('vpn.gaming') && ruleOn('vpn.reconnect'));
  /** the clash is called out on both toggles, where you'd actually fix it */
  const clashText = (it: Item) =>
    !clash ? null : it.key === 'vpn.gaming' ? 'Clashes with “Reconnect if it drops”' : it.key === 'vpn.reconnect' ? `Turns ${preferredVpn} back on 30 s into a game` : null;
  const footer = $derived(
    clash
      ? 'Two rules fight over gaming — turn one of them off.'
      : count
        ? `${count} ${count === 1 ? 'rule is' : 'rules are'} running on the PC, even when your phone is off. Touch and hold one to fine-tune it.`
        : 'Rules run on the PC as automations, even when your phone is off.',
  );

  // ---------------------------------------------------------------- trusted networks / fine-tuning
  let trustedFor = $state<Automation | null>(null);
  let trustedOpen = $state(false);
  function openTrusted(a: Automation) {
    trustedFor = a;
    trustedOpen = true;
  }
  function saved(next: Automation) {
    fetched = [...(fetched ?? list).filter((x) => x.id !== next.id), next];
    trustedFor = next;
  }
  const trustedValue = (a: Automation) => {
    const t = trustedOf(a);
    return t.length === 1 ? t[0] : `${t.length} networks`;
  };
  function menu(it: Item): MenuItem[] {
    const id = it.a!.id;
    return [
      ...(it.wifi ? [{ label: 'Trusted Networks…', icon: 'wifi' as IconName, run: () => openTrusted(it.a!) }] : []),
      { label: 'Edit in Automations', icon: 'automation', run: () => nav.push('automations', { edit: id }) },
    ];
  }
</script>

{#snippet row(it: Item)}
  {@const st = status(it)}
  {@const on = isOn(it)}
  {@const warn = clashText(it)}
  <span class="rrow-in">
    <span class="chip t-{it.tint}" aria-hidden="true"><Icon name={it.icon} size={18} stroke={2} /></span>
    <span class="rmain">
      <span class="rtx">
        <span class="rt">{it.title}</span>
        <span class="rs">{on ? it.sub : it.subOff}</span>
        {#if st}
          <span class="rst {st.tone}" aria-label={st.label}>
            {#if st.tone === 'warn'}<Icon name="warning" size={12} stroke={2.4} />{:else}<span class="rdot" aria-hidden="true"></span>{/if}
            <span>{st.text}</span>
          </span>
        {/if}
        {#if warn}
          <span class="rst warn" role="note"><Icon name="warning" size={12} stroke={2.4} /><span>{warn}</span></span>
        {/if}
      </span>
      <span class="racc"><Switch checked={on} disabled={busy.has(it.key)} label={it.title} onchange={(c) => setItem(it, c)} /></span>
    </span>
  </span>
{/snippet}

{#if !caps.known || caps.has('automations') || hasMiner}
  <div class="vrules">
    <ListGroup header="Auto-Connect" {footer}>
      {#if hasMiner && minerCfg.cfg}
        <div class="lrow rrow static">
          <span class="rrow-in">
            <span class="chip t-accent" aria-hidden="true"><Icon name="vpn" size={18} stroke={2} /></span>
            <span class="rmain">
              <span class="rtx">
                <span class="rt">Connect VPN before mining</span>
                <span class="rs">{preMineOn ? `Waits for ${preMineName} to connect before starting Pearl` : 'Starts Pearl without waiting for a VPN'}</span>
              </span>
              <span class="racc"><Switch checked={preMineOn} disabled={minerCfg.saving} label="Auto-connect VPN before mining" onchange={setPreMine} /></span>
            </span>
          </span>
        </div>
        {#if preMineOn}
          {#if mineChoices.length > 1}
            <ListRow title="Mining VPN" value={preMineName} icon="shield" iconTint="good" chevron onclick={() => (mineVpnOpen = true)} />
          {/if}
          {#if preMineName === 'CyberGhost' && !cyberghostReady && onOpenCyberGhost}
            <ListRow title="Finish CyberGhost Setup" subtitle="Add your .ovpn profile & credentials so mining can connect" icon="warning" iconTint="warn" chevron onclick={onOpenCyberGhost} />
          {/if}
        {/if}
      {/if}
      {#if !caps.known || caps.has('automations')}
        {#if loadErr}
          <ListRow title="Couldn’t load your rules" subtitle="Switches may not match the PC" icon="warning" iconTint="warn" value="Retry" onclick={load} chevron={false} />
        {/if}
        {#each items as it (it.key)}
          {#if it.a}
            {@const a = it.a}
            <ContextMenu title={it.title} items={menu(it)}>
              <div class="lrow rrow static">{@render row(it)}</div>
            </ContextMenu>
            {#if it.wifi}
              <ListRow title="Trusted Networks" value={trustedValue(a)} icon="home" iconTint="neutral" chevron onclick={() => openTrusted(a)} />
            {/if}
          {:else}
            <div class="lrow rrow static">{@render row(it)}</div>
          {/if}
        {/each}
        <ListRow title="Open in Automations" icon="automation" iconTint="accent" to="automations" />
      {/if}
    </ListGroup>
  </div>
  <TrustedNetworks bind:open={trustedOpen} automation={trustedFor} onsaved={saved} />
  <Sheet bind:open={mineVpnOpen} title="Mining VPN" subtitle="VPN connected automatically before Pearl starts">
    <ListGroup>
      {#each mineChoices as name (name)}
        <ListRow title={name} subtitle={name === 'CyberGhost' ? 'Verifies Windows + WSL IPv4 & blocks IPv6' : undefined} icon="vpn" iconTint={name === 'CyberGhost' ? 'accent' : 'neutral'} checked={preMineName === name} onclick={() => setPreMineName(name)} />
      {/each}
    </ListGroup>
  </Sheet>
{/if}

<style>
  /* mirrors ListRow, with room for a two-line explanation and a status line under the title */
  .rrow-in {
    display: flex;
    align-items: center;
    min-height: var(--row-h);
    padding-left: var(--sp-4);
  }
  .rmain {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-left: var(--sp-3);
    padding: 11px var(--sp-4) 11px 0;
  }
  .vrules :global(.lrow + .rrow .rmain::before),
  .vrules :global(:is(.lrow, .cm-host) + .cm-host > .rrow .rmain::before),
  .vrules :global(.cm-host + .rrow .rmain::before) {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .chip {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    color: #fff;
  }
  .t-accent {
    background: var(--accent);
    color: var(--on-accent);
  }
  .t-good {
    background: oklch(0.68 0.16 150);
  }
  .t-warn {
    background: oklch(0.74 0.15 70);
  }
  .t-bad {
    background: oklch(0.63 0.2 25);
  }
  .t-cool {
    background: oklch(0.64 0.13 235);
  }
  .t-neutral {
    background: oklch(0.56 0.012 var(--hue));
  }
  .rtx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
    text-align: left;
  }
  .rt {
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* the explanation is the point of the row: wrap to two lines instead of truncating */
  .rs {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    font-size: var(--fs-footnote);
    line-height: 1.3;
    color: var(--label-3);
    text-wrap: pretty;
  }
  .rst {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-top: 3px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    color: var(--label-2);
  }
  .rdot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--label-4);
  }
  .rst.good .rdot {
    background: var(--good);
  }
  .rst.warn {
    color: var(--warn);
  }
  .racc {
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }
</style>
