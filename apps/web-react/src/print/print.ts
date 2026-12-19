/**
 * Shared print helpers — invoices, receipts, patient cards
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- documents are printed from API records of many shapes */
// Moved from apps/web/assets/js/print.js; the printed HTML is unchanged.
type Doc = any;
const global = (typeof window !== 'undefined' ? window : globalThis) as any;
function esc(s: any) {
  return String(s ?? '').replace(/[&<>"']/g, (c: string) => (
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]
  ));
}

function money(v: any) {
  const n = Number(v || 0);
  return Number.isFinite(n) ? n.toFixed(2) : '0.00';
}

// Prints through a hidden iframe: works after an async fetch (no popup blocker)
// and on mobile. Falls back to a popup only if the iframe cannot print.
function openPrintWindow(title: any, bodyHtml: any, { slip = false, landscape = false, lang = 'ar' }: Doc = {}) {
  const html = `<!doctype html><html lang="${lang === 'en' ? 'en' : 'ar'}" dir="${lang === 'en' ? 'ltr' : 'rtl'}"><head><meta charset="utf-8">
<title>${esc(title)}</title>
${slip ? '' : '<link href="https://fonts.googleapis.com/css2?family=Almarai:wght@300;400;700;800&display=swap" rel="stylesheet">'}
<style>
  @page { size: ${slip ? '80mm auto' : landscape ? 'A4 landscape' : 'A4'}; margin: ${slip ? '0' : '12mm'}; }
  * { box-sizing: border-box; }
  body { font-family: 'Almarai', -apple-system, Tahoma, sans-serif; color: #1a1a1a; background: #fff; margin: 0; padding: 16px; }
  .sheet { max-width: ${slip ? '72mm' : '180mm'}; margin: 0 auto; }
  .big { font-size: 2.6rem; font-weight: 700; text-align: center; margin: 8px 0; }
  .center { text-align: center; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0A63D1; padding-bottom: 12px; margin-bottom: 16px; }
  .brand { font-size: 1.25rem; font-weight: 700; color: #0A63D1; }
  .sub { color: #555; font-size: 0.9rem; margin-top: 4px; }
  .meta { text-align: left; font-size: 0.85rem; color: #444; }
  h2 { font-size: 1.05rem; margin: 0 0 10px; color: #0A63D1; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; }
  th, td { border-bottom: 1px solid #ddd; padding: 8px 6px; text-align: right; font-size: 0.9rem; }
  th { background: #E6F0FD; color: #0A63D1; font-weight: 600; }
  .totals { margin-top: 12px; width: 100%; max-width: 280px; margin-inline-start: auto; }
  .totals tr td { border: none; padding: 4px 0; }
  .totals tr td:last-child { text-align: left; font-weight: 600; }
  .badge { display: inline-block; padding: 2px 10px; border-radius: 999px; background: #E6F0FD; font-size: 0.8rem; }
  .foot { margin-top: 28px; font-size: 0.8rem; color: #666; border-top: 1px dashed #ccc; padding-top: 10px; }
  .actions-print { margin: 16px 0; text-align: center; }
  .actions-print button { font: inherit; padding: 8px 18px; margin: 0 4px; cursor: pointer; }
  @media print {
    .actions-print { display: none !important; }
    body { padding: 0; }
  }
  body.slip { padding: 2mm 3mm; font-size: 11px; line-height: 1.35; }
  .slip .sheet { width: 74mm; max-width: 74mm; }
  .slip .brand { font-size: 13px; }
  .slip .sub { font-size: 10px; margin-top: 1px; }
  .slip .big { font-size: 26px; margin: 2px 0; }
  .slip table { margin: 3px 0; border-top: 1px dashed #999; }
  .slip th, .slip td { padding: 1.5px 0; font-size: 10.5px; border-bottom: 0; background: none; color: #111; vertical-align: top; }
  .slip th { font-weight: 600; padding-inline-end: 6px; }
  .slip td { text-align: left; font-variant-numeric: tabular-nums; }
  .slip .items th, .slip .items td { text-align: right; }
  .slip .items td.num, .slip .items th.num { text-align: left; }
  .slip .strong td, .slip .strong th { font-weight: 700; font-size: 12px; }
  .slip .foot { margin-top: 4px; padding-top: 3px; font-size: 9.5px; }
  .a4, .rc { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .a4 { padding: 0; font-size: 12.5px; line-height: 1.55; color: #1D1D1F; font-variant-numeric: tabular-nums; }
  .a4 .sheet { max-width: 186mm; position: relative; }
  .a4 b, .a4 strong { font-weight: 700; }
  .a4 .head { border-bottom: 2px solid #0A63D1; padding-bottom: 10px; margin-bottom: 14px; }
  .a4 .brand { font-size: 17px; color: #1D1D1F; }
  .a4 .sub { color: #0A63D1; font-weight: 600; font-size: 13px; }
  .a4 .meta { text-align: end; font-size: 12px; color: #3A3A3C; }
  .a4 h2 { font-size: 13.5px; color: #1D1D1F; font-weight: 600; margin: 14px 0 6px; }
  .a4 table { border-collapse: separate; border-spacing: 0; margin: 6px 0 10px; }
  .a4 th, .a4 td { border-bottom: 1px solid #D2D2D7; padding: 6px 8px; font-size: 12.5px; text-align: start; vertical-align: top; }
  .a4 th { background: #EEF4FC; color: #1D1D1F; font-weight: 600; font-size: 12px; }
  .a4 thead th { border-bottom: 1px solid #9FB8DA; }
  .a4 thead { display: table-header-group; }
  .a4 tfoot { display: table-row-group; }
  .a4 tr { break-inside: avoid; }
  .a4 tbody tr:nth-child(even) td { background: #FAFAFC; }
  .a4 .totals td:last-child { text-align: end; }
  .a4 .badge { background: #EEF4FC; color: #0A3D80; }
  .a4 .foot { margin-top: 22px; font-size: 11px; color: #55555A; border-top: 1px solid #C7C7CC; }
  .lh { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; padding-bottom: 12px; border-bottom: 2px solid #0A63D1; margin-bottom: 14px; }
  .lh-id, .lh-doc { display: flex; gap: 12px; align-items: center; }
  .lh-id { flex: 1 1 auto; min-width: 0; }
  .lh-doc { align-items: flex-start; flex: none; }
  .lh-mark { width: 42px; height: 42px; border-radius: 10px; background: #0A63D1; color: #fff; display: flex; align-items: center; justify-content: center; flex: none; }
  .lh-logo { height: 56px; width: auto; max-width: 140px; object-fit: contain; flex: none; }
  .lh-name { font-size: 17px; font-weight: 700; line-height: 1.3; }
  .lh-en { font-size: 11px; color: #3A3A3C; letter-spacing: .02em; }
  .lh-contact { font-size: 10.5px; color: #55555A; line-height: 1.5; }
  .lh-contact .sep, .rc .ct .sep { color: #A1A1A6; }
  .lh-title { display: flex; flex-direction: column; align-items: flex-end; text-align: end; line-height: 1.4; }
  .lh-title strong { font-size: 18px; color: #0A63D1; white-space: nowrap; }
  .lh-title .en { font-size: 10.5px; letter-spacing: .08em; text-transform: uppercase; color: #3A3A3C; }
  .lh-title .no { font-size: 12.5px; font-weight: 700; margin-top: 3px; }
  .lh-title .ln { font-size: 11.5px; color: #55555A; }
  .lh-qr svg { width: 66px; height: 66px; display: block; }
  .grid3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 4px; }
  .box { border: 1px solid #C7C7CC; border-radius: 8px; padding: 8px 10px; break-inside: avoid; }
  .box h3 { font-size: 11.5px; color: #0A63D1; font-weight: 600; margin: 0 0 4px; }
  .kv { display: grid; grid-template-columns: auto 1fr; gap: 1px 10px; font-size: 12px; }
  .kv span:nth-child(odd) { color: #55555A; }
  .kv span:nth-child(even) { font-weight: 500; }
  .strip { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; border: 1px solid #C7C7CC; border-radius: 8px; margin-bottom: 12px; font-size: 12px; }
  .strip > div { padding: 6px 10px; border-inline-start: 1px solid #E5E5EA; }
  .strip > div:first-child { border-inline-start: 0; }
  .strip .l { font-size: 11px; color: #55555A; }
  .strip .v { font-weight: 600; }
  .strip .s { color: #3A3A3C; }
  .h-row { display: flex; justify-content: space-between; align-items: baseline; }
  .h-row small, .sec small, .impr small { font-weight: 400; font-size: 11.5px; color: #55555A; }
  .t { width: 100%; }
  .t .it { font-weight: 600; }
  .t .it-sub { font-size: 11px; color: #55555A; }
  .num { text-align: end !important; white-space: nowrap; }
  .num-c { text-align: center !important; }
  .strong { font-weight: 700; }
  .nowrap { white-space: nowrap; }
  .sumrow { display: flex; gap: 14px; align-items: flex-start; margin-top: 12px; break-inside: avoid; }
  .sum-side { flex: 1; display: flex; flex-direction: column; gap: 8px; }
  .sum { flex: 0 0 250px; border: 1px solid #C7C7CC; border-radius: 8px; overflow: hidden; }
  .sum .rows { display: grid; grid-template-columns: 1fr auto; gap: 3px 10px; padding: 8px 12px; }
  .sum .rows span:nth-child(odd) { color: #3A3A3C; }
  .sum .due { display: flex; justify-content: space-between; align-items: baseline; padding: 8px 12px; background: #0A63D1; color: #fff; font-weight: 600; }
  .sum .due b { font-size: 18px; }
  .sum .due small { font-size: 11px; font-weight: 500; }
  .pos { color: #1B6B34; }
  .neg { color: #A4161A; }
  .bar { display: flex; height: 10px; border-radius: 5px; overflow: hidden; border: 1px solid #9FB8DA; }
  .bar i { display: block; height: 100%; }
  .bar-co { background: #0A63D1; }
  .rep th, .rep td { font-size: 11.5px; padding: 5px 7px; }
  .rep tfoot td { background: #EEF4FC; border-top: 1.5px solid #9FB8DA; }
  .rep tr.sec th { background: none; color: #0A63D1; font-size: 12.5px; padding-top: 12px; border-bottom: 1.5px solid #0A63D1; }
  .rep tr.sub-h th { background: #F5F5F7; }
  .bar-ho { background: #6FA3E6; }
  .bar-pa { background: #EEF4FC; }
  .legend { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 14px; margin-top: 5px; font-size: 11.5px; }
  .legend span { display: inline-flex; align-items: center; gap: 5px; }
  .legend i { width: 9px; height: 9px; border-radius: 2px; border: 1px solid #9FB8DA; display: inline-block; }
  .words div { font-size: 13px; font-weight: 600; }
  .note { margin: 0; font-size: 11px; color: #3A3A3C; }
  .sign { display: grid; gap: 24px; margin-top: 26px; text-align: center; font-size: 11.5px; color: #3A3A3C; break-inside: avoid; }
  .sign .line { height: 34px; border-bottom: 1px solid #8E8E93; margin-bottom: 4px; }
  .sign .stamp { width: 84px; height: 38px; margin: 0 auto 4px; border: 1px dashed #AEAEB2; border-radius: 50%; display: flex; align-items: center; justify-content: center; color: #8E8E93; }
  .pfoot { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; margin-top: 22px; padding-top: 8px; border-top: 1px solid #C7C7CC; font-size: 11px; color: #55555A; break-inside: avoid; }
  .pfoot-bc { display: flex; flex-direction: column; align-items: center; gap: 1px; font-size: 10px; }
  .pfoot-bc svg { height: 26px; width: auto; max-width: 62mm; }
  .wm { position: fixed; top: 42%; left: 0; right: 0; text-align: center; transform: rotate(-24deg); font-size: 110px; font-weight: 700; pointer-events: none; z-index: 0; }
  .wm-paid { color: rgba(27,107,52,.07); }
  .wm-void { color: rgba(164,22,26,.08); }
  .alert { margin: 0 0 10px; padding: 8px 12px; border: 1.5px solid #A4161A; border-radius: 8px; background: #FDF3F3; font-size: 12px; break-inside: avoid; }
  .alert b { color: #A4161A; }
  .res { font-weight: 700; font-size: 13.5px; }
  .row-flag .res, .flag { color: #8A4B00; font-weight: 700; }
  .row-crit .res, .crit-t { color: #A4161A; }
  .crit { color: #A4161A; font-weight: 700; border: 1.5px solid #A4161A; border-radius: 4px; padding: 0 5px; }
  .rng { position: relative; height: 10px; margin-top: 3px; max-width: 170px; }
  .rng::before { content: ""; position: absolute; top: 4px; left: 0; right: 0; height: 2px; background: #D2D2D7; }
  .rng i { position: absolute; display: block; }
  .rng-ok, .rng-key { top: 2px; height: 6px; border-radius: 3px; background: #B7CCE9; }
  .rng-v { top: 0; width: 10px; height: 10px; margin-left: -5px; border-radius: 50%; background: #111; border: 2px solid #fff; box-sizing: border-box; box-shadow: 0 0 0 1px #111; }
  .rng-key { position: static; display: inline-block; width: 20px; }
  .dot-key { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: #111; border: 0 !important; }
  .lab-legend { justify-content: flex-start; color: #3A3A3C; margin-top: 4px; }
  .verify { font-size: 11.5px; color: #3A3A3C; margin-bottom: 8px; }
  .sec { padding-bottom: 4px; border-bottom: 1px solid #D2D2D7; }
  .rtext { margin: 6px 0 10px; white-space: pre-wrap; font-size: 13px; line-height: 1.65; }
  .impr { margin: 12px 0; padding: 8px 12px; border: 1.5px solid #0A63D1; border-radius: 8px; background: #F3F7FD; break-inside: avoid; }
  .impr h3 { margin: 0; font-size: 13px; color: #0A63D1; }
  .impr .rtext { margin: 4px 0 0; font-weight: 600; }
  .rc { font-size: 10.5px; line-height: 1.4; color: #000; font-variant-numeric: tabular-nums; }
  .rc .c { text-align: center; }
  .rc .mark { width: 22px; height: 22px; border: 1.5px solid #000; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center; }
  .rc .mark svg { width: 13px; height: 13px; }
  .rc .lgo { display: block; margin: 0 auto; max-height: 30px; max-width: 46mm; filter: grayscale(1) contrast(1.15); }
  .rc .nm { font-size: 12.5px; font-weight: 700; margin-top: 1px; }
  .rc .ct { font-size: 9.5px; }
  .rc .ban { margin: 4px 0 3px; padding: 2px; background: #000; color: #fff; text-align: center; font-weight: 700; font-size: 11px; }
  .rc .no { font-size: 15px; font-weight: 700; }
  .rc .bc svg { height: 22px; width: auto; max-width: 100%; display: block; margin: 1px auto; }
  .rc .dash { border-top: 1px dashed #000; margin: 4px 0; }
  .rc .r { display: flex; justify-content: space-between; gap: 6px; }
  .rc .r span:last-child { font-weight: 600; text-align: end; }
  .rc .r.b span { font-weight: 700; }
  .rc .ih { font-weight: 700; font-size: 9.5px; border-bottom: 1px solid #000; padding-bottom: 1px; margin-bottom: 1px; }
  .rc .paid { margin-top: 4px; border: 1.5px solid #000; padding: 3px 7px; display: flex; justify-content: space-between; align-items: baseline; font-weight: 700; }
  .rc .paid b { font-size: 15px; }
  .rc .paid small { font-size: 9px; }
  .rc .wd { font-size: 9px; text-align: center; margin: 1px 0 3px; }
  .rc .qr { display: flex; gap: 6px; align-items: center; font-size: 9.5px; }
  .rc .qr svg { width: 44px; height: 44px; flex: none; }
  ${slip ? '' : '@page { @bottom-center { content: "صفحة " counter(page) " من " counter(pages); font-size: 9pt; color: #55555A; } }'}
</style></head><body class="${slip ? 'slip' : 'a4'}">
<div class="sheet"${landscape ? ' style="max-width:273mm"' : ''}>${bodyHtml}</div>
</body></html>`;
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;inset-inline-end:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const w = frame.contentWindow!;
  const cleanup = () => setTimeout(() => frame.remove(), 60000);
  const fallback = () => {
    const win = window.open('', '_blank', 'width=800,height=900');
    if (!win) throw new Error('تعذرت الطباعة — اسمح بالنوافذ المنبثقة ثم أعد المحاولة');
    win.document.write(html);
    win.document.close();
    setTimeout(() => { try { win.focus(); win.print(); } catch { /* user can print manually */ } }, 300);
  };
  try {
    w.document.open();
    w.document.write(html);
    w.document.close();
    const go = () => { try { w.focus(); w.print(); } catch { fallback(); } finally { cleanup(); } };
    if (w.document.readyState === 'complete') setTimeout(go, 200);
    else frame.addEventListener('load', () => setTimeout(go, 200), { once: true });
  } catch {
    frame.remove();
    fallback();
  }
  return w;
}

// ---------- Shared document parts (A4 letterhead, footer, signatures, codes) ----------
const HOSPITAL: Doc = { name: 'المستشفى التخصصي', nameEn: 'Specialized Hospital', contact: '', contactLines: [], logo: '' };
function setHospitalInfo(info: any) { Object.assign(HOSPITAL, info || {}); }

// Hospital profile from Settings → بيانات المستشفى (GET /settings/hospital-profile).
// Applied from the local cache first so a print right after page load already has it, then refreshed.
const PROFILE_CACHE = 'hospitalProfile';
const DEFAULT_HOSPITAL = { ...HOSPITAL };
function applyHospitalProfile(p: any, { persist = true }: Doc = {}) {
  if (!p || typeof p !== 'object') return;
  const contact = [
    p.address,
    p.phone && `ت: ${p.phone}`,
    p.email,
    p.commercialRegister && `س.ت: ${p.commercialRegister}`,
    p.taxNumber && `ب.ض: ${p.taxNumber}`
  ].filter(Boolean).join(' · ');
  // contactLines: [[label, value, isLatin], …] per printed line, so phones and e-mail keep their LTR order inside Arabic text.
  const contactLines = [
    [p.address && ['', p.address, false]],
    [p.phone && ['ت', p.phone, true], p.email && ['', p.email, true]],
    [p.commercialRegister && ['س.ت', p.commercialRegister, true], p.taxNumber && ['ب.ض', p.taxNumber, true]]
  ].map((l: any) => l.filter(Boolean)).filter((l: any) => l.length);
  setHospitalInfo({
    name: p.nameAr || DEFAULT_HOSPITAL.name,
    nameEn: p.nameEn || (p.nameAr ? '' : DEFAULT_HOSPITAL.nameEn),
    contact,
    contactLines,
    logo: p.logo || ''
  });
  if (persist) { try { localStorage.setItem(PROFILE_CACHE, JSON.stringify(p)); } catch { /* storage full or blocked */ } }
}
function loadHospitalProfile() {
  try { applyHospitalProfile(JSON.parse(localStorage.getItem(PROFILE_CACHE) || 'null'), { persist: false }); } catch { /* no cache */ }
  if (typeof global.api !== 'function') return Promise.resolve(HOSPITAL);
  const call = global.api;
  if (global.session && !global.session.token) return Promise.resolve(HOSPITAL);
  return call('/settings/hospital-profile').then((p: any) => { applyHospitalProfile(p); return HOSPITAL; }).catch(() => HOSPITAL);
}
if (typeof document !== 'undefined' && typeof localStorage !== 'undefined') {
  try { applyHospitalProfile(JSON.parse(localStorage.getItem(PROFILE_CACHE) || 'null'), { persist: false }); } catch { /* no cache */ }
  const start = () => { loadHospitalProfile(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else setTimeout(start, 0);
}

// code128.js and the QR library stay plain scripts under /assets/js.
const LIB_BASE = '/assets/js/';
function loadLib(ready: any, path: any) {
  if (!LIB_BASE || ready()) return;
  const s = document.createElement('script');
  s.src = LIB_BASE + path;
  s.async = true;
  document.head.appendChild(s);
}
if (typeof document !== 'undefined') {
  loadLib(() => global.Code128, 'code128.js');
  loadLib(() => global.qrcode, 'vendor/qrcode.js');
}

function barcodeSvg(text: any) {
  const s = String(text ?? '');
  if (!s || !global.Code128 || !/^[\x20-\x7e]+$/.test(s)) return '';
  try { return global.Code128.svg(s, { module: 1, height: 28 }); } catch { return ''; }
}
function qrSvg(text: any) {
  if (!text || typeof global.qrcode !== 'function') return '';
  try {
    const qr = global.qrcode(0, 'M');
    qr.addData(String(text));
    qr.make();
    return qr.createSvgTag({ cellSize: 2, margin: 0, scalable: true });
  } catch { return ''; }
}

const fmtDate = (v: any) => {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v)
    : d.toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' });
};
const printedAt = () => fmtDate(new Date());
const amt = (v: any) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ltr = (v: any) => (v || v === 0) ? `<bdi>${esc(v)}</bdi>` : '—';

const MARK = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

/** Hospital contact as HTML lines; Latin values (phones, e-mail, numbers) are isolated LTR. */
function contactHtml(cls: any, lines = HOSPITAL.contactLines) {
  if (!lines || !lines.length) return HOSPITAL.contact ? `<div class="${cls}">${esc(HOSPITAL.contact)}</div>` : '';
  return lines.map((line: any) => `<div class="${cls}">${line.map(([label, value, latin]: any) =>
    `${label ? `${esc(label)}: ` : ''}${latin ? `<bdi dir="ltr">${esc(value)}</bdi>` : esc(value)}`).join('<span class="sep"> · </span>')}</div>`).join('');
}

/** A4 letterhead: hospital identity on the start side, document title, number and QR on the end side. */
function letterhead({ title, titleEn = '', number = '', lines = [], qr = '', logo = '', name = '' }: Doc) {
  const mark = (logo || HOSPITAL.logo)
    ? `<img class="lh-logo" src="${esc(logo || HOSPITAL.logo)}" alt="">`
    : `<div class="lh-mark">${MARK}</div>`;
  const code = qrSvg(qr);
  return `<header class="lh">
      <div class="lh-id">${mark}<div>
        <div class="lh-name">${esc(name || HOSPITAL.name)}</div>
        ${HOSPITAL.nameEn ? `<div class="lh-en">${esc(HOSPITAL.nameEn)}</div>` : ''}
        ${contactHtml('lh-contact')}
      </div></div>
      <div class="lh-doc"><div class="lh-title">
        <strong>${esc(title)}</strong>
        ${titleEn ? `<span class="en">${esc(titleEn)}</span>` : ''}
        ${number ? `<span class="no">رقم <bdi>${esc(number)}</bdi></span>` : ''}
        ${lines.filter(Boolean).map((l: any) => `<span class="ln">${l}</span>`).join('')}
      </div>${code ? `<div class="lh-qr">${code}</div>` : ''}</div>
    </header>`;
}

function docFooter(notes: string[] = [], code = '') {
  const bc = barcodeSvg(code);
  return `<footer class="pfoot"><div>
      <div>طُبع ${esc(printedAt())}${notes[0] ? ' · ' + notes[0] : ''}</div>
      ${notes.slice(1).filter(Boolean).map((n) => `<div>${n}</div>`).join('')}
    </div>${bc ? `<div class="pfoot-bc">${bc}<bdi>${esc(code)}</bdi></div>` : ''}</footer>`;
}

/** Signature row. Each entry is a label, or { label, name, stamp: true }. */
function signatures(list: any) {
  return `<section class="sign" style="grid-template-columns:repeat(${list.length},1fr)">${list.map((s: any) => {
    const o = typeof s === 'string' ? { label: s } : s;
    return o.stamp
      ? `<div><div class="stamp">الختم</div>${esc(o.label)}</div>`
      : `<div><div class="line"></div>${esc(o.label)}${o.name ? ' — ' + esc(o.name) : ''}</div>`;
  }).join('')}</section>`;
}

const box = (label: any, rows: any) => `<div class="box"><h3>${esc(label)}</h3><div class="kv">${
  rows.filter((r: any) => r && r[1] !== undefined && r[1] !== null && r[1] !== '')
    .map(([k, v]: any) => `<span>${esc(k)}</span><span>${v}</span>`).join('')}</div></div>`;

const strip = (cells: any) => `<section class="strip">${cells.filter(Boolean).map(([l, v, sub]: any) =>
  `<div><div class="l">${esc(l)}</div><div class="v">${v}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`).join('')}</section>`;

// ---------- Amount in Arabic words (Egyptian pounds) ----------
const ONES = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة',
  'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
const TENS = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const HUNDREDS = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];
function under1000(n: any) {
  const h = Math.floor(n / 100), r = n % 100, parts: string[] = [];
  if (h) parts.push(HUNDREDS[h]);
  if (r) parts.push(r < 20 ? ONES[r] : (r % 10 ? `${ONES[r % 10]} و${TENS[Math.floor(r / 10)]}` : TENS[Math.floor(r / 10)]));
  return parts.join(' و');
}
function scale(n: any, one: any, two: any, few: any, many: any) {
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${under1000(n)} ${few}`;
  return `${under1000(n)} ${many}`;
}
function intWords(n: any) {
  if (n === 0) return 'صفر';
  const m = Math.floor(n / 1e6), t = Math.floor((n % 1e6) / 1000), r = n % 1000, parts: string[] = [];
  if (m) parts.push(scale(m, 'مليون', 'مليونان', 'ملايين', 'مليون'));
  if (t) parts.push(scale(t, 'ألف', 'ألفان', 'آلاف', 'ألف'));
  if (r) parts.push(under1000(r));
  return parts.join(' و');
}
function unit(n: any, one: any, two: any, few: any, many: any) {
  if (n === 1) return one;
  if (n === 2) return two;
  const r = n % 100;
  if (r >= 3 && r <= 10) return few;
  return r >= 11 ? many : one;
}
function amountInWords(v: any) {
  const total = Math.round(Math.abs(Number(v) || 0) * 100);
  const pounds = Math.floor(total / 100), piasters = total % 100;
  const lb = pounds === 1 ? 'جنيه واحد' : pounds === 2 ? 'جنيهان'
    : `${intWords(pounds)} ${unit(pounds, 'جنيه', 'جنيهان', 'جنيهات', 'جنيهاً')}`;
  const pt = !piasters ? '' : piasters === 1 ? ' وقرش واحد' : piasters === 2 ? ' وقرشان'
    : ` و${intWords(piasters)} ${unit(piasters, 'قرش', 'قرشان', 'قروش', 'قرشاً')}`;
  return `فقط ${lb}${pt} لا غير`;
}

// Print any DOM block (a list, a report table, a card) with the shared letterhead
function printElement(el: any, title: any, subtitle: any) {
  const node = typeof el === 'string' ? document.querySelector(el) : el;
  if (!node) throw new Error('لا يوجد محتوى للطباعة');
  const clone = node.cloneNode(true);
  clone.querySelectorAll('button, input, select, textarea, .no-print, [hidden]').forEach((n: any) => n.remove());
  const body = letterhead({ title: subtitle || title })
    + `<h2>${esc(title)}</h2>${clone.innerHTML}` + docFooter();
  return openPrintWindow(title, body);
}

function statusAr(s: any) {
  const map: Doc = {
    sent: 'مُرسلة', approved: 'معتمدة', partial: 'مدفوعة جزئياً', paid: 'مدفوعة',
    returned: 'مُرجعة', voided: 'ملغاة', pending: 'معلقة'
  };
  return map[s] || s || '—';
}

// Watermark for the invoice state: paid, voided or returned.
function watermark(status: any) {
  const wm = ({ paid: ['مدفوعة', 'paid'], voided: ['ملغاة', 'void'], returned: ['مُرجعة', 'void'] } as Doc)[status];
  return wm ? `<div class="wm wm-${wm[1]}" aria-hidden="true">${wm[0]}</div>` : '';
}

/**
 * @param {object} inv — invoice from API (with items, patientName, …)
 * @param {object} [opts]
 */
function printInvoice(inv: any, opts: Doc = {}) {
  const items = inv.items || [];
  const mixedRates = inv.contractId && inv.coveragePercent == null && items.some((it: any) => it.coveragePercent != null);
  const rows = items.map((it: any, i: any) => {
    const qty = Number(it.quantity || 1);
    const line = Number(it.lineTotal ?? it.line_total ?? (Number(it.amount) * qty));
    // Under a contract with department rates, each line shows the company % it was billed with
    const rate = mixedRates && it.coveragePercent != null ? `تحمل الشركة ${Number(it.coveragePercent)}%` : '';
    // the line's doctor when it is not the invoice's (procedures each with their own doctor)
    const own = it.doctorName && it.doctorName !== inv.doctorName;
    const sub = [it.code, own && it.doctorName, own && it.doctorSpecialty, rate].filter(Boolean).map(esc).join(' · ');
    return `<tr>
        <td class="num-c">${i + 1}</td>
        <td><div class="it">${esc(it.description || it.name || '')}</div>${sub ? `<div class="it-sub"><bdi>${sub}</bdi></div>` : ''}</td>
        <td class="num-c">${esc(qty)}</td>
        <td class="num">${amt(it.amount)}</td>
        <td class="num strong">${amt(line)}</td>
      </tr>`;
  }).join('') || '<tr><td colspan="5">لا بنود</td></tr>';

  const total = Number(inv.total || 0);
  const paid = Number(inv.paidAmount || 0);
  const hasCompany = Number(inv.companyShare) > 0 || Number(inv.hospitalShare) > 0;
  const patientDue = hasCompany && inv.patientShare != null ? Number(inv.patientShare) : total;
  const remaining = inv.remaining != null ? Number(inv.remaining) : patientDue - paid;
  const pct = (part: any) => (total > 0 ? Math.round((Number(part || 0) / total) * 100) : 0);

  const sumRows = [
    ['المجموع', amt(inv.subtotal ?? inv.total)],
    Number(inv.discount) > 0 && [`خصم${inv.discountPercent ? ` ${Number(inv.discountPercent)}%` : ''}`, `− ${amt(inv.discount)}`],
    Number(inv.vatTotal) > 0 && ['ضريبة القيمة المضافة', amt(inv.vatTotal)],
    (Number(inv.discount) > 0 || Number(inv.vatTotal) > 0) && ['صافي الفاتورة', `<b>${amt(total)}</b>`],
    hasCompany && ['نصيب الشركة', `− ${amt(inv.companyShare || 0)}`],
    hasCompany && Number(inv.hospitalShare) > 0 && ['نصيب المستشفى', `− ${amt(inv.hospitalShare)}`]
  ].filter(Boolean).map(([k, v]: any) => `<span>${esc(k)}</span><span class="num">${v}</span>`).join('');

  const split = hasCompany ? `<div class="box">
      <h3>توزيع التحمل</h3>
      <div class="bar">${[['co', inv.companyShare], ['ho', inv.hospitalShare], ['pa', patientDue]]
      .filter(([, v]: any) => Number(v) > 0).map(([k, v]: any) => `<i class="bar-${k}" style="width:${pct(v)}%"></i>`).join('')}</div>
      <div class="legend">
        <span><i class="bar-co"></i>الشركة ${pct(inv.companyShare)}% — <b>${amt(inv.companyShare || 0)}</b></span>
        ${Number(inv.hospitalShare) > 0 ? `<span><i class="bar-ho"></i>المستشفى ${pct(inv.hospitalShare)}% — <b>${amt(inv.hospitalShare)}</b></span>` : ''}
        <span><i class="bar-pa"></i>المريض ${pct(patientDue)}% — <b>${amt(patientDue)}</b></span>
      </div></div>` : '';

  const body = `${watermark(inv.status)}
      ${letterhead({
      title: 'فاتورة خدمات طبية', titleEn: 'Medical Services Invoice', number: inv.invoiceNumber,
      lines: [esc(fmtDate(inv.createdAt || inv.created_at)), `الحالة: ${esc(statusAr(inv.status))}`],
      qr: [inv.invoiceNumber, inv.patientMrn, amt(total)].filter(Boolean).join('|'),
      name: opts.hospitalName
    })}
      <section class="grid3">
        ${box('بيانات المريض', [['الاسم', esc(inv.patientName || '')], ['رقم الملف', ltr(inv.patientMrn)]])}
        ${box('بيانات الزيارة', [['رقم الزيارة', ltr(inv.visitNumber || inv.visitId)], ['العيادة', esc(inv.specialty || '')],
        ['الطبيب', esc(inv.doctorName || '')], ['رقم الدور', esc(inv.queueNumber ?? '')]])}
        ${box(hasCompany ? 'التعاقد والتأمين' : 'بيانات السداد', hasCompany
        ? [['نسبة التغطية', inv.coveragePercent != null ? `${esc(Number(inv.coveragePercent))}%` : (mixedRates ? 'حسب القسم' : '')], ['رقم التعاقد', ltr(inv.contractId)],
          ['المسدد', amt(paid)], ['المتبقي', amt(remaining)]]
        : [['الإجمالي', amt(total)], ['المسدد', amt(paid)], ['المتبقي', amt(remaining)]])}
      </section>
      <h2 class="h-row"><span>الخدمات المقدمة</span><small>${items.length} بنود</small></h2>
      <table class="t">
        <thead><tr><th style="width:6%">#</th><th>الخدمة</th><th style="width:10%" class="num-c">الكمية</th><th style="width:16%" class="num">سعر الوحدة</th><th style="width:16%" class="num">الإجمالي</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <section class="sumrow">
        <div class="sum-side">
          ${split}
          <div class="box words"><h3>${paid > 0 ? 'المبلغ المسدد بالحروف' : 'المطلوب بالحروف'}</h3><div>${esc(amountInWords(paid > 0 ? paid : patientDue))}</div></div>
          ${inv.discountReason ? `<p class="note">سبب الخصم: ${esc(inv.discountReason)}</p>` : ''}
          ${opts.footerNote ? `<p class="note">${esc(opts.footerNote)}</p>` : ''}
        </div>
        <div class="sum">
          <div class="rows">${sumRows}</div>
          <div class="due"><span>المطلوب من المريض</span><b>${amt(patientDue)} <small>ج.م</small></b></div>
          <div class="rows">
            <span>المسدد</span><span class="num">${amt(paid)}</span>
            <span><b>المتبقي</b></span><span class="num"><b class="${remaining > 0 ? 'neg' : 'pos'}">${amt(remaining)}</b></span>
          </div>
        </div>
      </section>
      ${signatures(['المحاسب', { label: 'ختم المستشفى', stamp: true }, 'توقيع المريض / المرافق'])}
      ${docFooter(['نسخة أصلية', 'وثيقة صادرة من نظام إدارة المستشفى'], inv.invoiceNumber)}`;
  return openPrintWindow(inv.invoiceNumber || 'فاتورة', body);
}

/** 80mm payment receipt for the patient: compact thermal slip, no browser header or footer. */
function printPaymentReceipt(inv: any, payment: any) {
  const row = (k: any, v: any, strong?: any) => (v || v === 0) && v !== '—'
    ? `<div class="r${strong ? ' b' : ''}"><span>${esc(k)}</span><span>${esc(v)}</span></div>` : '';
  const when = fmtDate(payment.createdAt || new Date());
  const items = (inv.items || []).map((it: any) => {
    const line = Number(it.lineTotal ?? (Number(it.amount) * Number(it.quantity || 1)));
    const qty = Number(it.quantity || 1) > 1 ? ` ×${it.quantity}` : '';
    const doc = it.doctorName && it.doctorName !== inv.doctorName ? ` (${it.doctorName})` : '';
    return row(`${it.description || ''}${qty}${doc}`, amt(line));
  }).join('');
  const hasCompany = Number(inv.companyShare) > 0;
  const no = payment.receiptNumber || payment.id;
  const bc = barcodeSvg(no);
  const qr = qrSvg([no, inv.invoiceNumber, inv.patientMrn, amt(payment.amount)].filter(Boolean).join('|'));
  const body = `<div class="rc">
      <div class="c">${HOSPITAL.logo ? `<img class="lgo" src="${esc(HOSPITAL.logo)}" alt="">` : `<span class="mark">${MARK}</span>`}<div class="nm">${esc(HOSPITAL.name)}</div>${contactHtml('ct', HOSPITAL.contactLines.slice(0, 2).map((l: any) => l.filter(([, v]: any) => !/@/.test(v))).filter((l: any) => l.length))}</div>
      <div class="ban">إيصال سداد نقدية</div>
      <div class="c"><div class="no"><bdi>${esc(no)}</bdi></div>${bc ? `<div class="bc">${bc}</div>` : ''}<div class="ct">${esc(when)}</div></div>
      <div class="dash"></div>
      ${row('المريض', inv.patientName)}${row('رقم الملف', inv.patientMrn)}${row('الفاتورة', inv.invoiceNumber)}
      ${row('العيادة', inv.specialty)}${row('الطبيب', inv.doctorName)}${row('رقم الدور', inv.queueNumber)}${row('السند الدفتري', payment.bookReceiptNumber)}
      ${items ? `<div class="dash"></div><div class="r ih"><span>الخدمة</span><span>القيمة</span></div>${items}` : ''}
      <div class="dash"></div>
      ${row('الإجمالي', amt(inv.total))}
      ${hasCompany ? row('نصيب الشركة', `− ${amt(inv.companyShare)}`) : ''}
      <div class="paid"><span>المسدد الآن</span><b>${amt(payment.amount)} <small>ج.م</small></b></div>
      <div class="wd">${esc(amountInWords(payment.amount))}</div>
      ${row('طريقة الدفع', ({ cash: 'نقدي', card: 'بطاقة', transfer: 'تحويل', deposit: 'من الدفعة المقدمة' } as Doc)[payment.method] || payment.method)}
      ${row('المتبقي', amt(inv.remaining), true)}
      ${row('المحصّل', payment.cashierName)}
      <div class="dash"></div>
      ${qr ? `<div class="qr">${qr}<span>احتفظ بهذا الإيصال لاسترداد المبلغ أو مراجعة الحساب</span></div>` : '<div class="c ct">احتفظ بهذا الإيصال لاسترداد المبلغ أو مراجعة الحساب</div>'}
      <div class="c ct">نتمنى لكم الشفاء العاجل</div>
    </div>`;
  return openPrintWindow(payment.receiptNumber || 'إيصال', body, { slip: true });
}

function printPatientFile(timeline: any) {
  const p = timeline.patient || {};
  const events = timeline.events || [];
  const rows = events.slice(0, 40).map((e: any) =>
    `<tr><td class="nowrap"><bdi>${esc(fmtDate(e.at))}</bdi></td>
       <td>${esc(e.type)}</td><td><b>${esc(e.title)}</b></td><td>${esc(e.detail)}</td></tr>`
  ).join('') || '<tr><td colspan="4">لا أحداث</td></tr>';
  const allergies = (p.allergies || []).join('، ');
  const body = `
      ${letterhead({ title: 'ملف المريض', titleEn: 'Patient Record', number: p.mrn, qr: p.mrn })}
      ${strip([['المريض', `<b>${esc(p.fullName || '')}</b>`, ltr(p.mrn)], ['الهاتف', ltr(p.phone)], ['النوع / الميلاد', esc(p.gender || '—'), ltr(p.dateOfBirth)], ['فصيلة الدم', ltr(p.bloodType)]])}
      ${allergies ? `<div class="alert"><b>حساسية:</b> ${esc(allergies)}</div>` : ''}
      <h2>الخط الزمني للرعاية</h2>
      <table class="t">
        <thead><tr><th style="width:18%">الوقت</th><th style="width:14%">النوع</th><th style="width:26%">العنوان</th><th>التفاصيل</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      ${docFooter(['سري — لا يُسلَّم إلا للمريض أو من يفوضه'], p.mrn)}`;
  return openPrintWindow(p.mrn || 'ملف مريض', body);
}

function printPharmacyInvoice(sale: any) {
  const items = sale.items || [];
  const rows = items.map((it: any, i: any) => `<tr>
      <td class="num-c">${i + 1}</td><td><div class="it">${esc(it.name)}</div></td><td><bdi>${esc(it.lotNumber || '')}</bdi></td><td><bdi>${esc(it.expiryDate || '')}</bdi></td>
      <td class="num-c">${esc(it.quantity)}</td><td class="num">${amt(it.unitPrice)}</td><td class="num strong">${amt(it.lineTotal)}</td>
    </tr>`).join('') || '<tr><td colspan="7">—</td></tr>';
  const method = ({ cash: 'نقدي', card: 'بطاقة', transfer: 'تحويل' } as Doc)[sale.paymentMethod || 'cash'] || sale.paymentMethod;
  const body = `
      ${letterhead({ title: 'فاتورة صيدلية', titleEn: 'Pharmacy Invoice', number: sale.invoiceNumber,
      lines: [esc(fmtDate(sale.createdAt))], qr: [sale.invoiceNumber, amt(sale.total)].filter(Boolean).join('|') })}
      ${strip([['العميل', esc(sale.customerName || (sale.patientId ? 'مريض #' + sale.patientId : 'نقدي'))], ['طريقة الدفع', esc(method)], ['عدد الأصناف', esc(items.length)]])}
      <table class="t">
        <thead><tr><th style="width:5%">#</th><th>الصنف</th><th style="width:13%">التشغيلة</th><th style="width:13%">الصلاحية</th><th style="width:8%" class="num-c">الكمية</th><th style="width:12%" class="num">السعر</th><th style="width:13%" class="num">الإجمالي</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <section class="sumrow">
        <div class="sum-side"><div class="box words"><h3>المبلغ بالحروف</h3><div>${esc(amountInWords(sale.total))}</div></div>
          <p class="note">يُرجى مراجعة تاريخ الصلاحية وطريقة الاستخدام قبل تناول الدواء. الأدوية المصروفة لا تُرد بعد مغادرة الصيدلية إلا وفق سياسة المستشفى.</p></div>
        <div class="sum">
          <div class="rows"><span>المجموع</span><span class="num">${amt(sale.subtotal)}</span>
            ${Number(sale.discount) > 0 ? `<span>خصم</span><span class="num">− ${amt(sale.discount)}</span>` : ''}</div>
          <div class="due"><span>الإجمالي</span><b>${amt(sale.total)} <small>ج.م</small></b></div>
          <div class="rows"><span>المدفوع</span><span class="num">${amt(sale.paidAmount)}</span></div>
        </div>
      </section>
      ${signatures(['الصيدلي', { label: 'ختم الصيدلية', stamp: true }, 'المستلم'])}
      ${docFooter([], sale.invoiceNumber)}`;
  return openPrintWindow(sale.invoiceNumber || 'صيدلية', body);
}

// Where the patient's value sits against the reference range; drawn only when both are numeric.
function rangeBar(value: any, range: any) {
  const m = String(range || '').match(/(-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)/);
  const v = Number(String(value ?? '').replace(/[^\d.-]/g, ''));
  if (!m || value === '' || value == null || !Number.isFinite(v)) return '';
  const lo = Number(m[1]), hi = Number(m[2]);
  if (!(hi > lo)) return '';
  const span = hi - lo, min = lo - span * 0.6, max = hi + span * 0.6;
  const at = (x: any) => Math.max(2, Math.min(98, ((x - min) / (max - min)) * 100));
  return `<div class="rng" dir="ltr"><i class="rng-ok" style="left:${at(lo)}%;width:${at(hi) - at(lo)}%"></i><i class="rng-v" style="left:${at(v)}%"></i></div>`;
}

// Lab sheet styles, scoped to .labrep so no other printed document changes.
const LAB_CSS = `<style>
  .labrep .lh { border-bottom: 3px solid #0A63D1; padding-bottom: 14px; }
  .labrep .lh-title strong { font-size: 20px; font-weight: 800; }
  .labrep .lh-title .en { letter-spacing: .16em; font-weight: 700; }
  .labrep .pt { border: 1px solid #C7C7CC; border-radius: 10px; overflow: hidden; margin-bottom: 10px; break-inside: avoid; }
  .labrep .pt-top { display: grid; grid-template-columns: 2fr 1fr 1fr; background: #EEF4FC; border-bottom: 1px solid #D2D2D7; }
  .labrep .pt-bot { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; }
  .labrep .pt-top > div, .labrep .pt-bot > div { padding: 8px 12px; border-inline-start: 1px solid #D2D2D7; min-width: 0; }
  .labrep .pt-bot > div { border-inline-start-color: #E5E5EA; }
  .labrep .pt-top > div:first-child, .labrep .pt-bot > div:first-child { border-inline-start: 0; }
  .labrep .pt .l { font-size: 10.5px; color: #55555A; }
  .labrep .pt .v { font-size: 12.5px; font-weight: 700; margin-top: 2px; }
  .labrep .pt .nm { font-size: 15px; font-weight: 800; line-height: 1.35; margin-top: 1px; }
  .labrep .sum3 { display: flex; gap: 8px; margin-bottom: 10px; break-inside: avoid; }
  .labrep .sum3 > div { flex: 1; border: 1px solid #D2D2D7; border-radius: 8px; padding: 5px 10px; font-size: 11px; color: #3A3A3C; }
  .labrep .sum3 b { display: block; font-size: 16px; line-height: 1.3; color: #1D1D1F; }
  .labrep .sum3 .bad b { color: #8A4B00; }
  .labrep .sum3 .crit-box { border-color: #A4161A; background: #FDF3F3; }
  .labrep .sum3 .crit-box b { color: #A4161A; }
  .labrep .alert { display: flex; align-items: center; gap: 10px; }
  .labrep .alert .tag { flex: none; background: #A4161A; color: #fff; font-weight: 800; font-size: 11px; padding: 2px 8px; border-radius: 4px; }
  .labrep .ord { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; margin: 14px 2px 6px; break-after: avoid; }
  .labrep .ord-no { font-size: 14px; font-weight: 800; color: #0A63D1; }
  .labrep .ord-ver { display: inline-block; margin-inline-start: 8px; font-size: 10.5px; font-weight: 700; color: #8A4B00; border: 1px solid #E0B97A; background: #FFF8EC; border-radius: 999px; padding: 1px 8px; }
  .labrep .ord small { font-size: 10.5px; color: #55555A; }
  .labrep .lt-box { border: 1px solid #C7C7CC; border-radius: 8px; overflow: hidden; }
  .labrep table.lt { margin: 0; }
  .labrep table.lt thead th { background: #EEF4FC; color: #1D1D1F; font-size: 11px; font-weight: 700; border-bottom: 1px solid #9FB8DA; padding: 6px 8px; }
  .labrep table.lt th small { font-weight: 400; color: #55555A; margin-inline-start: 4px; }
  .labrep table.lt td { padding: 6px 8px; border-bottom: 1px solid #E5E5EA; vertical-align: middle; background: #fff; }
  .labrep table.lt tbody tr:nth-child(even) td { background: #fff; }
  .labrep table.lt tbody tr:last-child td { border-bottom: 0; }
  .labrep .it { font-size: 12.5px; }
  .labrep .res { font-size: 14px; font-weight: 800; }
  .labrep .un { font-size: 11.5px; color: #3A3A3C; }
  .labrep .rr { font-size: 11.5px; }
  .labrep .fp { display: inline-block; font-size: 10.5px; font-weight: 800; padding: 1px 7px; border-radius: 4px; border: 1px solid; white-space: nowrap; }
  .labrep .f-high .res, .labrep .f-abnormal .res { color: #8A4B00; }
  .labrep .f-low .res { color: #0A3D80; }
  .labrep .f-critical .res { color: #A4161A; }
  .labrep .f-high .fp, .labrep .f-abnormal .fp { color: #8A4B00; background: #FFF4E3; border-color: #E0B97A; }
  .labrep .f-low .fp { color: #0A3D80; background: #EEF4FC; border-color: #9FB8DA; }
  .labrep .f-critical .fp { color: #fff; background: #A4161A; border-color: #A4161A; }
  .labrep table.lt tbody tr.f-critical td { background: #FDF3F3; }
  .labrep .f-high .rng-v, .labrep .f-abnormal .rng-v { background: #8A4B00; box-shadow: 0 0 0 1px #8A4B00; }
  .labrep .f-low .rng-v { background: #0A3D80; box-shadow: 0 0 0 1px #0A3D80; }
  .labrep .f-critical .rng-v { background: #A4161A; box-shadow: 0 0 0 1px #A4161A; }
  .labrep .rng { max-width: 150px; }
  .labrep .vline { display: flex; justify-content: space-between; gap: 10px; margin: 5px 2px 0; font-size: 11px; color: #3A3A3C; }
  .labrep .lab-legend { margin-top: 10px; font-size: 10.5px; gap: 6px 16px; }
  .labrep .lg-high { color: #8A4B00; }
  .labrep .lg-low { color: #0A3D80; }
  .labrep .endrep { display: flex; align-items: center; gap: 10px; margin: 14px 0 4px; color: #55555A; font-size: 10.5px; letter-spacing: .08em; break-inside: avoid; }
  .labrep .endrep::before, .labrep .endrep::after { content: ""; flex: 1; border-top: 1px solid #C7C7CC; }
  .labrep .disc { font-size: 10.5px; color: #55555A; line-height: 1.6; margin: 8px 0 0; break-inside: avoid; }
  .labrep .disc li { margin-inline-start: 16px; }
  .labrep .disc ul { margin: 0; padding: 0; }
  .labrep .sign { margin-top: 18px; }
  @page { @bottom-center { content: "صفحة " counter(page) " من " counter(pages); font-size: 9pt; color: #55555A; } }
</style>`;

// One sheet for every verified order passed in; data comes from the report endpoints only.
function printLabReport(data: any, logo: any) {
  const patient = data.patient || { name: data.patientName, mrn: data.mrn };
  const reports = data.reports || (data.tests ? [data] : []);
  const FLAG: Doc = { low: '↓ منخفض', high: '↑ مرتفع', abnormal: 'غير طبيعي', critical: 'حرج' };
  const gender = ({ male: 'ذكر', female: 'أنثى' } as Doc)[patient.gender] || patient.gender || '';
  const age = patient.dateOfBirth ? Math.floor((Date.now() - new Date(patient.dateOfBirth).getTime()) / 31557600000) : '';
  const allTests = reports.flatMap((r: any) => r.tests || []);
  const critical = allTests.filter((t: any) => t.flag === 'critical');
  const abnormalCount = allTests.filter((t: any) => FLAG[t.flag]).length;
  const first = reports[0] || {};
  const uniq = (vals: any[]) => [...new Set(vals.filter(Boolean))];
  const verifiers = uniq(reports.map((r: any) => r.verifiedBy));
  const enterers = uniq(reports.map((r: any) => r.enteredBy));
  const latest = (key: string) => reports.map((r: any) => r[key]).filter(Boolean).sort().pop();
  const sampleTypes: Doc = { blood: 'دم', urine: 'بول', stool: 'براز', serum: 'مصل', plasma: 'بلازما', swab: 'مسحة', csf: 'سائل شوكي', sputum: 'بلغم' };
  const sType = (v: any) => sampleTypes[String(v || '').toLowerCase()] || v || '';
  const cell = (label: string, value: any) => `<div><div class="l">${esc(label)}</div><div class="v">${value}</div></div>`;
  const when = (v: any) => `<bdi>${esc(fmtDate(v))}</bdi>`;

  const sections = reports.map((r: any) => {
    const meta = [
      r.sampleType && `العينة: ${esc(sType(r.sampleType))}`,
      r.receivedAt && `استلام: ${when(r.receivedAt)}`,
      r.barcode && `باركود <bdi dir="ltr">${esc(r.barcode)}</bdi>`
    ].filter(Boolean).join(' · ');
    return `
      <div class="ord"><span><span class="ord-no">طلب <bdi dir="ltr">#${esc(r.orderId)}</bdi></span>${r.version > 1 ? `<span class="ord-ver">نسخة معدّلة ${esc(r.version)}</span>` : ''}</span>${meta ? `<small>${meta}</small>` : ''}</div>
      <div class="lt-box"><table class="t lt">
        <thead><tr>
          <th style="width:31%">التحليل<small>Test</small></th>
          <th style="width:14%">النتيجة</th>
          <th style="width:15%">الدلالة</th>
          <th style="width:13%">الوحدة</th>
          <th>المعدل المرجعي</th>
        </tr></thead>
        <tbody>${(r.tests || []).map((t: any) => {
    const f = FLAG[t.flag];
    return `<tr${f ? ` class="f-${t.flag}"` : ''}>
            <td><div class="it"><bdi>${esc(t.name)}</bdi></div></td>
            <td class="res"><bdi>${esc(t.value)}</bdi></td>
            <td>${f ? `<span class="fp">${f}</span>` : ''}</td>
            <td class="un"><bdi>${esc(t.unit || '')}</bdi></td>
            <td><div class="rr"><bdi>${esc(t.referenceRange || '')}</bdi></div>${rangeBar(t.value, t.referenceRange)}</td>
          </tr>`;
  }).join('')}</tbody>
      </table></div>
      <div class="vline"><span>اعتمده: <b>${esc(r.verifiedBy || '—')}</b>${r.verifiedAt ? ` · اعتُمد إلكترونياً ${when(r.verifiedAt)}` : ''}</span><span>التحاليل: ${esc((r.tests || []).length)}</span></div>`;
  }).join('');

  const details = [
    first.sampleType && cell('نوع العينة', esc(sType(first.sampleType))),
    first.receivedAt && cell('استلام العينة', when(first.receivedAt)),
    latest('enteredAt') && cell('إدخال النتيجة', when(latest('enteredAt'))),
    latest('verifiedAt') && cell('الاعتماد', when(latest('verifiedAt'))),
    cell('تاريخ الطباعة', `<bdi>${esc(printedAt())}</bdi>`)
  ].filter(Boolean).join('');

  const body = `${LAB_CSS}<div class="labrep">
      ${letterhead({
    title: 'تقرير نتائج المعمل', titleEn: 'Laboratory Report', number: first.orderId ? `#${first.orderId}` : '',
    logo, qr: [patient.mrn, ...reports.map((r: any) => r.orderId)].filter(Boolean).join('|')
  })}
      <section class="pt" aria-label="بيانات المريض">
        <div class="pt-top">
          <div><div class="l">اسم المريض</div><div class="nm">${esc(patient.name || '')}</div></div>
          ${cell('الرقم الطبي (MRN)', ltr(patient.mrn))}
          ${cell('السن / النوع', [age !== '' ? `${esc(age)} سنة` : '', esc(gender)].filter(Boolean).join(' · ') || '—')}
        </div>
        <div class="pt-bot">${details}</div>
      </section>
      <div class="sum3">
        <div><span>عدد الطلبات</span><b>${esc(reports.length)}</b></div>
        <div><span>عدد التحاليل</span><b>${esc(allTests.length)}</b></div>
        <div class="${abnormalCount ? 'bad' : ''}"><span>خارج المعدل الطبيعي</span><b>${esc(abnormalCount)}</b></div>
        ${critical.length ? `<div class="crit-box"><span>قيم حرجة</span><b>${esc(critical.length)}</b></div>` : ''}
      </div>
      ${critical.length ? `<div class="alert"><span class="tag">قيمة حرجة</span><span>${critical.map((t: any) => `<bdi>${esc(t.name)} ${esc(t.value)} ${esc(t.unit || '')}</bdi>`).join('، ')} — يجب إبلاغ الطبيب المعالج فوراً.</span></div>` : ''}
      ${sections}
      <div class="legend lab-legend"><span><b class="lg-high">↑ مرتفع</b> أعلى من المعدل</span><span><b class="lg-low">↓ منخفض</b> أقل من المعدل</span><span><b class="crit-t">حرج</b> يستلزم إبلاغاً فورياً</span><span><i class="rng-key"></i>المعدل المرجعي</span><span><i class="dot-key"></i>قيمة المريض</span></div>
      <div class="endrep">نهاية التقرير · End of report</div>
      ${signatures([
    { label: 'أخصائي المعمل', name: enterers.join('، ') },
    { label: 'مراجعة واعتماد', name: verifiers.join('، ') },
    { label: 'ختم المعمل', stamp: true }
  ])}
      <div class="disc"><ul>
        <li>النتائج تخص العينة المستلمة فقط، وتُفسَّر بمعرفة الطبيب المعالج مع الحالة السريرية للمريض.</li>
        <li>التقرير صادر إلكترونياً من نظام المعمل ومعتمد بتوقيع المراجع الظاهر أعلاه؛ أي تعديل بخط اليد يُلغيه.</li>
        <li>القيم المرجعية قد تختلف حسب العمر والنوع وطريقة التحليل.</li>
      </ul></div>
      ${docFooter(['وثيقة سرية — للمريض والطبيب المعالج فقط'], patient.mrn)}
    </div>`;
  return openPrintWindow('نتائج المعمل', body);
}

/** One verified lab result, from the result row and its order: { sample, result }, order. */
function printLabResult({ sample = {}, result = {} }: Doc = {}, order: Doc = {}, logo?: any) {
  if (result.status && result.status !== 'verified') throw new Error('النتيجة غير معتمدة — اعتمدها أولاً قبل الطباعة');
  const o = order || {};
  return printLabReport({
    patient: {
      name: o.patientName || result.patientName || '', mrn: o.mrn || o.patientMrn || result.mrn || '',
      gender: o.gender || o.patientGender, dateOfBirth: o.dateOfBirth || o.patientDateOfBirth
    },
    reports: [{
      orderId: o.id || result.orderId, barcode: sample.barcode || result.barcode || '', version: result.version,
      sampleType: sample.sampleType || result.sampleType, receivedAt: sample.receivedAt || result.receivedAt, enteredBy: result.enteredByName || result.enteredBy,
      tests: result.tests || [], enteredAt: result.enteredAt, verifiedAt: result.verifiedAt,
      verifiedBy: result.verifiedByName || (typeof result.verifiedBy === 'string' ? result.verifiedBy : '')
    }]
  }, logo);
}

function printRadiologyReport(report: any, order: any, patient: any) {
  const name = (order && order.patientName) || report.patientName || (patient && patient.fullName) || '';
  const mrn = (order && order.patientMrn) || report.mrn || (patient && patient.mrn) || '';
  const exam = (order && order.items && order.items[0] && order.items[0].name) || [report.modality, report.bodyPart].filter(Boolean).join(' — ');
  const status = report.status === 'verified' ? 'معتمد' : report.status === 'final' ? 'نهائي' : 'مسودة';
  const text = (v: any) => `<p class="rtext" dir="auto">${esc(v || '—')}</p>`;
  const body = `
      ${report.status !== 'verified' && report.status !== 'final' ? '<div class="wm wm-void" aria-hidden="true">مسودة</div>' : ''}
      ${letterhead({ title: 'تقرير الأشعة', titleEn: 'Radiology Report', number: report.id ? `#${report.id}` : '',
      lines: [`الحالة: ${esc(status)}`], qr: [report.id && `RAD-${report.id}`, mrn].filter(Boolean).join('|') })}
      ${strip([
      ['المريض', `<b>${esc(name)}</b>`, ltr(mrn)],
      ['الفحص', `<bdi>${esc(exam || '—')}</bdi>`],
      report.visitNumber && ['رقم الزيارة', ltr(report.visitNumber)],
      ['تاريخ التقرير', `<bdi>${esc(fmtDate(report.reportedAt || report.createdAt))}</bdi>`]
    ])}
      <h2 class="sec">النتائج <small>Findings</small></h2>${text(report.findings)}
      <section class="impr"><h3>الخلاصة <small>Impression</small></h3>${text(report.impression)}</section>
      ${report.recommendation ? `<h2 class="sec">التوصيات <small>Recommendation</small></h2>${text(report.recommendation)}` : ''}
      ${signatures([{ label: 'طبيب الأشعة', name: report.reportedByName || '' }, report.verifiedAt ? `اعتُمد ${fmtDate(report.verifiedAt)}` : 'الاعتماد'])}
      ${docFooter(['الصور الكاملة متاحة لدى قسم الأشعة'], report.id ? `RAD-${report.id}` : '')}`;
  return openPrintWindow('تقرير أشعة', body);
}

function printEncounter(encounter: any) {
  const p = encounter.patient || {}; const v = encounter.visit || {};
  const notes = (encounter.notes || []).map((n: any) => `<tr>
      <td class="nowrap"><bdi>${esc(fmtDate(n.createdAt))}</bdi></td>
      <td>${esc(n.chiefComplaint || '')}</td><td>${esc((n.diagnosis || []).join ? (n.diagnosis || []).join(', ') : (n.diagnosis || ''))}</td><td>${esc(n.plan || '')}</td>
    </tr>`).join('') || '<tr><td colspan="4">لا توجد ملاحظات</td></tr>';
  const orders = (encounter.orders || []).map((o: any) => `<tr><td>${esc(o.type || '')}</td><td>${esc((o.items || []).map((i: any) => i.name || i).join(', '))}</td><td>${esc(o.status || '')}</td></tr>`).join('') || '<tr><td colspan="3">لا توجد طلبات</td></tr>';
  const body = `
      ${letterhead({ title: 'ملخص زيارة', titleEn: 'Visit Summary', number: v.id ? `#${v.id}` : '', lines: [esc(fmtDate(v.createdAt))], qr: [p.mrn, v.id].filter(Boolean).join('|') })}
      ${strip([['المريض', `<b>${esc(p.fullName || '')}</b>`, ltr(p.mrn)], ['التخصص', esc(v.specialty || '—')], ['الطبيب', esc(v.doctorName || '—')], ['الهاتف', ltr(p.phone)]])}
      <h2>الملاحظات السريرية</h2>
      <table class="t"><thead><tr><th style="width:17%">الوقت</th><th>الشكوى</th><th>التشخيص</th><th>الخطة</th></tr></thead><tbody>${notes}</tbody></table>
      <h2>الطلبات</h2>
      <table class="t"><thead><tr><th style="width:18%">النوع</th><th>العناصر</th><th style="width:16%">الحالة</th></tr></thead><tbody>${orders}</tbody></table>
      ${signatures([{ label: 'الطبيب المعالج', name: v.doctorName || '' }])}
      ${docFooter([], p.mrn)}`;
  return openPrintWindow('ملخص زيارة', body);
}

function printGenericReport(title: any, subtitle: any, metaRows: any, tableHeaders: any, tableRows: any, footerNote: any) {
  const meta = (metaRows || []).flatMap((r: any) => [[r[0], r[1]], [r[2], r[3]]]).filter(([k]: any) => k);
  const head = (tableHeaders || []).map((h: any) => `<th>${esc(h)}</th>`).join('');
  const rows = (tableRows || []).map((r: any) => `<tr>${r.map((c: any) => `<td>${esc(c ?? '')}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${(tableHeaders || []).length || 1}">لا توجد بيانات</td></tr>`;
  const body = `
      ${letterhead({ title: subtitle || title })}
      ${meta.length ? strip(meta.map(([k, v]: any) => [k, `<bdi>${esc(v ?? '')}</bdi>`])) : ''}
      <h2>${esc(title)}</h2>
      <table class="t"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>
      ${docFooter([esc(footerNote || 'تمت الطباعة من نظام المستشفى')])}`;
  return openPrintWindow(title, body);
}

function printPatientCard(card: any) {
  const body = `
      <div class="head"><div class="brand">بطاقة مريض</div><div class="meta"><strong>${esc(card.mrn)}</strong></div></div>
      <h2 class="center">${esc(card.fullName || '')}</h2>
      <div class="center" style="margin:16px 0">${card.barcodeSvg || ''}</div>
      <div class="center">${card.qrSvg || ''}</div>
      <div class="foot">لا تُطبع بيانات حساسة على السوار، الرقم الطبي فقط</div>`;
  return openPrintWindow(card.mrn, body);
}

/** 80mm slip: queue ticket after check-in or booking confirmation. rows: [[label, value], …] */
function printSlip({ title, big, rows = [], note }: Doc) {
  const body = `
      <div class="center"><div class="brand">المستشفى التخصصي</div><div class="sub">${esc(title)}</div></div>
      ${big != null ? `<div class="big">${esc(big)}</div>` : ''}
      <table>${rows.map(([k, v]: any) => `<tr><th>${esc(k)}</th><td>${esc(v ?? '—')}</td></tr>`).join('')}</table>
      <div class="foot center">${esc(note || '')}<br>${new Date().toLocaleString('ar-EG-u-nu-latn')}</div>`;
  return openPrintWindow(title, body, { slip: true });
}

/** 80mm waiting receipt for a fully collected invoice, from GET /invoices/:id/waiting-receipt */
function printWaitingReceipt(r: any) {
  const amount = (v: any) => `${money(v)} ج.م`;
  const when = (v: any) => new Date(v).toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' });
  const method: Doc = { cash: 'نقدي', card: 'بطاقة', transfer: 'تحويل' };
  const table = (rows: any) => `<table>${rows.filter(Boolean).map(([k, v]: any) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`;
  const body = `
      <div class="center"><div class="brand">المستشفى التخصصي</div><div class="sub">إيصال الانتظار · رقم الدور</div></div>
      <div class="big">${esc(r.visit.queueNumber ?? '—')}</div>
      ${table([
      ['المريض', r.patient.fullName],
      ['رقم الملف', r.patient.mrn],
      ['الطبيب', r.visit.doctorName || ''],
      ['العيادة / التخصص', r.visit.specialty || ''],
      ['رقم الزيارة', r.visit.visitNumber || ''],
      r.visit.openedAt && ['تاريخ الزيارة', when(r.visit.openedAt)]
    ])}
      ${table([
      ['رقم الفاتورة', r.invoiceNumber],
      ...r.items.map((it: any) => [`${it.description}${Number(it.quantity) > 1 ? ` ×${it.quantity}` : ''}`, amount(it.lineTotal)]),
      ['قبل الخصم', amount(r.subtotal)],
      Number(r.discount) > 0 && [`خصم ${Number(r.discountPercent)}%`, `-${amount(r.discount)}`],
      ['الإجمالي', amount(r.total)],
      Number(r.companyShare) > 0 && ['نصيب الشركة', `-${amount(r.companyShare)}`],
      Number(r.hospitalShare) > 0 && ['نصيب المستشفى', `-${amount(r.hospitalShare)}`],
      (Number(r.companyShare) > 0 || Number(r.hospitalShare) > 0) && ['نصيب المريض', amount(r.patientShare)],
      ['المدفوع', amount(r.paidAmount)],
      ['المتبقي', amount(r.remaining ?? Number(r.total) - Number(r.paidAmount))]
    ])}
      ${table([
      ...r.receipts.flatMap((p: any) => [
        [`إيصال السداد ${p.receiptNumber}`, `${amount(p.amount)} · ${method[p.method] || p.method}`],
        p.bookReceiptNumber && ['رقم السند الدفتري', p.bookReceiptNumber]
      ]),
      ['المحصّل', r.receipts[0]?.collectedBy || ''],
      ['وقت الطباعة', when(r.printedAt)]
    ])}
      <div class="foot center">نسخة رقم ${esc(r.copy)} · يرجى الانتظار حتى يُنادى عليك</div>`;
  return openPrintWindow('إيصال الانتظار', body, { slip: true });
}

export const HospitalPrint = { printWaitingReceipt, printElement, printPatientCard, printSlip, printInvoice, printPaymentReceipt, printPatientFile, printPharmacyInvoice, printLabReport, printLabResult, printRadiologyReport, printEncounter, printGenericReport, openPrintWindow, setHospitalInfo, applyHospitalProfile, loadHospitalProfile, amountInWords, parts: { letterhead, docFooter, signatures, strip, box }, money, esc };

// src/runtime/table-tools.ts and treasury.ts call it from window.
global.HospitalPrint = HospitalPrint;
