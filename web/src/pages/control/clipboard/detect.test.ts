// Self-check for the clipboard classifier (no test runner in this repo).
// Run from web/:  npx tsx src/pages/control/clipboard/detect.test.ts
//   (or, on a Node build with TypeScript support: node --experimental-strip-types <same path>)
// (the import goes through a URL so svelte-check doesn't need `allowImportingTsExtensions`)

const mod = (await import(new URL('./detect.ts', import.meta.url).href)) as typeof import('./detect');
const { findOtp, detect, sensitive, guessCode, jsonStats, jsonSummary, actionsFor } = mod;

let failed = 0;
let passed = 0;
function eq(name: string, got: unknown, want: unknown) {
  if (got === want) passed++;
  else {
    failed++;
    console.error(`✗ ${name}\n    got:  ${JSON.stringify(got)}\n    want: ${JSON.stringify(want)}`);
  }
}

// ---- one-time codes
eq('otp: trailing sentence period', findOtp('Your Microsoft account verification code is 482913. It expires in 10 minutes.'), '482913');
eq('otp: trailing comma', findOtp('Your code is 482913, valid for 5 minutes'), '482913');
eq('otp: trailing colon / dash', findOtp('Login code 482913: do not share') ?? findOtp('Login code 482913 - do not share'), '482913');
eq('otp: end of message with period', findOtp('Use 731045 as your verification code.'), '731045');
eq('otp: G- prefix', findOtp('G-482913 is your Google verification code.'), '482913');
eq('otp: bare spaced', findOtp('482 913'), '482913');
eq('otp: bare dashed', findOtp('482-913'), '482913');
eq('otp: decimal is not a code', findOtp('Your code: the total is 12.482913 BTC'), null);
eq('otp: date-ish is not a code', findOtp('Order code 482913/22 shipped'), null);
eq('otp: decimal after is not a code', findOtp('verification amount 482913.50'), null);
eq('otp: longer number is not a code', findOtp('Your code is 4829131'), null);
eq('otp: no hint word', findOtp('Invoice 482913 is attached.'), null);
eq('otp: two candidates is ambiguous', findOtp('code 482913 or 551200'), null);
eq('detect: otp kind', detect('Your code is 482913. It expires soon.').kind, 'otp');
eq('sensitive: otp with trailing period', sensitive('Your Microsoft account verification code is 482913. It expires in 10 minutes.'), 'otp');

// ---- PowerShell as code
const PS = "Get-PnpDevice -Class Bluetooth | Where-Object Status -eq 'Error' | Format-Table FriendlyName, InstanceId";
eq('ps: mock clip', detect(PS).kind, 'code');
eq('ps: mock clip lang', detect(PS).lang, 'PowerShell');
eq('ps: pipe into Sort-Object', guessCode('Get-Process | Sort-Object CPU -Descending'), 'PowerShell');
eq('ps: pipe into Select-Object', guessCode('Get-Service | Select-Object Name, Status'), 'PowerShell');
eq('ps: ForEach-Object with $_', guessCode('ls *.log | ForEach-Object { Remove-Item $_.FullName }'), 'PowerShell');
eq('ps: $_ alone', guessCode('dir | ? { $_.Length -gt 1MB }'), 'PowerShell');
eq('ps: bare cmdlet', guessCode('Get-NetAdapter'), 'PowerShell');
eq('ps: cmdlet with parameter', guessCode('Restart-Service -Name Spooler -Force'), 'PowerShell');
eq('ps: prose mentioning Set-Top boxes is text', detect('Set-Top boxes are getting cheaper every year.').kind, 'text');
eq('ps: prose mentioning a cmdlet is text', detect('Try running the Get-Help command when you get a chance, it explains everything.').kind, 'text');

// ---- unchanged classifications
eq('url', detect('https://example.com/a?b=1').kind, 'url');
eq('email', detect('maya.lindqvist@northwind.studio').kind, 'email');
eq('json', detect('{"a":1,"b":[2,3]}').kind, 'json');
eq('address', detect('Tartine Bakery\n600 Guerrero St, San Francisco, CA 94110').kind, 'address');
eq('prose', detect("hey — quick recap from today's call: order the ssd before friday").kind, 'text');
eq('rust', detect('pub fn main() -> Result<()> {\n    let mut x = 1;\n    Ok(())\n}').lang, 'Rust');

// ---- JSON shape (key counting)
const MINER = '{"miner":"bzminer","algo":"kheavyhash","pool":"stratum+ssl://kas.2miners.com:16119","wallet":"kaspa:qr0","worker":"desk-4080","intensity":85,"devices":[0],"schedule":{"start":"23:00","end":"07:00"}}';
const mj = detect(MINER).json;
eq('json stats: top-level keys', jsonStats(mj).top, 8);
eq('json stats: total keys incl. nested', jsonStats(mj).keys, 10);
eq('json summary: long', jsonSummary(mj), '8 top-level keys · 10 in total');
eq('json summary: short', jsonSummary(mj, true), '8 keys');
eq('json summary: flat object has no total', jsonSummary({ a: 1 }), '1 top-level key');
eq('json summary: array', jsonSummary([{ a: 1 }, { b: 2, c: 3 }, 4]), 'Array · 3 items');
eq('json stats: keys inside arrays count', jsonStats([{ a: 1 }, { b: 2, c: 3 }]).keys, 3);
eq('json summary: empty object', jsonSummary({}), '0 top-level keys');
eq('json actions: Format first', actionsFor(detect(MINER), 'Spanish', { ai: true, openPc: true }).primary[0].label, 'Format');
eq('json icon is braces', detect(MINER).icon, 'braces');
eq('json Format says it can send back', actionsFor(detect(MINER), 'Spanish', { ai: true, openPc: true }).primary[0].id, 'pretty-json');
eq('email icon is an envelope', detect('maya.lindqvist@northwind.studio').icon, 'mail');
eq('translate label names the language', actionsFor(detect("hey — quick recap from today's call: order the ssd before friday"), 'French', { ai: true, openPc: true }).primary.find((a) => a.id === 'translate')?.label, 'Translate to French');

console.log(`${passed} passed, ${failed} failed`);
if (failed) throw new Error(`${failed} clipboard detect check(s) failed`);

export {};
