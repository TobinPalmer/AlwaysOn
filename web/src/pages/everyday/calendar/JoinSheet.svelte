<!-- "Join on PC" sheet: a quick camera / mic check (snapshot from the PC webcam, mic mute state with
     Unmute, link to the live Camera page), then wake the screen + keep the PC awake and open the
     meeting link on the PC. Secondary: join on this phone. -->
<script lang="ts">
  import type { CalendarEvent } from '$lib/types/extras';
  import type { AudioState } from '$lib/types/desktop';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { untrack } from 'svelte';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { nav } from '$lib/router/router.svelte';
  import { meetingOf, range, until } from '../cal';
  import { joinOnPc } from './model';

  interface Props {
    open: boolean;
    event: CalendarEvent | null;
  }
  let { open = $bindable(), event }: Props = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const audio = topic<AudioState>('audio');
  const mic = $derived(audio.value?.mic_muted);
  const m = $derived(event ? meetingOf(event) : null);

  // ------------------------------------------------ camera check
  let shot = $state<string | null>(null);
  let shotErr = $state(false);
  let shooting = $state(false);
  async function check() {
    if (shooting) return;
    shooting = true;
    shotErr = false;
    try {
      const r = await api.get<Response>('/camera/snapshot', { query: { w: 640 }, raw: true, retries: 0 });
      const b = await r.blob();
      if (shot) URL.revokeObjectURL(shot);
      shot = URL.createObjectURL(b);
      haptic('light');
    } catch {
      shotErr = true;
    } finally {
      shooting = false;
    }
  }
  // a fresh frame every time the sheet opens (an old snapshot labelled "just now" would be a lie)
  $effect(() => {
    if (!open) return;
    untrack(() => {
      shotErr = false;
      if (has('camera')) void check();
    });
  });
  $effect(() => () => {
    if (shot) URL.revokeObjectURL(shot);
  });

  let unmuting = $state(false);
  async function unmute() {
    unmuting = true;
    try {
      await api.post('/audio/mic-mute', { muted: false });
      audio.patch((a) => ({ ...a, mic_muted: false }));
      haptic('success');
    } catch (e) {
      toast.error(e);
    } finally {
      unmuting = false;
    }
  }

  // ------------------------------------------------ join
  let stage = $state(-1); // -1 idle, 0 waking, 1 opening, 2 done
  $effect(() => {
    if (open) stage = -1;
  });
  async function join() {
    if (!event) return;
    try {
      await joinOnPc(event, (i) => (stage = i));
      haptic('success');
      toast.success(`${m?.provider ?? 'Meeting'} is opening on your PC`, { icon: 'screen' });
      setTimeout(() => (open = false), 700);
    } catch (e) {
      stage = -1;
      haptic('error');
      toast.error(e);
    }
  }
  function onPhone() {
    if (!m) return;
    haptic('medium');
    window.open(m.url, '_blank', 'noopener');
    open = false;
  }
  function live() {
    open = false;
    nav.push('camera');
  }
  const starts = $derived(event ? (event.start_ms <= Date.now() ? 'Happening now' : `Starts ${until(event.start_ms, Date.now())}`) : '');
</script>

<Sheet bind:open title="Join on PC" subtitle={event ? `${event.title} · ${range(event)}` : undefined}>
  {#if event && m}
    {#if has('camera')}
      <div class="cam surface">
        {#if shot}
          <img src={shot} alt="What your PC webcam sees right now" />
        {:else if shotErr}
          <div class="cam-msg"><Icon name="camera-off" size={26} /><span>Couldn’t reach the webcam</span></div>
        {:else}
          <div class="cam-msg"><Spinner size={22} /><span>Checking your camera…</span></div>
        {/if}
        <span class="cam-tag">{shot ? 'PC camera · just now' : 'PC camera'}</span>
        <div class="cam-btns">
          <Pressable class="cam-b" label="Check camera again" haptic="tick" disabled={shooting} onclick={check}><Icon name="refresh" size={17} /></Pressable>
          <Pressable class="cam-b wide" label="Live preview" haptic="light" onclick={live}><Icon name="video" size={17} /><span>Live preview</span></Pressable>
        </div>
      </div>
    {/if}
    <ListGroup header="Before you join" footer={starts}>
      {#if has('camera')}
        <ListRow title="Camera" subtitle={shot ? 'Looks good — framing shown above' : shotErr ? 'Not available' : 'Checking…'} icon="camera" iconTint={shot ? 'good' : shotErr ? 'warn' : 'neutral'} />
      {/if}
      {#if mic != null}
        <ListRow title="Microphone" subtitle={mic ? 'Muted on the PC' : 'On'} icon={mic ? 'mic-off' : 'mic'} iconTint={mic ? 'warn' : 'good'}>
          {#snippet accessory()}
            {#if mic}<Button size="sm" variant="tinted" loading={unmuting} onclick={unmute}>Unmute</Button>{/if}
          {/snippet}
        </ListRow>
      {/if}
      <ListRow title="Wake the screen" subtitle="Keeps your PC awake until the call ends" icon="screen" iconTint={stage > 0 ? 'good' : 'accent'}>
        {#snippet accessory()}{@render mark(0)}{/snippet}
      </ListRow>
      <ListRow title="Open {m.provider} on your PC" subtitle={m.url.replace(/^https?:\/\//, '').slice(0, 40)} icon="external" iconTint={stage > 1 ? 'good' : 'accent'}>
        {#snippet accessory()}{@render mark(1)}{/snippet}
      </ListRow>
    </ListGroup>
  {/if}
  {#snippet footer()}
    <div class="btns">
      <Button full size="lg" icon={stage === 2 ? 'check' : 'screen'} loading={stage === 0 || stage === 1} disabled={!m} onclick={join}>{stage === 2 ? 'Opened on PC' : 'Join on PC'}</Button>
      <Button full variant="gray" icon="phone" disabled={!m} onclick={onPhone}>Join on This iPhone</Button>
    </div>
  {/snippet}
</Sheet>

{#snippet mark(i: number)}
  {#if stage === i}
    <Spinner size={18} />
  {:else if stage > i}
    <span class="ok"><Icon name="check-circle" size={20} stroke={2.2} /></span>
  {/if}
{/snippet}

<style>
  .cam {
    position: relative;
    aspect-ratio: 16 / 9;
    border-radius: var(--r-card);
    overflow: hidden;
    margin-bottom: 18px;
    background: #111;
  }
  .cam img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    animation: fade var(--dur-fade, 0.25s) var(--ease-out);
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  .cam-msg {
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 8px;
    color: rgba(255, 255, 255, 0.7);
    font-size: var(--fs-footnote);
  }
  .cam-tag {
    position: absolute;
    left: 10px;
    top: 10px;
    padding: 3px 8px;
    border-radius: 8px;
    background: rgba(0, 0, 0, 0.45);
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
  }
  .cam-btns {
    position: absolute;
    right: 10px;
    bottom: 10px;
    display: flex;
    gap: 8px;
  }
  .cam-btns :global(.cam-b) {
    display: inline-flex !important;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 40px;
    height: 40px;
    padding: 0 12px;
    border-radius: 20px;
    background: rgba(0, 0, 0, 0.5);
    color: #fff;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
  }
  .ok {
    display: grid;
    color: var(--good);
  }
  .btns {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
</style>
