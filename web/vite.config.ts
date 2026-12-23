import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5173, proxy: { '/api': 'http://localhost:8000' } },
  build: { target: 'es2023', sourcemap: true },
  worker: { format: 'es' },
});
