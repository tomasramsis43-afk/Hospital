import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

// The page runtime modules (src/runtime/*.ts) set their API on window. Tests run one as a plain
// script in a vm sandbox with fake browser objects: types and module syntax are stripped here.
export function runtimeSource(name: string): string {
  const ts = readFileSync(fileURLToPath(new URL(`../src/runtime/${name}.ts`, import.meta.url)), 'utf8');
  if (/^import /m.test(ts)) throw new Error(`${name}.ts imports other modules: test it through an import instead`);
  return stripTypeScriptTypes(ts)
    .replace(/^export \{[^}]*\};?$/gm, '')
    .replace(/^export (?=function|const|let|async)/gm, '');
}
