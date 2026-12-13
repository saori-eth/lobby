import { defineConfig } from 'vite';

// The dev server listens on loopback only. devhub puts it on the tailnet over HTTPS, so any host
// name must be accepted here.
export default defineConfig({
  server: { host: '127.0.0.1', port: Number(process.env.MV_DEV_WEB_PORT ?? 7701), strictPort: true, allowedHosts: true },
  build: { target: 'es2022' },
});
