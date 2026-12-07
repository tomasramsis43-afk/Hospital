import { sep } from 'node:path';

/**
 * packages/shared/*.js are CommonJS (the server requires them). This tiny Vite plugin exposes the same files
 * as ES modules to the web app, in dev, build and Vitest, so roles/permissions stay defined in ONE place.
 */
export function cjsShared() {
  const marker = `${sep}packages${sep}shared${sep}`;
  return {
    name: 'cjs-shared',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0];
      if (!file.includes(marker) || !file.endsWith('.js')) return null;
      const names = [...code.matchAll(/module\.exports\s*=\s*\{([^}]*)\}/g)]
        .flatMap((m) => m[1].split(',').map((s) => s.trim().split(':')[0].trim()).filter(Boolean));
      if (!names.length) return null;
      // The original code runs inside a function so its own top-level names (Roles, hasPermission...) cannot clash with the exports.
      const exported = names.map((n) => `export const ${n} = __cjs.${n};`).join('\n');
      return {
        code: `const __cjs = (() => {\nconst module = { exports: {} };\nconst exports = module.exports;\n${code}\nreturn module.exports;\n})();\n${exported}\n`,
        map: null
      };
    }
  };
}
