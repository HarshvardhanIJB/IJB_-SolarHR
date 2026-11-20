import type { PayrollPolicy, StatutorySettings } from '@solarhr/payroll';

/*
 * Inputs the designer and the validator need to run the payroll engine for a sample employee.
 * They are NOT payroll policy for real runs (the payroll run package decides those): they only
 * make a preview and a validation reproducible. The rounding formulas are ordinary formula-language
 * text, the same shape the engine's own tests use; nothing here is a statutory rate, ceiling or
 * threshold.
 */
export const PREVIEW_POLICY: PayrollPolicy = {
  proration: { method: 'calendar_days' },
  formulas: {
    prorate: 'round_rupee(full_amount * payable_days / basis_days)',
    apportion: 'round_paise(amount * part_days / total_days)',
    averageDailyWage: 'round_paise(wage / days)',
    tdsInstalment: 'round_rupee(remaining_tax / remaining_periods)',
    voluntaryPf: 'round_rupee(contribution_wage * vpf_rate)',
  },
  recoveryPriority: ['carry_forward', 'loan', 'advance', 'other'],
};

/** A typical member of staff: used for samples when no real employee is involved. */
export const SAMPLE_STATUTORY: StatutorySettings = {
  pf: { restrictToCeiling: true, epsMember: true, ageYears: 30 },
  esi: { coveredEarlierInPeriod: false, isDisabled: false, withinDisabilityWaiver: false },
  professionalTax: { isWoman: false, exempt: false },
  lwf: { applicable: false },
  minimumWage: null,
};
