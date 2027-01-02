<script lang="ts">
  import { api, type ApiTarget } from '$lib/core/api';
  import { computers } from '$lib/core/computers.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { AutomationInput } from '$lib/types/extras';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { Dictation } from '../control/input/dictation.svelte.js';
  import FormSheet from './FormSheet.svelte';

  let { aiOn, oncreated }: { aiOn: boolean; oncreated: () => void } = $props();
  type Preview = { automation: AutomationInput; dangerous: string[] };
  type Destination = { name: string; target?: ApiTarget };
  type Result = Destination & { plan?: Preview; error?: string; saved?: boolean };
  const mic = new Dictation();
  const schedule = 'name Quiet evenings\nat 21:30 mon tue wed thu fri\ndo audio.set_volume {"value":0.2}';
  const automatic = 'name On battery\non power battery\nPOST /media/pause\nnotify';
  const cookies = 'name Insomnia Cookies · Local demo\nat 06:00\ndo insomnia.demo';
  let open = $state(false);
  let prompt = $state('');
  let source = $state('');
  let selection = $state('local');
  let busy = $state('');
  let error = $state('');
  let warnings = $state<string[]>([]);
  let results = $state<Result[]>([]);
  let approved = $state(false);
  let finished = $state(false);
  let generation = 0;
  const danger = $derived([...new Set(results.flatMap(r => r.plan?.dangerous ?? []))]);
  const ready = $derived(results.length > 0 && results.every(r => r.plan));
  const current = $derived(computers.active);
  const online = $derived(computers.list.filter(c => computers.status[c.id]?.state === 'online'));

  $effect(() => {
    if (!open) return;
    const stop = computers.watch();
    return () => { stop(); mic.stop(); generation++; };
  });

  function reset() {
    results = [];
    approved = false;
    error = '';
    finished = false;
  }

  function example(text: string) {
    reset();
    source = text;
    warnings = [];
  }

  async function draft() {
    reset();
    const id = ++generation;
    busy = 'draft';
    warnings = [];
    try {
      const data = await api.post<{ source: string; warnings?: string[] }>('/ai/automation',
        { workflow: true, model: 'gemini-helium-medium', text: prompt.trim() }, { timeoutMs: 120000, retries: 0 });
      if (id !== generation) return;
      if (Array.isArray(data.warnings)) warnings = data.warnings.filter(w => typeof w === 'string');
      if (!data.source?.trim()) throw new Error('Gemini couldn’t draft this workflow. Try a more specific prompt.');
      source = data.source;
    } catch (e) {
      if (id === generation) error = (e as Error).message;
    } finally {
      if (id === generation) busy = '';
    }
  }

  async function review() {
    reset();
    const id = ++generation;
    const chosen = selection === 'local' ? (current ? [current] : []) :
      selection === 'all' ? online : online.filter(c => c.id === selection);
    const targets: Destination[] = chosen.map(c => ({ name: c.name, target: computers.target(c) }));
    if (!current && selection === 'local') targets.push({ name: 'Current computer' });
    if (!targets.length) { error = 'No selected computer is online.'; return; }
    busy = 'review';
    const plans = await Promise.all(targets.map(async dest => {
      try {
        const plan = await api.post<Preview>('/automations/compile', { source }, { target: dest.target, retries: 0 });
        if (!plan?.automation?.actions?.length || !Array.isArray(plan.dangerous)) throw new Error('Update this agent to use workflows.');
        return { ...dest, plan };
      } catch (e) {
        return { ...dest, error: (e as Error).message };
      }
    }));
    if (id !== generation) return;
    results = plans;
    busy = '';
  }

  async function save() {
    if (busy || finished || !ready || (danger.length && !approved)) return;
    const id = ++generation;
    busy = 'save';
    const batch = results;
    await Promise.all(batch.map(async row => {
      try {
        await api.post('/automations', { ...row.plan!.automation, enabled: true, allow_dangerous: row.plan!.dangerous.length > 0 && approved },
          { target: row.target, retries: 0 });
        row.saved = true;
      } catch (e) {
        row.error = (e as Error).message;
      }
    }));
    oncreated();
    if (id !== generation) { toast.show('Check each computer for the saved workflow.'); return; }
    busy = '';
    finished = true;
    if (batch.every(r => r.saved)) {
      toast.success('Workflow enabled', { detail: batch.map(r => r.name).join(', ') });
      open = false;
    }
  }
</script>

<button class="launch surface" onclick={() => { reset(); prompt = source = busy = ''; warnings = []; selection = 'local'; open = true; }}>
  <Icon name="terminal" size={23} />
  <span><strong>New workflow</strong><small>{aiOn ? 'Dictate, describe or write commands' : 'Write commands'} · Choose computers</small></span>
  <Icon name="plus" size={19} />
</button>

<FormSheet bind:open title="New workflow" noDone dirty={!!busy || (!finished && !!(source || prompt))}>
  <div class="builder">
    <label>Run on
      <select bind:value={selection} disabled={!!busy || finished} onchange={reset}>
        <option value="local">Current computer{current ? ' · ' + current.name : ''}</option>
        <option value="all">All online computers ({online.length})</option>
        {#each computers.list as c (c.id)}
          <option value={c.id} disabled={!online.includes(c)}>{c.name} · {computers.status[c.id]?.state ?? 'checking'}</option>
        {/each}
      </select>
    </label>
    <small>Each computer runs its own copy in local time, even with the phone closed. Manage copies separately.</small>
    {#if aiOn && !finished}
      <label>Describe the workflow
        <textarea rows="3" bind:value={prompt} disabled={!!busy} oninput={reset} placeholder="Every weekday at 9 PM, lower the volume to 20%"></textarea>
      </label>
      <div class="row">
        {#if mic.supported}
          <Button icon="mic" variant="gray" disabled={!!busy} onclick={() => mic.listening ? mic.stop() : mic.start({
            onfinal: t => { prompt = (prompt + ' ' + t).trim(); reset(); },
            onfail: () => error = 'Use your keyboard mic or type instead.'
          })}>{mic.listening ? 'Stop' : 'Dictate'}</Button>
        {:else}<small>Use your keyboard mic to dictate.</small>{/if}
        <Button variant="tinted" loading={busy === 'draft'} disabled={!!busy || !prompt.trim() || mic.listening} onclick={draft}>Draft with Gemini</Button>
      </div>
      {#if mic.interim}<small>{mic.interim}</small>{/if}
      {#each warnings as warning}<small>{warning}</small>{/each}
    {/if}
    <label>Workflow
      <textarea class="code" rows={Math.min(16, Math.max(5, source.split('\n').length + 1))} disabled={!!busy || finished} spellcheck="false" autocapitalize="off" autocorrect="off" placeholder={schedule} bind:value={source} oninput={reset}></textarea>
    </label>
    {#if !source}
      <div class="row">
        <Button size="sm" variant="gray" disabled={!!busy} onclick={() => example(schedule)}>Scheduled example</Button>
        <Button size="sm" variant="gray" disabled={!!busy} onclick={() => example(automatic)}>Power example</Button>
        <Button size="sm" variant="gray" disabled={!!busy} onclick={() => example(cookies)}>Insomnia Cookies · 6 AM demo</Button>
      </div>
    {/if}
    {#if source.includes('insomnia.demo')}
      <small>This creates a local sample account in run history. No live signup, SMS or charges.</small>
    {/if}
    <div class="row"><a href="/workflow.txt" target="_blank" rel="noreferrer">Language guide</a><a href="/api-docs.html" target="_blank" rel="noreferrer">API reference</a></div>
    {#if error}<p role="alert">{error}</p>{/if}
    {#if ready && !finished}
      <div class="surface result">
        <strong>Steps in order</strong>
        {#each results[0].plan!.automation.actions as step, i}
          <small>{i + 1}. {step.delay_s ? 'Wait ' + step.delay_s + 's · ' : ''}{step.action === 'workflow.request' ? step.args?.method + ' ' + step.args?.path : step.action}
            <code>{JSON.stringify(step.action === 'workflow.request' ? step.args?.body : step.args)}</code>
          </small>
        {/each}
      </div>
    {/if}
    {#each results as row}
      <div class="surface result"><strong>{row.name}</strong>
        <small>{row.error ?? (row.saved ? 'Enabled' : row.plan?.automation.name + ' · ' + row.plan?.automation.actions.length + (row.plan?.automation.actions.length === 1 ? ' step' : ' steps'))}</small>
      </div>
    {/each}
    {#if finished}
      <p>Check the automation list on each failed computer before retrying. A lost connection can hide a successful save.</p>
      <Button onclick={() => open = false}>Close</Button>
    {:else if ready}
      {#if danger.length}
        <label class="approval"><input type="checkbox" bind:checked={approved} disabled={!!busy} /> I approve the protected commands above ({danger.join(', ')}) on the listed computers.</label>
      {/if}
      <Button loading={busy === 'save'} disabled={!!busy || (!!danger.length && !approved)} onclick={save}>Enable on {results.length} {results.length === 1 ? 'computer' : 'computers'}</Button>
    {:else}
      <Button loading={busy === 'review'} disabled={!!busy || !source.trim() || mic.listening} onclick={review}>Review workflow</Button>
    {/if}
  </div>
</FormSheet>

<style>
  .launch, .row, .approval { display:flex; align-items:center; gap:12px }
  .launch { width:100%; margin-bottom:12px; padding:15px; color:var(--accent); text-align:left; font:inherit; border:0; border-radius:16px }
  .launch span { flex:1; color:var(--label) }
  small { display:block; color:var(--label-2); font-size:13px; line-height:1.45; font-weight:400; margin-top:3px }
  .builder { display:grid; grid-template-columns:minmax(0,1fr); gap:14px; padding:16px 0 32px; overflow-wrap:anywhere }
  label { font-size:15px; font-weight:600 }
  textarea, select { box-sizing:border-box; display:block; margin-top:7px; width:100%; padding:12px; border:0; border-radius:12px; background:var(--fill-3); color:var(--label); font:400 16px/1.45 system-ui }
  .code { font-family:ui-monospace,monospace }
  .row { justify-content:space-between; flex-wrap:wrap; gap:8px }
  .result { padding:12px; border-radius:12px }
  a { color:var(--accent); font-size:14px }
  input { flex:none; width:22px; height:22px; accent-color:var(--accent) }
</style>
