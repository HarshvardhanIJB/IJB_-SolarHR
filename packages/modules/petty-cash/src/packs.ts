import type { PackDefinition, RuleVersion } from '@solarhr/rules';
import { PETTY_PACK, PETTY_PACK_FIELD } from './constants';

/*
 * The cash payment limit of income-tax law for one person on one day, as a rule pack. The value
 * shipped is UNVERIFIED: the owner's CA confirms it (and the section under the Income-tax Act,
 * 2025). Petty cash only warns with it.
 */
export const cashPaymentLimitPack: PackDefinition = {
  key: PETTY_PACK,
  label: 'Cash payment limit',
  description:
    'The most that may be paid in cash to one person in one day before income-tax law disallows it. Petty cash warns when a day’s payments to one payee pass it; nothing is blocked.',
  regimeAware: false,
  fields: [
    { name: PETTY_PACK_FIELD, kind: 'money', label: 'Most paid in cash to one person in a day' },
  ],
};

export const cashPaymentLimitVersion: RuleVersion = {
  id: 'cash_payment_limit.IN.2025-04-01',
  packKey: PETTY_PACK,
  effectiveFrom: '2025-04-01',
  scope: { country: 'IN' },
  status: 'approved',
  verified: false,
  source:
    'UNVERIFIED: Income-tax Act 1961 s.40A(3) (Rs 10,000 per person per day in cash); the CA must confirm the value and the matching section of the Income-tax Act, 2025.',
  changeNote: 'Petty cash (WP-43): a warning value for the CA to confirm.',
  values: { [PETTY_PACK_FIELD]: { kind: 'money', paise: '1000000' } },
};

export const PETTY_PACKS: readonly PackDefinition[] = [cashPaymentLimitPack];
