const test = require('node:test');
const assert = require('node:assert');
const { calculate, annualTax, insurableWage } = require('../src/core/egypt/payrollRules');
const { parseNationalId } = require('../src/core/egypt/nationalId');

test('insurance wage is clamped to the minimum and maximum', () => {
  assert.strictEqual(insurableWage(1000), 2700);
  assert.strictEqual(insurableWage(10000), 10000);
  assert.strictEqual(insurableWage(40000), 16700);
  assert.strictEqual(insurableWage(0), 0);
});

test('annual tax follows the progressive bands', () => {
  assert.strictEqual(annualTax(40000), 0);
  assert.strictEqual(annualTax(55000), 1500);
  assert.strictEqual(annualTax(70000), 1500 + 2250);
  assert.strictEqual(annualTax(200000), 1500 + 2250 + 26000);
  assert.strictEqual(annualTax(0), 0);
});

test('low salary pays insurance but no income tax', () => {
  const r = calculate({ base: 3000, earned: 3000 });
  assert.strictEqual(r.insuranceEmployee, 330);
  assert.strictEqual(r.insuranceEmployer, 562.5);
  assert.strictEqual(r.incomeTax, 0);
});

test('high salary hits the insurance cap and pays tax', () => {
  const r = calculate({ base: 45000, earned: 45000 });
  assert.strictEqual(r.insuranceEmployee, 1837);
  // annual taxable = (45000 - 1837) * 12 - 20000 = 497956
  const expected = annualTax((45000 - 1837) * 12 - 20000) / 12;
  assert.strictEqual(r.incomeTax, Math.round(expected * 100) / 100);
  assert.ok(r.incomeTax > 0);
});

test('national id gives birth date, sex and governorate', () => {
  const info = parseNationalId('29001010101010');
  assert.deepStrictEqual(info, { dateOfBirth: '1990-01-01', gender: 'male', governorate: 'القاهرة', governorateCode: '01' });
  const f = parseNationalId('30501152100122');
  assert.strictEqual(f.dateOfBirth, '2005-01-15');
  assert.strictEqual(f.gender, 'female');
  assert.strictEqual(f.governorate, 'الجيزة');
});

test('invalid national ids are rejected', () => {
  assert.strictEqual(parseNationalId('1234'), null);
  assert.strictEqual(parseNationalId('29013320101010'), null);
  assert.strictEqual(parseNationalId('29001019901010'), null);
  assert.strictEqual(parseNationalId('49001010101010'), null);
  assert.strictEqual(parseNationalId(undefined), null);
});

test('a fully absent month never produces negative pay', () => {
  const r = calculate({ base: 3000, earned: 0 });
  assert.strictEqual(r.insuranceEmployee, 0);
  assert.strictEqual(r.incomeTax, 0);
});

test('a non-insured employee pays no social insurance on either side', () => {
  const r = calculate({ base: 3000, earned: 3000, insured: false });
  assert.strictEqual(r.insurableWage, 0);
  assert.strictEqual(r.insuranceEmployee, 0);
  assert.strictEqual(r.insuranceEmployer, 0);
  assert.strictEqual(r.incomeTax, 0);
});

test('a non-insured employee is taxed on the full salary without an insurance deduction', () => {
  const r = calculate({ base: 45000, earned: 45000, insured: false });
  assert.strictEqual(r.insuranceEmployee, 0);
  const expected = annualTax(45000 * 12 - 20000) / 12;
  assert.strictEqual(r.incomeTax, Math.round(expected * 100) / 100);
  const insured = calculate({ base: 45000, earned: 45000 });
  assert.ok(r.incomeTax > insured.incomeTax, 'no insurance deduction means more taxable pay');
});

test('insured is the default when the flag is omitted', () => {
  assert.deepStrictEqual(calculate({ base: 3000, earned: 3000 }), calculate({ base: 3000, earned: 3000, insured: true }));
});
