// The packer visualizer: a dev tool that runs the real wall layout code in
// the browser and draws what it does (npm run viz:packer). Library albums
// come from a running photo-wall server's API (VIZ_API, default the local
// preview server), so no library data lives in the repo.
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const api = process.env['VIZ_API'] ?? 'http://127.0.0.1:5200';

export default defineConfig(({ mode }) => ({
  root,
  server: {
    host: '0.0.0.0',
    port: Number(process.env['VIZ_PORT'] ?? 5202),
    strictPort: true,
    // Hostnames besides IPs, from the local .env (as in the app's vite.config.ts).
    allowedHosts: (loadEnv(mode, repoRoot, '')['PHOTO_WALL_ALLOWED_HOSTS'] ?? '')
      .split(',')
      .map((host) => host.trim())
      .filter(Boolean),
    fs: { allow: [repoRoot] },
    proxy: { '/api': api },
  },
}));
