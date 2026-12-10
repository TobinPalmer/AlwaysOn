<!--
  Restart suggestion. A *local heuristic* (no AI) over real signals — Windows has a restart pending
  (`power.reboot`, gap; or staged Windows updates from `packages`), memory creeping up since boot
  (`power.mem_trend`, gap; or the slope of /system/history), and uptime — so it uses the restart
  icon, not a sparkle, and says which signal applies. One tap schedules a restart for the next
  4:00 AM, postponed until the user is away (`require_idle_s`); "Not Now" snoozes it for a day.
  "Ask Gemini" streams an optional explanation inline; only that text carries the sparkle.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { ask } from '$lib/core/ai';
  import { haptic } from '$lib/core/haptics';
  import { hm, nextAt, dayWord, relParts, type Signal } from '../power';

  interface Props {
    signals: Signal[];
    uptime_s: number | null;
    idle_s: number | null;
    /** minutes after midnight for the proposed restart */
    at?: number;
    busy?: boolean;
    onaccept: (delay_s: number) => void;
    ondismiss: () => void;
  }
  let { signals, uptime_s, idle_s, at = 240, busy = false, onaccept, ondismiss }: Props = $props();

  const when = $derived(nextAt(at));
  const rel = $derived(relParts(when));
  const lead = $derived(signals.find((s) => s.applies) ?? signals[0]);
  const count = $derived(signals.filter((s) => s.applies).length);

  // ---------------------------------------------------------------- optional Gemini explanation
  let aiText = $state('');
  let aiBusy = $state(false);
  let aiErr = $state(false);
  let ctl: AbortController | null = null;
  async function explain() {
    haptic('light');
    ctl?.abort();
    ctl = new AbortController();
    aiText = '';
    aiErr = false;
    aiBusy = true;
    try {
      const data = { uptime_s, idle_s, proposed: `${hm(at)} ${dayWord(when)}`, signals: signals.map(({ id, applies, title, detail }) => ({ id, applies, title, detail })) };
      for await (const piece of ask('Explain briefly why a restart is suggested, and why at that time.', { topic: 'power', title: 'Restart suggestion', data }, ctl.signal)) aiText += piece;
    } catch {
      if (!ctl?.signal.aborted) aiErr = true;
    } finally {
      aiBusy = false;
    }
  }
  $effect(() => () => ctl?.abort());
  /** "**bold** text" → segments (no HTML injection) */
  const segs = (s: string) => s.split('**').map((t, i) => ({ t, b: i % 2 === 1 }));
</script>

<Card title="Restart Suggested" icon="restart" tint="warn" class="sugg">
  <p class="txt">
    <b>{lead.title}.</b>
    {#if count > 1}Plus {count - 1} more reason{count === 2 ? '' : 's'} below.{/if}
    Restart {#if rel.sep === ' · '}at <b>{rel.time}</b> ({rel.lead}){:else}{rel.lead} at <b>{rel.time}</b>{/if}, once you’re away?
    {#if !aiText && !aiBusy}
      <button type="button" class="why" onclick={explain}><Icon name="sparkle" size={13} stroke={2.2} />Ask Gemini why</button>
    {/if}
  </p>

  <ul class="sig" aria-label="Signals">
    {#each signals as s (s.id)}
      <li class:on={s.applies}>
        <span class="s-ic"><Icon name={s.applies ? s.icon : 'check'} size={14} stroke={2.3} /></span>
        <span class="s-t"><b>{s.title}</b><span>{s.detail}</span></span>
      </li>
    {/each}
  </ul>

  {#if aiText || aiBusy || aiErr}
    <div class="ai" aria-live="polite">
      <span class="ai-h"><Icon name="sparkle" size={13} stroke={2.2} />Gemini</span>
      {#if aiErr}
        <p>Gemini couldn’t answer right now.</p>
      {:else if !aiText}
        <p class="wait"><Spinner size={14} /> Thinking…</p>
      {:else}
        {#each aiText.trim().split(/\n\s*\n/) as para, i (i)}
          <p>{#each segs(para) as s, j (j)}{#if s.b}<b>{s.t}</b>{:else}{s.t}{/if}{/each}</p>
        {/each}
      {/if}
    </div>
  {/if}

  <div class="acts">
    <Button variant="filled" size="sm" icon="clock" loading={busy} onclick={() => onaccept(Math.round((when - Date.now()) / 1000))}>Schedule for {hm(at)}</Button>
    <Button variant="plain" size="sm" onclick={ondismiss}>Not Now</Button>
  </div>
</Card>

<style>
  .txt {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.35;
    color: var(--label-2);
  }
  .txt b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .sig {
    list-style: none;
    margin: var(--sp-3) 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .sig li {
    --c: var(--label-3);
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    min-width: 0;
  }
  .sig li.on {
    --c: var(--warn);
  }
  .s-ic {
    width: 24px;
    height: 24px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 15%, transparent);
  }
  .s-t {
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.3;
  }
  .s-t b {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .sig li:not(.on) .s-t b {
    font-weight: var(--w-regular, 400);
    color: var(--label-2);
  }
  .s-t span {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .ai {
    margin-top: var(--sp-3);
    padding: var(--sp-3);
    border-radius: var(--r-control);
    background: var(--fill-3);
  }
  .ai-h {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .ai p {
    margin: 6px 0 0;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
  }
  .ai p b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .ai .wait {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .acts {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  /* inline sparkle link at the end of the reason sentence */
  .why {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    margin: 0;
    padding: 6px 2px;
    margin-block: -6px;
    border: 0;
    background: none;
    font: inherit;
    font-weight: var(--w-semibold);
    color: var(--accent);
    white-space: nowrap;
    vertical-align: baseline;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .why:active {
    opacity: 0.5;
  }
  .why:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 6px;
  }
  .why :global(svg) {
    align-self: center;
  }
</style>
