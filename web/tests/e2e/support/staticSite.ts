import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const WEB = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Builds the site and serves only its files, with no API behind it. `forStaticHost` is the build that knows this.
 * The other one has to find out, and hosts differ in what they do with unknown addresses: some answer 404, some
 * send the start page.
 */
export async function serveStatic(
  { forStaticHost, unknown }: { forStaticHost: boolean; unknown: '404' | 'start page' },
  id: number,
): Promise<{ origin: string; close: () => Promise<void> }> {
  const outDir = path.join(WEB, 'node_modules', '.cache', `e2e-static-${id}`);
  process.env.VITE_STATIC = String(forStaticHost);
  await build({ root: WEB, logLevel: 'error', build: { outDir, emptyOutDir: true } });
  const server = await preview({
    root: WEB,
    configFile: false,
    logLevel: 'error',
    appType: unknown === '404' ? 'mpa' : 'spa',
    build: { outDir },
    preview: { host: '127.0.0.1', port: 0 },
  });
  return { origin: server.resolvedUrls!.local[0], close: () => server.close() };
}
