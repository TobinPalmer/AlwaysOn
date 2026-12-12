import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const AGENT = process.env.AO_AGENT ?? 'http://localhost:7777';
const pkg = JSON.parse(readFileSync(r('./package.json'), 'utf8')) as { version: string };
// Build metadata distinguishes releases even when the source version stays the same.
const buildVersion = `${pkg.version}+${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

/**
 * Inline the entry stylesheet into index.html (critical CSS = all of the shell's CSS; it is small),
 * so the first paint never waits on a second request.
 */
function inlineEntryCss(): Plugin {
  return {
    name: 'ao-inline-css',
    apply: 'build',
    enforce: 'post',
    generateBundle(_opts, bundle) {
      const html = bundle['index.html'];
      if (!html || html.type !== 'asset') return;
      let source = String(html.source);
      for (const [file, chunk] of Object.entries(bundle)) {
        if (chunk.type !== 'asset' || !file.endsWith('.css')) continue;
        const tag = new RegExp(`<link rel="stylesheet"[^>]*href="/${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`);
        if (!tag.test(source)) continue;
        source = source.replace(tag, () => `<style>${String(chunk.source)}</style>`);
        delete bundle[file];
      }
      html.source = source;
    },
  };
}

/** Emit /sw.js with the precache list + a content version derived from every emitted file. */
function serviceWorker(): Plugin {
  return {
    name: 'ao-sw',
    apply: 'build',
    enforce: 'post',
    generateBundle(_opts, bundle) {
      this.emitFile({ type: 'asset', fileName: 'build-version.txt', source: buildVersion });
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map') && f !== 'index.html');
      const hash = createHash('sha256');
      for (const f of Object.keys(bundle).sort()) {
        const c = bundle[f];
        hash.update(f);
        hash.update(c.type === 'chunk' ? c.code : typeof c.source === 'string' ? c.source : Buffer.from(c.source));
      }
      const precache = files
        .filter((f) => /^assets\/.*\.(js|css|woff2)$/.test(f))
        .map((f) => '/' + f);
      const statics = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/apple-touch-icon.png'];
      const src = readFileSync(r('./src/sw.js'), 'utf8')
        .replace('__VERSION__', hash.digest('hex').slice(0, 12))
        .replace('__PRECACHE__', JSON.stringify([...statics, ...precache]));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: src });
    },
  };
}

export default defineConfig({
  plugins: [svelte(), inlineEntryCss(), serviceWorker()],
  define: { __APP_VERSION__: JSON.stringify(buildVersion) },
  resolve: {
    alias: {
      $lib: r('./src/lib'),
      $pages: r('./src/pages'),
      $widgets: r('./src/widgets'),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: ['safari16', 'chrome111'],
    cssCodeSplit: true,
    modulePreload: { polyfill: false },
    assetsInlineLimit: 2048,
    reportCompressedSize: true,
  },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': { target: AGENT, changeOrigin: true, ws: true },
    },
  },
  preview: {
    host: true,
    port: 4173,
    proxy: {
      '/api': { target: AGENT, changeOrigin: true, ws: true },
    },
  },
});
