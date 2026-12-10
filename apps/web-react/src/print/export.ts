/**
 * Shared report export: a real .xlsx file (written here, no library) and a printable PDF report on the hospital letterhead.
 * Every list uses the same two calls:
 *   HospitalExport.excel({ title, subtitle, meta, columns, rows, foot, filename })
 *   HospitalExport.pdf({ ...same })
 * columns: [{ label, type: 'text' | 'number' | 'money', total: true }]; rows: arrays of cell values.
 * HospitalExport.fromTable(table) reads a rendered <table> (only the rows the search left visible).
 * pdf() uses ./print.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- report specs come from every screen */
// Moved from apps/web/assets/js/export.js; the files it writes are unchanged.
import './print';

const global = (typeof window !== 'undefined' ? window : globalThis) as any;
const isEn = () => (global.i18n?.lang || global.document?.documentElement.lang) === 'en';
const tx = (s: any) => {
  const text = String(s ?? '');
  if (!isEn() || !text) return text;
  try { return global.i18n?.tx ? global.i18n.tx(text) : text; } catch { return text; }
};

// ---------- numbers ----------
const DIGITS = /[٠-٩۰-۹]/g;
const latin = (s: any) => String(s).replace(DIGITS, (d) => {
  const c = d.charCodeAt(0);
  return String(c >= 0x06F0 ? c - 0x06F0 : c - 0x0660);
}).replace(/٫/g, '.').replace(/٬/g, ',').replace(/−/g, '-');
const CURRENCY = /\s*(ج\.?\s?م\.?|جنيه|EGP|LE)\s*/gi;

/** A cell text as a number, or null when it is text (codes with leading zeros, phone numbers, dates, …). */
function parseNumber(text: any) {
  if (typeof text === 'number') return Number.isFinite(text) ? { value: text, money: false } : null;
  const raw = latin(String(text ?? '')).trim();
  if (!raw) return null;
  const money = CURRENCY.test(raw);
  CURRENCY.lastIndex = 0;
  const s = raw.replace(CURRENCY, '').trim();
  CURRENCY.lastIndex = 0;
  if (!/^-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(s)) return null;
  const digits = s.replace(/[-,.]/g, '');
  if (/^-?0\d/.test(s) || digits.length > 15) return null;
  if (!s.includes(',') && !s.includes('.') && digits.length > 9) return null;
  return { value: Number(s.replace(/,/g, '')), money: money || /\.\d{2}$/.test(s) };
}

const EMPTY = new Set(['', '—', '-', '–']);
/** Guesses each column's type from its cells, unless the column says it. */
function inferTypes(columns: any, rows: any) {
  return columns.map((col: any, i: any) => {
    if (col.type) return col;
    let seen = 0;
    let money = false;
    for (const r of rows) {
      if (!Array.isArray(r)) continue;
      const v = r[i];
      if (v == null || EMPTY.has(String(v).trim())) continue;
      const n = parseNumber(v);
      if (!n) return { ...col, type: 'text' };
      seen += 1;
      money = money || n.money;
    }
    return { ...col, type: seen ? (money ? 'money' : 'number') : 'text' };
  });
}

/** Adds the totals row for columns marked total: true (first cell says "الإجمالي"). */
function totalsRow(columns: any, rows: any) {
  if (!columns.some((c: any) => c.total)) return null;
  const out = columns.map((c: any) => {
    if (!c.total) return '';
    return rows.reduce((sum: any, r: any) => sum + (Array.isArray(r) ? parseNumber(r[columns.indexOf(c)])?.value || 0 : 0), 0);
  });
  if (out[0] === '') out[0] = 'الإجمالي';
  return out;
}

function normalize(spec: any) {
  // A row is an array of cells, or { section: 'heading' } / { head: [...] } inside a report made of several tables.
  const rows = (spec.rows || []).map((r: any) => (Array.isArray(r) || (r && (r.section != null || r.head)) ? r : []));
  const columns = inferTypes((spec.columns || []).map((c: any) => (typeof c === 'string' ? { label: c } : { ...c })), rows);
  const foot = [...(spec.foot || [])];
  const tot = totalsRow(columns, rows);
  if (tot) foot.push(tot);
  return {
    title: tx(spec.title || 'تقرير'),
    subtitle: spec.subtitle ? tx(spec.subtitle) : '',
    meta: (spec.meta || []).filter((m: any) => m && m[1] != null && m[1] !== '').map(([k, v]: any) => [tx(k), String(v)]),
    columns: columns.map((c: any) => ({ ...c, label: tx(c.label) })),
    rows,
    foot: foot.map((r) => r.map((v: any, i: any) => (i === 0 && typeof v === 'string' ? tx(v) : v))),
    filename: spec.filename
  };
}

// ---------- reading a table on screen ----------
const INLINE = new Set(['B', 'STRONG', 'I', 'EM', 'BDI', 'BDO', 'SUP', 'SUB', 'SMALL', 'U', 'MARK', 'ABBR', 'A']);
function cellText(cell: any) {
  const clone = cell.cloneNode(true);
  // Form controls keep what they show; buttons and icons are dropped.
  cell.querySelectorAll('select, input, textarea').forEach((el: any, i: any) => {
    const twin = clone.querySelectorAll('select, input, textarea')[i];
    if (!twin) return;
    let v = '';
    if (el.tagName === 'SELECT') v = el.selectedOptions[0]?.textContent || '';
    else if (el.type === 'checkbox' || el.type === 'radio') v = el.checked ? '✓' : '';
    else if (!['button', 'submit', 'hidden', 'file'].includes(el.type)) v = el.value || '';
    twin.replaceWith(document.createTextNode(v));
  });
  clone.querySelectorAll('button, svg, .no-print, .noprint, [data-no-export], [hidden], .sr-only').forEach((n: any) => n.remove());
  // Separate pieces that sit in their own elements ("Clinics" + badge "4 services"), but not inline text formatting.
  clone.querySelectorAll('*').forEach((n: any) => { if (!INLINE.has(n.tagName)) { n.before(' '); n.after(' '); } });
  clone.querySelectorAll('br').forEach((n: any) => n.replaceWith(' '));
  return clone.textContent.replace(/\s+/g, ' ').trim();
}

/** Expands colspans so every row has one entry per column. */
function rowCells(row: any) {
  const out: any[] = [];
  for (const cell of row.cells) {
    out.push({ text: cellText(cell), value: cell.dataset.value, cell });
    for (let k = 1; k < cell.colSpan; k += 1) out.push({ text: '', cell: null });
  }
  return out;
}

const shown = (row: any) => !row.hidden && !row.dataset.ttEmpty && row.style.display !== 'none' && !row.hasAttribute('data-no-export')
  && !row.classList.contains('tt-filters');

/** { columns, rows, foot } from a rendered table: the visible body rows, without action-only columns. */
function fromTable(table: any) {
  const headRows = table.tHead ? [...table.tHead.rows].filter(shown) : [];
  let head = headRows.length ? rowCells(headRows[headRows.length - 1]) : [];
  let bodyRows = [...table.tBodies].flatMap((b) => [...b.rows]).filter(shown);
  if (!head.length && bodyRows[0] && [...bodyRows[0].cells].every((c) => c.tagName === 'TH')) {
    head = rowCells(bodyRows[0]);
    bodyRows = bodyRows.slice(1);
  }
  const body = bodyRows.map(rowCells);
  const foot = table.tFoot ? [...table.tFoot.rows].filter(shown).map(rowCells) : [];
  const width = Math.max(head.length, ...body.map((r) => r.length), ...foot.map((r) => r.length), 0);
  const keep: any[] = [];
  for (let i = 0; i < width; i += 1) {
    const th = head[i]?.cell;
    if (th?.hasAttribute('data-no-export')) continue;
    // A column of buttons only (actions) has a heading but no data: leave it out when there are rows.
    const data = body.some((r) => r[i]?.text) || foot.some((r) => r[i]?.text);
    if (data || (!body.length && head[i]?.text)) keep.push(i);
  }
  const value = (c: any) => (c?.value != null && c.value !== '' ? c.value : c?.text ?? '');
  const columns = keep.map((i) => {
    const th = head[i]?.cell;
    const type = th?.dataset.type;
    return { label: head[i]?.text || '', ...(type ? { type } : {}) };
  });
  return {
    columns,
    rows: body.map((r) => keep.map((i) => value(r[i]))),
    foot: foot.map((r) => keep.map((i) => value(r[i])))
  };
}

/** One sheet from a report made of headings and several tables (financial statements and the like). */
function fromContainer(root: any) {
  const rows: any[] = [];
  let width = 0;
  root.querySelectorAll('h2, h3, h4, table').forEach((el: any) => {
    const off = el.closest('[data-no-export]');
    if ((off && off !== root && root.contains(off)) || el.parentElement?.closest('table')) return;
    if (el.tagName !== 'TABLE') { const t = cellText(el); if (t) rows.push({ section: t }); return; }
    const t = fromTable(el);
    width = Math.max(width, t.columns.length);
    if (t.columns.some((c) => c.label)) rows.push({ head: t.columns.map((c) => c.label) });
    rows.push(...t.rows, ...t.foot);
  });
  return { columns: Array.from({ length: width }, () => ({ label: '' })), rows };
}

/** The title of the panel a table sits in. */
function titleFor(el: any) {
  const own = el.closest('[data-export-title]')?.dataset.exportTitle;
  if (own) return own;
  const cap = el.querySelector?.('caption')?.textContent.trim();
  if (cap) return cap;
  // The nearest heading before the table, inside its panel (a panel can hold several titled tables).
  const panel = el.closest('.panel, section, .card, .modal, dialog, .drawer');
  const isHeading = (n: any) => n.matches('h1, h2, h3, h4, .panel-title, .h2-row, .section-head');
  let text = '';
  for (let node = el; node && !text; node = node.parentElement) {
    for (let sib = node.previousElementSibling; sib && !text; sib = sib.previousElementSibling) {
      const h = isHeading(sib) ? sib : [...(sib.querySelectorAll?.('h1, h2, h3, h4, .panel-title') || [])].pop();
      if (h && !h.closest('table')) {
        const span = h.matches('.panel-title, .h2-row, .section-head') ? h.querySelector('span, h2, h3') || h : h;
        text = cellText(span);
      }
    }
    if (node === panel) break;
  }
  return text || document.querySelector('.page-title, h1')?.textContent.trim() || document.title || 'تقرير';
}

// ---------- xlsx writer ----------
const enc = new TextEncoder();
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (bytes: any) => {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i += 1) c = CRC[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
};

/** A stored (uncompressed) zip: enough for xlsx, which Excel opens either way. */
function zip(files: any) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts: any[] = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const nameBytes = enc.encode(name);
    const data = enc.encode(text);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034B50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true); local.setUint16(10, time, true); local.setUint16(12, date, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true); local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014B50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true); cen.setUint16(12, time, true); cen.setUint16(14, date, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, nameBytes.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const size = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054B50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

// eslint-disable-next-line no-control-regex
const xml = (s: any) => String(s ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
  .replace(/[&<>"]/g, (c: string) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]);
const colName = (i: any) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

// Styles: 0 plain · 1 title · 2 header · 3 money · 4 total text · 5 total money · 6 note · 7 number · 8 total number
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>
<fonts count="5"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="14"/><color rgb="FF0A63D1"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font><font><sz val="10"/><color rgb="FF636366"/><name val="Arial"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0A63D1"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF4FC"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="thin"><color rgb="FF9FB8DA"/></top><bottom style="thin"><color rgb="FF9FB8DA"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="9">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="164" fontId="3" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/** The .xlsx bytes for a report spec (see the top of this file). */
function buildXlsx(input: any) {
  const spec = normalize(input);
  const rtl = !isEn();
  const cols = Math.max(spec.columns.length, 1);
  const last = colName(cols - 1);
  const lines = [];
  const widths = spec.columns.map((c: any) => Math.max(8, String(c.label).length + 2));
  const note = (r: any, val: any, style: any) => `<row r="${r}"><c r="A${r}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xml(val)}</t></is></c></row>`;
  const merges = [];
  let r = 1;
  lines.push(note(r, spec.title, 1)); merges.push(`A${r}:${last}${r}`); r += 1;
  const info = [spec.subtitle, ...spec.meta.map(([k, v]: any) => `${k}: ${v}`)].filter(Boolean).join('   ·   ');
  if (info) { lines.push(note(r, info, 6)); merges.push(`A${r}:${last}${r}`); r += 1; }
  lines.push(note(r, `${tx('طُبع')} ${new Date().toLocaleString(isEn() ? 'en-GB' : 'ar-EG-u-nu-latn')}`, 6)); merges.push(`A${r}:${last}${r}`); r += 1;
  r += 1;
  // A key/value table has no headings: no header band then.
  const hasHead = spec.columns.some((c: any) => c.label);
  const headerRow = hasHead ? r : r - 1;
  if (hasHead) {
    lines.push(`<row r="${r}" ht="22" customHeight="1">${spec.columns.map((c: any, i: any) => `<c r="${colName(i)}${r}" t="inlineStr" s="2"><is><t xml:space="preserve">${xml(c.label)}</t></is></c>`).join('')}</row>`);
    r += 1;
  }
  const cell = (v: any, i: any, row: any, total: any) => {
    const ref = `${colName(i)}${row}`;
    const type = spec.columns[i]?.type;
    const n = (type === 'money' || type === 'number') ? parseNumber(v) : null;
    if (n) {
      const s = type === 'money' ? (total ? 5 : 3) : (total ? 8 : 7);
      widths[i] = Math.max(widths[i] || 8, String(n.value.toFixed(2)).length + 4);
      return `<c r="${ref}" s="${s}"><v>${n.value}</v></c>`;
    }
    const text = String(v ?? '');
    if (!text && !total) return '';
    widths[i] = Math.max(widths[i] || 8, Math.min(60, text.length + 2));
    return `<c r="${ref}" t="inlineStr" s="${total ? 4 : 0}"><is><t xml:space="preserve">${xml(text)}</t></is></c>`;
  };
  const band = (row: any, text: any, style: any) => `<row r="${row}"><c r="A${row}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xml(text)}</t></is></c></row>`;
  for (const row of spec.rows) {
    if (row.section != null) { lines.push(band(r, row.section, 1)); merges.push(`A${r}:${last}${r}`); }
    else if (row.head) lines.push(`<row r="${r}">${row.head.map((v: any, i: any) => `<c r="${colName(i)}${r}" t="inlineStr" s="4"><is><t xml:space="preserve">${xml(v)}</t></is></c>`).join('')}</row>`);
    else lines.push(`<row r="${r}">${row.map((v: any, i: any) => cell(v, i, r, false)).join('')}</row>`);
    r += 1;
  }
  const lastData = r - 1;
  for (const row of spec.foot) {
    const full = spec.columns.map((_: any, i: any) => row[i] ?? '');
    lines.push(`<row r="${r}">${full.map((v: any, i: any) => cell(v, i, r, true)).join('')}</row>`); r += 1;
  }
  const filter = spec.rows.length && hasHead && spec.rows.every(Array.isArray) ? `<autoFilter ref="A${headerRow}:${last}${lastData}"/>` : '';
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<sheetViews><sheetView workbookViewId="0"${rtl ? ' rightToLeft="1"' : ''}><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="18"/>
<cols>${spec.columns.map((_: any, i: any) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(60, widths[i] || 10) + 2}" customWidth="1"/>`).join('') || '<col min="1" max="1" width="20" customWidth="1"/>'}</cols>
<sheetData>${lines.join('')}</sheetData>
${filter}
<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>
<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup paperSize="9" orientation="${cols > 7 ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
  const sheetName = xml(spec.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).trim() || 'Report');
  const names = filter ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${sheetName.replace(/'/g, "''")}'!$A$${headerRow}:$${last}$${lastData}</definedName></definedNames>` : '';
  return zip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets>${names}</workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/worksheets/sheet1.xml', sheet],
    ['xl/styles.xml', STYLES]
  ]);
}

const stamp = () => new Date().toISOString().slice(0, 10);
const fileName = (spec: any, ext: any) => {
  const base = String(spec.filename || spec.title || 'report').replace(/\.(xlsx|pdf|csv)$/i, '')
    .replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'report';
  return `${base}${spec.filename ? '' : `-${stamp()}`}.${ext}`;
};

function download(name: any, bytes: any, type: any) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bytes], { type })), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/** Downloads the report as an Excel workbook. */
function excel(spec: any) {
  const title = tx(spec.title || 'تقرير');
  download(fileName({ ...spec, title }, 'xlsx'), buildXlsx(spec), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

// ---------- PDF (print window) ----------
function reportHtml(input: any) {
  const P = global.HospitalPrint;
  const spec = normalize(input);
  const esc = P.esc;
  const fmtCell = (v: any, c: any) => {
    if (c?.type === 'money' || c?.type === 'number') {
      const n = parseNumber(v);
      if (n) return `<bdi>${n.value.toLocaleString('en-US', c.type === 'money' ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 3 })}</bdi>`;
    }
    const text = String(v ?? '');
    return text ? esc(text) : '';
  };
  const cls = (c: any) => (c?.type === 'money' || c?.type === 'number' ? ' class="num"' : '');
  const head = spec.columns.map((c: any) => `<th${cls(c)}>${esc(c.label)}</th>`).join('');
  const span = Math.max(1, spec.columns.length);
  const rows = spec.rows.map((r: any) => {
    if (r.section != null) return `<tr class="sec"><th colspan="${span}">${esc(r.section)}</th></tr>`;
    if (r.head) return `<tr class="sub-h">${spec.columns.map((c: any, i: any) => `<th${cls(c)}>${esc(r.head[i] ?? '')}</th>`).join('')}</tr>`;
    return `<tr>${spec.columns.map((c: any, i: any) => `<td${cls(c)}>${fmtCell(r[i], c)}</td>`).join('')}</tr>`;
  }).join('')
    || `<tr><td colspan="${span}">${esc(tx('لا توجد بيانات'))}</td></tr>`;
  const foot = spec.foot.map((r) => `<tr class="strong">${spec.columns.map((c: any, i: any) => `<td${cls(c)}>${fmtCell(r[i], c)}</td>`).join('')}</tr>`).join('');
  const meta = [...spec.meta, [tx('عدد السجلات'), String(spec.rows.filter(Array.isArray).length)]];
  const who = global.session?.user?.fullName || global.session?.user?.name || global.session?.user?.username || '';
  return P.parts.letterhead({ title: spec.title, lines: spec.subtitle ? [esc(spec.subtitle)] : [] })
    + P.parts.strip(meta.map(([k, v]: any) => [esc(k), `<bdi>${esc(v)}</bdi>`]))
    + `<table class="t rep">${spec.columns.some((c: any) => c.label) ? `<thead><tr>${head}</tr></thead>` : ''}<tbody>${rows}</tbody>${foot ? `<tfoot>${foot}</tfoot>` : ''}</table>`
    + P.parts.docFooter([who ? esc(`${tx('بواسطة')} ${who}`) : ''].filter(Boolean));
}

/** Opens the print dialog with the report on the letterhead; "Save as PDF" there gives the PDF file. */
function pdf(spec: any) {
  const P = global.HospitalPrint;
  if (!P) throw new Error('print module not loaded');
  const cols = (spec.columns || []).length;
  return P.openPrintWindow(tx(spec.title || 'تقرير'), reportHtml(spec), { landscape: cols > 7, lang: isEn() ? 'en' : 'ar' });
}

export const HospitalExport = { excel, pdf, fromTable, fromContainer, titleFor, buildXlsx, parseNumber, reportHtml };

// The plain scripts that are left (table-tools.js, treasury.js) call it from window.
global.HospitalExport = HospitalExport;
