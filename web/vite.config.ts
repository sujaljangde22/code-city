import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { defineConfig, loadEnv, type Plugin } from 'vite';

/** Link previews need absolute addresses, and only the deployment knows its own: VITE_SITE_URL=https://example.org/ */
function linkPreview(site: string | undefined): Plugin {
  const root = site ? site.replace(/\/?$/, '/') : undefined;
  const meta = (property: string, content: string) => ({ tag: 'meta', attrs: { property, content }, injectTo: 'head' as const });
  return {
    name: 'link-preview',
    transformIndexHtml: () => [meta('og:image', `${root ?? '/'}og.jpg`), ...(root ? [meta('og:url', root)] : [])],
  };
}

/** Many static hosts do not compress `.bin` files, so the build for them stores the cities compressed; the page unpacks them. */
function packCities(): Plugin {
  let out = '';
  return {
    name: 'pack-cities',
    apply: 'build',
    configResolved: ({ root, build }) => void (out = path.resolve(root, build.outDir, 'cities')),
    // After the copy of `public`, which is what puts the cities there.
    writeBundle() {
      for (const name of readdirSync(out).filter((file) => file.endsWith('.bin'))) {
        const file = path.join(out, name);
        writeFileSync(file, gzipSync(readFileSync(file), { level: 9 }));
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const { VITE_SITE_URL, VITE_STATIC } = loadEnv(mode, import.meta.dirname);
  return {
    plugins: [linkPreview(VITE_SITE_URL), ...(VITE_STATIC === 'true' ? [packCities()] : [])],
    server: { port: 5173, proxy: { '/api': 'http://localhost:8000' } },
    build: { target: 'es2023', sourcemap: true },
    worker: { format: 'es' },
  };
});
