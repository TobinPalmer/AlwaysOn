<!--
  Floating status pill shown when the live connection isn't healthy (mounted once in App).
  Hidden while live; appears after a short grace period so blips don't flash.
-->
<script lang="ts">
  import { hub } from '$lib/core/live.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import Spinner from './Spinner.svelte';
  import Icon from './Icon.svelte';

  let show = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const bad = hub.status === 'reconnecting' || hub.status === 'offline';
    clearTimeout(timer);
    if (bad) timer = setTimeout(() => (show = true), 1500);
    else show = false;
    return () => clearTimeout(timer);
  });

  const text = $derived(hub.status === 'offline' ? (navigator.onLine === false ? 'No internet' : 'PC unreachable') : 'Reconnecting');
</script>

{#if show}
  <button
    class="pill"
    class:offline={hub.status === 'offline'}
    aria-live="polite"
    onclick={() => {
      haptic('tick');
      hub.connect(true);
    }}
  >
    {#if hub.status === 'offline'}
      <Icon name="warning" size={14} stroke={2.2} />
    {:else}
      <Spinner size={13} />
    {/if}
    <span>{text}</span>
    {#if hub.status === 'offline'}<span class="retry">Retry</span>{/if}
  </button>
{/if}

<style>
  .pill {
    position: fixed;
    background: var(--surface-2);
    top: calc(var(--safe-top) + 6px);
    left: 50%;
    z-index: var(--z-toast);
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 32px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    box-shadow: var(--shadow-float);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    transform: translateX(-50%);
    animation: pill-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .pill.offline {
    color: var(--warn);
  }
  .retry {
    color: var(--accent);
    padding-left: 7px;
    border-left: 1px solid var(--separator);
  }
  @keyframes pill-in {
    from {
      opacity: 0;
      transform: translate(-50%, calc(-16px * var(--dur-move))) scale(calc(1 - 0.1 * var(--dur-move)));
    }
  }
</style>
