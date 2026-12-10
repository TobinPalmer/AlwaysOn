<!-- "Join on PC" sheet: a quick camera / mic check (snapshot from the PC webcam, mic mute state with
     Unmute, link to the live Camera page), optional pre-call steps (switch sound to a headset, pause
     mining, pause music), then wake the screen + keep the PC awake and open the meeting link on the PC.
     Each step shows its own progress; optional steps that fail don't stop the join.
     Secondary: join on this phone. -->
<script lang="ts">
  import type { CalendarEvent } from '$lib/types/extras';
  import type { AudioState, MediaState } from '$lib/types/desktop';
  import type { MinerStatus } from '$lib/types/miner';
  import Switch from '$lib/ui/Switch.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { untrack } from 'svelte';
  import { api, wsUrl } from '$lib/core/api';
  import { transport, type SocketLike } from '$lib/core/transport';
  import { topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { meetingOf, range, until } from '../cal';
  import { HEADSET, joinSteps, type JoinStep } from './model';

  interface Props {
    open: boolean;
    event: CalendarEvent | null;
  }
  let { open = $bindable(), event }: Props = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const audio = topic<AudioState>('audio');
  const mic = $derived(audio.value?.mic_muted);
  const m = $derived(event ? meetingOf(event) : null);
  const media = topic<MediaState>('media');
  const miner = topic<MinerStatus>('miner');

  // ------------------------------------------------ optional pre-call steps (only offered when they'd do something)
  const headset = $derived.by(() => {
    const a = audio.value;
    if (!a?.can_switch) return null;
    const d = a.devices.find((x) => HEADSET.test(x.name));
    return d && !d.default ? { id: d.id, name: d.name } : null;
  });
  const minerOn = $derived(has('miner') && miner.value?.state === 'mining');
  const playing = $derived(!!media.value?.playing);
  let useAudio = $state(true);
  let useMiner = $state(true);
  let useMedia = $state(true);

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

  // ------------------------------------------------ mic check: a short listen on /stream/mic for a live input level
  // (level only — nothing is played back on the phone; the PC shows its "mic in use" indicator while it runs)
  let testing = $state(false);
  let level = $state(0);
  let heard = $state(false);
  let micErr = $state(false);
  let sock: SocketLike | null = null;
  let testTimer: ReturnType<typeof setTimeout> | undefined;
  function feed(buf: ArrayBuffer) {
    const s = new Int16Array(buf, 0, buf.byteLength >> 1);
    let sum = 0;
    for (let i = 0; i < s.length; i++) sum += (s[i] / 32768) ** 2;
    const rms = Math.sqrt(sum / Math.max(1, s.length));
    // -60 dB … 0 dB → 0 … 1, fast attack, slow release
    const l = rms < 1e-5 ? 0 : Math.max(0, Math.min(1, (20 * Math.log10(rms) + 60) / 60));
    level = l > level ? l : level * 0.8 + l * 0.2;
    if (l > 0.35 && !heard) {
      heard = true;
      haptic('success');
    }
  }
  function stopTest() {
    clearTimeout(testTimer);
    testing = false;
    level = 0;
    const s = sock;
    sock = null;
    try {
      s?.close();
    } catch {
      /* already closed */
    }
  }
  function testMic() {
    if (testing) return stopTest();
    haptic('light');
    testing = true;
    heard = false;
    micErr = false;
    try {
      const ws = transport().socket(wsUrl('/stream/mic'));
      if ('binaryType' in ws) (ws as unknown as WebSocket).binaryType = 'arraybuffer';
      ws.onmessage = (ev) => {
        if (sock !== ws) return;
        const d = ev.data as unknown;
        if (d instanceof ArrayBuffer) feed(d);
        else if (d instanceof Blob) void d.arrayBuffer().then((b) => sock === ws && feed(b));
      };
      ws.onerror = () => {
        if (sock !== ws) return;
        micErr = true;
        stopTest();
      };
      ws.onclose = () => sock === ws && stopTest();
      sock = ws;
      testTimer = setTimeout(stopTest, 10_000);
    } catch {
      micErr = true;
      stopTest();
    }
  }
  $effect(() => {
    if (!open) untrack(stopTest);
  });
  $effect(() => () => stopTest());
  const micSub = $derived(mic ? 'Muted on the PC' : micErr ? 'Couldn’t listen — try again' : testing ? (heard ? 'Sounds good — you’re coming through' : 'Say something…') : heard ? 'On · heard you just now' : 'On · tap Test to check the level');

  // ------------------------------------------------ join
  type Mark = 'idle' | 'run' | 'ok' | 'fail';
  let marks = $state<Record<string, Mark>>({});
  let joining = $state(false);
  let done = $state(false);
  $effect(() => {
    if (open)
      untrack(() => {
        marks = {};
        joining = false;
        done = false;
      });
  });
  const plan: JoinStep[] = $derived(
    event && m && !m.call
      ? joinSteps(event, { audio: useAudio ? headset : null, miner: useMiner && minerOn, media: useMedia && playing })
      : [],
  );
  async function join() {
    if (!event || joining) return;
    joining = true;
    const steps = plan;
    marks = Object.fromEntries(steps.map((x) => [x.id, 'idle' as Mark]));
    let skipped = 0;
    try {
      for (const st of steps) {
        marks[st.id] = 'run';
        try {
          await st.run();
          marks[st.id] = 'ok';
        } catch (e) {
          marks[st.id] = 'fail';
          if (!st.optional) throw e;
          skipped++;
        }
      }
      done = true;
      haptic(skipped ? 'warning' : 'success');
      toast.success(`${m?.provider ?? 'Meeting'} is opening on your PC${skipped ? ` · ${skipped} step${skipped === 1 ? '' : 's'} skipped` : ''}`, { icon: 'screen' });
      setTimeout(() => (open = false), 900);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      joining = false;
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
        <ListRow title="Microphone" subtitle={micSub} icon={mic ? 'mic-off' : 'mic'} iconTint={mic || micErr ? 'warn' : 'good'}>
          {#snippet accessory()}
            {#if mic}<Button size="sm" variant="tinted" loading={unmuting} onclick={unmute}>Unmute</Button>
            {:else}<Button size="sm" variant={testing ? 'gray' : 'tinted'} onclick={testMic} label={testing ? 'Stop the microphone test' : 'Test the PC microphone'}>{testing ? 'Stop' : 'Test'}</Button>{/if}
          {/snippet}
        </ListRow>
        {#if testing}
          <div class="meter" role="meter" aria-label="PC microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
            {#each { length: 24 } as _, i (i)}
              <i class:on={level * 24 > i} class:hot={i >= 20}></i>
            {/each}
          </div>
        {/if}
      {/if}
    </ListGroup>
    {#if headset || minerOn || playing}
      <ListGroup header="When you join">
        {#if headset}
          <ListRow title="Switch sound to {headset.name}" icon="headphones" iconTint="accent">
            {#snippet accessory()}{#if marks.audio && marks.audio !== 'idle'}{@render mark('audio')}{:else}<Switch checked={useAudio} disabled={joining} label="Switch sound to {headset.name}" onchange={(v) => (useAudio = v)} />{/if}{/snippet}
          </ListRow>
        {/if}
        {#if minerOn}
          <ListRow title="Pause mining" subtitle="Frees the GPU for video · resume from Miner" icon="pickaxe" iconTint="warn">
            {#snippet accessory()}{#if marks.miner && marks.miner !== 'idle'}{@render mark('miner')}{:else}<Switch checked={useMiner} disabled={joining} label="Pause mining" onchange={(v) => (useMiner = v)} />{/if}{/snippet}
          </ListRow>
        {/if}
        {#if playing}
          <ListRow title="Pause {media.value?.app || 'music'}" subtitle={media.value?.title || undefined} icon="pause" iconTint="good">
            {#snippet accessory()}{#if marks.media && marks.media !== 'idle'}{@render mark('media')}{:else}<Switch checked={useMedia} disabled={joining} label="Pause music and video" onchange={(v) => (useMedia = v)} />{/if}{/snippet}
          </ListRow>
        {/if}
      </ListGroup>
    {/if}
    <ListGroup header="Then">
      <ListRow title="Wake the screen" subtitle="Keeps your PC awake until the call ends" icon="screen" iconTint={marks.wake === 'ok' ? 'good' : 'accent'}>
        {#snippet accessory()}{@render mark('wake')}{/snippet}
      </ListRow>
      <ListRow title="Open {m.provider} on your PC" subtitle={m.url.replace(/^https?:\/\//, '').slice(0, 40)} icon="external" iconTint={marks.open === 'ok' ? 'good' : 'accent'}>
        {#snippet accessory()}{@render mark('open')}{/snippet}
      </ListRow>
    </ListGroup>
  {/if}
  {#snippet footer()}
    <div class="btns">
      <Button full size="lg" icon={done ? 'check' : 'screen'} loading={joining} disabled={!m || !plan.length} onclick={join}>{done ? 'Opened on PC' : 'Join on PC'}</Button>
      <Button full variant="gray" icon="phone" disabled={!m} onclick={onPhone}>Join on This iPhone</Button>
    </div>
  {/snippet}
</Sheet>

{#snippet mark(id: string)}
  {#if marks[id] === 'run'}
    <Spinner size={18} />
  {:else if marks[id] === 'ok'}
    <span class="ok"><Icon name="check-circle" size={20} stroke={2.2} /></span>
  {:else if marks[id] === 'fail'}
    <span class="bad" title="Skipped"><Icon name="warning" size={19} stroke={2.2} /></span>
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
  .meter {
    display: flex;
    gap: 3px;
    height: 22px;
    align-items: center;
    padding: 0 16px 12px 60px;
  }
  .meter i {
    flex: 1;
    height: 100%;
    border-radius: 2px;
    background: var(--fill);
    transition: background-color 80ms linear;
  }
  .meter i.on {
    background: var(--good);
  }
  .meter i.on.hot {
    background: var(--warn);
  }
  .ok {
    display: grid;
    color: var(--good);
  }
  .bad {
    display: grid;
    color: var(--warn);
  }
  .btns {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
</style>
