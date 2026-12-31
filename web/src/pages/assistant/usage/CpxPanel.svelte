<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import CpxLogin from './CpxLogin.svelte';
  import { operations, run, type Account, type Action, type Fields, type Operation, type Overview, type Progress, type Report } from './cpx';

  let { refresh, disabled, linux }: { refresh: () => void; disabled: boolean; linux:boolean } = $props();
  const tabs = {accounts:'Accounts',vault:'Vault',proxy:'Proxy'};
  type Tab = keyof typeof tabs;
  type Page = Tab|'new'|'edit'|'account'|'confirm'|'result'|'directory'|'test';
  const titles = { ...tabs, new:'Add account', edit:'Edit login', account:'Account details', confirm:'Confirm', result:'CPX', directory:'Shared directory',test:'Test sign-in' };
  const modes = [
    ['device','Device sign-in','Approve a code here, then sync shared logins.'],
    ['saved','Use saved login','Sign in with KeePass in the background.'],
    ['visible','Show browser','Complete prompts in Chromium on the computer.'],
    ['browser','Get sign-in link','Open the link on the computer running CPX.'],
  ];
  const vaultActions:Operation[]=['sync_vault','unlock','check','forget','password','key','pair','open'];
  const proxyActions:Operation[]=['probe','refresh','fix','force','models','repair_auth','failover'];
  let open = $state(false);
  let page = $state<Page>('accounts');
  let tab = $state<Tab>('accounts');
  let previous = $state<Page>('accounts');
  let op = $state<Operation>('sync_vault');
  let data = $state<Overview>();
  let selected = $state<Account>();
  let email = $state('');
  let search = $state('');
  let filter = $state('Enabled');
  let master = $state(''), newPassword = $state(''), repeat = $state(''), publicKey = $state(''), answer = $state('');
  let message = $state(''), error = $state(''), copied = $state('');
  let report = $state<Report>();
  let pending = $state<Action>();
  let progress = $state<Progress>();
  let steps = $state<Progress[]>([]);
  let saved = $state(false);
  let host = $state<HTMLDivElement>();
  let job:ReturnType<typeof run>|undefined;
  let events = $state<string[]>([]);
  const accounts = $derived(data?.accounts ?? []);
  const main = $derived(accounts.filter(a=>a.provider==='codex'&&!a.disabled).sort((a,b)=>b.priority-a.priority)[0]);
  const isError = (status:string) => /HTTP|failed|Unavailable|Sign in/i.test(status);
  const match = (s:string) => s.toLowerCase().includes(search.trim().toLowerCase());
  const rows = $derived(accounts.filter(a=>match(a.email+' '+a.provider) &&
      (filter==='All' || (filter==='Disabled' ? a.disabled : filter==='Issues' ? isError(a.status) : !a.disabled))));
  const health = $derived(data?.health);
  const max = $derived(Math.max(1,...(data?.traffic ?? []).map(t=>t.success+t.failed)));
  const signing = $derived(pending==='login'||pending==='add');
  const title = $derived(signing?'Connect account':page==='confirm'?operations[op][0]:page==='result'? 'CPX result':tabs[page as Tab]?'CPX':titles[page]);
  const when = (s?:string)=>s && Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString() : 'Unknown';
  const reset = (s:number|null) => s==null?'':s>=86400?`${Math.floor(s/86400)}d ${Math.floor(s%86400/3600)}h`:s>=3600?`${Math.floor(s/3600)}h ${Math.floor(s%3600/60)}m`:`${Math.ceil(s/60)}m`;

  function clear() {master=newPassword=repeat=publicKey=answer=copied='';}
  function go(next:Page){
    if(next!=='result') steps=[];
    page=next;
    clear();
    message=error='';
    void tick().then(()=>host?.parentElement?.scrollTo({top:0}));
  }
  function choose(next:Tab) {
    tab=next;
    search='';
    go(next);
    if(!data) void execute('overview');
  }
  export function show(next:Tab|'new'|'sync_vault'='accounts',handle?:string|null){
    open=true;
    tab=next==='sync_vault'?'vault':next==='proxy'?'proxy':'accounts';
    filter='Enabled'; search=''; selected=undefined; email='';
    if(next==='sync_vault'){ previous='vault';op=next;go('confirm'); }
    else {
      go(next);
      if(next!=='new') void execute('overview', {handle:handle??undefined});
    }
  }
  function close(){
    job?.close(); job=undefined; pending=undefined; progress=undefined;
    data=report=selected=undefined;
    events=[];steps=[];email=search=message=error=''; clear();
    refresh();
  }
  onDestroy(()=>job?.close());

  function detail(address:string,a?:Account){
    email=address;
    selected=a;
    go('account');
  }
  function confirm(action:Operation){
    previous=page;
    op=action;
    go('confirm');
  }
  function back(){
    if(page==='edit') go('account');
    else if(page==='confirm' && previous==='account') go('account');
    else choose(tab);
  }
  function submit(){
    void execute(op,{account:selected?.id,email,disabled:selected?.disabled,master,
      new_password:newPassword,repeat,public_key:publicKey.trim(),confirm:op==='delete'?email:undefined});
  }
  function login(mode:string){
    void execute('login',{mode,email:mode.startsWith('local')?'':email,account:page==='account'?selected?.id:undefined});
  }
  function respond(event:string){
    job?.send(event,answer); answer='';
    if(progress) progress={progress:'Waiting for CPX…'};
  }
  function stop(){
    job?.close();job=undefined; pending=undefined;progress=undefined;
    clear();
    go('result');
    message=saved?'Login saved. Sign-in cancelled.':'Sign-in cancelled. Check any changes already saved.';
    data=undefined;
  }
  async function execute(action:Action, fields:Fields={}){
    if(pending) return;
    pending=action;progress=undefined;message=error='';steps=[];saved=false;report=undefined;
    clear();
    const current=job=run(action,fields,v=>{
      if(job!==current)return;
      progress=v;
      if(v.saved)saved=true;
      if(v.step!=null)steps[v.step]=v;
    });
    try{
      const res=await current.result;
      if(job!==current)return;
      if(res.accounts){
        if(action==='check'&&data){
          for(const a of res.accounts){
            const prev=data.accounts.find(x=>x.id===a.id);
            if(prev)Object.assign(a,{windows:prev.windows,status:prev.status,credits:prev.credits});
          }
        }
        data=res as Overview;
        if(fields.handle){
          const a=accounts.find(a=>a.match);
          if(a)detail(a.email,a);
          else error='This account changed. Select the correct email to reconnect.';
        }else if(page==='confirm')go(tab);
      }else if(action==='settings'&&data){
        data.retry=fields.retry===true;
      }else if(action==='priority'&&selected){
        selected.priority+=Number(fields.delta);
        if(data) data.accounts=data.accounts.map(a=>a.id===selected?.id?{...a,priority:selected.priority}:a).sort((a,b)=>b.priority-a.priority);
      }else{
        report=res;
        if(action!=='directory' && action!=='key' && action!=='probe') data=undefined;
        go(res.directory?'directory':'result');
      }
      message=res.message??'';
      if(message)events=[message,...events].slice(0,12);
    }catch(e){
      if(job!==current)return;
      if(action==='add'||action==='save'||action==='login'){go('result');data=undefined;}
      error=e instanceof Error?e.message:'Could not complete the operation.';
      events=[error,...events].slice(0,12);
    }finally{
      if(job===current){job=undefined;pending=undefined;progress=undefined;}
    }
  }
  async function copy(value:string) {
    try{await navigator.clipboard.writeText(value);copied=value;}catch{error='Select and copy the text manually.';}
  }
</script>

<div class="actions">
  <Button full size="sm" icon="refresh" variant="tinted" label="Sync vault" {disabled} onclick={() => show('sync_vault')} />
  <Button full size="sm" icon="plus" variant="tinted" label="Add account" {disabled} onclick={() => show('new')} />
  <Button full size="sm" variant="gray" label="Accounts" {disabled} onclick={() => show('accounts')} />
  <Button full size="sm" variant="gray" icon="settings" label="CPX tools" {disabled} onclick={() => show('proxy')} />
</div>

{#snippet row(label:string,fn:()=>void,info='')}
  <button class="row" onclick={fn}><span>{label}{#if info}<small>{info}</small>{/if}</span><Icon name="chevron-right" size={16}/></button>
{/snippet}
{#snippet meters(a:Account)}
  {#if a.windows.length}
    <div class="meters">
      {#each a.windows as w}
        <div>
          <small>{w.label} · {Math.round(w.left)}% left</small>
          <div class="meter"><i class:low={w.left<15} style:width="{Math.max(0,Math.min(100,w.left))}%"></i></div>
          {#if w.reset!=null}<small>Resets in {reset(w.reset)}</small>{/if}
        </div>
      {/each}
    </div>
  {/if}
{/snippet}
{#snippet accountRow(address:string,a?:Account,login?:string)}
  <button class="account" onclick={()=>detail(address,a)}>
    <div class="line"><strong>{address || a?.provider}</strong><Icon name="chevron-right" size={16}/></div>
    <div class="line">
      <small>{a && main?.id===a.id?'Primary · ':''}{a?.plan || a?.provider || 'Codex'}{a?.local?' · Device only':''}{a?' · Priority '+a.priority:''}</small>
      <b class:bad={isError(a?.status??'Sign in')} class:good={a?.status==='Ready'}>{a?.status??'Sign in'}</b>
    </div>
    {#if a}{@render meters(a)}{/if}
    {#if login || a?.provider==='codex'}<small>Vault · {login||a?.login}</small>{/if}
  </button>
{/snippet}
{#snippet copyable(value:string)}
  <div class="copy"><strong>{value}</strong><Button round icon="copy" size="sm" variant="gray" label="Copy" onclick={()=>copy(value)} /></div>
  {#if copied===value}<small>Copied</small>{/if}
{/snippet}

<Sheet bind:open {title} detents={['large']} onclose={close}>
  {#snippet leading()}
    {#if !pending && !tabs[page as Tab]}<Button size="sm" variant="plain" icon="chevron-left" label="Back" onclick={back}/>{/if}
  {/snippet}
  <div class="cpx" bind:this={host}>
    {#if tabs[page as Tab] && !signing}
      <nav>{#each Object.entries(tabs) as [key,label]}
        <button class:active={key===tab} disabled={!!pending} onclick={()=>choose(key as Tab)}>{label}</button>
      {/each}</nav>
    {/if}
    {#if error}<p role="alert" class="bad">{error}</p>{/if}
    {#if message}<p role="status" class:bad={report?.ok===false}>{message}</p>{/if}
    {#if steps.length}
      <div class="surface box">{#each steps as step}
        {#if step}<div class="line"><span>{step.progress}</span><b class:bad={step.state==='Error'}>{step.state} {step.ms!=null?step.ms+' ms':''}</b></div>{/if}
      {/each}</div>
    {/if}
    {#if pending}
      <div class="working" role="status"><Spinner size={20}/>{progress?.progress || (pending==='overview'?'Checking accounts and live quotas…':signing?'Starting sign-in…':operations[pending as Operation]?.[0]??'Updating CPX…')}</div>
      {#if signing}
        {#if saved}<small>The login is saved in KeePass.</small>{/if}
        {#if progress?.code}
          {@render copyable(progress.code)}
          <a class="link" href="https://auth.openai.com/codex/device" target="_blank" rel="noreferrer">Sign in at OpenAI</a>
          <p>Use the same email and return here to finish. Only approve a code you requested.</p>
        {:else if progress?.url}
          {@render copyable(progress.url)}
        {:else if progress?.prompt==='phone'}
          <label>Phone number<input type="tel" autocomplete="off" bind:value={answer} placeholder="+1 …" /></label>
          <p>Use +1 for a text message. Other country codes use WhatsApp.</p>
          <Button full label="Send code" disabled={!answer} onclick={()=>respond('phone')}/>
        {:else if progress?.prompt==='code'}
          <label>Verification code<input inputmode="numeric" autocomplete="one-time-code" maxlength="6" bind:value={answer}/></label>
          <Button full label="Verify" disabled={!/^\d{6}$/.test(answer)} onclick={()=>respond('code')} />
          <div class="actions"><Button variant="gray" label="Resend" onclick={()=>respond('resend')}/><Button variant="gray" label="New number" onclick={()=>respond('change')}/></div>
        {/if}
        <Button variant="plain" label="Cancel sign-in" onclick={stop} />
      {/if}
    {:else if page==='new' || page==='edit'}
      <CpxLogin editing={page==='edit'} {email} submit={execute}/>
      {#if page==='new'}
        <h3>Without KeePass</h3>
        <div class="surface">
          {@render row('Add with a device code',()=>login('local_device'),'Approve on this phone. The account stays on this computer.')}
          {@render row('Add using Chromium',()=>login('local'),'Sign in on the computer without sharing this login.')}
        </div>
      {/if}
    {:else if page==='confirm'}
      {#if previous==='account'}<strong>{email}</strong>{/if}
      <p>{operations[op][1]}</p>
      {#if ['unlock','check','password','delete'].includes(op)}
        <label>Vault master password<input type="password" autocomplete="off" placeholder={['check','delete'].includes(op)?'Use saved password':''} bind:value={master}/></label>
      {/if}
      {#if op==='password'}
        <label>New password<input type="password" autocomplete="new-password" bind:value={newPassword}/></label>
        <label>Confirm new password<input type="password" autocomplete="new-password" bind:value={repeat}/></label>
      {:else if op==='pair'}
        <label>Public age key<input placeholder="age1…" bind:value={publicKey} autocapitalize="off" spellcheck="false"/></label>
      {/if}
      <Button full variant={op==='delete'||op==='force'?'destructive':'filled'} label={op==='toggle'?(selected?.disabled?'Enable account':'Disable account'):operations[op][0]}
        disabled={(op==='pair'&&!/^age1[a-z0-9]{58}$/.test(publicKey.trim()))||(op==='unlock'&&!master)||(op==='password'&&(!master||!newPassword||newPassword!==repeat))} onclick={submit}/>
    {:else if page==='result'}
      {#if report?.key}{@render copyable(report.key)}{/if}
      {#if report?.served}<small>Served by {report.served}</small>{/if}
      <Button full label="View accounts" onclick={()=>choose('accounts')}/>
      <Button full variant="tinted" label="View vault" onclick={()=>choose('vault')}/>
    {:else if page==='test'}
      <p>Approve a device code to check sign-in. CPX discards the test credentials.</p>
      <label>Expected email (optional)<input type="email" bind:value={email}/></label>
      <Button label="Start test" onclick={()=>login('test')}/>
    {:else if page==='directory'}
      <div class="surface">
        {#each report?.directory??[] as d}
          {@render row(d.email,()=>detail(d.email,accounts.find(a=>a.email===d.email)),d.provider+' · '+(d.connected?'Connected':'Sign-in needed'))}
        {:else}<p class="box">No shared accounts yet.</p>{/each}
      </div>
    {:else if page==='account'}
      <div class="surface box">
        {@render copyable(email)}
        {#if selected}
          <div class="line"><span>{selected.plan||selected.provider}</span><b class:bad={isError(selected.status)}>{selected.status}</b></div>
          {@render meters(selected)}
          <small>{selected.success} successful · {selected.failed} failed · {selected.credits} reset credits</small>
          {#if selected.shared}<small class="bad">This session is shared with a T3 profile. Sign in again to separate it.</small>{/if}
          {#if selected.refreshed}<small>Last refresh {when(selected.refreshed)}</small>{/if}
          {#if selected.expires}<small>Expires {when(selected.expires)}</small>{/if}
          {#each selected.cooldowns as c}<small>{c.model} · {c.reason} {c.until?'until '+when(c.until):''}</small>{/each}
        {/if}
      </div>
      {#if !selected?.disabled}
        <h3>Reconnect</h3>
        <div class="surface">
          {#if !selected || selected.provider==='codex'}
            {#each modes as [mode,label,hint]}{@render row(label,()=>login(mode),hint)}{/each}
          {/if}
          {#if selected}{@render row('Retry session',()=>confirm('retry'))}{/if}
        </div>
      {/if}
      {#if selected}
        <h3>Routing</h3>
        <div class="surface">
          <div class="line pad"><span>Priority {selected.priority}</span><div class="pair">
            {#each [-10,10] as delta}<button onclick={()=>execute('priority',{account:selected?.id,delta})}>{delta>0?'+10':'−10'}</button>{/each}
          </div></div>
          {#if selected.provider==='codex' && !selected.disabled && selected.id!==main?.id}{@render row('Make primary',()=>confirm('main'))}{/if}
          {#if selected.cooling}{@render row('Clear cooldown',()=>confirm('reset'))}{/if}
          {@render row(selected.disabled?'Enable account':'Disable account',()=>confirm('toggle'))}
        </div>
      {/if}
      {#if !selected || selected.provider==='codex'}
        <h3>KeePass · {selected?.login??data?.entries.find(e=>e.email===email)?.login??'Unknown'}</h3>
        <div class="surface">
          {@render row('Edit login',()=>go('edit'))}
          {@render row('Delete login',()=>confirm('delete'))}
        </div>
      {/if}
    {:else if data && health}
      {#if page==='accounts'}
        <div class="line"><strong>{accounts.filter(a=>a.status==='Ready').length} ready · {accounts.length} total</strong>
          <Button size="sm" variant="plain" label="Add account" icon="plus" onclick={()=>go('new')}/></div>
        <div class="search"><input type="search" aria-label="Find account" placeholder="Find account" bind:value={search}/>
          <select aria-label="Filter accounts" bind:value={filter}>{#each ['Enabled','Issues','Disabled','All'] as label}<option>{label}</option>{/each}</select>
        </div>
        <div class="surface">
          {#each rows as a}{@render accountRow(a.email,a)}{:else}<p class="box">No matching accounts.</p>{/each}
        </div>
        <Button full variant="tinted" label="Scan and retry" onclick={()=>confirm('scan')} />
        <Button full variant="gray" label="Test sign-in" onclick={()=>{email='';go('test');}} />
      {:else if page==='vault'}
        <div class="line"><strong>{data.vault}</strong><small>{data.paired?'Paired':'No peer paired'}</small></div>
        <div class="actions"><Button full variant="tinted" label="Sync vault" onclick={()=>confirm('sync_vault')}/>
          <Button full variant="tinted" label={data.vault==='Unlocked'?'Add account':'Unlock vault'} onclick={()=>data?.vault==='Unlocked'?go('new'):confirm('unlock')}/></div>
        {#if data.entries.length}
          <input type="search" placeholder="Find vault login" aria-label="Find vault login" bind:value={search}/>
          <div class="surface">{#each data.entries.filter(e=>match(e.email)) as e}
            {@render accountRow(e.email, accounts.find(a=>a.provider==='codex'&&a.email.toLowerCase()===e.email.toLowerCase()),e.login)}
          {:else}<p class="box">No matching logins.</p>{/each}</div>
        {/if}
        <h3>Shared directory</h3>
        <div class="surface">{@render row('View directory',()=>execute('directory'))}{@render row('Sync directory',()=>confirm('sync_accounts'))}</div>
        <h3>Vault settings</h3>
        <div class="surface">{#each vaultActions.slice(1) as a}{@render row(operations[a][0],()=>confirm(a))}{/each}</div>
      {:else}
        <div class="surface box">
          <div class="line"><strong>CLIProxyAPI {health.version??''}</strong><b class:good={health.up}>{health.up?'Online':'Offline'}</b></div>
          <small>{health.models} of {health.total} models · {health.strategy} {health.latency!=null?'· '+health.latency+' ms':''}</small>
          <small>T3 Code · {health.t3} models {health.missing_key?'· Key needed':''}</small>
          {#if linux}<small>{health.service} {health.update?'· Update available '+health.latest:''}</small>{/if}
          {#if health.orphaned}<small>{health.orphaned} stale cooldown files</small>{/if}
          {#if data.traffic.length}
            <div class="traffic">{#each data.traffic as t}
              <div title="{t.time} · {t.success} OK · {t.failed} failed"><i style:height="{100*t.failed/max}%"></i><i style:height="{100*t.success/max}%"></i></div>
            {/each}</div>
            <div class="line"><small>{data.traffic[0].time}</small><small>Success / errors</small><small>{data.traffic.at(-1)?.time}</small></div>
          {/if}
        </div>
        <h3>HTTP 401 response</h3>
        <nav>{#each [true,false] as retry}<button class:active={data.retry===retry} onclick={()=>execute('settings',{retry})}>{retry?'Refresh once':'Manual sign-in'}</button>{/each}</nav>
        <h3>Diagnostics and repair</h3>
        <div class="surface">
          {#each proxyActions as a}{@render row(operations[a][0],()=>confirm(a))}{/each}
          {#if linux}{#each ['restart','update','auto_update'] as a}{@render row(operations[a as Operation][0],()=>confirm(a as Operation))}{/each}{/if}
        </div>
        {#if data.limits.length||events.length}
          <h3>Recent activity</h3><div class="surface box">
            {#each events as e}<small>{e}</small>{/each}
            {#each data.limits as limit}<small>{limit.time} · {limit.type}</small>{/each}
          </div>
        {/if}
      {/if}
    {:else}
      <Button full variant="tinted" label="Check again" onclick={()=>execute('overview')}/>
    {/if}
  </div>
</Sheet>

<style>
  .actions { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
  .actions :global(.btn) { min-height:40px; padding-inline:4px; }
  .cpx,.box,.cpx :global(form),.cpx :global(label) { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; overflow-wrap:anywhere; }
  .cpx { padding-bottom:30px; }
  .cpx :global(p),small,h3 { color:var(--label-2); line-height:1.45; font-size:var(--fs-subhead); }
  h3 { margin:6px 0 -6px 10px; }
  small { display:block; font-size:var(--fs-footnote); }
  .line, .row, .pair, .search,.working,.copy { display:flex; gap:9px; align-items:center; justify-content:space-between; }
  .line :global(svg),.row :global(svg) { flex:none; color:var(--label-3); }
  .working { justify-content:center; margin:26px 0; }
  .surface { border-radius:16px; padding-inline:15px; }
  .box,.pad { padding-block:14px; }
  .row,.account { width:100%; text-align:left; min-height:48px; padding:12px 0; }
  .account { display:grid; gap:6px; grid-template-columns:minmax(0,1fr); }
  .surface > button + button,.pad + button { border-top:1px solid var(--separator); }
  .row small { margin-top:3px; }
  .copy strong { user-select:text; -webkit-user-select:text; }
  b { flex:none; font-size:var(--fs-footnote); color:var(--label-2); }
  .cpx .bad { color:var(--bad); }
  .good { color:var(--good); }
  .cpx :global(input:not([type=checkbox])), select, .pair button { background:var(--fill-2); border-radius:11px; min-width:0; padding:12px; font-size:16px; }
  .cpx :global(label) { gap:6px; font-size:var(--fs-subhead); }
  .cpx :global(input:not([type=checkbox])), select { color:var(--label); border:1px solid var(--separator); }
  .search input { flex:1; }
  select { max-width:44%; }
  nav { display:flex; background:var(--fill-2); border-radius:12px; padding:3px; }
  nav button { flex:1; font-size:var(--fs-subhead); min-height:36px; border-radius:9px; }
  nav .active { background:var(--surface); font-weight:var(--w-semibold); box-shadow:0 1px 4px #0002; }
  .pair button { color:var(--accent); }
  .meters { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
  .meter { height:5px; margin:4px 0; background:var(--fill-2); border-radius:6px; overflow:hidden; }
  i { display:block; height:100%; background:var(--good); border-radius:3px; }
  i.low,.traffic i:first-child { background:var(--bad); }
  .traffic { height:68px; display:flex; gap:3px; align-items:end; }
  .traffic div { flex:1; height:100%; display:flex; flex-direction:column; justify-content:end; background:var(--fill-2); border-radius:4px; }
  .link { display:block; text-align:center; border-radius:24px; background:var(--accent); color:var(--on-accent); padding:13px; }
</style>
