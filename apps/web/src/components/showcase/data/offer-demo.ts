/**
 * DEMO ONLY. Illustrative offer arithmetic so the showcase can recalculate live.
 * Real screens must take every rate, ceiling, band and rounding rule from @solarhr/rules by
 * effective date and do the arithmetic in @solarhr/payroll. Nothing here is policy.
 */
import type { Grade } from './org';

export const demoBands: Partial<Record<Grade, { min: bigint; max: bigint }>> = {
  L5: { min: 12_00_000_00n, max: 18_00_000_00n },
  L6: { min: 16_00_000_00n, max: 24_00_000_00n },
  L7: { min: 22_00_000_00n, max: 32_00_000_00n },
  L8: { min: 30_00_000_00n, max: 42_00_000_00n },
};

/** Illustrative parameters, in basis points or paise. */
const demo = {
  hraOfBasicBp: 4000n,
  retirementBp: 1200n,
  retirementWageCapMonthly: 15_000_00n,
  gratuityBp: 481n,
  monthlyProfessionTax: 200_00n,
  incomeTaxEstimateBp: 900n,
  insuranceAnnual: 18_000_00n,
};

const bp = (v: bigint, b: bigint) => (v * b) / 10_000n;
/** Round to the nearest rupee (demo rounding). */
const rupee = (paise: bigint) => ((paise + 50n) / 100n) * 100n;

export interface OfferInput {
  fixed: bigint; // annual fixed CTC, paise
  basicBp: bigint; // basic as share of fixed
  variableBp: bigint; // variable target as share of fixed
  joiningBonus: bigint;
}

export function computeOffer(i: OfferInput) {
  const basic = rupee(bp(i.fixed, i.basicBp));
  const hra = rupee(bp(basic, demo.hraOfBasicBp));
  const monthlyBasic = basic / 12n;
  const retirementWage =
    monthlyBasic < demo.retirementWageCapMonthly ? monthlyBasic : demo.retirementWageCapMonthly;
  const employerRetirement = rupee(bp(retirementWage, demo.retirementBp) * 12n);
  const gratuity = rupee(bp(basic, demo.gratuityBp));
  const special = i.fixed - basic - hra - employerRetirement - gratuity;
  const variable = rupee(bp(i.fixed, i.variableBp));
  const ctc = i.fixed + variable;
  const monthlyGross = (basic + hra + (special > 0n ? special : 0n)) / 12n;
  const employeeRetirement = rupee(bp(retirementWage, demo.retirementBp));
  const tax = rupee(bp(monthlyGross, demo.incomeTaxEstimateBp));
  const inHand = monthlyGross - employeeRetirement - demo.monthlyProfessionTax - tax;
  const employerCost = ctc + demo.insuranceAnnual + i.joiningBonus;
  return {
    basic,
    hra,
    special,
    employerRetirement,
    gratuity,
    variable,
    ctc,
    monthlyGross,
    inHand,
    employerCost,
    tax,
    employeeRetirement,
  };
}
