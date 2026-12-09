// Usage: node scripts/new-screen.mjs <name> "<page title>" [extra legacy script names...]
// Writes screens/<name>/index.html from scripts/shell.html (the shared page shell).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [name, title, ...extra] = process.argv.slice(2);
if (!name || !title) { console.error('usage: new-screen <name> "<title>" [scripts...]'); process.exit(1); }
const tpl = readFileSync(join(root, 'scripts/shell.html'), 'utf8');
const scripts = extra.map((s) => `\n  <script src="/assets/js/${s}" vite-ignore></script>`).join('');
const out = tpl.replaceAll('{name}', name).replace('{title}', title).replace('{extra}', scripts);
mkdirSync(join(root, 'screens', name), { recursive: true });
writeFileSync(join(root, 'screens', name, 'index.html'), out);
const src = join(root, 'src/screens', name);
mkdirSync(src, { recursive: true });
const main = join(src, 'main.tsx');
if (!existsSync(main)) {
  writeFileSync(main, `import { StrictMode } from 'react';\nimport { createRoot } from 'react-dom/client';\nimport { Screen } from './Screen';\nimport './screen.css';\n\ncreateRoot(document.getElementById('root')!).render(<StrictMode><Screen /></StrictMode>);\n`);
  if (!existsSync(join(src, 'screen.css'))) writeFileSync(join(src, 'screen.css'), '');
}
console.log(`screens/${name}/index.html`);
