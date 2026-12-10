import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

type Kind = 'success' | 'error' | 'warning' | 'info' | 'alert' | 'confirm' | 'click';
type Sound = {
  play(kind: Kind, opts?: { force?: boolean }): boolean;
  alert(): boolean;
  noteWrite(): void;
  unlock(): void;
  enabled: boolean;
  volume: number;
  clicks: boolean;
  onChange(fn: () => void): void;
};

// sound.js is a plain browser script: run it in a sandbox with a fake AudioContext and take what it puts on window.
const source = readFileSync(fileURLToPath(new URL('../../web/assets/js/sound.js', import.meta.url)), 'utf8');

type Env = { sound: Sound; freqs: number[]; doc: { hidden: boolean; fire(type: string, target?: unknown): void }; store: Map<string, string> };

function load(opts: { store?: Map<string, string>; noAudio?: boolean; badStorage?: boolean } = {}): Env {
  const freqs: number[] = [];
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {} });
  class FakeCtx {
    currentTime = 0;
    state = 'running';
    destination = {};
    resume() { return Promise.resolve(); }
    createGain() { return { gain: param(), connect() {} }; }
    createOscillator() {
      const o = { type: 'sine', frequency: { ...param(), setValueAtTime(v: number) { freqs.push(v); } }, connect() {}, start() {}, stop() {} };
      return o;
    }
  }
  const store = opts.store ?? new Map<string, string>();
  const localStorage = opts.badStorage
    ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } }
    : { getItem: (k: string) => (store.has(k) ? store.get(k)! : null), setItem: (k: string, v: string) => { store.set(k, String(v)); } };
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  const doc = {
    hidden: false,
    addEventListener(type: string, fn: (e: unknown) => void) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
    fire(type: string, target: unknown = { closest: () => null }) { for (const fn of listeners.get(type) || []) fn({ target }); }
  };
  const sandbox: Record<string, unknown> = { localStorage, document: doc, setTimeout, clearTimeout, Date, Math, Number, String };
  sandbox.window = sandbox;
  if (!opts.noAudio) sandbox.AudioContext = FakeCtx;
  runInNewContext(source, sandbox);
  return { sound: sandbox.sound as Sound, freqs, doc, store };
}

describe('sound', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it('stays silent before unlock', () => {
    const { sound, freqs } = load();
    expect(sound.play('success')).toBe(false);
    vi.runAllTimers();
    expect(freqs).toEqual([]);
  });

  it('plays after unlock (first gesture)', () => {
    const { sound, freqs, doc } = load();
    doc.fire('pointerdown');
    expect(sound.play('success')).toBe(true);
    vi.runAllTimers();
    expect(freqs).toEqual([660, 880]);
  });

  it('one sound per burst, highest priority wins', () => {
    const { sound, freqs } = load();
    sound.unlock();
    sound.play('info');
    sound.play('error');
    sound.play('success');
    vi.runAllTimers();
    expect(freqs).toEqual([392, 262]);
  });

  it('a lower-priority sound in the same window is dropped, a later one plays', () => {
    const { sound, freqs } = load();
    sound.unlock();
    expect(sound.play('success')).toBe(true);
    expect(sound.play('click')).toBe(false);
    vi.advanceTimersByTime(200);
    expect(sound.play('info')).toBe(true);
    vi.runAllTimers();
    expect(freqs).toEqual([660, 880, 740]);
  });

  it('silent when disabled or hidden; force plays when disabled', () => {
    const env = load();
    env.sound.unlock();
    env.sound.enabled = false;
    expect(env.sound.play('success')).toBe(false);
    expect(env.sound.play('success', { force: true })).toBe(true);
    vi.runAllTimers();
    env.sound.enabled = true;
    env.doc.hidden = true;
    vi.advanceTimersByTime(200);
    expect(env.sound.play('error')).toBe(false);
    vi.runAllTimers();
    expect(env.freqs).toEqual([660, 880]);
  });

  it('alert is suppressed for 3s after the user writes', () => {
    const { sound } = load();
    sound.unlock();
    sound.noteWrite();
    vi.advanceTimersByTime(1000);
    expect(sound.alert()).toBe(false);
    vi.advanceTimersByTime(2100);
    expect(sound.alert()).toBe(true);
  });

  it('click plays only when clicks are on and the target is a control', () => {
    const { sound, freqs, doc } = load();
    sound.unlock();
    const btn = { closest: (sel: string) => (sel.includes('button') ? { disabled: false, getAttribute: () => null } : null) };
    doc.fire('pointerdown', btn);
    vi.runAllTimers();
    expect(freqs).toEqual([]);
    sound.clicks = true;
    vi.advanceTimersByTime(200);
    doc.fire('pointerdown', btn);
    vi.runAllTimers();
    expect(freqs).toEqual([2000]);
  });

  it('settings default, persist and clamp', () => {
    const fresh = load();
    expect(fresh.sound.enabled).toBe(true);
    expect(fresh.sound.volume).toBe(0.6);
    expect(fresh.sound.clicks).toBe(false);
    let changed = 0;
    fresh.sound.onChange(() => { changed += 1; });
    fresh.sound.enabled = false;
    fresh.sound.volume = 3;
    fresh.sound.clicks = true;
    expect(changed).toBe(3);
    expect(fresh.sound.volume).toBe(1);
    const again = load({ store: fresh.store });
    expect(again.sound.enabled).toBe(false);
    expect(again.sound.volume).toBe(1);
    expect(again.sound.clicks).toBe(true);
    again.sound.volume = -1;
    expect(again.sound.volume).toBe(0);
  });

  it('no AudioContext or blocked storage never throws', () => {
    const noAudio = load({ noAudio: true });
    noAudio.sound.unlock();
    expect(noAudio.sound.play('error')).toBe(false);
    const blocked = load({ badStorage: true });
    expect(blocked.sound.enabled).toBe(true);
    expect(() => { blocked.sound.volume = 0.3; }).not.toThrow();
    blocked.sound.unlock();
    expect(blocked.sound.play('success')).toBe(true);
  });
});
