// temporary: compile-check miner svelte files directly (deleted after use)
import { compile } from 'svelte/compiler';
import { preprocess } from 'svelte/compiler';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const transform = async (c) => ({ code: ts.transpileModule(c, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true } }).outputText });
const files = process.argv.slice(2);
for (const f of files) {
  const t0 = Date.now();
  try {
    const src = readFileSync(f, 'utf8');
    const pre = await preprocess(src, {
      script: async ({ content, attributes }) => (attributes.lang === 'ts' ? { code: (await transform(content, { loader: 'ts', tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } } })).code } : undefined),
    }, { filename: f });
    const r = compile(pre.code, { filename: f, generate: 'client' });
    console.log('OK', f, Date.now() - t0, 'ms', r.warnings.map((w) => `${w.code}@${w.start?.line}: ${w.message}`).join(' | '));
  } catch (e) {
    console.log('ERR', f, Date.now() - t0, 'ms', e.message, e.start?.line);
  }
}
