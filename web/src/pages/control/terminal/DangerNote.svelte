<script lang="ts">
  // "Why this needs a hold": the command with its dangerous part highlighted, and one line saying
  // what that part does. Used under the composer, in the confirm sheet and in Fix It steps.
  import Icon from '$lib/ui/Icon.svelte';
  import { dangerInfo, shellMeta } from '../term';
  import type { ShellKind } from '$lib/types/extras';

  interface Props {
    command: string;
    shell?: ShellKind;
    /** also print the command with the token marked (off when the command is already on screen) */
    showCommand?: boolean;
  }
  let { command, shell, showCommand = true }: Props = $props();
  const d = $derived(dangerInfo(command));
</script>

{#if d}
  <div class="dn" role="note">
    {#if showCommand}
      <div class="code mono selectable">
        {#if shell}<span class="p">{shellMeta(shell).prompt}</span>{' '}{/if}{command.slice(0, d.start)}<mark>{command.slice(d.start, d.end)}</mark>{command.slice(d.end)}
      </div>
    {/if}
    <p class="why">
      <Icon name="warning" size={15} />
      <span><code class="mono">{d.token}</code> {d.why}</span>
    </p>
  </div>
{/if}

<style>
  .dn {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .mono {
    font-family: var(--font-mono);
  }
  .code {
    padding: 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    font-size: var(--fs-subhead);
    line-height: 1.5;
    color: var(--label);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 30dvh;
    overflow: auto;
  }
  .p {
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  mark {
    padding: 1px 3px;
    margin: -1px -1px;
    border-radius: 4px;
    background: color-mix(in srgb, var(--bad) 18%, transparent);
    box-shadow: inset 0 -2px 0 var(--bad);
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .why {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
  }
  .why :global(svg) {
    flex: none;
    margin-top: 1px;
    color: var(--bad);
  }
  .why code {
    padding: 1px 5px;
    border-radius: var(--r-xs);
    background: color-mix(in srgb, var(--bad) 14%, transparent);
    color: var(--bad);
    font-size: 0.92em;
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
</style>
