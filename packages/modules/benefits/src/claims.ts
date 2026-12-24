import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import { benefitClaimEvents, benefitClaims, benefitMembers, benefitPolicies } from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { parsePaise } from '@solarhr/module-expenses/pure';
import { z } from 'zod';
import {
  AUDIT,
  CLAIM_MODES,
  CLAIM_NEXT,
  CLAIM_STATUSES,
  type ClaimMode,
  type ClaimStatus,
  type MemberClass,
} from './constants';
import {
  findOwnPerson,
  orgToday,
  parse,
  personNames,
  requirePermission,
  subjectPerson,
  visiblePeople,
} from './context';
import { membersAsOf } from './members';
import { benefitPermissions as p } from './permissions';

/*
 * The claims log (BEN-04): which hospital, which dates, how much and where the claim stands, with the
 * date of each step. No diagnosis, no adjudication and no free text. Neither the audit log nor any
 * notification says anything about a claim beyond that one was recorded or moved.
 */

const id = z.uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const amount = z.string().regex(/^\d{1,15}$/, 'errors.benefits.badAmount');

export const claimInput = z.object({
  memberId: id,
  mode: z.enum(CLAIM_MODES),
  hospital: z.string().trim().min(2).max(160),
  admittedOn: isoDate,
  dischargedOn: isoDate.nullable().optional(),
  /** Paise as digits. */
  claimed: amount,
});
export type ClaimInput = z.input<typeof claimInput>;

export const claimStepInput = z.object({
  claimId: id,
  status: z.enum(CLAIM_STATUSES),
  onDate: isoDate,
  dischargedOn: isoDate.nullable().optional(),
  approved: amount.nullable().optional(),
  settled: amount.nullable().optional(),
});
export type ClaimStepInput = z.input<typeof claimStepInput>;

export async function recordClaim(s: ScopedSession, raw: ClaimInput): Promise<{ id: string }> {
  const input = parse(claimInput, raw);
  const [member] = await s.tx
    .select()
    .from(benefitMembers)
    .where(and(eq(benefitMembers.orgId, s.actor.orgId), eq(benefitMembers.id, input.memberId)));
  if (!member) throw new NotFoundError();
  await subjectPerson(s, member.personId, p['benefits.claim.manage']);
  const today = await orgToday(s.tx, s.actor.orgId);
  if (input.admittedOn > today) throw new ValidationError('errors.benefits.dateInFuture');
  if (input.dischargedOn && input.dischargedOn < input.admittedOn)
    throw new ValidationError('errors.benefits.badDischarge');
  // The cover as it stands: an exit ends it though nothing is stored on the member.
  const cover = (await membersAsOf(s, { personId: member.personId }, today)).find(
    (m) => m.id === member.id,
  )!;
  if (
    input.admittedOn < cover.coverFrom ||
    (cover.coverTo !== null && input.admittedOn > cover.coverTo)
  )
    throw new ValidationError('errors.benefits.notCoveredThen');
  const [row] = await s.tx
    .insert(benefitClaims)
    .values({
      orgId: s.actor.orgId,
      personId: member.personId,
      memberId: member.id,
      policyId: member.policyId,
      mode: input.mode,
      hospital: input.hospital,
      admittedOn: input.admittedOn,
      dischargedOn: input.dischargedOn ?? null,
      claimedPaise: parsePaise(input.claimed),
      createdBy: s.actor.userId,
    })
    .returning({ id: benefitClaims.id });
  await s.tx.insert(benefitClaimEvents).values({
    orgId: s.actor.orgId,
    claimId: row!.id,
    personId: member.personId,
    status: 'intimated',
    onDate: today,
    createdBy: s.actor.userId,
  });
  await s.audit({ action: 'benefits.claim.record', entityType: AUDIT.claim, entityId: row!.id });
  return row!;
}

export async function addClaimStep(s: ScopedSession, raw: ClaimStepInput): Promise<void> {
  const input = parse(claimStepInput, raw);
  const [claim] = await s.tx
    .select()
    .from(benefitClaims)
    .where(and(eq(benefitClaims.orgId, s.actor.orgId), eq(benefitClaims.id, input.claimId)))
    .for('update');
  if (!claim) throw new NotFoundError();
  await subjectPerson(s, claim.personId, p['benefits.claim.manage']);
  if (!CLAIM_NEXT[claim.status].includes(input.status))
    throw new ConflictError('errors.benefits.claimStep');
  const today = await orgToday(s.tx, s.actor.orgId);
  if (input.onDate > today) throw new ValidationError('errors.benefits.dateInFuture');
  if (input.onDate < claim.admittedOn) throw new ValidationError('errors.benefits.stepTooEarly');
  if (input.dischargedOn && input.dischargedOn < claim.admittedOn)
    throw new ValidationError('errors.benefits.badDischarge');
  const approved = input.approved ? parsePaise(input.approved) : claim.approvedPaise;
  const settled = input.settled ? parsePaise(input.settled) : claim.settledPaise;
  if (input.status === 'approved' && approved === null)
    throw new ValidationError('errors.benefits.approvedAmount');
  if (input.status === 'settled' && settled === null)
    throw new ValidationError('errors.benefits.settledAmount');
  await s.tx
    .update(benefitClaims)
    .set({
      status: input.status,
      dischargedOn: input.dischargedOn ?? claim.dischargedOn,
      approvedPaise: approved,
      settledPaise: settled,
      updatedBy: s.actor.userId,
    })
    .where(eq(benefitClaims.id, claim.id));
  await s.tx.insert(benefitClaimEvents).values({
    orgId: s.actor.orgId,
    claimId: claim.id,
    personId: claim.personId,
    status: input.status,
    onDate: input.onDate,
    createdBy: s.actor.userId,
  });
  await s.audit({ action: 'benefits.claim.step', entityType: AUDIT.claim, entityId: claim.id });
}

export interface ClaimView {
  id: string;
  personId: string;
  personName: string;
  patientName: string;
  memberClass: MemberClass;
  policyName: string;
  mode: ClaimMode;
  hospital: string;
  admittedOn: string;
  dischargedOn: string | null;
  claimedPaise: bigint;
  approvedPaise: bigint | null;
  settledPaise: bigint | null;
  status: ClaimStatus;
  steps: { status: ClaimStatus; onDate: string }[];
}

async function claimViews(s: ScopedSession, personId?: string): Promise<ClaimView[]> {
  const rows = await s.tx
    .select({ c: benefitClaims, m: benefitMembers, policyName: benefitPolicies.name })
    .from(benefitClaims)
    .innerJoin(benefitMembers, eq(benefitMembers.id, benefitClaims.memberId))
    .innerJoin(benefitPolicies, eq(benefitPolicies.id, benefitClaims.policyId))
    .where(
      and(
        eq(benefitClaims.orgId, s.actor.orgId),
        personId ? eq(benefitClaims.personId, personId) : undefined,
      ),
    )
    .orderBy(desc(benefitClaims.admittedOn), desc(benefitClaims.createdAt))
    .limit(500);
  const events = rows.length
    ? await s.tx
        .select()
        .from(benefitClaimEvents)
        .where(
          inArray(
            benefitClaimEvents.claimId,
            rows.map((r) => r.c.id),
          ),
        )
        .orderBy(asc(benefitClaimEvents.createdAt))
    : [];
  const names = await personNames(
    s,
    rows.map((r) => r.c.personId),
  );
  return rows.map(({ c, m, policyName }) => ({
    id: c.id,
    personId: c.personId,
    personName: names.get(c.personId)?.fullName ?? '',
    patientName: m.fullName,
    memberClass: m.memberClass,
    policyName,
    mode: c.mode as ClaimMode,
    hospital: c.hospital,
    admittedOn: c.admittedOn,
    dischargedOn: c.dischargedOn,
    claimedPaise: c.claimedPaise,
    approvedPaise: c.approvedPaise,
    settledPaise: c.settledPaise,
    status: c.status,
    steps: events
      .filter((e) => e.claimId === c.id)
      .map((e) => ({ status: e.status, onDate: e.onDate })),
  }));
}

export async function listClaims(s: ScopedSession): Promise<ClaimView[]> {
  requirePermission(s, p['benefits.claim.read']);
  const rows = await claimViews(s);
  const visible = await visiblePeople(
    s,
    rows.map((r) => r.personId),
    p['benefits.claim.read'],
  );
  return rows.filter((r) => visible.has(r.personId));
}

export async function myClaims(s: ScopedSession): Promise<ClaimView[]> {
  requirePermission(s, p['benefits.self.manage']);
  const mine = await findOwnPerson(s);
  return mine ? claimViews(s, mine) : [];
}
