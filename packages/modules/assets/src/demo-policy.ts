import type { LookupValue, RuleVersion } from '@solarhr/rules';
import { COUNTRY, POLICY_PACK, TYPE_DIMENSION } from './constants';
import type { AssetFamily } from './pure/constants';

/*
 * INVENTED demo values for the demo organisation: they belong to no real company and are marked
 * unverified. The company enters its own in the rules studio.
 */

export const DEMO_EFFECTIVE_FROM = '2024-04-01';

export interface DemoType {
  code: string;
  name: string;
  family: AssetFamily;
  requiresSerial?: boolean;
  sizes?: string[];
  replacementDays?: number;
  systemName?: string;
}

export const DEMO_TYPES: readonly DemoType[] = [
  { code: 'LAPTOP', name: 'Laptop', family: 'equipment', requiresSerial: true },
  { code: 'PHONE', name: 'Mobile phone', family: 'equipment', requiresSerial: true },
  { code: 'SIM', name: 'SIM card', family: 'equipment' },
  { code: 'TOOLKIT', name: 'Tool kit', family: 'equipment' },
  { code: 'HELMET', name: 'Safety helmet', family: 'consumable', replacementDays: 365 },
  {
    code: 'SHOES',
    name: 'Safety shoes',
    family: 'consumable',
    sizes: ['6', '7', '8', '9', '10', '11'],
    replacementDays: 270,
  },
  {
    code: 'HIVIS',
    name: 'Reflective jacket',
    family: 'consumable',
    sizes: ['S', 'M', 'L', 'XL'],
    replacementDays: 180,
  },
  { code: 'EMAIL', name: 'Email account', family: 'access', systemName: 'Company email' },
  { code: 'DRIVE', name: 'Project drive', family: 'access', systemName: 'Project file server' },
];

const paise = (rupees: number) => String(rupees * 100);

function table(
  result: LookupValue['result'],
  rows: Record<string, string>,
  fallback: string,
): LookupValue {
  return {
    kind: 'lookup',
    dimensions: [TYPE_DIMENSION],
    result,
    rows: Object.entries(rows).map(([code, value]) => ({ keys: [code], value })),
    default: fallback,
  };
}

const NOTHING = { SIM: 'none', EMAIL: 'none', DRIVE: 'none' };

export function demoPolicyVersion(): RuleVersion {
  return {
    id: `${POLICY_PACK}:demo:1`,
    packKey: POLICY_PACK,
    effectiveFrom: DEMO_EFFECTIVE_FROM,
    scope: { country: COUNTRY },
    status: 'approved',
    verified: false,
    source: 'demo',
    changeNote: 'Invented demo values.',
    values: {
      recovery_basis: table(
        'text',
        { ...NOTHING, HELMET: 'purchase_value', SHOES: 'purchase_value', HIVIS: 'purchase_value' },
        'depreciated_value',
      ),
      depreciation_method: table(
        'text',
        { ...NOTHING, PHONE: 'declining_balance', HELMET: 'none', SHOES: 'none', HIVIS: 'none' },
        'straight_line',
      ),
      useful_life_months: table('count', { LAPTOP: '36', TOOLKIT: '24' }, '36'),
      yearly_rate: table('rate', { PHONE: '40' }, '0'),
      salvage_share: table('rate', { LAPTOP: '10', PHONE: '5', TOOLKIT: '10' }, '0'),
      damaged_share: table(
        'rate',
        { LAPTOP: '50', PHONE: '50', TOOLKIT: '40', HELMET: '0', SHOES: '0', HIVIS: '0' },
        '40',
      ),
      not_returned_share: table('rate', {}, '100'),
      replacement_value: table(
        'money',
        { HELMET: paise(650), SHOES: paise(1800), HIVIS: paise(400) },
        '0',
      ),
      rounding_step: { kind: 'money', paise: '100' },
      rounding_mode: { kind: 'text', value: 'nearest' },
      warranty_reminder_days: { kind: 'count', value: '30' },
      replacement_reminder_days: { kind: 'count', value: '15' },
      replacement_reminder_stop_days: { kind: 'count', value: '60' },
      acknowledgement_window_days: { kind: 'count', value: '30' },
    },
  } as RuleVersion;
}
