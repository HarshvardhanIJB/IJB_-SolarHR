import type { PackDefinition } from '@solarhr/rules';
import { POLICY_PACK, TYPE_DIMENSION } from './constants';
import { DEPRECIATION_METHODS, RECOVERY_BASES } from './pure/constants';

/*
 * The company's asset policy as one rule pack: what is recovered at exit and how a thing loses
 * value, by asset type; how far ahead reminders go; how long a handover waits for its signature.
 * Nothing of it is a literal in code. Invented demo values are seeded by `seed.ts`.
 */

const byType = (name: string, result: 'money' | 'rate' | 'count' | 'text', label: string) => ({
  name,
  kind: 'lookup' as const,
  dimensions: [TYPE_DIMENSION],
  result,
  label,
});

export const assetPolicyPack: PackDefinition = {
  key: POLICY_PACK,
  label: 'Asset recovery and reminders',
  description: `Per asset type: the recovery basis (${RECOVERY_BASES.join(', ')}), the depreciation method (${DEPRECIATION_METHODS.join(', ')}), useful life, yearly rate, salvage value, the share recovered when damaged or not returned, and the value of an item with no purchase record. Also rounding, reminder lead days and the signing window.`,
  regimeAware: false,
  fields: [
    byType('recovery_basis', 'text', 'What recovery is based on'),
    byType('depreciation_method', 'text', 'How the value falls with age'),
    byType('useful_life_months', 'count', 'Months to reach salvage value (straight line)'),
    byType('yearly_rate', 'rate', 'Share lost each year (declining balance)'),
    byType('salvage_share', 'rate', 'Lowest value as a share of the purchase value'),
    byType('damaged_share', 'rate', 'Share recovered when returned damaged'),
    byType('not_returned_share', 'rate', 'Share recovered when not returned'),
    byType('replacement_value', 'money', 'Value of one unit with no purchase record'),
    { name: 'rounding_step', kind: 'money', label: 'Recovery is rounded to a multiple of' },
    { name: 'rounding_mode', kind: 'text', options: ['nearest', 'up', 'down'], label: 'Rounding' },
    { name: 'warranty_reminder_days', kind: 'count', label: 'Days before warranty end to remind' },
    {
      name: 'replacement_reminder_days',
      kind: 'count',
      label: 'Days before a replacement is due to remind',
    },
    {
      name: 'replacement_reminder_stop_days',
      kind: 'count',
      label: 'Days after a replacement was due when reminding stops',
    },
    {
      name: 'acknowledgement_window_days',
      kind: 'count',
      label: 'Days a handover waits for the signature',
    },
  ],
};
