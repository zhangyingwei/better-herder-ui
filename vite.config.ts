import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolveRuntimeConfig } from './server/runtime-config';

// The dev proxy must follow the same data/TLS/port configuration as the API
// server; otherwise a custom certificate path or PORT silently proxies to the
// wrong protocol or port and the failure looks like a broken frontend.
const runtime = resolveRuntimeConfig();
const target = `${runtime.tlsRequested ? 'https' : 'http'}://127.0.0.1:${runtime.port}`;

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    proxy: { '/api': { target, ws: true, secure: false } },
  },
  build: { outDir: 'dist' },
});
