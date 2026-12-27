<!--
  Settings › Assistant & Privacy. Which model answers (GET /ai/models, PUT /ai/settings {chat_model}),
  what the Assistant may look at (screenshots, files, camera frames — settings.ai.share), briefing
  schedule + content (PUT /ai/settings {briefing_interval_min, briefing_morning} + settings.ai.briefing)
  and Clear AI History (GET /ai/threads → DELETE /ai/threads/{id} each, behind a hold-to-confirm).
  All server edits are optimistic and roll back with a toast on failure.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { caps, session } from '$lib/core/session.svelte.js';
  import { settings, type AiPrefs } from '$lib/core/settings.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { AiModel, AiModelsResponse, AiSettings, AiSettingsPatch, AiThreadSummary } from '$lib/types/ai';
  import type { IconName } from '$lib/ui/icons';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const prefs = $derived(settings.ai);
  const aiOn = $derived(caps.has('ai') || !caps.known);

  // ── server config ──
  let models = $state<AiModel[] | null>(null);
  let cfg = $state<AiSettings | null>(null);
  let loadErr = $state<string | null>(null);
  let settingsErr = $state(false);
  let loading = $state(true);
  let savingBackup = $state(false);
  async function load() {
    loading = true;
    loadErr = null;
    settingsErr = false;
    await Promise.all([
      api.get<AiModelsResponse>('/ai/models').then((m) => {
        models = m.models;
      }).catch((e) => {
        loadErr = e instanceof ApiError && e.unsupported ? 'This computer’s agent doesn’t have the Assistant set up.' : (e as Error).message;
      }),
      api.get<AiSettings>('/ai/settings').then((s) => {
        cfg = s;
      }).catch(() => {
        settingsErr = true;
      }),
    ]);
    loading = false;
  }
  $effect(() => {
    void load();
  });

  /** Optimistic PUT /ai/settings: apply locally, roll back on failure. */
  async function put(patch: AiSettingsPatch, ok?: string) {
    if (!cfg) return;
    const before = { ...cfg };
    cfg = { ...cfg, ...patch } as AiSettings;
    try {
      cfg = await api.put<AiSettings>('/ai/settings', patch);
      if (ok) toast.success(ok);
    } catch (e) {
      cfg = before;
      haptic('error');
      toast.error(e, { detail: 'Change undone' });
    }
  }

  async function toggleBackup(enabled: boolean) {
    savingBackup = true;
    try {
      await put({ purdue_backup_enabled: enabled }, enabled ? 'Purdue backup on' : 'Purdue backup off');
      await session.refresh().catch(() => {});
    } finally {
      savingBackup = false;
    }
  }

  let provider = $state('all');
  const gemini = $derived((models ?? []).filter((m) => m.family === 'gemini'));
  const providerOptions = $derived([
    { value: 'all', label: 'All' },
    ...(gemini.length ? [{ value: 'gemini', label: 'Gemini' }] : []),
    ...((models ?? []).some((m) => m.provider === 'purdue') ? [{ value: 'purdue', label: 'Purdue' }] : []),
    ...((models ?? []).some((m) => m.provider === 'openai') ? [{ value: 'openai', label: 'OpenAI' }] : []),
  ]);
  const visible = $derived(
    provider === 'all' ? (models ?? []) : provider === 'gemini' ? gemini : (models ?? []).filter((m) => m.provider === provider),
  );
  const EFFORT: Record<string, string> = { low: 'Fastest', medium: 'Balanced', high: 'Thorough', xhigh: 'Deep thinking', max: 'Maximum effort' };
  function modelSub(m: AiModel) {
    const provider = m.provider === 'purdue' ? 'Purdue GenAI Studio' : m.provider === 'openai' ? 'OpenAI' : m.family === 'claude' ? 'Anthropic' : m.family === 'gemini' ? 'Google Gemini' : 'Other';
    const parts = [provider, ...(m.effort ? [EFFORT[m.effort]] : [])];
    if (m.quota_remaining != null) parts.push(`${Math.round(m.quota_remaining * 100)}% quota left`);
    return parts.join(' · ');
  }
  function chooseModel(m: AiModel) {
    if (!cfg || m.id === cfg.chat_model) return;
    haptic('select');
    provider = m.provider === 'purdue' || m.provider === 'openai' ? m.provider : m.family === 'gemini' ? 'gemini' : 'all';
    void put({ chat_model: m.id });
  }

  // ── what it can see ──
  const SHARE: { key: keyof AiPrefs['share']; title: string; subtitle: string; icon: IconName; tint: 'accent' | 'cool' | 'warn' }[] = [
    { key: 'screenshots', title: 'Screenshots', subtitle: 'Your PC screen when you attach it or ask “what’s on screen”', icon: 'image', tint: 'accent' },
    { key: 'files', title: 'Files', subtitle: 'Contents of files you pick from the PC', icon: 'folder', tint: 'cool' },
    { key: 'camera', title: 'Camera Frames', subtitle: 'Still frames from the PC camera', icon: 'camera', tint: 'warn' },
  ];
  function setShare(key: keyof AiPrefs['share'], v: boolean) {
    settings.patch('ai', { share: { ...prefs.share, [key]: v } });
  }

  // ── briefings ──
  const INTERVALS = [
    { value: '30', label: '30 min' },
    { value: '60', label: '1 hr' },
    { value: '120', label: '2 hr' },
    { value: '240', label: '4 hr' },
  ];
  let lastInterval = 60;
  const briefOn = $derived((cfg?.briefing_interval_min ?? 0) > 0);
  const intervalValue = $derived.by(() => {
    const v = cfg?.briefing_interval_min ?? 60;
    const near = INTERVALS.reduce((a, b) => (Math.abs(+b.value - v) < Math.abs(+a.value - v) ? b : a));
    return near.value;
  });
  function toggleBriefings(v: boolean) {
    if (!cfg) return;
    if (!v) lastInterval = cfg.briefing_interval_min || lastInterval;
    settings.patch('ai', { briefing: { ...prefs.briefing, enabled: v } });
    void put({ briefing_interval_min: v ? lastInterval : 0 });
  }
  const morningOn = $derived(!!cfg?.briefing_morning);
  function toggleMorning(v: boolean) {
    settings.patch('ai', { briefing: { ...prefs.briefing, morning: v } });
    void put({ briefing_morning: v ? cfg?.briefing_morning || '07:30' : '' });
  }
  const sections: { key: string; title: string; icon: IconName }[] = [
    { key: 'system', title: 'PC Health', icon: 'activity' },
    { key: 'miner', title: 'Miner', icon: 'pickaxe' },
    { key: 'calendar', title: 'Calendar', icon: 'calendar' },
    { key: 'weather', title: 'Weather', icon: 'cloud-sun' },
    { key: 'updates', title: 'Updates', icon: 'download' },
  ];
  const SECTIONS = $derived(sections.filter((s) => s.key !== 'miner' || caps.has('miner')));
  const sectionsOn = $derived(SECTIONS.filter((s) => prefs.briefing.sections?.[s.key] !== false).length);
  function setSection(key: string, v: boolean) {
    settings.patch('ai', { briefing: { ...prefs.briefing, sections: { ...prefs.briefing.sections, [key]: v } } });
  }

  // ── clear history ──
  let clearOpen = $state(false);
  let threads = $state<AiThreadSummary[] | null>(null);
  let countErr = $state<string | null>(null);
  let clearing = $state(false);
  let progress = $state(0);
  async function openClear() {
    clearOpen = true;
    threads = null;
    countErr = null;
    try {
      threads = (await api.get<{ threads: AiThreadSummary[] }>('/ai/threads')).threads ?? [];
    } catch (e) {
      countErr = (e as Error).message;
    }
  }
  $effect(() => {
    if (params?.sheet === 'clear') void openClear();
  });
  async function clearAll() {
    if (!threads) return;
    clearing = true;
    progress = 0;
    const list = threads;
    const results = await Promise.allSettled(
      list.map((t) =>
        api.del(`/ai/threads/${encodeURIComponent(t.id)}`).finally(() => {
          progress++;
        }),
      ),
    );
    const failed = results.filter((r) => r.status === 'rejected').length;
    // forget the phone's copy too (chats are cached on this device for instant open)
    try {
      const { chat } = await import('../../assistant/store.svelte');
      chat.init();
      chat.newChat();
      chat.threads = chat.threads.filter((t) => !t.synced && false);
      chat.save();
    } catch {
      localStorage.removeItem('ao.assistant.threads');
    }
    clearing = false;
    if (failed) {
      haptic('warning');
      toast.show(`Deleted ${list.length - failed} of ${list.length} chats`, { kind: 'warning', detail: `${failed} couldn’t be deleted. Try again.` });
      threads = list.filter((_, i) => results[i].status === 'rejected');
    } else {
      haptic('success');
      toast.success(list.length ? `Deleted ${list.length} chat${list.length === 1 ? '' : 's'}` : 'AI history cleared', { icon: 'trash' });
      clearOpen = false;
    }
  }
</script>

<Page title="Assistant & Privacy" large={false}>
  <ListGroup header="Backup Model Provider" footer="AlwaysOn checks Antigravity usage in the background. If quota runs out or a reply fails to start, Purdue can answer using the same context and attachments. Your default model stays selected.">
    <ListRow
      title="Purdue GenAI Studio"
      subtitle={cfg?.purdue_backup_configured
        ? cfg.purdue_backup_reason
          ? `Using Purdue for chat · ${cfg.purdue_backup_reason}`
          : cfg.purdue_backup_model
        : cfg?.purdue_backup_configured === false
          ? 'Add the API key to ai/purdue.key in the agent data folder, then refresh.'
          : cfg ? 'Update this computer’s agent to use the backup.' : undefined}
      icon="sparkle"
      iconTint="accent"
    >
      {#snippet accessory()}
        <Switch
          checked={!!cfg?.purdue_backup_enabled}
          disabled={savingBackup || !(cfg?.purdue_backup_configured || cfg?.purdue_backup_enabled)}
          label="Purdue GenAI Studio backup"
          onchange={toggleBackup}
        />
      {/snippet}
    </ListRow>
    {#if settingsErr || cfg?.purdue_backup_configured === false}
      <ListRow title={settingsErr ? 'Retry Loading Settings' : 'Check for API Key'} icon="refresh" onclick={load} />
    {/if}
  </ListGroup>

  {#if !aiOn}
    <EmptyState icon="sparkle" title="Assistant isn’t set up" body="Set up Antigravity on this computer or enable the Purdue backup above." />
  {:else}
    <ListGroup header="Chat Model" footer={cfg ? `Quick answers and titles use ${models?.find((m) => m.id === cfg?.fast_model)?.name ?? cfg.fast_model}.` : undefined}>
      {#if loading && !models}
        {#each [0, 1, 2] as i (i)}
          <div class="skrow"><Skeleton w="55%" h={15} delay={i * 80} /><Skeleton w="35%" h={12} delay={i * 80 + 40} /></div>
        {/each}
      {:else if loadErr && !models}
        <div class="err" role="alert">
          <Icon name="warning" size={16} />
          <span>Couldn’t load models. {loadErr}</span>
          <Button variant="plain" size="sm" icon="refresh" onclick={load}>Retry</Button>
        </div>
      {:else if models?.length === 0}
        <ListRow title="Antigravity models unavailable" subtitle="The Assistant uses Purdue while the backup is enabled." />
      {:else}
        {#if providerOptions.length > 2}
          <Segmented size="sm" label="AI provider" options={providerOptions} value={provider} onchange={(v) => (provider = v)} />
        {/if}
        {#each visible as m (m.id)}
          <ListRow title={m.name} subtitle={modelSub(m)} checked={cfg?.chat_model === m.id} haptic={false} onclick={() => chooseModel(m)} />
        {/each}
      {/if}
    </ListGroup>

    <ListGroup header="What the Assistant Can See" footer="Sent to the model only when you ask or a briefing runs, never in the background. Turned off means the Assistant won’t offer it.">
      {#each SHARE as sh (sh.key)}
        <ListRow title={sh.title} subtitle={sh.subtitle} icon={sh.icon} iconTint={sh.tint}>
          {#snippet accessory()}<Switch checked={prefs.share[sh.key]} label={sh.title} onchange={(v) => setShare(sh.key, v)} />{/snippet}
        </ListRow>
      {/each}
    </ListGroup>

    <ListGroup header="Briefings" footer={briefOn ? `A short summary of ${sectionsOn} topic${sectionsOn === 1 ? '' : 's'} appears on Home and in Assistant.` : 'Briefings are off. You can still ask for one any time.'}>
      <ListRow title="Briefings" icon="sparkle" iconTint="accent">
        {#snippet accessory()}<Switch checked={briefOn} disabled={!cfg} label="Briefings" onchange={toggleBriefings} />{/snippet}
      </ListRow>
      {#if briefOn}
        <ListRow title="Refresh Every">
          {#snippet accessory()}
            <Segmented size="sm" label="Refresh every" value={intervalValue} options={INTERVALS} onchange={(v) => void put({ briefing_interval_min: +v })} />
          {/snippet}
        </ListRow>
      {/if}
      <ListRow title="Morning Briefing" subtitle="A fuller summary to start the day" icon="sunrise" iconTint="warn">
        {#snippet accessory()}<Switch checked={morningOn} disabled={!cfg} label="Morning briefing" onchange={toggleMorning} />{/snippet}
      </ListRow>
      {#if morningOn && cfg}
        <label class="time">
          <span>Time</span>
          <input type="time" value={cfg.briefing_morning} onchange={(e) => e.currentTarget.value && void put({ briefing_morning: e.currentTarget.value })} />
        </label>
      {/if}
    </ListGroup>

    {#if briefOn || morningOn}
      <ListGroup header="Include in Briefings">
        {#each SECTIONS as sec (sec.key)}
          <ListRow title={sec.title} icon={sec.icon} iconTint="neutral">
            {#snippet accessory()}<Switch checked={prefs.briefing.sections?.[sec.key] !== false} label={sec.title} onchange={(v) => setSection(sec.key, v)} />{/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/if}

    <ListGroup footer="Deletes every chat on your PC and on this phone. Briefings and usage stats stay.">
      <ListRow title="Clear AI History" destructive onclick={openClear} />
    </ListGroup>
  {/if}
</Page>

<Sheet bind:open={clearOpen} title="Clear AI history?" detents={['auto']}>
  <div class="clear">
    <span class="cg"><Icon name="trash" size={26} stroke={1.8} /></span>
    {#if countErr}
      <p>Couldn’t count your chats: {countErr}</p>
      <Button variant="gray" icon="refresh" onclick={openClear}>Try Again</Button>
    {:else if threads === null}
      <Skeleton w="70%" h={16} />
      <Skeleton w="100%" h={52} r="14px" />
    {:else if threads.length === 0}
      <p>There are no chats on your PC. Nothing to delete.</p>
      <Button variant="gray" full onclick={() => (clearOpen = false)}>Done</Button>
    {:else}
      <p>{threads.length} chat{threads.length === 1 ? '' : 's'} will be deleted from your PC and this phone. This can’t be undone.</p>
      <HoldButton
        label={`Hold to Delete ${threads.length} Chat${threads.length === 1 ? '' : 's'}`}
        holdingLabel="Keep holding…"
        icon="trash"
        tone="bad"
        full
        busy={clearing}
        onconfirm={clearAll}
      />
      {#if clearing}<span class="prog" aria-live="polite">Deleting {progress} of {threads.length}…</span>{/if}
    {/if}
  </div>
</Sheet>

<style>
  .skrow {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px var(--sp-4);
    min-height: var(--row-h, 52px);
    justify-content: center;
  }
  .err {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 52px;
    padding: 0 var(--sp-2) 0 var(--sp-4);
    color: var(--warn);
    font-size: var(--fs-footnote);
  }
  .err span {
    flex: 1;
    color: var(--label-2);
  }
  .time {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: var(--row-h, 48px);
    margin-left: var(--sp-4);
    padding-right: var(--sp-4);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-body);
  }
  .time input {
    font: inherit;
    font-size: 17px;
    font-variant-numeric: tabular-nums;
    color: var(--accent);
    background: var(--fill);
    border: 0;
    border-radius: 8px;
    padding: 6px 10px;
    min-height: 36px;
    min-width: 96px;
    text-align: center;
  }
  .time input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .clear {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--sp-4);
    padding: var(--sp-2) var(--sp-2) var(--sp-4);
  }
  .cg {
    width: 60px;
    height: 60px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--bad);
    background: var(--bad-bg, var(--fill));
  }
  .clear p {
    color: var(--label-2);
    font-size: var(--fs-subhead);
    line-height: 1.4;
    max-width: 32ch;
  }
  .prog {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
</style>
