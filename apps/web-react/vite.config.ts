import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listScreens } from './scripts/screens.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));

// Multi-page app: every screens/<name>/index.html is an entry and is emitted to dist/screens/<name>/index.html,
// i.e. the same URL as the legacy screen (/screens/<name>/).
export default defineConfig(({ command }) => ({
  root,
  base: '/',
  appType: 'mpa',
  plugins: [react()],
  server: {
    port: 5173,
    // shared design tokens live in apps/web/assets/css
    fs: { allow: [join(root, '../..')] },
    // the page shell (legacy CSS/JS, translations, service worker) comes from the Express server
    proxy: Object.fromEntries(['/api', '/assets', '/i18n', '/sw.js'].map((p) => [p, 'http://localhost:3000']))
  },
  build: {
    outDir: 'dist',
    // /assets/ belongs to the legacy shell (apps/web/assets); React bundles go elsewhere
    assetsDir: 'react-assets',
    emptyOutDir: true,
    sourcemap: false, // the build is served publicly; source maps would publish the whole source
    rollupOptions: {
      input: Object.fromEntries(
        listScreens(root, { includeSandbox: command === 'serve' }).map((name) => [name, join(root, 'screens', name, 'index.html')])
      )
    }
  },
  test: { include: ['tests/**/*.test.ts'] }
}));
