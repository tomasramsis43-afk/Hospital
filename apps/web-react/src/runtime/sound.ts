/**
 * Interface sounds. Short tones made in the browser with Web Audio, so there are no files to load or cache.
 *   sound.play('success' | 'error' | 'warning' | 'info' | 'alert' | 'confirm' | 'click')
 *   sound.alert()      something new arrived on this screen (skipped right after the user's own save)
 *   sound.noteWrite()  api.js calls this before every write
 * Settings are kept per device: sound.enabled, sound.volume (0–1), sound.clicks.
 * Browsers allow audio only after a user gesture, so nothing plays before the first click or key press.
 * Only one sound plays in any 150 ms: if several arrive together the most important one wins.
 * A sound is never the only signal: every call goes with a message or change already on screen.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- moved from the plain page scripts */
// Moved from apps/web/assets/js/sound.js.
const global = (typeof window !== 'undefined' ? window : globalThis) as any;
const KEYS = { enabled: 'sound.enabled', volume: 'sound.volume', clicks: 'sound.clicks' };
const WINDOW_MS = 150;
const OWN_WRITE_MS = 3000;
const PRIORITY: any = { click: 0, info: 1, confirm: 2, success: 3, warning: 4, alert: 5, error: 6 };
// [frequency Hz, length ms, gap ms before the next note], wave, loudness
const VOICES: any = {
  success: { notes: [[660, 90, 0], [880, 110, 0]], wave: 'sine', gain: 1 },
  error: { notes: [[392, 130, 0], [262, 170, 0]], wave: 'triangle', gain: 1 },
  warning: { notes: [[523, 110, 60], [523, 110, 0]], wave: 'sine', gain: 0.9 },
  info: { notes: [[740, 120, 0]], wave: 'sine', gain: 0.7 },
  alert: { notes: [[880, 110, 0], [1175, 110, 0], [1568, 150, 0]], wave: 'sine', gain: 1 },
  confirm: { notes: [[587, 140, 0]], wave: 'sine', gain: 0.7 },
  click: { notes: [[2000, 18, 0]], wave: 'sine', gain: 0.25 }
};
const CONTROLS = 'button, [role="button"], a[href], summary, [role="tab"], .seg button';

const read = (key: any) => { try { return global.localStorage.getItem(key); } catch { return null; } };
const write = (key: any, value: any) => { try { global.localStorage.setItem(key, String(value)); } catch { /* storage blocked */ } };
const clamp = (v: any) => Math.min(1, Math.max(0, Number(v) || 0));

const storedVolume = read(KEYS.volume);
const settings = {
  enabled: read(KEYS.enabled) !== 'off',
  volume: storedVolume === null || storedVolume === '' || Number.isNaN(Number(storedVolume)) ? 0.6 : clamp(storedVolume),
  clicks: read(KEYS.clicks) === 'on'
};
const listeners: any[] = [];
const changed = () => { for (const fn of listeners) { try { fn(); } catch { /* listener error */ } } };

let ctx: any = null;
let pending: any = null;
let lastKind: any = null;
let lastAt = -Infinity;
let lastWrite = -Infinity;

function unlock() {
  try {
    if (!ctx) {
      const Ctx = global.AudioContext || global.webkitAudioContext;
      if (!Ctx) return;
      ctx = new Ctx();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  } catch { ctx = null; }
}

function voice(kind: any) {
  const v = VOICES[kind];
  if (!ctx || !v) return;
  try {
    const master = ctx.createGain();
    master.gain.value = settings.volume * 0.35 * v.gain;
    master.connect(ctx.destination);
    let t = ctx.currentTime + 0.01;
    for (const [freq, ms, gap] of v.notes) {
      const len = ms / 1000;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = v.wave;
      osc.frequency.setValueAtTime(freq, t);
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(1, t + Math.min(0.012, len / 3));
      env.gain.exponentialRampToValueAtTime(0.0001, t + len);
      osc.connect(env);
      env.connect(master);
      osc.start(t);
      osc.stop(t + len + 0.02);
      t += len + gap / 1000;
    }
  } catch { /* audio failed: the on-screen message is still there */ }
}

function play(kind: any, opts: any = {}) {
  if (!(kind in PRIORITY) || !ctx) return false;
  if (!opts.force && (!settings.enabled || global.document.hidden)) return false;
  if (pending) {
    if (PRIORITY[kind] <= PRIORITY[pending]) return false;
    pending = kind;
    return true;
  }
  if (Date.now() - lastAt < WINDOW_MS && PRIORITY[kind] <= PRIORITY[lastKind]) return false;
  pending = kind;
  setTimeout(() => {
    const k = pending;
    pending = null;
    lastKind = k;
    lastAt = Date.now();
    voice(k);
  }, 0);
  return true;
}

const onGesture = () => unlock();
global.document.addEventListener('pointerdown', onGesture, true);
global.document.addEventListener('keydown', onGesture, true);
global.document.addEventListener('pointerdown', (e: any) => {
  if (!settings.clicks) return;
  const el = e.target && e.target.closest ? e.target.closest(CONTROLS) : null;
  if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
  play('click');
}, true);

global.sound = {
  play,
  alert() { return Date.now() - lastWrite < OWN_WRITE_MS ? false : play('alert'); },
  noteWrite() { lastWrite = Date.now(); },
  unlock,
  onChange(fn: any) { listeners.push(fn); },
  get enabled() { return settings.enabled; },
  set enabled(v) { settings.enabled = !!v; write(KEYS.enabled, settings.enabled ? 'on' : 'off'); changed(); },
  get volume() { return settings.volume; },
  set volume(v) { settings.volume = clamp(v); write(KEYS.volume, settings.volume); changed(); },
  get clicks() { return settings.clicks; },
  set clicks(v) { settings.clicks = !!v; write(KEYS.clicks, settings.clicks ? 'on' : 'off'); changed(); }
};
export {};
