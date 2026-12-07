import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { build } from 'vite';
import { listScreens } from './screens.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const screens = listScreens(root);

if (!screens.length) {
  // Nothing migrated yet: succeed without producing dist/ so the server keeps serving apps/web as before.
  console.log('web-react: no screens to build yet (screens/_* are dev-only sandboxes).');
  process.exit(0);
}

console.log(`web-react: building ${screens.length} screen(s): ${screens.join(', ')}`);
await build({ root });
