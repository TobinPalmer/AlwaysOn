<!-- Detail sheet for one pending update: big app icon, the version change, plain-language risk flags, release
     notes, the action that fits (Update / pinned / Update All only / hold-to-install firmware), an AI "what
     changed, is it safe?" answer and "skip this version" / "never update" (POST /packages/ignore, backend gap). -->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { caps } from '$lib/core/session.svelte.js';
  import AiAnswer from '../AiAnswer.svelte';
  import AppIcon from './AppIcon.svelte';
  import { cveSummary, hostOf, isMajor, isSecurity, majorLabel, needsRestart, notesUrl, pinReason, SEVERITY_LABEL, type MgrX, type PkgX } from './model';

  interface Props {
    open: boolean;
    /** live manager (updates disappear from it once installed) */
    m: MgrX | null;
    u: PkgX | null;
    /** side label for the manager ("WSL"), if any */
    side?: string | null;
    busy?: boolean;
    busyAll?: boolean;
    mining?: boolean;
    /** start with the AI answer open */
    aiNonce?: number;
    onupdate: () => Promise<unknown> | void;
    onupdateall: () => Promise<unknown> | void;
    onlog: (job: string) => void;
    onignore: (version: string | null) => Promise<unknown> | void;
  }
  let { open = $bindable(), m, u, side = null, busy = false, busyAll = false, mining = false, aiNonce = $bindable(0), onupdate, onupdateall, onlog, onignore }: Props = $props();

  const pending = $derived(!!m && !!u && m.updates.some((x) => x.id === u.id));
  const sec = $derived(!!u && isSecurity(u));
  const cve = $derived(u ? cveSummary(u) : null);
  const major = $derived(!!u && !!m && isMajor(u, m));
  const restart = $derived(!!u && !!m && needsRestart(m, u));
  const notes = $derived(m && u ? notesUrl(m, u) : null);
  const wu = $derived(m?.id === 'winupdate');
  const locked = $derived(!!m?.busy_job);
  const single = $derived(!!m && !!u && (m.features.upgrade_selected || m.updates.length === 1) && !u.truncated);
  const size = (b?: number) => (!b ? null : b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`);
  const aiOk = $derived(!caps.known || caps.has('ai'));
  // frozen per ask: AiAnswer re-asks whenever its context changes, and `m` is live. Security updates send their CVEs
  // so the answer leads with what's fixed and how severe it is, not "a routine release".
  const ctx = $derived.by(() => {
    void aiNonce;
    return untrack(() =>
      m && u
        ? {
            topic: 'packages.item',
            title: u.name,
            data: {
              manager: m.name,
              update: { name: u.name, id: u.id, current: u.current, latest: u.latest, source: u.source, detail: u.detail, notes: notes, pinned: u.explicit || undefined, security: isSecurity(u) || undefined, cves: u.cves?.length ? u.cves : undefined, regression: u.regression },
              instructions: isSecurity(u) ? 'This is a security update. Open with the number of CVEs it fixes and the worst severity (say if any are exploited), list the CVE IDs with severity, then whether it is safe to install.' : undefined,
            },
          }
        : { topic: 'packages.item' },
    );
  });
  const aiQuestion = $derived(
    !u ? '' : sec ? `Which security vulnerabilities does ${u.name} ${u.latest} fix, how severe are they, and is it safe to update from ${u.current}?` : `What changed in ${u.name} ${u.latest}, and is it safe to update from ${u.current}?`,
  );
  // pinned apps: "Update anyway" arms an in-place confirm first (resets after a few seconds / on close)
  let pinArm = $state(false);
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  function arm() {
    pinArm = true;
    clearTimeout(armTimer);
    armTimer = setTimeout(() => (pinArm = false), 5000);
  }
  $effect(() => {
    void u?.id;
    if (!open) pinArm = false;
    return () => clearTimeout(armTimer);
  });
  const pinned = $derived(!!u?.explicit && !u.firmware);
  let ignoring = $state<string | false>(false);
  async function ignore(v: string | null) {
    ignoring = v ?? 'always';
    try {
      await onignore(v);
    } finally {
      ignoring = false;
    }
  }
</script>

<Sheet bind:open title={u?.name ?? ''} subtitle={m ? `${m.name}${side ? ` (${side})` : ''}` : undefined} detents={['auto', 'large']}>
  {#if m && u}
    <div class="ph">
      <AppIcon manager={m.id} id={u.id} name={u.name} size={64} glyph={wu ? (sec ? 'shield' : 'download') : undefined} tone={wu ? (sec ? 'bad' : 'accent') : undefined} done={!pending} />
      <div class="phv num" class:long={Math.max(u.current.length, u.latest.length) > 10}>
        <span class="phc"><small>Installed</small><span title={u.current}>{u.current}</span></span>
        <span class="pha" aria-hidden="true">→</span>
        <span class="phc new"><small>{pending ? 'Available' : 'Installed now'}</small><span title={u.latest}>{u.latest}</span></span>
      </div>
    </div>

    {#if pending && (u.firmware || sec || major || restart || u.stops_miner || pinned || u.regression)}
      <div class="flags">
        {#if pinned}
          <div class="flag pin">
            <span class="pic" aria-hidden="true"><Icon name="lock" size={15} stroke={2.2} /></span>
            <span class="ptx"><b>Pinned, so Update All skips it</b><span>{pinReason(u)}</span></span>
          </div>
        {/if}
        {#if u.firmware}
          <p class="flag bad"><Icon name="warning" size={16} stroke={2} />Firmware never installs with Update All. Keep the PC plugged in and don’t interrupt it; it restarts on its own.</p>
        {/if}
        {#if sec}
          <p class="flag bad">
            <Icon name="shield" size={16} stroke={2} />
            {#if cve}
              <span>Fixes {cve.count} {cve.count === 1 ? 'vulnerability' : 'vulnerabilities'}, worst {SEVERITY_LABEL[cve.worst]}{cve.exploited ? ', one exploited in the wild' : ''}. Install it soon.</span>
            {:else}
              Includes security fixes. Install it soon.
            {/if}
          </p>
        {/if}
        {#if u.regression}
          <p class="flag warn"><Icon name="warning" size={16} stroke={2} /><span>Known regression: {u.regression}.</span></p>
        {/if}
        {#if major}
          <p class="flag warn"><Icon name="warning" size={16} stroke={2} />Major version ({majorLabel(u)}). It may change how things work.</p>
        {/if}
        {#if restart && !u.firmware}
          <p class="flag"><Icon name="restart" size={16} stroke={2} />Needs a restart to finish.</p>
        {/if}
        {#if u.stops_miner}
          <p class="flag"><Icon name="pause" size={16} stroke={2.2} />{mining ? 'Mining pauses while it installs, then starts again.' : 'Pauses mining while it installs.'}</p>
        {/if}
      </div>
    {/if}

    <ListGroup>
      {#if notes}
        <ListRow title="Release notes" value={hostOf(notes)} icon="external" iconTint="accent" onclick={() => window.open(notes, '_blank', 'noopener')} />
      {/if}
      <ListRow title="Package ID" value={u.id} mono />
      {#if u.source}<ListRow title="Source" value={u.source === 'msstore' ? 'Microsoft Store' : u.source} />{/if}
      {#if size(u.size_bytes)}<ListRow title="Download" value={size(u.size_bytes)!} />{/if}
      {#if u.detail}<ListRow title="Details" subtitle={u.detail} />{/if}
    </ListGroup>

    {#if pending && u.truncated}
      <p class="note">winget shortened this package’s ID, so it can only install as part of updating everything in {m.name}.</p>
    {/if}

    {#if aiNonce}
      <div class="ai">
        <AiAnswer context={ctx} question={aiQuestion} title={sec ? 'What it fixes' : 'What’s changed'} nonce={aiNonce} onclose={() => (aiNonce = 0)} />
      </div>
    {/if}

    <div class="sbtns">
      {#if !pending}
        <p class="done"><Icon name="check-circle" size={18} stroke={2} />Updated to {u.latest}</p>
      {:else if locked}
        <Button full size="lg" variant="gray" icon="terminal" onclick={() => onlog(m!.busy_job!)}>Updating {m.name}… View progress</Button>
      {:else if u.firmware}
        <HoldButton full icon="download" tone="warn" label="Hold to install {u.latest}" holdingLabel="Keep holding…" onconfirm={onupdate} />
      {:else if pinned && single}
        {#if pinArm}
          <div class="arm">
            <Button full size="lg" icon="download" haptic="medium" loading={busy} onclick={() => ((pinArm = false), onupdate())}>Confirm Update to {u.latest}</Button>
            <p class="armhint">It stays pinned afterwards, so Update All keeps skipping it.</p>
          </div>
        {:else}
          <Button full size="lg" variant="gray" icon="lock" haptic="warning" onclick={arm}>Update Anyway</Button>
        {/if}
      {:else if single}
        <Button full size="lg" icon="download" loading={busy} onclick={onupdate}>{wu ? 'Install' : 'Update to'} {wu ? 'now' : u.latest}</Button>
      {:else}
        <Button full size="lg" icon="download" loading={busyAll} onclick={onupdateall}>{wu ? 'Install all Windows updates' : `Update everything in ${m.name}`}</Button>
      {/if}
      {#if pending && !aiNonce && aiOk}
        <Button full variant="tinted" icon="sparkle" onclick={() => (aiNonce = Date.now())}>{sec ? 'What does it fix? Is it safe?' : 'What changed? Is it safe?'}</Button>
      {/if}
    </div>

    {#if pending && !wu}
      <div class="skip">
        <ListGroup footer="Skipped updates move to the Skipped list, where you can undo it.">
          <ListRow title="Skip version {u.latest}" subtitle="Ask again when a newer version comes out" icon="eye-off" iconTint="neutral" onclick={() => ignore(u!.latest)} disabled={!!ignoring} />
          <ListRow title="Never update {u.name.length > 22 ? 'this app' : u.name}" icon="pin-off" iconTint="neutral" onclick={() => ignore(null)} disabled={!!ignoring} />
        </ListGroup>
      </div>
    {/if}
  {/if}
</Sheet>

<style>
  .ph {
    display: flex;
    align-items: center;
    gap: 16px;
    margin: 0 4px 18px;
  }
  .phv {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .phc {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 1px;
  }
  .phc small {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-medium);
  }
  .phc span {
    font-size: var(--fs-headline);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .long .phc span {
    font-size: var(--fs-subhead);
  }
  .phc.new span {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .pha {
    color: var(--label-3);
    margin-top: 14px;
    font-size: var(--fs-headline);
    line-height: 1;
  }
  .flags {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: -4px 0 16px;
  }
  .flag {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 14px;
    border-radius: 12px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium);
    background: var(--fill);
    color: var(--label-2);
  }
  .flag :global(svg) {
    flex: none;
  }
  .flag.bad {
    background: color-mix(in srgb, var(--bad) 12%, transparent);
    color: var(--bad);
  }
  .flag.warn {
    background: color-mix(in srgb, var(--warn) 14%, transparent);
    color: color-mix(in srgb, var(--warn) 75%, var(--label));
  }
  .flag.pin {
    align-items: flex-start;
    gap: 10px;
    padding: 12px 14px;
  }
  .pic {
    flex: none;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 8px;
    background: var(--fill-2);
    color: var(--label);
  }
  .ptx {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    font-weight: var(--w-regular);
  }
  .ptx b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .arm {
    display: flex;
    flex-direction: column;
    gap: 8px;
    animation: ao-rise-in 260ms var(--ease-out) both;
  }
  .armhint {
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .note {
    margin: -8px 4px 16px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .ai {
    margin-bottom: var(--sp-5);
  }
  .sbtns {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .skip {
    margin-top: var(--sp-6);
  }
  .done {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 50px;
    color: var(--good);
    font-weight: var(--w-semibold);
  }
</style>
