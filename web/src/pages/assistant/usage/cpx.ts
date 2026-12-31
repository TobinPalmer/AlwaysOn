import { api, getTarget, wsUrl } from '$lib/core/api';

export type Entry = { email:string; login:string };
export type Account = Entry & {
  id:string; match:boolean; provider:string; plan:string|null; priority:number; disabled:boolean; local:boolean; shared:boolean;
  status:string; credits:number; success:number; failed:number; cooling:boolean;
  refreshed?:string; expires?:string;
  windows:{label:string; left:number; reset:number|null}[];
  cooldowns:{model:string; reason:string; until?:string}[];
};
export type Directory = {email:string; provider:string; connected:boolean}[];
export type Overview = {
  accounts:Account[]; entries:Entry[]; vault:string; paired:boolean; retry:boolean|null;
  health:{up:boolean; latency:number|null; models:number; total:number; strategy:string; t3:number; missing_key:boolean;
    version:string|null; latest:string|null; update:boolean; service:string; orphaned:number};
  traffic:{time:string; success:number; failed:number}[];
  limits:{time:string; type:string}[];
};
export type Report = Partial<Overview> & {message?:string; key?:string; directory?:Directory; ok?:boolean; served?:string};
export type Progress = {progress:string; code?:string; url?:string; prompt?:string; step?:number; state?:string; ms?:number; saved?:boolean};
export type Fields = Record<string, string|boolean|number|undefined>;
export type Action = keyof typeof operations | 'overview' | 'login' | 'add' | 'save' | 'settings' | 'priority' | 'directory';
export const operations = {
  sync_vault:['Sync vault','Close KeePassXC first. Sync the encrypted vault and reconcile shared sessions. Accounts removed from the vault may also leave this pool.'],
  sync_accounts:['Sync directory','Update the shared directory. On paired computers CPX also reconciles the encrypted vault and shared logins.'],
  unlock:['Unlock vault','CPX can remember the master password on this computer for seven days.'],
  check:['Check saved logins','Check which accounts have a password and authenticator key. This does not verify the login.'],
  forget:['Forget password','Clear the master password saved on this computer.'],
  password:['Change master password','Close KeePassXC on both computers and sync first. CPX changes the local password before uploading.'],
  pair:['Pair computer','Verify the other computer’s public age key. It will be able to download future copies of the encrypted vault.'],
  key:['Show public key','Use the public key to pair this computer with another CPX vault.'],
  open:['Open KeePassXC','Open the vault on the selected computer.'],
  delete:['Delete login','Delete this login from the vault, shared pool and directory. Device-only sessions stay on this computer.'],
  retry:['Retry session','Refresh this login once. A revoked session will need sign-in.'],
  main:['Make primary','Give this account the highest routing priority.'],
  toggle:['Change availability','Disabled accounts are skipped when the proxy routes new requests.'],
  reset:['Clear cooldown','Remove this account’s routing cooldown. Provider limits still apply.'],
  scan:['Scan and retry','Check live quotas and retry eligible failed sessions once using your HTTP 401 setting.'],
  refresh:['Retry failed sessions','Retry non-200 responses and update T3 model catalogs.'],
  fix:['Fix all','Run CPX recovery and a live probe. The probe uses a little quota.'],
  force:['Force recovery','Clear all cooldowns even when quota is exhausted, then run a live probe.'],
  probe:['Run live probe','Send a small request through the proxy to check routing. This uses a little quota.'],
  restart:['Restart proxy','Restart the Linux proxy service. Active requests may be interrupted.'],
  models:['Sync T3 models','Update the configured T3 Code model catalogs.'],
  repair_auth:['Repair T3 authentication','Set the API key header on the local T3 Code provider.'],
  failover:['Enable failover','Retry early overloads with another eligible account.'],
  update:['Update proxy','Install the latest CLIProxyAPI, restart the service and sync models.'],
  auto_update:['Update and fix all','Check for updates and run recovery with a live probe.'],
} as const;
export type Operation = keyof typeof operations;

export function run(action:Action, fields:Fields, progress:(v:Progress)=>void) {
  const target = getTarget();
  const endpoint = new URL(target?.origin || location.origin);
  if (endpoint.protocol !== 'https:' && !['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname)) {
    return {result:Promise.reject<Report>(Error('Connect to this computer over HTTPS to use CPX.')),send:()=>{},close:()=>{}};
  }
  let socket:WebSocket|undefined;
  let cancelled = false;
  const send = (event:string, value='') => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({event,value}));
  };
  const result = api.post<{ticket:string}>('/usage/cpx',{action,gui:true},{retries:0}).then(({ticket}) => {
    if (!ticket || cancelled || getTarget() !== target) throw Error('Reopen CPX on the selected computer.');
    return new Promise<Report>((resolve,reject) => {
      const ws = socket = new WebSocket(wsUrl('/usage/cpx/session',undefined,target));
      ws.onopen = () => {
        if (cancelled || getTarget() !== target) return ws.close();
        ws.send(JSON.stringify({...fields,ticket}));
        fields = {};
      };
      ws.onmessage = ({data}) => {
        if (cancelled) return;
        try {
          const frame = JSON.parse(data);
          if (frame.progress) return progress(frame);
          if (frame.result) resolve(frame.result);
          else reject(Error(frame.error || 'Unexpected CPX response.'));
        } catch { reject(Error('Could not read the CPX response.')); }
        ws.close();
      };
      ws.onclose = () => reject(Error('Connection lost. Check the account before trying again.'));
    });
  });
  return {result,send,close:()=>{cancelled=true;send('cancel');socket?.close();}};
}

export function parseLogin(text:string) {
  const parts = text.split(/\r?\n/).filter(s=>s.trim());
  if (parts.length !== 3) return;
  const labels = /^\s*[•*-]?\s*(email|e-mail|password|pass|2\s*fa|two[ -]factor|totp)(?:\s+(?:secret|key))?\s*[:=]\s*(.+)$/i;
  const matches = parts.map(s=>s.match(labels));
  const data:string[] = [];
  if (matches.every(m=>m)) {
    for (const m of matches) {
      const index = /^e/i.test(m![1]) ? 0 : /^p/i.test(m![1]) ? 1 : 2;
      data[index] = m![2].trim();
    }
  } else if (matches.every(m=>!m)) data.push(...parts);
  if (data[0]?.includes('@') && data[1] && data[2]) return {email:data[0].trim(),password:data[1],seed:data[2]};
}
