// Build the OpenAPI contract from the Axum route declarations and the maintained API guide.
// The checked-in policy is reviewed separately. New operations fail closed until classified.
import { readFileSync, writeFileSync, readdirSync, existsSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const read = p => readFileSync(p, 'utf8').replaceAll('\r\n', '\n');
const policy = JSON.parse(read('api-policy.json'));
const { version } = JSON.parse(read('package.json'));
const docs = '../docs/API.md';
if (!existsSync(docs)) {
  // A web-only Vercel checkout uses the checked-in contract.
  if (JSON.parse(read('public/openapi.json')).info.version !== version) throw Error('Stale API contract');
} else generate();
for (const file of ['redoc.standalone.js', 'redoc.standalone.js.LICENSE.txt'])
  copyFileSync('node_modules/redoc/bundles/' + file, 'public/' + file);

function generate() {
  const guide = read(docs).split('\n');
  const files = readdirSync('../crates', { recursive: true }).map(f => f.replaceAll('\\', '/')).filter(f => f.endsWith('.rs') && !f.endsWith('usage/cliproxy.rs')).sort();
  const sources = Object.fromEntries(files.map(f => [f, read('../crates/' + f)]));
  const spec = {
    openapi: '3.0.3',
    info: { title: 'AlwaysOn API', version, description: read('scripts/api-intro.md') },
    servers: [{ url: '/api/v1', description: 'On the selected AlwaysOn agent' }, { url: 'http://127.0.0.1:7777/api/v1', description: 'Loopback' }],
    components: { securitySchemes: {
      token: { type:'http', scheme:'bearer', description:'Scoped token issued in Settings → API Tokens on this computer.' },
      device: { type:'http', scheme:'bearer', description:'Paired device credential. Token administration requires an unrestricted device.' }
    }},
    paths: {}
  };
  const mailSettings = { provider: { type:'string', enum:Object.keys(JSON.parse(read('src/lib/core/mail-providers.json'))) } };
  const seen = new Set();
  const operations = [];
  for (const [file,source] of Object.entries(sources)) {
    for (const [,raw,chain] of source.split('#[cfg(test)]\nmod tests')[0].matchAll(/\.route\(\s*"(\/[^"]+)",\s*(.+?)(?=\.route\(|\n|$)/g)) {
      const handlers = [...chain.matchAll(/(?:route_)?(get|post|delete|patch|put)\(([\w:]+)\)/g)];
      if (!handlers.length) throw Error('Unparsed route ' + raw);
      for (const [,verb,fn] of handlers) {
        const method = verb.toUpperCase(), key = method+' '+raw;
        const path = raw.replace('{*','{');
        const group = path.split('/')[1];
        const ws = path === '/ws' || group === 'stream' || path.endsWith('/stream') || path === '/usage/cpx/session';
        const scope = policy.operations[key];
        const open = ['/health','/pair/request','/pair/confirm'].includes(path);
        if (!scope && !open && !['auth','devices','pair','tokens'].includes(group)) throw Error('Missing scope: '+key);
        if (scope && (open || ['auth','devices','pair','tokens'].includes(group))) throw Error('Reserved operation: '+key);
        if (scope && !policy.scopes[scope]) throw Error('Invalid scope: '+key);
        if (seen.has(key)) throw Error('Duplicate: '+key);
        seen.add(key);
        const notes = guide.find(line => line.startsWith('| ') && line.split('|')[1].includes(ws?'WS':method) && (line.includes('`'+path+'`') || line.includes('`'+path+'?')));
        const detail = notes?.split(/ \| /).slice(2).join(' | ').replace(/\s*\|$/, '').replaceAll('\\|','|') ||
          (ws && guide.find(l=>l.startsWith('| `'+path+'?') || l.startsWith('| `'+path+'`'))?.split(' | ').slice(1).join(' · ')) ||
          guide.find(l=>l.includes('`'+key+' ') || l.startsWith('`'+key+'`')) || '';
        if (!detail) throw Error('Missing documentation: '+key);
        const access = open ? 'Public' : scope ? 'Scope **'+scope+'**' : 'Paired device only';
        const params = [...path.matchAll(/\{(\w+)\}/g)].map(([,name])=>({name,in:'path',required:true,schema:{type:'string'}}));
        const op = {
          tags: [({coffeebean:'Coffee Bean',saltstraw:'Salt & Straw',insomnia:'Insomnia Cookies',shell:'Terminal',tokens:'API tokens',ai:'AI',ws:'Live events'})[group] || group[0].toUpperCase()+group.slice(1)],
          summary: (ws?'WS':method)+' '+path, operationId: verb+path.replace(/[^a-zA-Z0-9]+/g,'_').replace(/_$/,''),
          description: [access+(ws?' · WebSocket upgrade, send Authorization during the handshake.':'')+(group==='relay'?' · Unavailable on macOS.':''), detail].filter(Boolean).join('\n\n'),
          security: open ? [] : scope ? [{token:[]},{device:[]}] : [{device:[]}],
          parameters: params, responses: { [ws?'101':key==='POST /tokens'?'201':'200']:{description:ws?'Switching protocols':'Success'}, default:{description:'See error codes in the introduction.'} }
        };
        if (scope) op['x-scope'] = scope;
        const grant = schema('Grant',sources['alwayson/src/tokens.rs'],sources);
        const responses = {
          'GET /account-defaults': schema('AccountDefaults',source,sources).properties,
          'PUT /account-defaults': schema('AccountDefaults',source,sources).properties,
          'GET /mail/settings': mailSettings,
          'PUT /mail/settings': mailSettings,
          'GET /tokens': {tokens:{type:'array',items:grant}, scopes:{type:'object',additionalProperties:{type:'string'}}},
          'POST /tokens': {token:{type:'string',description:'Save this secret now. It cannot be retrieved again.'},grant},
          'DELETE /tokens/{id}': {ok:{type:'boolean'}},
          'POST /shell/run': {job:{type:'string'},status:{type:'string'},code:{type:'integer',nullable:true},output:{type:'string'},truncated:{type:'boolean'}},
          'GET /info': {name:{type:'string'},hostname:{type:'string'},machine_id:{type:'string'},os:{type:'string'},version:{type:'string'},started:{type:'integer'},caps:{type:'object'},wsl:{type:'object'}},
        };
        if (responses[key]) op.responses[key==='POST /tokens'?'201':'200'].content = {
          'application/json': {schema:{type:'object',properties:responses[key]}}
        };
        const [module,handler] = fn.includes('::') ? fn.split('::') : [null,fn];
        const src = module ? sources[file.replace('.rs','/'+module+'.rs')] || source : source;
        const signature = src.match(new RegExp('fn '+handler+'\\s*\\(([\\s\\S]*?)\\)\\s*(?:->|\\{)'))?.[1] || '';
        for (const [,kind,type] of signature.matchAll(/:\s*(?:Option<)?(?:axum::)?(Json|Query)<([\w:]+)>/g)) {
          const shape = schema(type.split('::').at(-1),src,sources);
          if (kind==='Query') {
            for (const [name,s] of Object.entries(shape.properties || {})) params.push({name,in:'query',required:!!shape.required?.includes(name),schema:s});
          } else {
            if (key==='PUT /mail/settings') shape.properties = mailSettings;
            if (key==='POST /tokens') {
              shape.properties.duration_seconds = {type:'integer',minimum:60,maximum:31536000};
              shape.properties.scopes = {type:'array',minItems:1,items:{type:'string',enum:Object.keys(policy.scopes)}};
              shape.example = {name:'Health dashboard',duration_seconds:86400,scopes:['monitor']};
            }
            if (path==='/shell/run') {
              shape.properties.shell = {type:'string',enum:['bash','powershell','pwsh','cmd','wsl']};
              shape.required = ['command','confirm'];
              shape.properties.confirm = {type:'boolean',enum:[true]};
              shape.example = {command:'whoami',confirm:true,wait:true};
            }
            op.requestBody = {required:!signature.includes('Option<Json<'),content:{'application/json':{schema:shape}}};
          }
        }
        if (signature.includes('Multipart')) op.requestBody = {required:true,content:{'multipart/form-data':{schema:{type:'object',properties:{file:{type:'string',format:'binary'}}}}}};
        operations.push([path,verb,op]);
      }
    }
  }
  for (const k of Object.keys(policy.operations)) if (!seen.has(k)) throw Error('Stale policy: '+k);
  for (const [path,verb,op] of operations.sort((a,b)=>a[0].localeCompare(b[0]))) (spec.paths[path]??={})[verb]=op;
  if (new Set(operations.map(([, ,o])=>o.operationId)).size!==operations.length) throw Error('Duplicate operation ID');
  writeFileSync('public/openapi.json',JSON.stringify(spec,null,2)+'\n');
  console.log('Generated', operations.length, 'operations across',Object.keys(spec.paths).length,'paths');
}

// Provide typed parameters for plain Serde request records. Leave dynamic JSON unconstrained.
function schema(name,source,sources,depth=0) {
  if(depth>3 || name==='Value') return {};
  if (name==='bool') return {type:'boolean'};
  if (/^[iu](8|16|32|64|size)$/.test(name)) return {type:'integer'};
  if (/^f(32|64)$/.test(name)) return {type:'number'};
  if (name==='NaiveDate') return {type:'string',format:'date'};
  if (name==='String') return {type:'string'};
  if (name.startsWith('Vec<')) return {type:'array',items:schema(name.slice(4,-1),source,sources,depth+1)};
  if (!/^\w+$/.test(name)) return {};
  const pattern = new RegExp('struct '+name+'\\s*\\{([^{}]*)\\}');
  const matches = source.match(pattern) || (()=>{const hits=Object.values(sources).map(s=>s.match(pattern)).filter(Boolean);return hits.length===1?hits[0]:null})();
  if (!matches) return {};
  const properties={},required=[];
  const defaults = matches.input.slice(0,matches.index).split('\n').slice(-4).join('\n').includes('#[serde(default)]');
  for(const [,attrs,field,ty] of matches[1].matchAll(/((?:#\[[^\]]+\]\s*)*)(?:pub(?:\(\w+\))?\s+)?(\w+):\s*([\w:<>]+)\s*(?:,|$)/g)) {
    if(attrs.includes('skip')) continue;
    const nested = schema(ty.replace(/^Option<(.+)>$/,'$1'),source,sources,depth+1);
    if(attrs.includes('flatten')) {Object.assign(properties,nested.properties);required.push(...nested.required||[]);continue}
    const key = attrs.match(/rename\s*=\s*"([^"]+)"/)?.[1] || field;
    properties[key]=nested;
    if(!defaults && !attrs.includes('default') && !ty.startsWith('Option<')) required.push(key);
  }
  return {type:'object',properties,...(required.length?{required}:{})};
}
