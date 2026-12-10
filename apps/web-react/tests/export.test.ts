import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import ExcelJS from 'exceljs';

type Spec = { title: string; subtitle?: string; meta?: Array<[string, unknown]>; columns: Array<string | { label: string; type?: string; total?: boolean }>; rows: unknown[][]; foot?: unknown[][] };
type Api = { buildXlsx(spec: Spec): Uint8Array; parseNumber(v: unknown): { value: number; money: boolean } | null };

// export.js is a plain browser script: run it in a sandbox and take what it puts on window.
const source = readFileSync(fileURLToPath(new URL('../../web/assets/js/export.js', import.meta.url)), 'utf8');
function load(lang: 'ar' | 'en' = 'ar'): Api {
  const sandbox: Record<string, unknown> = { TextEncoder, Uint8Array, Uint32Array, DataView, ArrayBuffer, Date, Math, Number, String, JSON };
  sandbox.window = sandbox;
  sandbox.i18n = { lang, tx: (s: string) => ({ 'الإيرادات': 'Revenue', 'المبلغ': 'Amount', 'الإجمالي': 'Total' } as Record<string, string>)[s] ?? s };
  runInNewContext(source, sandbox);
  return sandbox.HospitalExport as Api;
}

async function read(bytes: Uint8Array) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  return wb.worksheets[0];
}

describe('HospitalExport.parseNumber', () => {
  const { parseNumber } = load();
  it('reads money, Arabic-Indic digits and thousands', () => {
    expect(parseNumber('1,250.50 ج.م')).toEqual({ value: 1250.5, money: true });
    expect(parseNumber('٣٤٥')).toEqual({ value: 345, money: false });
    expect(parseNumber('-12.00')).toEqual({ value: -12, money: true });
  });
  it('keeps codes, phones and dates as text', () => {
    expect(parseNumber('00123')).toBeNull();
    expect(parseNumber('01001234567')).toBeNull();
    expect(parseNumber('2026-12-10')).toBeNull();
    expect(parseNumber('INV-0001')).toBeNull();
    expect(parseNumber('')).toBeNull();
  });
});

describe('HospitalExport.buildXlsx', () => {
  it('writes a right-to-left workbook with typed numbers and a totals row', async () => {
    const { buildXlsx } = load('ar');
    const bytes = buildXlsx({
      title: 'الإيرادات',
      meta: [['من', '2026-12-01'], ['إلى', '2026-12-10']],
      columns: ['البند', { label: 'المبلغ', total: true }, 'الكود'],
      rows: [['كشف', '1,200.00', '00017'], ['تحليل <دم> & "سكر"', '300.50', '0021'], ['=SUM(A1)', '—', '']]
    });
    const ws = await read(bytes);
    expect(ws.views[0].rightToLeft).toBe(true);
    expect(ws.getCell('A1').value).toBe('الإيرادات');
    const header = ws.getRow(5);
    expect(header.getCell(1).value).toBe('البند');
    expect(header.getCell(2).value).toBe('المبلغ');
    expect(ws.getCell('B6').value).toBe(1200);
    expect(ws.getCell('B6').numFmt).toBe('#,##0.00');
    expect(ws.getCell('C6').value).toBe('00017');
    expect(ws.getCell('A7').value).toBe('تحليل <دم> & "سكر"');
    // a formula-looking cell stays text
    expect(ws.getCell('A8').value).toBe('=SUM(A1)');
    expect(ws.getCell('A9').value).toBe('الإجمالي');
    expect(ws.getCell('B9').value).toBeCloseTo(1500.5);
  });

  it('follows the English interface', async () => {
    const { buildXlsx } = load('en');
    const ws = await read(buildXlsx({ title: 'الإيرادات', columns: [{ label: 'المبلغ', total: true }], rows: [['10']] }));
    expect(ws.views[0].rightToLeft).toBeFalsy();
    expect(ws.getCell('A1').value).toBe('Revenue');
    expect(ws.getCell('A4').value).toBe('Amount');
  });

  it('handles an empty list', async () => {
    const { buildXlsx } = load();
    const ws = await read(buildXlsx({ title: 'فارغ', columns: ['أ', 'ب'], rows: [] }));
    expect(ws.getCell('A4').value).toBe('أ');
  });
});
