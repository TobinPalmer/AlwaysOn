<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import type { Device } from './device';

  let { device, instances, name, label, choose, disabled = false, fullscreen = false, starting = [], children }: {
    device: Device; instances: Device[]; name: (d: Device) => string; label: string;
    choose: (id: string) => void; disabled?: boolean; fullscreen?: boolean;
    starting?: string[]; children?: Snippet;
  } = $props();
  const state = (d: Device) => starting.includes(d.id) ? 'Starting…' : d.running ? 'Online' : 'Stopped';
</script>

<div class="phone-header" class:fullscreen>
  <div class="picker">
    <span class="device-icon"><Icon name="phone" size={21} /></span>
    <div class="identity">
      <h2>{name(device)}</h2>
      <span class="status" class:online={device.running}>{state(device)}</span>
    </div>
    {#if !fullscreen && instances.length > 1}
      <Icon name="chevron-down" size={15} />
      <select aria-label={label} {disabled} value={device.id} onchange={e => choose(e.currentTarget.value)}>
        {#each instances as d}
          <option value={d.id}>{name(d)} · {state(d)}</option>
        {/each}
      </select>
    {/if}
  </div>
  <div class="buttons">{@render children?.()}</div>
</div>

<style>
  .phone-header, .buttons, .picker, .device-icon, .status { display:flex; align-items:center; }
  .phone-header { flex-wrap:wrap; gap:6px 10px; justify-content:space-between; min-width:0; margin:4px 0 16px; }
  .buttons { flex:none; gap:6px; }
  @media (max-width:440px) { .device-icon { display:none; } }
  .fullscreen { margin:0; }
  .picker { flex:1 1 130px; position:relative; gap:10px; min-height:44px; min-width:0; }
  .device-icon { justify-content:center; flex:none; width:40px; height:40px; background:var(--fill-2); border-radius:13px; color:var(--label); }
  .identity { min-width:0; display:grid; gap:3px; }
  h2 { font-size:var(--fs-headline,var(--fs-body)); font-weight:650; letter-spacing:-.02em; line-height:1.2; margin:0; overflow-wrap:anywhere; }
  .status { gap:5px; font-size:var(--fs-footnote); color:var(--label-2); }
  .status::before { content:''; width:7px; height:7px; border-radius:50%; background:var(--label-3); }
  .online::before { background:var(--good,#23855b); }
  select { position:absolute; inset:0; width:100%; height:100%; opacity:0; cursor:pointer; }
  .picker:focus-within { outline:2px solid var(--accent); outline-offset:3px; border-radius:var(--r-sm); }
</style>
