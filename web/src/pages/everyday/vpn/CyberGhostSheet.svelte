<script lang="ts">
  import type { CyberGhostConfig, CyberGhostSettings } from '$lib/types/extras';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';

  interface Props {
    open?: boolean;
    onupdated?: () => void;
  }
  let { open = $bindable(false), onupdated }: Props = $props();

  let cfg = $state<CyberGhostConfig | null>(null);
  let loading = $state(false);
  let saving = $state(false);
  let testing = $state(false);
  let err = $state<string | null>(null);
  let testResult = $state<{ ok: boolean; msg: string } | null>(null);

  // form state
  let username = $state('');
  let password = $state('');
  let ovpnContent = $state('');
  let blockIpv6 = $state(true);
  let redirectGateway = $state(true);
  let disableDco = $state(true);
  let openvpnPath = $state('');
  let showOvpnEditor = $state(false);
  let pendingFiles = $state<{ name: string; content: string }[]>([]);

  let ovpnInput = $state<HTMLInputElement>();
  let certInput = $state<HTMLInputElement>();

  function applyConfig(c: CyberGhostConfig) {
    cfg = c;
    username = c.username ?? '';
    password = '';
    ovpnContent = c.ovpn_content ?? '';
    blockIpv6 = c.settings.block_ipv6;
    redirectGateway = c.settings.redirect_gateway;
    disableDco = c.settings.disable_dco;
    openvpnPath = c.settings.openvpn_path ?? '';
    showOvpnEditor = !c.has_ovpn;
    pendingFiles = [];
  }

  async function load() {
    loading = true;
    err = null;
    try {
      applyConfig(await api.get<CyberGhostConfig>('/vpn/cyberghost/config', { timeoutMs: 12000 }));
    } catch (e) {
      err = e instanceof Error ? e.message : 'Couldn’t load CyberGhost settings';
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (open) {
      testResult = null;
      void load();
    }
  });

  async function onPickOvpn(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    ovpnContent = await file.text();
    showOvpnEditor = true;
    haptic('light');
    toast.show(`Loaded ${file.name} — tap Save to apply`, { icon: 'file' });
    (e.currentTarget as HTMLInputElement).value = '';
  }

  async function onPickCerts(e: Event) {
    const list = (e.currentTarget as HTMLInputElement).files;
    if (!list?.length) return;
    const added: { name: string; content: string }[] = [];
    for (const f of Array.from(list)) {
      added.push({ name: f.name, content: await f.text() });
    }
    const byName = new Map(pendingFiles.map((f) => [f.name, f]));
    for (const f of added) byName.set(f.name, f);
    pendingFiles = [...byName.values()];
    haptic('light');
    toast.show(`Staged ${added.length} file${added.length === 1 ? '' : 's'} — tap Save to upload`, { icon: 'upload' });
    (e.currentTarget as HTMLInputElement).value = '';
  }

  async function removeExtraFile(name: string) {
    if (pendingFiles.some((f) => f.name === name)) {
      pendingFiles = pendingFiles.filter((f) => f.name !== name);
      return;
    }
    saving = true;
    try {
      applyConfig(await api.put<CyberGhostConfig>('/vpn/cyberghost/config', { remove_files: [name] }));
      haptic('light');
      onupdated?.();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      saving = false;
    }
  }

  async function save() {
    if (saving) return;
    saving = true;
    testResult = null;
    try {
      const settings: CyberGhostSettings = {
        block_ipv6: blockIpv6,
        redirect_gateway: redirectGateway,
        disable_dco: disableDco,
        openvpn_path: openvpnPath.trim() || null,
      };
      const body: Record<string, unknown> = { settings };
      if (ovpnContent.trim()) body.ovpn_content = ovpnContent;
      if (username.trim() || password.trim()) {
        body.username = username.trim();
        if (password.trim()) body.password = password.trim();
      }
      if (pendingFiles.length) body.files = pendingFiles;
      const next = await api.put<CyberGhostConfig>('/vpn/cyberghost/config', body, { timeoutMs: 20000 });
      applyConfig(next);
      haptic('success');
      toast.success('CyberGhost settings saved');
      onupdated?.();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      saving = false;
    }
  }

  async function testConnection() {
    if (testing || saving) return;
    testing = true;
    testResult = null;
    try {
      const r = await api.post<{ ok: boolean; connected: boolean; wsl_verified: boolean; wsl_error?: string | null }>('/vpn/cyberghost/test', {}, { timeoutMs: 70000 });
      if (r.wsl_verified) {
        testResult = { ok: true, msg: 'CyberGhost connected and WSL IPv4 + IPv6 leak checks passed.' };
        haptic('success');
      } else {
        testResult = { ok: false, msg: r.wsl_error ? `Connected, but WSL check warned: ${r.wsl_error}` : 'Connected, but WSL routing could not be verified.' };
        haptic('warning');
      }
      onupdated?.();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'CyberGhost test failed';
      testResult = { ok: false, msg };
      haptic('error');
    } finally {
      testing = false;
    }
  }

  const profileLine = $derived.by(() => {
    if (!cfg?.has_ovpn) return 'Not added yet';
    const s = cfg.ovpn_summary;
    const parts = [s.remote ? `${s.remote}${s.port ? `:${s.port}` : ''}` : 'Profile saved', s.proto?.toUpperCase()].filter(Boolean);
    return parts.join(' · ');
  });
</script>

<Sheet bind:open title="CyberGhost Settings" subtitle="OpenVPN profile, credentials and tunnel options">
  <div class="cg-sheet">
    {#if loading && !cfg}
      <div class="center"><Spinner size={24} /></div>
    {:else if err && !cfg}
      <ListGroup>
        <ListRow title="Couldn’t Load Settings" subtitle={err} icon="warning" iconTint="bad" value="Retry" onclick={load} chevron={false} />
      </ListGroup>
    {:else if cfg}
      <ListGroup
        header="Status"
        footer={cfg.setup ?? `Stored privately on this PC at ${cfg.data_dir}.`}
      >
        <ListRow
          title={cfg.ready ? 'Ready to Connect' : 'Setup Incomplete'}
          subtitle={cfg.ready ? 'OpenVPN binary, profile and credentials are in place' : (cfg.setup ?? 'Finish the items below')}
          icon={cfg.ready ? 'check-circle' : 'warning'}
          iconTint={cfg.ready ? 'good' : 'warn'}
        />
        <ListRow
          title="OpenVPN Client"
          subtitle={cfg.openvpn_detected_path ?? 'Not found — install OpenVPN or CyberGhost 8'}
          value={cfg.openvpn_found ? 'Found' : 'Missing'}
          icon="terminal"
          iconTint={cfg.openvpn_found ? 'good' : 'bad'}
        />
        <ListRow
          title="Profile"
          subtitle={profileLine}
          value={cfg.has_ovpn ? (cfg.ovpn_summary.missing_files.length ? 'Missing files' : 'Saved') : 'Missing'}
          icon="file"
          iconTint={cfg.has_ovpn && !cfg.ovpn_summary.missing_files.length ? 'good' : 'warn'}
        />
        <ListRow
          title="Credentials"
          subtitle={cfg.has_credentials ? `Signed in as ${cfg.username}` : 'From CyberGhost manual OpenVPN config'}
          value={cfg.has_credentials ? 'Saved' : 'Missing'}
          icon="key"
          iconTint={cfg.has_credentials ? 'good' : 'warn'}
        />
      </ListGroup>

      <ListGroup header="Manual OpenVPN Credentials" footer="Use the manual OpenVPN username and password generated in your CyberGhost account (not your CyberGhost app email).">
        <div class="field-row">
          <label class="flbl" for="cg-user">Username</label>
          <input id="cg-user" class="fin" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Manual OpenVPN username" bind:value={username} />
        </div>
        <div class="field-row">
          <label class="flbl" for="cg-pass">Password</label>
          <input id="cg-pass" class="fin" type="password" autocomplete="new-password" placeholder={cfg.has_password ? 'Saved (leave blank to keep)' : 'Manual OpenVPN password'} bind:value={password} />
        </div>
      </ListGroup>

      <ListGroup
        header="OpenVPN Profile (.ovpn)"
        footer={cfg.ovpn_summary.missing_files.length
          ? `Missing referenced files: ${cfg.ovpn_summary.missing_files.join(', ')}. Upload them below or use an inline .ovpn.`
          : 'Import the .ovpn file from your CyberGhost manual configuration or paste its contents.'}
      >
        <ListRow title="Import .ovpn File" subtitle="Choose a downloaded CyberGhost .ovpn file" icon="upload" iconTint="accent" chevron onclick={() => ovpnInput?.click()} />
        <ListRow title={showOvpnEditor ? 'Hide Profile Text' : 'Edit Profile Text'} value={ovpnContent.trim() ? `${ovpnContent.split(/\r?\n/).length} lines` : 'Empty'} icon="edit" iconTint="neutral" chevron onclick={() => (showOvpnEditor = !showOvpnEditor)} />
        {#if showOvpnEditor}
          <div class="ovpn-wrap">
            <textarea class="ovpn-box mono" rows="7" spellcheck="false" placeholder="Paste your cyberghost.ovpn contents here…" bind:value={ovpnContent}></textarea>
          </div>
        {/if}
        <ListRow title="Upload Certificate / Key Files" subtitle="Optional ca.crt, client.crt, client.key if not inline" icon="shield" iconTint="cool" chevron onclick={() => certInput?.click()} />
        {#each [...cfg.extra_files, ...pendingFiles.map((f) => f.name)] as fname (fname)}
          <ListRow title={fname} subtitle={pendingFiles.some((f) => f.name === fname) ? 'Ready to upload on Save' : 'Saved on PC'} icon="file" iconTint="neutral">
            {#snippet accessory()}
              <button class="rm" type="button" aria-label="Remove {fname}" onclick={() => removeExtraFile(fname)}>
                <Icon name="trash" size={16} stroke={2} />
              </button>
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>

      <input bind:this={ovpnInput} type="file" accept=".ovpn,.conf,.txt" hidden onchange={onPickOvpn} />
      <input bind:this={certInput} type="file" multiple accept=".crt,.key,.pem,.ovpn,.txt" hidden onchange={onPickCerts} />

      <ListGroup header="Tunnel Options" footer="IPv6 blocking and full-tunnel gateway routing match CyberGhost’s mining safety check.">
        <ListRow title="Block IPv6 Leaks" subtitle="Drop public IPv6 traffic outside the IPv4 tunnel" icon="lock" iconTint={blockIpv6 ? 'good' : 'neutral'}>
          {#snippet accessory()}<Switch checked={blockIpv6} label="Block IPv6 leaks" onchange={(v) => (blockIpv6 = v)} />{/snippet}
        </ListRow>
        <ListRow title="Route All IPv4 Traffic" subtitle="Send all internet traffic through CyberGhost (def1)" icon="vpn" iconTint={redirectGateway ? 'good' : 'neutral'}>
          {#snippet accessory()}<Switch checked={redirectGateway} label="Route all IPv4 traffic" onchange={(v) => (redirectGateway = v)} />{/snippet}
        </ListRow>
        <ListRow title="Compatibility Mode (No DCO)" subtitle="Recommended when using CyberGhost 8’s bundled OpenVPN" icon="sliders" iconTint="neutral">
          {#snippet accessory()}<Switch checked={disableDco} label="Disable OpenVPN DCO" onchange={(v) => (disableDco = v)} />{/snippet}
        </ListRow>
        <div class="field-row">
          <label class="flbl" for="cg-bin">OpenVPN Path</label>
          <input id="cg-bin" class="fin mono" type="text" autocomplete="off" spellcheck="false" placeholder="Auto-detect OpenVPN / CyberGhost 8" bind:value={openvpnPath} />
        </div>
      </ListGroup>

      {#if testResult}
        <div class="test-box" class:ok={testResult.ok} class:warn={!testResult.ok} role="status">
          <Icon name={testResult.ok ? 'check-circle' : 'warning'} size={18} stroke={2.2} />
          <span>{testResult.msg}</span>
        </div>
      {/if}

      <div class="actions">
        <Button full size="lg" loading={saving} disabled={saving || testing} onclick={save}>Save CyberGhost Settings</Button>
        <Button full size="lg" variant="tinted" icon="shield" loading={testing} disabled={saving || testing || !cfg.ready} onclick={testConnection}>
          {testing ? 'Testing Tunnel & WSL…' : 'Test Connection & WSL Route'}
        </Button>
      </div>
    {/if}
  </div>
</Sheet>

<style>
  .cg-sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
  }
  .center {
    display: grid;
    place-items: center;
    padding: 40px 0;
  }
  .field-row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 48px;
    padding: 8px 16px;
    position: relative;
  }
  .field-row + .field-row::before {
    content: '';
    position: absolute;
    left: 16px;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .flbl {
    flex: 0 0 112px;
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .fin {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    color: var(--label);
    text-align: right;
    font-size: var(--fs-subhead);
    outline: none;
  }
  .fin::placeholder {
    color: var(--label-3);
  }
  .ovpn-wrap {
    padding: 8px 16px 12px;
  }
  .ovpn-box {
    width: 100%;
    padding: 10px 12px;
    border-radius: 12px;
    border: 1px solid var(--separator);
    background: var(--bg-grouped);
    color: var(--label);
    font-size: 12px;
    line-height: 1.4;
    resize: vertical;
    outline: none;
  }
  .rm {
    width: 34px;
    height: 34px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--bad);
  }
  .rm:active {
    background: var(--fill);
  }
  .test-box {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 12px 14px;
    border-radius: 14px;
    font-size: var(--fs-footnote);
    line-height: 1.4;
  }
  .test-box.ok {
    background: var(--good-bg);
    color: var(--good);
  }
  .test-box.warn {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 4px;
  }
</style>
