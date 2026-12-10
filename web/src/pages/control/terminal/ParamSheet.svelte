<script lang="ts">
  // Fill in a saved command's `{placeholders}` before it runs. Values are remembered per name on this
  // phone, the preview updates as you type, and a filled command that's dangerous still needs a hold.
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { fillParams, isDangerous, loadParamValues, paramsOf, shellMeta, storeParamValues } from '../term';
  import DangerNote from './DangerNote.svelte';
  import type { ShellKind } from '$lib/types/extras';

  interface Props {
    open?: boolean;
    shell: ShellKind;
    /** the template, e.g. `ping -n 4 {host}` */
    command: string;
    title?: string;
    busy?: boolean;
    onrun: (command: string) => void;
    oninsert: (command: string) => void;
  }
  let { open = $bindable(false), shell, command, title, busy = false, onrun, oninsert }: Props = $props();

  const names = $derived(paramsOf(command));
  let vals = $state<Record<string, string>>({});
  let first = $state<HTMLInputElement>();
  $effect(() => {
    if (!open) return;
    const mem = loadParamValues();
    vals = Object.fromEntries(paramsOf(command).map((n) => [n, mem[n] ?? '']));
    setTimeout(() => first?.focus(), 350);
  });

  const filled = $derived(fillParams(command, vals));
  const complete = $derived(names.every((n) => vals[n]?.trim()));
  const danger = $derived(complete && isDangerous(filled));
  const pretty = (n: string) => n.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const hintFor = (n: string) =>
    /host|server|site|url|domain/i.test(n) ? 'e.g. github.com' : /folder|dir|path/i.test(n) ? (shell === 'wsl' || shell === 'bash' ? 'e.g. ~/dev' : 'e.g. C:\\Users\\tobin\\Downloads') : /port/i.test(n) ? 'e.g. 8080' : /name|proc/i.test(n) ? 'e.g. chrome' : '';

  function go() {
    if (!complete) return;
    storeParamValues($state.snapshot(vals));
    onrun(filled);
  }
</script>

<Sheet bind:open title={title ?? 'Fill In and Run'} subtitle={shellMeta(shell).name} detents={['auto']}>
  <form
    class="ps"
    onsubmit={(e) => {
      e.preventDefault();
      if (!danger) go();
    }}
  >
    {#each names as n, i (n)}
      <label class="f">
        <span class="l">{pretty(n)}</span>
        {#if i === 0}
          <input bind:this={first} bind:value={vals[n]} placeholder={hintFor(n)} autocapitalize="off" autocomplete="off" spellcheck="false" enterkeyhint={i === names.length - 1 ? 'go' : 'next'} />
        {:else}
          <input bind:value={vals[n]} placeholder={hintFor(n)} autocapitalize="off" autocomplete="off" spellcheck="false" enterkeyhint={i === names.length - 1 ? 'go' : 'next'} />
        {/if}
      </label>
    {/each}
    {#if danger}
      <DangerNote command={filled} {shell} />
    {:else}
      <div class="pv mono selectable" aria-label="Command preview">
        <span class="p">{shellMeta(shell).prompt}</span>
        {#each filled.split(/(\{[A-Za-z][\w-]*\})/) as seg, k (k)}{#if /^\{[A-Za-z][\w-]*\}$/.test(seg)}<span class="hole">{seg}</span>{:else}{seg}{/if}{/each}
      </div>
    {/if}
    <div class="acts">
      {#if danger}
        <HoldButton label="Hold to Run" holdingLabel="Keep holding…" icon="play" tone="bad" full {busy} onconfirm={go} />
      {:else}
        <Button variant="filled" size="lg" icon="play" full haptic="medium" loading={busy} disabled={!complete} onclick={go}>Run</Button>
      {/if}
      <Button variant="plain" full icon="edit" onclick={() => (storeParamValues($state.snapshot(vals)), oninsert(filled))}>Put in Command Field</Button>
    </div>
  </form>
</Sheet>

<style>
  .ps {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
  .f {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .l {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  input {
    height: 48px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    color: var(--label);
    font-family: var(--font-mono);
    /* ≥16px so iOS doesn't zoom on focus */
    font-size: max(16px, var(--fs-body));
    outline: none;
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  input:focus {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  input::placeholder {
    color: var(--label-4);
  }
  .mono {
    font-family: var(--font-mono);
  }
  .pv {
    padding: 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    font-size: var(--fs-footnote);
    line-height: 1.5;
    color: var(--label);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .p {
    margin-right: 6px;
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .hole {
    padding: 0 3px;
    border-radius: 4px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .acts {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
</style>
