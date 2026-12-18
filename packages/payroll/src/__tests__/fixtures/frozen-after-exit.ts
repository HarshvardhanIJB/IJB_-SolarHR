/**
 * ============================================================================================
 *  FROZEN, INVENTED `after_exit_payments` VERSION FOR WP-39 GOLDEN TESTS — NOT STATUTORY VALUES.
 *  Same pack shape as the seeded pack (imported through STATUTORY_PACKS by `frozenBook`); every
 *  value below is made up: a missing-PAN rate of 15 %, and switches the tests set per case.
 * ============================================================================================
 */
import type { RuleVersion } from '@solarhr/rules';

export interface AfterExitSwitches {
  pf?: boolean;
  esi?: boolean;
  pt?: boolean;
  lwf?: boolean;
}

export function frozenAfterExit(on: AfterExitSwitches = {}): RuleVersion {
  return {
    id: 't.after_exit',
    packKey: 'after_exit_payments',
    effectiveFrom: '2025-04-01',
    scope: { country: 'IN' },
    status: 'approved',
    verified: true,
    source: 'INVENTED payroll test fixture — not a statutory value',
    changeNote: 'Invented for WP-39 golden tests.',
    values: {
      pf_applies: { kind: 'boolean', value: on.pf ?? false },
      esi_applies: { kind: 'boolean', value: on.esi ?? false },
      professional_tax_applies: { kind: 'boolean', value: on.pt ?? false },
      lwf_applies: { kind: 'boolean', value: on.lwf ?? false },
      missing_pan_section: { kind: 'text', value: 'S-INV-NOPAN' },
      missing_pan_rate: { kind: 'rate', percent: '15' },
      missing_pan_tds: {
        kind: 'formula',
        source:
          'if(annual_tax <= ₹0, computed_tds, max(computed_tds, round_rupee(taxable_payment * after_exit_payments.missing_pan_rate)))',
      },
    },
  };
}
