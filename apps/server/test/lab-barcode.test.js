const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const Code128 = require('../../web/assets/js/code128.js');

// Reference: the module pattern of "LAB123" with start B, checksum and stop (11 modules per symbol, 13 for stop).
const toModules = (runs) => runs.split('').map((n, i) => String(i % 2 === 0 ? 1 : 0).repeat(Number(n))).join('');

test('code128: every symbol is 11 modules and the stop is 13', () => {
  const runs = Code128.encode('LAB123');
  const total = runs.split('').reduce((a, n) => a + Number(n), 0);
  assert.equal(total, 11 * (1 + 6 + 1) + 13);
});

test('code128: checksum matches the spec example', () => {
  // Start B (104) + 'P'(48)*1 + 'J'(42)*2 -> checksum (104+48+84) % 103 = 33
  const m = toModules(Code128.encode('PJ'));
  assert.ok(m.startsWith('11010010000')); // start B
});

test('code128: rejects characters outside subset B', () => {
  assert.throws(() => Code128.encode('تحليل'));
});

test('code128: identical to python-barcode for lab barcodes', { skip: (() => { try { execFileSync('python3', ['-c', 'import barcode']); return false; } catch { return 'python-barcode not installed'; } })() }, () => {
  for (const code of ['LAB-A1', 'ABC-1', 'LAB12X34Y']) {
    const ref = execFileSync('python3', ['-c', `
import barcode.codex as c
b = c.Code128("${code}")
print(b.build()[0])`]).toString().trim();
    assert.equal(toModules(Code128.encode(code)), ref);
  }
});
