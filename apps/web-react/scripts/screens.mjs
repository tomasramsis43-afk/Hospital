import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Screens are folders in screens/<name>/ that contain an index.html (a Vite multi-page entry).
 * Folders starting with "_" are dev-only sandboxes: served by `npm run dev`, never built.
 */
export function listScreens(root, { includeSandbox = false } = {}) {
  const dir = join(root, 'screens');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .filter((d) => includeSandbox || !d.name.startsWith('_'))
    .filter((d) => existsSync(join(dir, d.name, 'index.html')))
    .map((d) => d.name)
    .sort();
}
