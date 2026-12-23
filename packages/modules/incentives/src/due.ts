import { and, eq, isNull, lte, sql } from '@solarhr/db/orm';
import { incentiveCycles, incentiveLines, incentiveSchemes } from '@solarhr/db';
import { NotFoundError, type ScopedSession } from '@solarhr/core';
import { requirePermission, visiblePeople } from './context';
import { incentivePermissions as p } from './permissions';
import { addDays, fromJson, type SchemeTerms } from './pure';

/*
 * Hooks for a final settlement (WP-37): what a person has earned and not been paid, and what may
 * be taken back from them. This module changes nothing in settlements; the settlement calls these.
 */

export interface IncentiveDue {
  amountPaise: string;
  items: { serial: string; schemeName: string; amountPaise: string; kind: string }[];
}

async function requireDueAccess(s: ScopedSession, personId: string): Promise<void> {
  requirePermission(s, p['incentives.due.read']);
  const visible = await visiblePeople(s, [personId], p['incentives.due.read']);
  if (!visible.has(personId)) throw new NotFoundError();
}

/** Earned and unpaid on a date: the person's lines of cycles approved for payment, not yet taken by a payroll run. */
export async function incentivesDue(
  s: ScopedSession,
  personId: string,
  date: string,
): Promise<IncentiveDue> {
  await requireDueAccess(s, personId);
  const rows = await s.tx
    .select({ line: incentiveLines, cycle: incentiveCycles, schemeName: incentiveSchemes.name })
    .from(incentiveLines)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveCycles.schemeId))
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveLines.personId, personId),
        eq(incentiveCycles.status, 'approved'),
        isNull(incentiveLines.paidRunId),
        lte(incentiveCycles.periodTo, date),
        sql`${incentiveLines.kind} in ('earning', 'adjustment')`,
        sql`${incentiveLines.amountPaise} > 0`,
      ),
    );
  return {
    amountPaise: rows.reduce((n, r) => n + r.line.amountPaise, 0n).toString(),
    items: rows.map((r) => ({
      serial: r.cycle.serial,
      schemeName: r.schemeName,
      amountPaise: r.line.amountPaise.toString(),
      kind: r.line.kind,
    })),
  };
}

export interface IncentiveClawbacks {
  /** Clawback lines already worked out and not yet recovered. */
  dueNowPaise: string;
  /** Retention paid whose clawback period still runs on `date`: what a leaver on that date would owe back. */
  atRiskPaise: string;
  items: {
    serial: string;
    schemeName: string;
    amountPaise: string;
    until: string;
    kind: 'due' | 'at_risk';
  }[];
}

/** What may be taken back from a person leaving on `date`. */
export async function incentiveClawbacksDue(
  s: ScopedSession,
  personId: string,
  date: string,
): Promise<IncentiveClawbacks> {
  await requireDueAccess(s, personId);
  const items: IncentiveClawbacks['items'] = [];
  let dueNow = 0n;
  let atRisk = 0n;
  const owed = await s.tx
    .select({ line: incentiveLines, cycle: incentiveCycles, schemeName: incentiveSchemes.name })
    .from(incentiveLines)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveCycles.schemeId))
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveLines.personId, personId),
        eq(incentiveLines.kind, 'clawback'),
        isNull(incentiveLines.paidRunId),
        sql`${incentiveCycles.status} in ('computed', 'verified', 'approved')`,
      ),
    );
  for (const r of owed) {
    dueNow += r.line.amountPaise;
    items.push({
      serial: r.cycle.serial,
      schemeName: r.schemeName,
      amountPaise: r.line.amountPaise.toString(),
      until: r.cycle.periodTo,
      kind: 'due',
    });
  }
  const awards = await s.tx
    .select({ line: incentiveLines, cycle: incentiveCycles, schemeName: incentiveSchemes.name })
    .from(incentiveLines)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveCycles.schemeId))
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveLines.personId, personId),
        eq(incentiveLines.kind, 'earning'),
        eq(incentiveCycles.status, 'paid'),
        eq(incentiveSchemes.kind, 'retention'),
        sql`${incentiveLines.amountPaise} > 0`,
      ),
    );
  const clawed = await s.tx
    .select({ adjusts: incentiveLines.adjustsCycleId })
    .from(incentiveLines)
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveLines.personId, personId),
        eq(incentiveLines.kind, 'clawback'),
      ),
    );
  const already = new Set(clawed.map((c) => c.adjusts));
  for (const r of awards) {
    if (!r.cycle.terms || already.has(r.cycle.id)) continue;
    const t = fromJson<SchemeTerms>(r.cycle.terms).retention;
    if (!t) continue;
    const until = addDays(t.until, t.clawbackDays);
    if (date < t.until || date > until) continue;
    atRisk += r.line.amountPaise;
    items.push({
      serial: r.cycle.serial,
      schemeName: r.schemeName,
      amountPaise: r.line.amountPaise.toString(),
      until,
      kind: 'at_risk',
    });
  }
  return { dueNowPaise: dueNow.toString(), atRiskPaise: atRisk.toString(), items };
}
