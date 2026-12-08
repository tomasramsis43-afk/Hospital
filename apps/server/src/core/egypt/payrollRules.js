/**
 * Egyptian payroll rules: employee social insurance and salary income tax.
 * Figures are the 2026 values published by Andersen Egypt (tax) and
 * Native Teams (insurance caps). They change every year, so the accountant
 * must confirm them before the first real payroll and update RULES.
 */
const RULES = {
  year: 2026,
  insurance: { employeeRate: 0.11, employerRate: 0.1875, minWage: 2700, maxWage: 16700 },
  tax: {
    personalExemption: 20000,
    // Annual bands applied to income after the personal exemption.
    brackets: [
      { upTo: 40000, rate: 0 },
      { upTo: 55000, rate: 0.10 },
      { upTo: 70000, rate: 0.15 },
      { upTo: 200000, rate: 0.20 },
      { upTo: 400000, rate: 0.225 },
      { upTo: 1200000, rate: 0.25 },
      { upTo: Infinity, rate: 0.275 }
    ]
  }
};

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

function insurableWage(basicWage, rules = RULES) {
  const wage = Number(basicWage) || 0;
  if (wage <= 0) return 0;
  return Math.min(Math.max(wage, rules.insurance.minWage), rules.insurance.maxWage);
}

function annualTax(annualTaxable, rules = RULES) {
  let remaining = Math.max(0, Number(annualTaxable) || 0);
  let lower = 0;
  let tax = 0;
  for (const band of rules.tax.brackets) {
    if (remaining <= 0) break;
    const width = band.upTo === Infinity ? remaining : Math.min(remaining, band.upTo - lower);
    tax += width * band.rate;
    remaining -= width;
    lower = band.upTo;
  }
  return tax;
}

/**
 * @param {{base:number, earned:number, insured?:boolean}} input base = monthly basic salary,
 *   earned = salary after absence deduction (the taxable monthly pay),
 *   insured = false for an employee not covered by social insurance (default true).
 */
function calculate({ base, earned, insured = true }, rules = RULES) {
  // A non-insured employee has no insurable wage, so no insurance on either side.
  const wage = insured ? insurableWage(base, rules) : 0;
  // Never deduct more insurance than the employee actually earned this month.
  const insuranceEmployee = Math.min(round2(wage * rules.insurance.employeeRate), Math.max(0, round2(earned)));
  const insuranceEmployer = round2(wage * rules.insurance.employerRate);
  const annualTaxable = (Number(earned) - insuranceEmployee) * 12 - rules.tax.personalExemption;
  const incomeTax = round2(annualTax(annualTaxable, rules) / 12);
  return { insurableWage: wage, insuranceEmployee, insuranceEmployer, incomeTax };
}

module.exports = { RULES, insurableWage, annualTax, calculate, round2 };
