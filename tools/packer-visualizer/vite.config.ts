// The packer visualizer: a dev tool that runs the real wall layout code in
// the browser and draws what it does (npm run viz:packer). Library albums
// come from a running photo-wall server's API (VIZ_API, default the local
// preview server), so no library data lives in the repo.
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const api = process.env['VIZ_API'] ?? 'http://127.0.0.1:5200';

export default defineConfig({
  root,
  server: {
    host: '0.0.0.0',
    port: Number(process.env['VIZ_PORT'] ?? 5202),
    strictPort: true,
    allowedHosts: ['mmdebian.local', 'mmdebian.mendoza.home'],
    fs: { allow: [repoRoot] },
    proxy: { '/api': api },
  },
});
