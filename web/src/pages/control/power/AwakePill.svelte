<!--
  Keep-awake pill for Power's nav bar — a Live-Activity-like countdown that stays visible while you
  scroll ("☀ 1:52:10", or "☀ Until done" for a job / app). Tap scrolls to the Keep Awake card.
  It also says when keep-awake ends: a toast if the page is open, and a system Notification (the
  card asks for permission when a timed keep-awake starts). A real Live Activity / lock-screen
  countdown needs a native shell — platform gap.
-->
<script lang="ts">
  import Pressable from '$lib/ui/Pressable.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { timeOfDay } from '$lib/core/format';
  import { ticker } from './clock.svelte.js';
  import { bigClock, jobPhrase, type KeepAwakeX } from '../power';

  interface Props {
    ka: KeepAwakeX | null;
    show?: boolean;
    onclick: () => void;
  }
  let { ka, show = true, onclick }: Props = $props();

  const timed = $derived(!!(ka?.active && ka.until_ms));
  const clock = ticker(() => timed);
  const left = $derived(ka?.active && ka.until_ms ? Math.max(0, Math.round((ka.until_ms - clock.now) / 1000)) : null);
  const total = $derived(ka?.until_ms && ka.since_ms ? Math.max(1, (ka.until_ms - ka.since_ms) / 1000) : 1);
  const label = $derived(!ka?.active ? '' : left != null ? bigClock(left) : ka.until ? 'Until done' : 'On');

  function notify(title: string, body: string) {
    toast.show(`${title}. ${body}`, { icon: 'moon' });
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState !== 'visible')
        new Notification(title, { body, tag: 'ao-keep-awake', icon: './icons/icon-192.png' });
    } catch {
      /* some browsers only allow notifications from a service worker */
    }
  }

  // timed: fire at until_ms while the page is open
  $effect(() => {
    if (!ka?.active || !ka.until_ms) return;
    const ms = ka.until_ms - Date.now();
    if (ms <= 0 || ms > 2 ** 31 - 1) return;
    const until = ka.until_ms;
    const t = setTimeout(() => notify('Keep Awake ended', `The PC can sleep again (since ${timeOfDay(until)}).`), ms);
    return () => clearTimeout(t);
  });
  // until a job / app: notice the switch from on → off
  const memo: { prev: KeepAwakeX | null } = { prev: null };
  $effect(() => {
    const cur = ka;
    const prev = memo.prev;
    if (prev?.active && prev.until && cur && !cur.active) notify('Keep Awake ended', prev.until.kind === 'job' ? `${jobPhrase(prev.until.title).replace(/^the/, 'The')} finished.` : `${prev.until.title} quit.`);
    memo.prev = cur ? { ...cur } : null;
  });
</script>

{#if show && ka?.active}
  <Pressable class="ao-awake-pill" label="Keep awake {left != null ? `${bigClock(left)} left` : ka.until ? 'until done' : 'on'}. Show Keep Awake" haptic={false} onclick={() => (haptic('light'), onclick())}>
    <Ring value={left != null ? left / total : 1} size={22} stroke={2.5} color="var(--warn)">
      <span class="ic"><Icon name="sun" size={11} stroke={2.6} /></span>
    </Ring>
    <span class="t metric">{label}</span>
  </Pressable>
{/if}

<style>
  :global(.ao-awake-pill) {
    --c: var(--warn);
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 11px 0 4px;
    border-radius: var(--r-pill);
    background: color-mix(in srgb, var(--c) 16%, transparent);
    color: var(--c);
    animation: awake-in 420ms var(--ease-out) backwards;
    flex: none;
  }
  .ic {
    display: grid;
    place-items: center;
  }
  .t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
  }
  @keyframes awake-in {
    from {
      opacity: 0;
      transform: scale(0.6);
    }
  }
  :global([data-motion='reduce']) :global(.ao-awake-pill) {
    animation: none;
  }
</style>
