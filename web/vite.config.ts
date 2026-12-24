import { defineConfig, loadEnv, type Plugin } from 'vite';

/** Link previews need absolute addresses, and only the deployment knows its own: VITE_SITE_URL=https://example.org/ */
function linkPreview(site: string | undefined): Plugin {
  const root = site?.replace(/\/?$/, '/');
  const meta = (property: string, content: string) => ({ tag: 'meta', attrs: { property, content }, injectTo: 'head' as const });
  return {
    name: 'link-preview',
    transformIndexHtml: () => [meta('og:image', `${root ?? '/'}og.jpg`), ...(root ? [meta('og:url', root)] : [])],
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [linkPreview(loadEnv(mode, import.meta.dirname).VITE_SITE_URL)],
  server: { port: 5173, proxy: { '/api': 'http://localhost:8000' } },
  build: { target: 'es2023', sourcemap: true },
  worker: { format: 'es' },
}));
