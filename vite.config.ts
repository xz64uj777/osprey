import { defineConfig } from 'vite';
export default defineConfig({
  server: { host: '0.0.0.0', port: 3000, allowedHosts: ['dgpixl0zva-3000.agent37.app', 'pv-807c3a117191-agent37-a9a7178d-5da5-404c-a05d-87c6f8a4b57c.freebuff.site'], hmr: process.env.VITE_HMR_CLIENT_PORT ? { clientPort: Number(process.env.VITE_HMR_CLIENT_PORT) } : undefined },
  preview: { host: '0.0.0.0', port: 3000, allowedHosts: ['dgpixl0zva-3000.agent37.app'] }
});
