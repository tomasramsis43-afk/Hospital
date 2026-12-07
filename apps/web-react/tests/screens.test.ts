import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listScreens } from '../scripts/screens.mjs';

let root: string;
const screen = (name: string, withHtml = true) => {
  mkdirSync(join(root, 'screens', name), { recursive: true });
  if (withHtml) writeFileSync(join(root, 'screens', name, 'index.html'), '<html></html>');
};

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'web-react-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('listScreens', () => {
  it('returns nothing when there is no screens folder', () => {
    expect(listScreens(root)).toEqual([]);
  });

  it('lists screens that have an index.html, sorted', () => {
    screen('login'); screen('approvals'); screen('empty', false);
    expect(listScreens(root)).toEqual(['approvals', 'login']);
  });

  it('keeps _sandbox out of production and includes it for dev', () => {
    screen('_sandbox'); screen('approvals');
    expect(listScreens(root)).toEqual(['approvals']);
    expect(listScreens(root, { includeSandbox: true })).toEqual(['_sandbox', 'approvals']);
  });
});
