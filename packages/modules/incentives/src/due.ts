import { and, eq, inArray, isNotNull, isNull, or, sql } from '@solarhr/db/orm';
import { incentiveCycles, incentiveLines, incentiveSchemes } from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { AUDIT } from './constants';
import { orgToday, requirePermission, trustedSession, visiblePeople } from './context';
import { settleCycleIfComplete } from './cycles';
import { incentivePermissions as p } from './permissions';
import { addDays, fromJson, type SchemeTerms } from './pure';

/*
 * Hooks for a final settlement (WP-37): what a person has earned and not been paid, what may be taken
 * back from them, and the claim by which a settlement takes it over, so payroll no longer offers it (it
 * would otherwise be paid twice). This module changes nothing in settlements; the settlement calls these.
 * Reads of what is owed are for one person at a time and need `incentives.due.read`; a claim needs `incentives.due.claim`.
 */

export interface IncentiveDue {
  amountPaise: string;
  items: {
    lineId: string;
    serial: string;
    schemeName: string;
    amountPaise: string;
    kind: string;
    /** Taken off payroll by two people, still owed. */
    released: boolean;
  }[];
}

async function requireAccess(
  s: ScopedSession,
  personId: string,
  permission: string,
): Promise<void> {
  requirePermission(s, permission);
  const visible = await visiblePeople(s, [personId], permission);
  if (!visible.has(personId)) throw new NotFoundError();
}

/** Earned lines not yet taken by a run or a settlement: approved cycles' (all of them, whatever their end date) and those released from payroll. */
async function dueLines(s: ScopedSession, personId: string, lock: boolean) {
  const query = s.tx
    .select({ line: incentiveLines, cycle: incentiveCycles, schemeName: incentiveSchemes.name })
    .from(incentiveLines)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveCycles.schemeId))
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveLines.personId, personId),
        inArray(incentiveLines.kind, ['earning', 'adjustment']),
        isNull(incentiveLines.paidRunId),
        isNull(incentiveLines.claimedRef),
        sql`${incentiveLines.amountPaise} > 0`,
        or(
          eq(incentiveCycles.status, 'approved'),
          and(isNotNull(incentiveLines.releaseApprovedBy), eq(incentiveCycles.status, 'paid')),
        ),
      ),
    )
    .orderBy(incentiveLines.id);
  return lock ? query.for('update', { of: incentiveLines }) : query;
}

/** A clawback is owed while some of it is not recovered: approved cycles only (a cycle not yet approved owes nothing). */
async function owedClawbacks(s: ScopedSession, personId: string, lock: boolean) {
  const query = s.tx
    .select({ line: incentiveLines, cycle: incentiveCycles, schemeName: incentiveSchemes.name })
    .from(incentiveLines)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveCycles.schemeId))
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveLines.personId, personId),
        eq(incentiveLines.kind, 'clawback'),
        isNull(incentiveLines.claimedRef),
        sql`${incentiveLines.recoveredPaise} < ${incentiveLines.amountPaise}`,
        inArray(incentiveCycles.status, ['approved', 'paid']),
      ),
    )
    .orderBy(incentiveLines.id);
  return lock ? query.for('update', { of: incentiveLines }) : query;
}

/**
 * Earned and unpaid: the person's approved lines payroll has not taken and no settlement has claimed
 * (including those of a cycle that ended after `date`: a person who leaves mid-cycle is owed them),
 * and those released from payroll. Needs `incentives.due.read`.
 */
export async function incentivesDue(
  s: ScopedSession,
  personId: string,
  _date: string,
): Promise<IncentiveDue> {
  await requireAccess(s, personId, p['incentives.due.read']);
  const rows = await dueLines(s, personId, false);
  return {
    amountPaise: rows.reduce((n, r) => n + r.line.amountPaise, 0n).toString(),
    items: rows.map((r) => ({
      lineId: r.line.id,
      serial: r.cycle.serial,
      schemeName: r.schemeName,
      amountPaise: r.line.amountPaise.toString(),
      kind: r.line.kind,
      released: r.line.releaseApprovedBy !== null,
    })),
  };
}

export interface IncentiveClawbacks {
  /** Approved clawbacks not yet recovered (what payroll carries or has not taken). */
  dueNowPaise: string;
  /** Retention paid whose clawback period still runs on `date`: what a leaver on that date would owe back. */
  atRiskPaise: string;
  items: {
    lineId: string | null;
    serial: string;
    schemeName: string;
    amountPaise: string;
    until: string;
    kind: 'due' | 'at_risk';
  }[];
}

/** What may be taken back from a person leaving on `date`. Needs `incentives.due.read`. */
export async function incentiveClawbacksDue(
  s: ScopedSession,
  personId: string,
  date: string,
): Promise<IncentiveClawbacks> {
  await requireAccess(s, personId, p['incentives.due.read']);
  const items: IncentiveClawbacks['items'] = [];
  let dueNow = 0n;
  let atRisk = 0n;
  for (const r of await owedClawbacks(s, personId, false)) {
    const owed = r.line.amountPaise - r.line.recoveredPaise;
    dueNow += owed;
    items.push({
      lineId: r.line.id,
      serial: r.cycle.serial,
      schemeName: r.schemeName,
      amountPaise: owed.toString(),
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
      lineId: null,
      serial: r.cycle.serial,
      schemeName: r.schemeName,
      amountPaise: r.line.amountPaise.toString(),
      until,
      kind: 'at_risk',
    });
  }
  return { dueNowPaise: dueNow.toString(), atRiskPaise: atRisk.toString(), items };
}

export interface IncentiveClaim {
  earnedPaise: string;
  clawbackPaise: string;
  lines: { lineId: string; kind: string; amountPaise: string }[];
}

/**
 * A final settlement takes over what the person is owed: every line `incentivesDue` and
 * `incentiveClawbacksDue` report as due (earned and unpaid, clawbacks not recovered) is marked as the
 * settlement's `reference`, and payroll no longer offers it, so it cannot be paid twice. Returns what was
 * claimed, which the settlement then pays or recovers itself. Needs `incentives.due.claim`.
 */
export async function claimIncentivesForSettlement(
  s: ScopedSession,
  input: { personId: string; reference: string },
): Promise<IncentiveClaim> {
  await requireAccess(s, input.personId, p['incentives.due.claim']);
  const reference = input.reference.trim();
  if (reference.length < 3) throw new ValidationError('errors.incentives.commentRequired');
  const today = await orgToday(s.tx, s.actor.orgId);
  const earned = await dueLines(s, input.personId, true);
  const owed = await owedClawbacks(s, input.personId, true);
  const t = trustedSession(s);
  const lines: IncentiveClaim['lines'] = [];
  let earnedTotal = 0n;
  let clawTotal = 0n;
  for (const r of earned) {
    earnedTotal += r.line.amountPaise;
    lines.push({
      lineId: r.line.id,
      kind: r.line.kind,
      amountPaise: r.line.amountPaise.toString(),
    });
  }
  for (const r of owed) {
    const left = r.line.amountPaise - r.line.recoveredPaise;
    clawTotal += left;
    lines.push({ lineId: r.line.id, kind: 'clawback', amountPaise: left.toString() });
  }
  const ids = lines.map((l) => l.lineId);
  if (ids.length > 0)
    await t.tx
      .update(incentiveLines)
      .set({ claimedRef: reference, claimedOn: today })
      .where(inArray(incentiveLines.id, ids));
  const cycles = new Set([...earned, ...owed].map((r) => r.cycle.id));
  for (const cycleId of cycles) await settleCycleIfComplete(s, cycleId, today);
  await s.audit({
    action: 'incentives.line.claim',
    entityType: AUDIT.line,
    entityId: input.personId,
    after: {
      reference,
      lines: ids.length,
      earnedPaise: earnedTotal.toString(),
      clawbackPaise: clawTotal.toString(),
    },
  });
  if (ids.length === 0) throw new ConflictError('errors.incentives.nothingToClaim');
  return { earnedPaise: earnedTotal.toString(), clawbackPaise: clawTotal.toString(), lines };
}
