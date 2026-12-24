import { formatMilli } from './money';
import type { SchemeTerms, Step } from './types';

/*
 * A scheme version in plain words: steps with codes and parameters, never sentences, so the screens
 * say them in the user's language. Money parameters end in `Paise`, basis points in `Bps`, measured
 * values in `Milli`; the screens format by the ending.
 */

const s = (v: bigint | number | string): string => String(v);
const list = (values: readonly string[]): string => (values.length > 0 ? values.join(', ') : '*');

export function describeTerms(t: SchemeTerms): Step[] {
  const out: Step[] = [
    { code: 'rule.kind', params: { kind: t.kind } },
    { code: 'rule.measure', params: { measure: t.measureKey } },
    {
      code: 'rule.eligibility',
      params: {
        departments: list(t.eligibility.departments),
        grades: list(t.eligibility.grades),
        designations: list(t.eligibility.designations),
        people: list(t.eligibility.people),
      },
    },
    { code: 'rule.notice', params: { allowed: t.noticeEligible ? 'yes' : 'no' } },
    { code: 'rule.cycle', params: { unit: t.cycleUnit, anchor: t.cycleAnchor } },
  ];
  if (t.target) {
    out.push({
      code: 'rule.target',
      params: { basePaise: s(t.target.baseAmountPaise), targetMilli: s(t.target.targetMilli) },
    });
    for (const row of t.target.thresholds)
      out.push({
        code: 'rule.threshold',
        params: {
          upToBps: row.upToBps === null ? '' : s(row.upToBps),
          payoutBps: s(row.payoutBps),
        },
      });
  }
  if (t.slab) {
    out.push({ code: 'rule.slabMode', params: { mode: t.slab.mode } });
    for (const row of t.slab.rows)
      out.push(
        row.upToMilli === null
          ? { code: 'rule.slabLast', params: { ratePaise: s(row.ratePaise) } }
          : {
              code: 'rule.slabRow',
              params: { upToMilli: s(row.upToMilli), ratePaise: s(row.ratePaise) },
            },
      );
  }
  if (t.deal)
    out.push({
      code: 'rule.deal',
      params: {
        basis: t.deal.basis,
        amountPaise: s(t.deal.amountPaise),
        shareBps: s(t.deal.shareBps),
      },
    });
  if (t.milestone) {
    out.push({ code: 'rule.milestone', params: { amountPaise: s(t.milestone.amountPaise) } });
    for (const r of t.milestone.roleShares)
      out.push({ code: 'rule.role', params: { role: r.role, shareBps: s(r.bps) } });
  }
  if (t.referral)
    out.push({
      code: 'rule.referral',
      params: { amountPaise: s(t.referral.amountPaise), days: s(t.referral.days) },
    });
  if (t.retention)
    out.push({
      code: 'rule.retention',
      params: {
        amountPaise: s(t.retention.amountPaise),
        until: t.retention.until,
        clawbackDays: s(t.retention.clawbackDays),
      },
    });
  out.push({
    code: 'rule.caps',
    params: {
      cyclePaise: s(t.capPerCyclePaise),
      yearPaise: s(t.capPerYearPaise),
      year: t.capYear,
    },
  });
  if (t.kind === 'target' || t.kind === 'slab')
    out.push({
      code: 'rule.part',
      params: { mode: t.personPart, cutoffDay: s(t.cutoffDay), shortCycle: t.shortCycle },
    });
  out.push({ code: 'rule.rounding', params: { mode: t.rounding } });
  out.push({ code: 'rule.component', params: { component: t.payComponent } });
  return out;
}

export { formatMilli };

/** Why an actor may not take a stage: the translation key of the reason, or null when they may. */
export function refuseStage(
  action: 'verify' | 'approve',
  actor: string,
  who: { preparedBy: string | null; verifiedBy: string | null },
): string | null {
  if (action === 'verify')
    return actor === who.preparedBy ? 'errors.incentives.stage.verifierIsPreparer' : null;
  return actor === who.preparedBy || actor === who.verifiedBy
    ? 'errors.incentives.stage.approverActedBefore'
    : null;
}
