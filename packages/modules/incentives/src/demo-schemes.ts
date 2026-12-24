import type { Kind } from './pure';
import type { SchemeSpec } from './spec';

/*
 * INVENTED demo schemes, one of each kind. These numbers and names belong to no real company's policy:
 * they exist so every screen has data. The company defines its own in the schemes screen. A demo
 * version is seeded approved, unverified, with the source "demo".
 */

export const DEMO_EFFECTIVE_FROM = '2026-04-01';
export const DEMO_SOURCE = 'demo';
/** A Monday the demo bi-weekly cycles count from. */
export const DEMO_ANCHOR = '2026-04-06';

const common = (measureKey: string): SchemeSpec => ({
  measureKey,
  eligibleDepartments: '',
  eligibleGrades: '',
  eligibleDesignations: '',
  eligiblePeople: '',
  noticeEligible: false,
  rounding: 'nearest',
  capPerCycle: '0',
  capPerYear: '0',
  capYear: 'fy',
  cycle: 'biweekly',
  cycleAnchor: DEMO_ANCHOR,
  payComponent: 'incentive',
});

export interface DemoScheme {
  code: string;
  name: string;
  kind: Kind;
  spec: SchemeSpec;
}

export const DEMO_SCHEMES: readonly DemoScheme[] = [
  {
    code: 'salestarget',
    name: 'Demo: sales target bonus',
    kind: 'target',
    spec: {
      ...common('sales'),
      capPerCycle: '25000',
      personPart: 'by_day',
      cutoffDay: 1,
      shortCycle: 'prorate',
      baseAmount: '20000',
      targetValue: '50',
      thresholds: [
        { upTo: '79.99', payout: '0' },
        { upTo: '99.99', payout: '50' },
        { upTo: '119.99', payout: '100' },
        { upTo: null, payout: '150' },
      ],
    },
  },
  {
    code: 'sitepanels',
    name: 'Demo: panels installed, by slab',
    kind: 'slab',
    spec: {
      ...common('panels'),
      personPart: 'by_day',
      cutoffDay: 1,
      shortCycle: 'prorate',
      slabMode: 'within_slab',
      slabs: [
        { upTo: '10', rate: '1000' },
        { upTo: '20', rate: '1500' },
        { upTo: null, rate: '2000' },
      ],
    },
  },
  {
    code: 'dealsale',
    name: 'Demo: share of a closed deal',
    kind: 'deal',
    spec: {
      ...common('deal'),
      capPerYear: '500000',
      dealBasis: 'share_of_value',
      dealAmount: '0',
      dealShare: '1.5',
    },
  },
  {
    code: 'commissioned',
    name: 'Demo: plant commissioned',
    kind: 'milestone',
    spec: {
      ...common('commissioned'),
      milestoneAmount: '30000',
      roleShares: [
        { role: 'engineer', bps: 5000 },
        { role: 'supervisor', bps: 3000 },
        { role: 'manager', bps: 2000 },
      ],
    },
  },
  {
    code: 'referral',
    name: 'Demo: referral of a joiner',
    kind: 'referral',
    spec: { ...common('referral'), referralAmount: '5000', referralDays: 90 },
  },
  {
    code: 'stayon',
    name: 'Demo: retention bonus',
    kind: 'retention',
    spec: {
      ...common('retention'),
      cycle: 'monthly',
      retentionAmount: '40000',
      retentionUntil: '2027-03-31',
      clawbackDays: 180,
    },
  },
];
