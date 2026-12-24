import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Build bench.html as the app is built and serve it on a free local port. */
export async function serve(): Promise<{ origin: string; close: () => Promise<void> }> {
  const outDir = path.join(WEB, 'node_modules', '.cache', 'bench');
  await build({
    root: WEB, configFile: false, logLevel: 'error', publicDir: false, worker: { format: 'es' },
    build: { outDir, emptyOutDir: true, target: 'es2023', chunkSizeWarningLimit: 2000, rollupOptions: { input: path.join(WEB, 'bench.html') } },
  });
  const server = await preview({ root: WEB, configFile: false, logLevel: 'error', build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
  return { origin: server.resolvedUrls!.local[0], close: () => server.close() };
}
