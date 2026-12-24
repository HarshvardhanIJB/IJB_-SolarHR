import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  benefitDeductions,
  benefitEnrolments,
  benefitPolicies,
  benefitPremiumRecoveries,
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
import { monthEnd } from './pure';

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
  /** The leaving month is over, so its pay has had its chance. */
  canWriteOff: boolean;
}

interface Owed {
  personId: string;
  policyId: string;
  employmentId: string;
  enrolmentId: string;
  leftOn: string;
  due: Due[];
  amountPaise: bigint;
}

/** What each leaver still owes, by person and policy (those who owe nothing are left out). */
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
  const done = new Set<string>();
  const out: Owed[] = [];
  for (const { d, legalEntityId } of rows) {
    const chain = chains.get(d.employmentId);
    const leftOn = chain?.endsOn;
    if (!leftOn || leftOn >= today) continue;
    // Once for each employment that has ended, whichever of its rows is met first.
    const key = `${d.personId}:${[...chain.ids].sort().join()}`;
    if (done.has(key)) continue;
    done.add(key);
    const due = await dueFor(
      s,
      { legalEntityId: legalEntityId ?? '', periodTo: monthEnd(leftOn) },
      [{ personId: d.personId, employmentId: d.employmentId }],
    );
    for (const policyId of new Set(due.map((x) => x.policyId))) {
      const mine = due.filter((x) => x.policyId === policyId);
      const amountPaise = mine.reduce((sum, x) => sum + x.owed, 0n);
      if (amountPaise <= 0n) continue;
      const row = [...rows]
        .reverse()
        .find((r) => r.d.personId === d.personId && r.d.policyId === policyId)!.d;
      out.push({
        personId: d.personId,
        policyId,
        employmentId: row.employmentId,
        enrolmentId: row.enrolmentId,
        leftOn,
        due: mine,
        amountPaise,
      });
    }
  }
  return out;
}

export async function listOutstanding(s: ScopedSession): Promise<OutstandingPremium[]> {
  requirePermission(s, p['benefits.enrolment.read']);
  const owed = await owedByLeavers(s);
  if (owed.length === 0) return [];
  const ids = owed.map((x) => x.personId);
  const visible = await visiblePeople(s, ids, p['benefits.enrolment.read']);
  const names = await personNames(s, ids);
  const today = await orgToday(s.tx, s.actor.orgId);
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
      canWriteOff: monthEnd(x.leftOn) < today,
    }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
}

export const writeOffInput = z.object({ personId: z.uuid(), policyId: z.uuid() });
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
  const today = await orgToday(s.tx, s.actor.orgId);
  if (monthEnd(owed.leftOn) >= today) throw new ConflictError('errors.benefits.writeOffTooEarly');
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
  },
): Promise<void> {
  await lockPremiums(s, request.personId);
  const owed = (await owedByLeavers(s, request.personId)).find(
    (x) => x.policyId === request.policyId,
  );
  if (owed?.amountPaise !== request.writeOffPaise)
    throw new ConflictError('errors.benefits.writeOffChanged');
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
