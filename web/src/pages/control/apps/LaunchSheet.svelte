<!--
  Launch options for one app: command-line arguments (with per-app examples), which monitor to open
  on, and Run as administrator. POST /apps/launch {id, args?, monitor?, admin?}.
-->
<script lang="ts" module>
  export interface LaunchOpts {
    args?: string;
    monitor?: number;
    admin?: boolean;
  }
</script>

<script lang="ts">
  import type { App, GlazeWorkspace } from '$lib/types/desktop';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { haptic } from '$lib/core/haptics';
  import { iconSrc, monitors } from './util';

  interface Props {
    app: App | null;
    spaces: GlazeWorkspace[] | null;
    /** preset when opened from "Open on Monitor 2" / "Run as Administrator" */
    preset?: LaunchOpts;
    onclose: () => void;
    onlaunch: (a: App, o: LaunchOpts) => void;
  }
  let { app, spaces, preset, onclose, onlaunch }: Props = $props();

  const EXAMPLES: Record<string, string[]> = {
    'Google Chrome': ['--incognito', 'https://github.com', '--new-window'],
    'Microsoft Edge': ['--inprivate', 'https://outlook.com'],
    'Visual Studio Code': ['C:\\dev\\alwayson', '--new-window', '--diff a.txt b.txt'],
    Terminal: ['-p "Ubuntu"', '-d C:\\dev', 'wsl htop'],
    Notepad: ['C:\\Users\\tobin\\todo.txt'],
    Steam: ['-bigpicture', 'steam://rungameid/570'],
    'OBS Studio': ['--startstreaming', '--scene "Desk"', '--minimize-to-tray'],
    Discord: ['--start-minimized'],
    Spotify: ['--minimized', 'spotify:playlist:37i9dQZF1DX0XUsuxWHRQd'],
    'File Explorer': ['C:\\Users\\tobin\\Downloads', 'shell:startup'],
  };

  let args = $state('');
  let monitor = $state<string>('cur');
  let admin = $state(false);
  let last = $state<App | null>(null);
  $effect(() => {
    if (!app) return;
    last = app;
    args = preset?.args ?? '';
    monitor = preset?.monitor != null ? String(preset.monitor) : 'cur';
    admin = preset?.admin ?? false;
  });
  const cur = $derived(app ?? last);
  const mons = $derived(monitors(spaces));
  const examples = $derived(cur ? (EXAMPLES[cur.name] ?? []) : []);

  function go() {
    if (!cur) return;
    onlaunch(cur, { args: args.trim() || undefined, monitor: monitor === 'cur' ? undefined : Number(monitor), admin: admin || undefined });
  }
</script>

<Sheet open={!!app} title="Open {cur?.name ?? ''}" {onclose}>
  {#if cur}
    <form
      class="ls"
      onsubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      <div class="hero">
        <img src={iconSrc(cur.icon_url, 128)} alt="" width="64" height="64" />
      </div>
      <ListGroup header="Arguments" footer="Passed to the app exactly as typed, like a shortcut’s Target field.">
        <label class="field">
          <span class="sr-only">Command-line arguments</span>
          <input bind:value={args} placeholder={examples[0] ? `e.g. ${examples[0]}` : 'Optional'} autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" />
        </label>
      </ListGroup>
      {#if examples.length}
        <div class="ex" aria-label="Examples">
          {#each examples as x (x)}
            <Pressable
              class="exp"
              label="Use {x}"
              haptic="select"
              onclick={() => {
                args = x;
              }}>{x}</Pressable
            >
          {/each}
        </div>
      {/if}
      {#if mons.length > 1}
        <ListGroup header="Open On">
          <div class="seg">
            <Segmented
              label="Monitor"
              bind:value={monitor}
              options={[{ value: 'cur', label: 'Current' }, ...mons.map((m) => ({ value: String(m.index), label: `Monitor ${m.index + 1}` }))]}
            />
          </div>
        </ListGroup>
      {/if}
      <ListGroup footer={admin ? 'Windows will ask for permission on the PC (UAC). Someone needs to approve it there.' : undefined}>
        <ListRow title="Run as Administrator" icon="shield" iconTint={admin ? 'warn' : 'neutral'}>
          {#snippet accessory()}<Switch bind:checked={admin} label="Run as administrator" onchange={() => haptic('select')} />{/snippet}
        </ListRow>
      </ListGroup>
      <Button variant="filled" size="lg" full icon="external" onclick={go}>Open {cur.name}</Button>
    </form>
  {/if}
</Sheet>

<style>
  .ls {
    padding-bottom: var(--sp-4);
  }
  .hero {
    display: grid;
    place-items: center;
    padding: var(--sp-2) 0 var(--sp-5);
  }
  .hero img {
    border-radius: 15px;
    box-shadow: var(--shadow-card);
  }
  .field {
    display: flex;
    padding: 0 var(--sp-4);
  }
  .field input {
    flex: 1;
    min-width: 0;
    height: 48px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: var(--fs-subhead);
    outline: none;
  }
  .ex {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: calc(-1 * var(--sp-3)) var(--sp-2) var(--sp-6);
  }
  .ex :global(.exp) {
    display: inline-flex !important;
    align-items: center;
    min-height: 30px;
    padding: 0 10px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-2);
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: var(--fs-caption1);
  }
  .seg {
    padding: 8px;
  }
</style>
