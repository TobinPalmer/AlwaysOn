<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';

  let { name, address, icon, busy, editing = $bindable() }: {
    name: string; address: string; icon: 'coffee' | 'sparkle' | 'moon'; busy: boolean; editing: boolean;
  } = $props();
</script>

  <button type="button" class="summary" aria-expanded={editing} disabled={busy} onclick={e => { if (!editing || e.currentTarget.form?.reportValidity()) editing = !editing; }}>
    <span class="mark"><Icon name={icon} size={24} /></span>
    <span class="identity">
      <strong>{name}</strong>
      <span>{address}</span>
    </span>
    <span class="edit">{editing ? 'Close' : 'Edit'}</span>
  </button>

<style>
  .summary { display:flex; align-items:center; gap:12px; width:100%; padding:14px 0; text-align:left; }
  .identity { display:grid; min-width:0; flex:1; gap:3px; overflow-wrap:anywhere; }
  .identity span { color:var(--label-2); font-size:var(--fs-footnote); }
  .mark { display:grid; place-items:center; width:44px; height:44px; flex:none; border-radius:50%; color:var(--ink); background:color-mix(in srgb, var(--ink) 12%, transparent); }
  .edit { color:var(--ink); font-size:var(--fs-subhead); font-weight:600; }
</style>
