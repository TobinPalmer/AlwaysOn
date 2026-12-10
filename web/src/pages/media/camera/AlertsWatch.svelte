<!--
  Camera alerts + continuous AI watch: "Notify me" switches for people / pets / motion and
  plain-language watch rules ("Tell me when someone enters the room"). Both keep motion detection
  running on the PC, and the footer says so (the camera light stays on).
    <AlertsWatch canAi onchange={(n) => (watching = n)} />
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { ago, timeOfDay } from '$lib/core/format';
  import type { CameraAlerts, WatchRule } from './types';
  import KindIcon from './KindIcon.svelte';
  import Icon from '$lib/ui/Icon.svelte';

  interface Props {
    canAi: boolean;
    /** desk camera → desk-flavoured examples */
    desk?: boolean;
    /** number of things that keep motion detection on (alerts + rules) */
    onchange?: (n: number) => void;
  }
  let { canAi, desk = false, onchange }: Props = $props();

  let alerts = $state<CameraAlerts | null>(null);
  let rules = $state<WatchRule[] | null>(null);
  let failed = $state(false);
  let draft = $state('');
  let adding = $state(false);
  let input = $state<HTMLInputElement>();

  const EXAMPLES = $derived(
    desk
      ? ['Tell me when someone sits at my desk', 'Let me know if the lamp is left on after midnight']
      : ['Tell me when someone enters the room', 'Let me know if the cat leaves the sofa', 'Alert me if the window is opened'],
  );
  const examples = $derived(EXAMPLES.filter((x) => !rules?.some((r) => r.prompt.toLowerCase() === x.toLowerCase())).slice(0, 2));

  async function load() {
    failed = false;
    try {
      const [a, w] = await Promise.all([api.get<CameraAlerts>('/camera/alerts'), canAi ? api.get<{ rules: WatchRule[] }>('/camera/watch') : Promise.resolve({ rules: [] })]);
      alerts = a;
      rules = w.rules;
    } catch {
      failed = true;
    }
  }
  $effect(() => {
    void load();
  });
  $effect(() => {
    const n = (alerts ? Number(alerts.person) + Number(alerts.pet) + Number(alerts.motion) : 0) + (rules?.length ?? 0);
    onchange?.(n);
  });

  async function setAlert(k: keyof CameraAlerts, v: boolean) {
    if (!alerts) return;
    const prev = { ...alerts };
    alerts = { ...alerts, [k]: v };
    try {
      alerts = await api.put<CameraAlerts>('/camera/alerts', { [k]: v });
    } catch (e) {
      alerts = prev;
      toast.error(e);
    }
  }

  async function add(text = draft) {
    const prompt = text.trim();
    if (prompt.length < 4 || adding) return;
    adding = true;
    try {
      const r = await api.post<{ rule: WatchRule }>('/camera/watch', { prompt });
      rules = [...(rules ?? []), r.rule];
      draft = '';
      input?.blur();
      haptic('success');
      toast.success('Watching for it', { icon: 'eye' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      adding = false;
    }
  }
  async function remove(r: WatchRule) {
    haptic('medium');
    rules = (rules ?? []).filter((x) => x.id !== r.id);
    try {
      await api.del(`/camera/watch/${r.id}`);
      toast.undo('Stopped watching', () => void add(r.prompt));
    } catch (e) {
      rules = [...(rules ?? []), r];
      toast.error(e);
    }
  }
  function submit(e: SubmitEvent) {
    e.preventDefault();
    void add();
  }
</script>

{#if failed}
  <ListGroup header="Notify me">
    <ListRow title="Couldn't load alert settings" icon="warning" iconTint="warn" chevron={false} onclick={load} value="Retry" />
  </ListGroup>
{:else}
  <ListGroup header="Notify me" footer="Alerts reach this phone even when AlwaysOn is closed.">
    {#if !alerts}
      {#each [0, 1, 2] as i (i)}<div class="sk"><Skeleton w="38%" h={14} delay={i * 60} /></div>{/each}
    {:else}
      <ListRow title="People" subtitle="Someone walks into view" icon="user" iconTint={alerts.person ? 'accent' : 'neutral'}>
        {#snippet accessory()}<Switch checked={alerts!.person} label="Notify me about people" onchange={(v: boolean) => setAlert('person', v)} />{/snippet}
      </ListRow>
      <ListRow title="Pets" subtitle="The cat moves around">
        {#snippet leading()}<span class="lchip" class:on={alerts!.pet}><KindIcon kind="pet" size={18} /></span>{/snippet}
        {#snippet accessory()}<Switch checked={alerts!.pet} label="Notify me about pets" onchange={(v: boolean) => setAlert('pet', v)} />{/snippet}
      </ListRow>
      <ListRow title="Any motion" subtitle="Lights, curtains, the robot vacuum" icon="activity" iconTint={alerts.motion ? 'cool' : 'neutral'}>
        {#snippet accessory()}<Switch checked={alerts!.motion} label="Notify me about any motion" onchange={(v: boolean) => setAlert('motion', v)} />{/snippet}
      </ListRow>
    {/if}
  </ListGroup>

  {#if canAi}
    <section class="watch">
      <h3 class="t-eyebrow">Watch with AI</h3>
      <div class="card surface">
        {#if rules === null}
          <div class="sk"><Skeleton w="60%" h={14} /></div>
        {:else}
          {#each rules as r (r.id)}
            <ContextMenu items={[{ label: 'Stop Watching', icon: 'trash', destructive: true, run: () => remove(r) }]} title={r.prompt}>
              <div class="rule">
                <span class="r-ic" aria-hidden="true"><Icon name="eye" size={17} stroke={2.2} /></span>
                <span class="r-t">
                  <span class="r-title">{r.summary}</span>
                  <span class="r-sub">{r.last_match_ms ? `Last seen ${timeOfDay(r.last_match_ms)}` : `Watching · added ${ago(r.created_ms)}`}</span>
                </span>
                <Button round size="sm" variant="plain" icon="close" label="Stop watching {r.summary}" haptic={false} onclick={() => remove(r)} />
              </div>
            </ContextMenu>
          {/each}
          <form class="add" onsubmit={submit}>
            <input
              bind:this={input}
              bind:value={draft}
              class="field"
              placeholder={EXAMPLES[0]}
              aria-label="Describe what to watch for"
              enterkeyhint="send"
              autocomplete="off"
              maxlength="140"
              disabled={adding}
            />
            <Button round variant="filled" icon="arrow-up" label="Start watching" loading={adding} disabled={draft.trim().length < 4} onclick={() => add()} />
          </form>
          {#if examples.length && !draft}
            <div class="ex">
              {#each examples as x (x)}
                <button class="chip" onclick={() => (draft = x)}>{x}</button>
              {/each}
            </div>
          {/if}
        {/if}
      </div>
      <p class="t-footnote foot">The AI checks the camera when it sees motion and tells you in plain words. Alerts and watches keep the camera on at your PC, so its light stays on.</p>
    </section>
  {/if}
{/if}

<style>
  .sk {
    display: flex;
    align-items: center;
    min-height: 52px;
    padding: 0 var(--sp-4);
  }
  .lchip {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #fff;
    background: oklch(0.56 0.012 var(--hue));
  }
  .lchip.on {
    background: oklch(0.74 0.15 70);
  }
  .watch {
    margin: 0 0 var(--sp-6);
  }
  .watch h3 {
    margin: 0 var(--sp-4) var(--sp-2);
  }
  .card {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .rule {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 56px;
    padding: var(--sp-2) var(--sp-2) var(--sp-2) var(--sp-4);
    border-bottom: 0.5px solid var(--separator);
    background: var(--surface);
  }
  .r-ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: var(--r-sm);
    background: var(--accent);
    color: var(--on-accent);
  }
  .r-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .r-title {
    font-size: var(--fs-body);
    color: var(--label);
  }
  .r-sub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .add {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: var(--sp-3) var(--sp-3) var(--sp-3) var(--sp-4);
  }
  .field {
    flex: 1;
    min-width: 0;
    height: 40px;
    padding: 0 var(--sp-3);
    border: 0;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
    outline: none;
  }
  .field:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .field::placeholder {
    color: var(--label-3);
  }
  .ex {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    padding: 0 var(--sp-4) var(--sp-3);
  }
  .chip {
    min-height: 32px;
    padding: 0 var(--sp-3);
    border: 0;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    cursor: pointer;
    text-align: left;
  }
  .foot {
    margin: var(--sp-2) var(--sp-4) 0;
    color: var(--label-3);
  }
</style>
