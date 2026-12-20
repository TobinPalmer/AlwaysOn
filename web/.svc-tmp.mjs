import { compile } from 'svelte/compiler';
import { readFileSync } from 'fs';
for (const f of process.argv.slice(2)) {
  try {
    const r = compile(readFileSync(f, 'utf8'), { filename: f, runes: true });
    console.log('OK', f, r.warnings.map(w => w.code + ': ' + w.message + ' @' + w.start?.line).join('\n  '));
  } catch (e) { console.log('ERR', f, e.message, e.start?.line); }
}
