// Usage: node scripts/new-screen.mjs [--public] <name> "<page title>" [extra page script names...]
// --public: no session, sidebar or toolbar (login, online booking, result verification).
// Writes screens/<name>/index.html from scripts/shell.html (the shared page shell).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const isPublic = args.includes('--public');
const [name, title, ...extra] = args.filter((a) => a !== '--public');
if (!name || !title) { console.error('usage: new-screen <name> "<title>" [scripts...]'); process.exit(1); }
const tpl = readFileSync(join(root, isPublic ? 'scripts/public-shell.html' : 'scripts/shell.html'), 'utf8');
// A name with a module under src/runtime (format, treasury, ...) loads that module;
// anything else (code128.js, vendor/qrcode.js) stays a plain script under /assets/js.
const scripts = extra.map((s) => {
  const mod = s.replace(/\.js$/, '');
  return existsSync(join(root, 'src/runtime', `${mod}.ts`))
    ? `\n  <script type="module" src="/src/runtime/${mod}.ts"></script>`
    : `\n  <script src="/assets/js/${s}" vite-ignore></script>`;
}).join('');
const out = tpl.replaceAll('{name}', name).replace('{title}', title).replace('{extra}', scripts).replace('{meta}', isPublic ? '\n  <meta name="robots" content="noindex, nofollow" />\n  <meta name="referrer" content="no-referrer" />' : '');
mkdirSync(join(root, 'screens', name), { recursive: true });
writeFileSync(join(root, 'screens', name, 'index.html'), out);
const src = join(root, 'src/screens', name);
mkdirSync(src, { recursive: true });
const main = join(src, 'main.tsx');
if (!existsSync(main)) {
  writeFileSync(main, `import { StrictMode } from 'react';\nimport { createRoot } from 'react-dom/client';\nimport { Screen } from './Screen';\nimport '../../styles/common.css';\nimport './screen.css';\n\ncreateRoot(document.getElementById('root')!).render(<StrictMode><Screen /></StrictMode>);\n`);
  if (!existsSync(join(src, 'screen.css'))) writeFileSync(join(src, 'screen.css'), '');
}
console.log(`screens/${name}/index.html`);
