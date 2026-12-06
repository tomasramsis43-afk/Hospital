import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The app is served by the Express server under /next/ (same origin as /screens/*,
// so the sessionStorage token is shared between old and new screens).
export default defineConfig({
  base: '/next/',
  plugins: [react()],
  server: {
    port: 5173,
    // allow importing the shared design tokens/styles from the legacy web app
    fs: { allow: ['..'] },
    proxy: { '/api': 'http://localhost:3000' }
  },
  build: { outDir: 'dist', sourcemap: true }
});
