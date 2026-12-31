export const commands = {
  sync_vault: ['Sync vault', 'Close KeePassXC first. CPX syncs the encrypted vault and shared sessions. Shared logins removed from the vault are also removed from this pool.'],
  swap: ['Reconnect', 'Use ↑ and ↓ to select the right email. Choose Device sign-in to authorize it on this phone.'],
  new: ['Add account', 'Press Enter to add a login to KeePass. Use Tab to move between fields and Enter to review. CPX may open Chromium on the computer.'],
  dashboard: ['CPX dashboard', 'Opening the dashboard syncs the paired vault and retries failed sessions according to your CPX settings.'],
  refresh: ['Retry failed sessions', 'Refresh each non-200 session once and sync T3 models. CPX respects your HTTP 401 setting.'],
  accounts: ['Account directory', 'View shared accounts and which ones still need sign-in here.'],
  sync_accounts: ['Sync directory', 'Update the shared account list. On paired computers this can also sync the vault and remove old shared sessions.'],
  unlock: ['Unlock vault', 'Enter the master password at the prompt. CPX can remember it on this computer for seven days.'],
  forget: ['Forget saved password', 'Clear the CPX master password cache on this computer.'],
  password: ['Change master password', 'Close KeePassXC on both computers and sync first. CPX changes the local password before it attempts to upload.'],
  key: ['Show public key', 'Use this public key to pair another computer.'],
  pair: ['Pair vault', 'Verify the public age key on the other computer. The paired computer can download future copies of the encrypted vault.'],
  open: ['Open KeePassXC', 'Open the local vault on the computer.'],
  test_login: ['Test sign-in', 'Check an OAuth callback without saving the login. Complete browser authorization on the computer.'],
  fix: ['Fix all', 'Run the CPX recovery sequence, including a live probe that can use quota.'],
  force: ['Force recovery', 'Clear all cooldowns, even when quota is exhausted, and run a live probe.'],
  models: ['Sync T3 models', 'Update the configured T3 Code model catalogs.'],
  repair_auth: ['Repair T3 authentication', 'Configure the API key header on the local T3 Code provider.'],
  failover: ['Enable failover', 'Update the proxy configuration to retry eligible accounts on early overload.'],
  update: ['Update proxy', 'Install the latest CLIProxyAPI, restart the service and sync models on Linux or WSL.'],
  auto_update: ['Update and fix all', 'Check for updates, restart if needed and run the full recovery sequence on Linux or WSL.'],
} as const;
export type Action = keyof typeof commands;

export const groups: [string, Action[]][] = [
  ['Accounts', ['dashboard','swap','new','refresh','accounts','sync_accounts','test_login']],
  ['KeePass', ['sync_vault','unlock','forget','password','open','key','pair']],
  ['Proxy and T3 Code', ['fix','models','repair_auth','failover','update','auto_update','force']],
];

export const dashboardKeys = [
  ['Reconnect','a'], ['Show browser','A'], ['Vault / local','V'], ['Scan','r'], ['Check logins','v'],
  ['Edit login','e'], ['Delete login','d'], ['401 settings',','], ['Fix all','f'], ['Probe','p'],
  ['Reset cooldown','c'], ['Sync models','m'], ['Restart','s'], ['Update','u'], ['Help','?'],
];
export const swapKeys = [
  ['Add locally','N'], ['Edit login','V'], ['Refresh','r'],
  ['Codex','1'], ['All','2'], ['Disabled','3'], ['Enable / disable','e'], ['Make main','m'],
  ['Priority +','+'], ['Priority −','-'], ['Sync models','t'], ['Help','?'],
];
export const navigation = [
  ['↑','\x1b[A'], ['↓','\x1b[B'], ['Tab','\t'], ['Esc','\x1b'], ['Enter','\r'],
  ['←','\x1b[D'], ['→','\x1b[C'], ['Space',' '], ['⌫','\x7f'], ['Clear','\x15'],
];
