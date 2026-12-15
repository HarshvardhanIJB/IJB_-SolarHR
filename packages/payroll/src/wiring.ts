/**
 * The only place the engine names pack fields and component outputs. It holds no values: it says
 * which outputs of which pack field become which payslip line, and which wage base feeds which
 * pack variable. Money outputs a pack adds later and this table does not know become employer
 * lines with an UNMAPPED_PACK_OUTPUT warning, so a new charge is never silently dropped.
 */
import type { LineSection } from './output';

export interface OutputWiring {
  readonly output: string;
  readonly code: string;
  readonly section: Extract<LineSection, 'statutory' | 'employer'>;
  readonly labelKey: string;
}

export interface ContributionWiring {
  readonly pack: string;
  readonly field: string;
  /** Pack variable ← wages_definition.bases output. */
  readonly fromBases: Readonly<Record<string, string>>;
  readonly outputs: readonly OutputWiring[];
  /** Money outputs that are working values, not amounts paid. */
  readonly informational: readonly string[];
}

const line = (
  pack: string,
  output: string,
  section: OutputWiring['section'],
  name = output,
): OutputWiring => ({
  output,
  code: `${pack}.${name}`,
  section,
  labelKey: `payroll.line.${pack}.${name}`,
});

export const WAGES_DEFINITION = { pack: 'wages_definition', field: 'bases' } as const;

export const PF: ContributionWiring = {
  pack: 'pf',
  field: 'contribution',
  fromBases: { pf_wage: 'pf_wage' },
  outputs: [
    line('pf', 'employee', 'statutory'),
    line('pf', 'employer_epf', 'employer'),
    line('pf', 'eps', 'employer'),
    line('pf', 'edli', 'employer'),
    line('pf', 'admin_share', 'employer', 'admin'),
  ],
  informational: ['contribution_wage', 'employer_total', 'eps_wage'],
};
export const PF_CONTRIBUTION_WAGE = 'contribution_wage';
export const PF_ADMIN_CHARGES = { pack: 'pf', field: 'admin_charges' } as const;

export const ESI: ContributionWiring = {
  pack: 'esi',
  field: 'contribution',
  fromBases: { esi_wage: 'esi_wage', coverage_wage: 'esi_coverage_wage' },
  outputs: [line('esi', 'employee', 'statutory'), line('esi', 'employer', 'employer')],
  informational: ['ceiling'],
};
export const ESI_COVERED = 'covered';
export const ESI_PERIOD = { pack: 'esi', field: 'contribution_period' } as const;

export const LWF: ContributionWiring = {
  pack: 'lwf',
  field: 'contribution',
  fromBases: {},
  outputs: [line('lwf', 'employee', 'statutory'), line('lwf', 'employer', 'employer')],
  informational: [],
};

export const PT = { pack: 'professional_tax', field: 'amount', code: 'pt.employee' } as const;
export const MINIMUM_WAGE = { pack: 'minimum_wage', field: 'meets_minimum' } as const;
export const WAGE_PAYMENT = { pack: 'wage_payment', field: 'max_deductions' } as const;
export const INCOME_TAX = { pack: 'income_tax', field: 'computation', total: 'total_tax' } as const;
/** Date field of income_tax giving the tax year's last day (WP-35). */
export const TAX_YEAR_END = 'tax_year_end';
/** Calendar entry that marks the months a state levy is deducted. */
export const DEDUCTION_ENTRY = 'deduction';

/**
 * WP-39: payments after exit. Each levy is worked out on such a payment only when its setting
 * says so; a missing PAN applies the formula to the worked-out tax.
 */
export const AFTER_EXIT = {
  pack: 'after_exit_payments',
  applies: {
    pf: 'pf_applies',
    esi: 'esi_applies',
    pt: 'professional_tax_applies',
    lwf: 'lwf_applies',
  },
  missingPan: 'missing_pan_tds',
  missingPanSection: 'missing_pan_section',
} as const;
