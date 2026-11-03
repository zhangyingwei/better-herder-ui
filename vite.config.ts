import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolveRuntimeConfig } from './server/runtime-config';

// The dev proxy must follow the same port as the API server. It always speaks
// HTTPS: the server generates a local certificate on first start, so the pair
// may not exist on disk yet when Vite resolves this config.
const runtime = resolveRuntimeConfig();
const target = `https://127.0.0.1:${runtime.port}`;

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    proxy: { '/api': { target, ws: true, secure: false } },
  },
  build: { outDir: 'dist' },
});
