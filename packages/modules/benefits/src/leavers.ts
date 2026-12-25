import { and, asc, eq, gte, inArray, lte, ne } from '@solarhr/db/orm';
import {
  benefitDeductions,
  benefitEnrolments,
  benefitPolicies,
  benefitPremiumRecoveries,
  benefitWindows,
  employments,
  payrollRunPeople,
  payrollRuns,
  settlements,
} from '@solarhr/db';
import { ConflictError, NotFoundError, submitForApproval, type ScopedSession } from '@solarhr/core';
import { z } from 'zod';
import { AUDIT, ENROLMENT_ENTITY } from './constants';
import {
  employmentChains,
  orgToday,
  parse,
  personNames,
  requirePermission,
  visiblePeople,
} from './context';
import { dueFor, lockPremiums, type Due } from './payroll';
import { benefitPermissions as p } from './permissions';
import { monthEnd, monthStart } from './pure';

/*
 * A share of premium that someone who has left never paid. Payroll asks for all of it in the leaving
 * month (the final settlement included); what that pay could not bear is not dropped: it stays on
 * record here, person by person, until HR asks to write it off and a second person approves.
 */

export interface OutstandingPremium {
  personId: string;
  fullName: string;
  employeeCode: string | null;
  policyId: string;
  policyName: string;
  leftOn: string;
  amountPaise: bigint;
  /** A write-off (or another change) on this policy is waiting for approval. */
  waiting: boolean;
  /** Their final pay is locked, so an unpaid share can be written off without a statement. */
  canWriteOff: boolean;
}

interface Owed {
  personId: string;
  policyId: string;
  /** The latest deduction row of the employment that ended, and the employment it ended in. */
  employmentId: string;
  enrolmentId: string;
  leftOn: string;
  due: Due[];
  amountPaise: bigint;
  /** The pay of every leaving month involved has had its chance. */
  settled: boolean;
}

/**
 * Whether the final pay of a leaver has had its chance. It is judged on their last employment alone:
 * a locked run of the leaving month, locked after the exit was recorded, computed that employment in
 * full (a bonus or other one-off run does not count), or their final settlement has been paid.
 * Where they have a settlement that has not been paid, only a run locked after it was approved can
 * have carried it. Nothing is read from pay groups: one that is inactive or has no settings today may
 * have them tomorrow, so that no run will ever take them is for HR to state.
 */
async function finalPayLocked(
  s: ScopedSession,
  employmentId: string,
  leftOn: string,
): Promise<boolean> {
  const [exit] = await s.tx
    .select({ recordedAt: employments.updatedAt })
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.id, employmentId)));
  const [settlement] = await s.tx
    .select({ status: settlements.status, approvedAt: settlements.approvedAt })
    .from(settlements)
    .where(
      and(
        eq(settlements.orgId, s.actor.orgId),
        eq(settlements.employmentId, employmentId),
        ne(settlements.status, 'cancelled'),
      ),
    );
  if (settlement?.status === 'paid') return true;
  if (settlement && !settlement.approvedAt) return false;
  const since = later(exit!.recordedAt, settlement?.approvedAt ?? null);
  const [run] = await s.tx
    .select({ id: payrollRunPeople.id })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        eq(payrollRunPeople.employmentId, employmentId),
        inArray(payrollRuns.status, ['locked', 'paid']),
        inArray(payrollRuns.kind, ['regular', 'supplementary']),
        gte(payrollRuns.periodTo, monthStart(leftOn)),
        lte(payrollRuns.periodFrom, monthEnd(leftOn)),
        gte(payrollRuns.lockedAt, since),
        ne(payrollRunPeople.state, 'excluded'),
        eq(payrollRunPeople.mode, 'full'),
      ),
    )
    .limit(1);
  return run !== undefined;
}

const later = (a: Date, b: Date | null): Date => (b && b > a ? b : a);

/**
 * What each leaver still owes, one entry per person and policy (those who owe nothing are left out).
 * A transfer is one employment, followed to where it ended.
 */
async function owedByLeavers(s: ScopedSession, personId?: string): Promise<Owed[]> {
  const rows = await s.tx
    .select({
      d: benefitDeductions,
      legalEntityId: benefitEnrolments.legalEntityId,
    })
    .from(benefitDeductions)
    .innerJoin(benefitEnrolments, eq(benefitEnrolments.id, benefitDeductions.enrolmentId))
    .where(
      and(
        eq(benefitDeductions.orgId, s.actor.orgId),
        personId ? eq(benefitDeductions.personId, personId) : undefined,
      ),
    )
    .orderBy(asc(benefitDeductions.fromDate), asc(benefitDeductions.createdAt));
  const today = await orgToday(s.tx, s.actor.orgId);
  const chains = await employmentChains(
    s,
    rows.map((r) => r.d.personId),
  );
  // The latest row of each employment that has ended for good.
  const ended = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const chain = chains.get(row.d.employmentId);
    if (chain?.endsOn && chain.endsOn < today) ended.set(`${row.d.personId}:${chain.lastId}`, row);
  }
  const out = new Map<string, Owed>();
  for (const { d, legalEntityId } of ended.values()) {
    const chain = chains.get(d.employmentId)!;
    const leftOn = chain.endsOn!;
    const due = await dueFor(
      s,
      { legalEntityId: legalEntityId ?? '', periodTo: monthEnd(leftOn) },
      [{ personId: d.personId, employmentId: chain.lastId }],
    );
    for (const policyId of new Set(due.map((x) => x.policyId))) {
      const mine = due.filter((x) => x.policyId === policyId);
      const amountPaise = mine.reduce((sum, x) => sum + x.owed, 0n);
      if (amountPaise <= 0n) continue;
      // The latest row on this policy of this employment: its terms go on the write-off record.
      const row = [...rows]
        .reverse()
        .find(
          (r) => r.d.policyId === policyId && chains.get(r.d.employmentId)?.lastId === chain.lastId,
        )!.d;
      const settled = await finalPayLocked(s, chain.lastId, leftOn);
      const key = `${d.personId}:${policyId}`;
      const had = out.get(key);
      out.set(key, {
        personId: d.personId,
        policyId,
        employmentId: row.employmentId,
        enrolmentId: row.enrolmentId,
        leftOn: had && had.leftOn > leftOn ? had.leftOn : leftOn,
        due: [...(had?.due ?? []), ...mine],
        amountPaise: (had?.amountPaise ?? 0n) + amountPaise,
        settled: (had?.settled ?? true) && settled,
      });
    }
  }
  return [...out.values()];
}

export async function listOutstanding(s: ScopedSession): Promise<OutstandingPremium[]> {
  requirePermission(s, p['benefits.enrolment.read']);
  const owed = await owedByLeavers(s);
  if (owed.length === 0) return [];
  const ids = owed.map((x) => x.personId);
  const visible = await visiblePeople(s, ids, p['benefits.enrolment.read']);
  const names = await personNames(s, ids);
  const policies = await s.tx
    .select({ id: benefitPolicies.id, name: benefitPolicies.name })
    .from(benefitPolicies)
    .where(eq(benefitPolicies.orgId, s.actor.orgId));
  const waiting = await s.tx
    .select({ personId: benefitEnrolments.personId, policyId: benefitEnrolments.policyId })
    .from(benefitEnrolments)
    .where(
      and(
        eq(benefitEnrolments.orgId, s.actor.orgId),
        inArray(benefitEnrolments.personId, ids),
        inArray(benefitEnrolments.status, ['pending', 'sent_back']),
      ),
    );
  return owed
    .filter((x) => visible.has(x.personId))
    .map((x) => ({
      personId: x.personId,
      fullName: names.get(x.personId)?.fullName ?? '',
      employeeCode: names.get(x.personId)?.employeeCode ?? null,
      policyId: x.policyId,
      policyName: policies.find((y) => y.id === x.policyId)?.name ?? '',
      leftOn: x.leftOn,
      amountPaise: x.amountPaise,
      waiting: waiting.some((w) => w.personId === x.personId && w.policyId === x.policyId),
      canWriteOff: x.settled,
    }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
}

export const writeOffInput = z.object({
  personId: z.uuid(),
  policyId: z.uuid(),
  /** Why no pay run will ever take this person's last month, where HR says so. */
  noPayRunReason: z.string().trim().min(10).max(300).optional(),
});
export type WriteOffInput = z.input<typeof writeOffInput>;

/** HR asks to write off what a leaver never paid on a policy. A second person approves it. */
export async function proposeWriteOff(
  s: ScopedSession,
  raw: WriteOffInput,
): Promise<{ id: string; approvalRequestId: string }> {
  requirePermission(s, p['benefits.enrolment.manage']);
  const input = parse(writeOffInput, raw);
  if (!(await visiblePeople(s, [input.personId], p['benefits.enrolment.manage'])).size)
    throw new NotFoundError();
  await lockPremiums(s, input.personId);
  const owed = (await owedByLeavers(s, input.personId)).find((x) => x.policyId === input.policyId);
  if (!owed) throw new ConflictError('errors.benefits.nothingOutstanding');
  if (!owed.settled && !input.noPayRunReason)
    throw new ConflictError('errors.benefits.writeOffTooEarly');
  const today = await orgToday(s.tx, s.actor.orgId);
  const [waiting] = await s.tx
    .select({ id: benefitEnrolments.id })
    .from(benefitEnrolments)
    .where(
      and(
        eq(benefitEnrolments.orgId, s.actor.orgId),
        eq(benefitEnrolments.personId, input.personId),
        eq(benefitEnrolments.policyId, input.policyId),
        inArray(benefitEnrolments.status, ['pending', 'sent_back']),
      ),
    );
  if (waiting) throw new ConflictError('errors.benefits.alreadyWaiting');
  const [last] = await s.tx
    .select()
    .from(benefitEnrolments)
    .where(
      and(eq(benefitEnrolments.orgId, s.actor.orgId), eq(benefitEnrolments.id, owed.enrolmentId)),
    );
  // The statement is kept where the approver reads HR's reasons: a note on the record's window,
  // dated on the day of leaving so that it never opens one.
  const [stated] = owed.settled
    ? []
    : await s.tx
        .insert(benefitWindows)
        .values({
          orgId: s.actor.orgId,
          personId: input.personId,
          policyId: input.policyId,
          reason: 'hr',
          note: input.noPayRunReason!,
          opensOn: owed.leftOn,
          closesOn: owed.leftOn,
          createdBy: s.actor.userId,
        })
        .returning({ id: benefitWindows.id });
  const [row] = await s.tx
    .insert(benefitEnrolments)
    .values({
      orgId: s.actor.orgId,
      personId: input.personId,
      employmentId: owed.employmentId,
      legalEntityId: last!.legalEntityId,
      departmentId: last!.departmentId,
      policyId: input.policyId,
      versionId: last!.versionId,
      windowReason: 'hr',
      windowId: stated?.id ?? null,
      effectiveFrom: today,
      annualPremiumPaise: 0n,
      annualEmployeePaise: 0n,
      previousEmployeePaise: 0n,
      writeOffPaise: owed.amountPaise,
      createdBy: s.actor.userId,
    })
    .returning({ id: benefitEnrolments.id });
  await s.audit({
    action: 'benefits.premium.write_off_asked',
    entityType: AUDIT.enrolment,
    entityId: row!.id,
    after: {
      personId: input.personId,
      policyId: input.policyId,
      amountPaise: owed.amountPaise.toString(),
      // That a reason was given, not the words: they stay on the record.
      noPayRunStated: stated !== undefined,
    },
  });
  const name = (await personNames(s, [input.personId])).get(input.personId)?.fullName ?? '';
  const request = await submitForApproval(s, {
    entityType: ENROLMENT_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: `Insurance premium to write off: ${name}`.slice(0, 200),
    facts: {
      subjectId: input.personId,
      ...(last!.legalEntityId ? { legalEntityId: last!.legalEntityId } : {}),
      ...(last!.departmentId ? { departmentId: last!.departmentId } : {}),
    },
  });
  return { id: row!.id, approvalRequestId: request.id };
}

/**
 * The approved write-off, carried out: exactly the amount that was approved, or nothing (a run that
 * took some of it in between makes HR ask again).
 */
export async function applyWriteOff(
  s: ScopedSession,
  request: {
    id: string;
    personId: string;
    policyId: string;
    writeOffPaise: bigint;
    /** Set where HR stated that no pay run will take the last month. */
    windowId: string | null;
  },
): Promise<void> {
  await lockPremiums(s, request.personId);
  const owed = (await owedByLeavers(s, request.personId)).find(
    (x) => x.policyId === request.policyId,
  );
  if (owed?.amountPaise !== request.writeOffPaise)
    throw new ConflictError('errors.benefits.writeOffChanged');
  if (!owed.settled && request.windowId === null)
    throw new ConflictError('errors.benefits.writeOffTooEarly');
  await s.tx.insert(benefitPremiumRecoveries).values(
    owed.due
      .filter((x) => x.owed > 0n)
      .map((x) => ({
        orgId: s.actor.orgId,
        deductionId: x.deductionId,
        personId: request.personId,
        policyId: request.policyId,
        month: x.month,
        enrolmentId: request.id,
        billedPaise: x.billed,
        amountPaise: 0n,
        writtenOffPaise: x.owed,
      })),
  );
}
