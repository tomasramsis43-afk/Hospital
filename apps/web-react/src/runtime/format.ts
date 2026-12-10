/**
 * Shared display formatting: money, numbers, dates, relative time, durations.
 * Arabic uses Arabic month names with Latin digits (what Egyptian staff type and read on receipts);
 * English uses en-GB. Everything goes through Intl so both directions stay correct.
 * window.fmt = { money, num, date, dateTime, time, monthYear, relative, ago, initials }
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- moved from the plain page scripts */
// Moved from apps/web/assets/js/format.js.
const global = (typeof window !== 'undefined' ? window : globalThis) as any;
const isEn = () => (document.documentElement.lang || 'ar').startsWith('en');
const locale = () => (isEn() ? 'en-GB' : 'ar-EG-u-nu-latn');
const toDate = (v: any): any => (v instanceof Date ? v : v ? new Date(v) : null);
const valid = (d: any) => d && !Number.isNaN(d.getTime());

function num(n: any, digits = 0) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return new Intl.NumberFormat(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
}

/** 6000 -> "6,000 ج.م" / "EGP 6,000"; piasters shown only when present. */
function money(n: any, { currency = true, always = false }: any = {}) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  const digits = always || Math.round(v * 100) % 100 !== 0 ? 2 : 0;
  const s = num(v, digits);
  if (!currency) return s;
  return isEn() ? `EGP ${s}` : `${s} ج.م`;
}

function date(v: any, opts: any = {}) {
  const d = toDate(v);
  if (!valid(d)) return '—';
  return new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric', ...opts }).format(d);
}
const dateTime = (v: any) => date(v, { hour: 'numeric', minute: '2-digit' });
const time = (v: any) => { const d = toDate(v); return valid(d) ? new Intl.DateTimeFormat(locale(), { hour: 'numeric', minute: '2-digit' }).format(d) : '—'; };
const monthYear = (year: any, month: any) => date(new Date(Number(year), Number(month) - 1, 1), { day: undefined, month: 'long' });

/** "منذ 5 دقائق" / "5 minutes ago", "بعد 3 أيام" / "in 3 days". */
function relative(v: any, now = Date.now()) {
  const d = toDate(v);
  if (!valid(d)) return '—';
  const sec = Math.round((d.getTime() - now) / 1000);
  const abs = Math.abs(sec);
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  if (abs < 45) return rtf.format(0, 'second');
  if (abs < 3600) return rtf.format(Math.round(sec / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(sec / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(sec / 86400), 'day');
  if (abs < 86400 * 365) return rtf.format(Math.round(sec / (86400 * 30)), 'month');
  return rtf.format(Math.round(sec / (86400 * 365)), 'year');
}

/** Minutes elapsed as "12 د" / "1 س 05 د" — used for waiting times. */
function ago(v: any, now = Date.now()) {
  const d = toDate(v);
  if (!valid(d)) return '—';
  const m = Math.max(0, Math.floor((now - d.getTime()) / 60000));
  const h = Math.floor(m / 60);
  const mm = String(m % 60).padStart(h ? 2 : 1, '0');
  if (isEn()) return h ? `${h}h ${mm}m` : `${m}m`;
  return h ? `${h} س ${mm} د` : `${m} د`;
}

/** Two letters for an avatar: first letters of the first two words. */
function initials(name: any) {
  const parts = String(name || '').replace(/^(د\.|Dr\.?)\s*/i, '').trim().split(/\s+/).filter(Boolean);
  // A zero-width non-joiner keeps Arabic initials as two letters instead of a joined word.
  return [parts[0]?.[0], parts[1]?.[0]].filter(Boolean).join('\u200c');
}

global.fmt = { money, num, date, dateTime, time, monthYear, relative, ago, initials };
export {};
