import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listScreens } from './scripts/screens.mjs';
import { cjsShared } from './scripts/cjs-shared.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));

// Multi-page app: every screens/<name>/index.html is an entry and is emitted to dist/screens/<name>/index.html,
// i.e. the same URL as the legacy screen (/screens/<name>/).
export default defineConfig(({ command }) => ({
  root,
  base: '/',
  appType: 'mpa',
  plugins: [cjsShared(), react()],
  resolve: { alias: { '@shared': join(root, '../../packages/shared') } },
  server: {
    port: 5173,
    // shared design tokens live in apps/web/assets/css
    fs: { allow: [join(root, '../..')] },
    proxy: { '/api': 'http://localhost:3000' }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    rollupOptions: {
      input: Object.fromEntries(
        listScreens(root, { includeSandbox: command === 'serve' }).map((name) => [name, join(root, 'screens', name, 'index.html')])
      )
    }
  },
  test: { include: ['tests/**/*.test.ts'] }
}));
