const test = require('node:test');
const assert = require('node:assert/strict');
const { validateFile, MAX_DOCUMENT_BYTES } = require('../src/modules/hr/employee-files.service');

const pdf = Buffer.from('%PDF-1.7\ncontents');
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd9]);

test('employee documents accept only matching PDF, PNG, and JPEG signatures', () => {
  assert.doesNotThrow(() => validateFile(pdf, 'application/pdf'));
  assert.doesNotThrow(() => validateFile(png, 'image/png'));
  assert.doesNotThrow(() => validateFile(jpeg, 'image/jpeg'));
  assert.throws(() => validateFile(pdf, 'image/png'), /لا يطابق محتواه/);
  assert.throws(() => validateFile(Buffer.from('not a PDF'), 'application/pdf'), /لا يطابق محتواه/);
  assert.throws(() => validateFile(pdf, 'text/plain'), /غير مدعوم/);
});

test('employee document uploads reject empty and oversized content', () => {
  assert.throws(() => validateFile(Buffer.alloc(0), 'application/pdf'), /فارغ/);
  assert.equal(MAX_DOCUMENT_BYTES, 5 * 1024 * 1024);
  assert.throws(() => validateFile(Buffer.alloc(MAX_DOCUMENT_BYTES + 1), 'application/pdf'), /5 ميجابايت/);
});
