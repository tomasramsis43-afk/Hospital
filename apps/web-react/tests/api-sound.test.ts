import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

// api.js must mark a write both when it starts and when the server answers, so a slow save
// does not let the live signal for the user's own change ring the alert sound.
const source = readFileSync(fileURLToPath(new URL('../../web/assets/js/api.js', import.meta.url)), 'utf8');

describe('api.js and sound', () => {
  it('notes the write before and after a slow save, never for reads', async () => {
    const marks: string[] = [];
    let phase = 'before';
    const sandbox: Record<string, unknown> = {
      sessionStorage: { getItem: () => null, setItem() {}, clear() {} },
      localStorage: { getItem: () => null, setItem() {} },
      location: {},
      document: { readyState: 'loading', addEventListener() {}, documentElement: { dataset: {} } },
      JSON, String, Error,
      fetch: async () => { phase = 'after'; return { ok: true, status: 200, json: async () => ({}) }; }
    };
    sandbox.window = sandbox;
    sandbox.sound = { noteWrite: () => marks.push(phase) };
    runInNewContext(`${source}\nwindow.__api = api;`, sandbox);
    const api = sandbox.__api as (p: string, b?: unknown, o?: { method?: string }) => Promise<unknown>;
    await api('/patients');
    expect(marks).toEqual([]);
    phase = 'before';
    await api('/patients', { name: 'x' });
    expect(marks).toEqual(['before', 'after']);
  });
});
