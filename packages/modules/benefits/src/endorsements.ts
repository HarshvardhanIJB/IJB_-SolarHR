import { and, asc, desc, eq } from '@solarhr/db/orm';
import { benefitEndorsementLines, benefitEndorsements, benefitPolicies } from '@solarhr/db';
import { ConflictError, NotFoundError, type ScopedSession } from '@solarhr/core';
import { exportRecords, type CellValue, type ImportSpec } from '@solarhr/core/excel';
import { AUDIT, type MemberClass } from './constants';
import { orgToday, requirePermission, visiblePeople } from './context';
import { membersAsOf, type MemberView } from './members';
import { lockPolicy, policyRow } from './policies';
import { benefitPermissions as p } from './permissions';
import { endorsementChanges, type Reported } from './pure';

/*
 * The insurer's list (BEN-02): every addition and deletion since the last one, worked out from the
 * members and what earlier lists said. Each list is kept line for line; the workbook is written from
 * those lines, so a list downloaded later says what it said when it was made.
 */

export interface EndorsementLineView {
  action: 'add' | 'delete';
  effectiveDate: string;
  employeeCode: string | null;
  memberNumber: string;
  fullName: string;
  memberClass: MemberClass;
  dateOfBirth: string | null;
  sumInsuredPaise: bigint;
}

async function lastReported(s: ScopedSession, policyId: string): Promise<Map<string, Reported>> {
  const rows = await s.tx
    .select({
      memberId: benefitEndorsementLines.memberId,
      action: benefitEndorsementLines.action,
      effectiveDate: benefitEndorsementLines.effectiveDate,
    })
    .from(benefitEndorsementLines)
    .innerJoin(
      benefitEndorsements,
      eq(benefitEndorsements.id, benefitEndorsementLines.endorsementId),
    )
    .where(
      and(eq(benefitEndorsements.orgId, s.actor.orgId), eq(benefitEndorsements.policyId, policyId)),
    )
    // Within one list an addition comes before its own deletion.
    .orderBy(asc(benefitEndorsements.number), asc(benefitEndorsementLines.action));
  return new Map(
    rows.map((r) => [
      r.memberId,
      { action: r.action as 'add' | 'delete', effectiveDate: r.effectiveDate },
    ]),
  );
}

async function pending(s: ScopedSession, policyId: string, today: string) {
  const all = await membersAsOf(s, { policyId }, today);
  // Only people in the exporter's scope; the others wait for a list by someone who covers them.
  const visible = await visiblePeople(
    s,
    all.map((m) => m.personId),
    p['benefits.insurer.export'],
  );
  const members = all.filter((m) => visible.has(m.personId));
  const changes = endorsementChanges(
    members.map((m) => ({ memberId: m.id, coverFrom: m.coverFrom, coverTo: m.coverTo })),
    await lastReported(s, policyId),
  );
  const byId = new Map(members.map((m) => [m.id, m]));
  return changes.map((change) => ({ change, member: byId.get(change.memberId)! }));
}

const lineOf = (
  member: MemberView,
  change: { action: 'add' | 'delete'; effectiveDate: string },
) => ({
  action: change.action,
  effectiveDate: change.effectiveDate,
  employeeCode: member.employeeCode,
  memberNumber: member.memberNumber,
  fullName: member.fullName,
  memberClass: member.memberClass,
  dateOfBirth: member.dateOfBirth,
  sumInsuredPaise: member.sumInsuredPaise,
});

const byLine = (a: EndorsementLineView, b: EndorsementLineView) =>
  a.action.localeCompare(b.action) ||
  (a.employeeCode ?? '').localeCompare(b.employeeCode ?? '') ||
  a.fullName.localeCompare(b.fullName);

/** What the next list would hold. */
export async function previewEndorsement(
  s: ScopedSession,
  policyId: string,
): Promise<EndorsementLineView[]> {
  requirePermission(s, p['benefits.insurer.export']);
  await policyRow(s, policyId);
  const today = await orgToday(s.tx, s.actor.orgId);
  return (await pending(s, policyId, today))
    .map(({ change, member }) => lineOf(member, change))
    .sort(byLine);
}

export async function createEndorsement(
  s: ScopedSession,
  policyId: string,
): Promise<{ id: string; number: number; additions: number; deletions: number }> {
  requirePermission(s, p['benefits.insurer.export']);
  await lockPolicy(s, policyId);
  const today = await orgToday(s.tx, s.actor.orgId);
  const found = await pending(s, policyId, today);
  if (found.length === 0) throw new ConflictError('errors.benefits.nothingToSend');
  const [last] = await s.tx
    .select({ number: benefitEndorsements.number })
    .from(benefitEndorsements)
    .where(eq(benefitEndorsements.policyId, policyId))
    .orderBy(desc(benefitEndorsements.number))
    .limit(1);
  const number = (last?.number ?? 0) + 1;
  const additions = found.filter((x) => x.change.action === 'add').length;
  const deletions = found.length - additions;
  const [row] = await s.tx
    .insert(benefitEndorsements)
    .values({
      orgId: s.actor.orgId,
      policyId,
      number,
      generatedOn: today,
      additions,
      deletions,
      createdBy: s.actor.userId,
    })
    .returning({ id: benefitEndorsements.id });
  await s.tx.insert(benefitEndorsementLines).values(
    found.map(({ change, member }) => ({
      orgId: s.actor.orgId,
      endorsementId: row!.id,
      memberId: member.id,
      personId: member.personId,
      ...lineOf(member, change),
    })),
  );
  await s.audit({
    action: 'benefits.endorsement.create',
    entityType: AUDIT.endorsement,
    entityId: row!.id,
    after: { policyId, number, additions, deletions },
  });
  return { id: row!.id, number, additions, deletions };
}

export interface EndorsementView {
  id: string;
  policyId: string;
  policyName: string;
  number: number;
  generatedOn: string;
  additions: number;
  deletions: number;
}

export async function listEndorsements(
  s: ScopedSession,
  filter: { policyId?: string } = {},
): Promise<EndorsementView[]> {
  requirePermission(s, p['benefits.insurer.export']);
  const rows = await s.tx
    .select({ e: benefitEndorsements, policyName: benefitPolicies.name })
    .from(benefitEndorsements)
    .innerJoin(benefitPolicies, eq(benefitPolicies.id, benefitEndorsements.policyId))
    .where(
      and(
        eq(benefitEndorsements.orgId, s.actor.orgId),
        filter.policyId ? eq(benefitEndorsements.policyId, filter.policyId) : undefined,
      ),
    )
    .orderBy(desc(benefitEndorsements.createdAt), desc(benefitEndorsements.number))
    .limit(200);
  return rows.map(({ e, policyName }) => ({
    id: e.id,
    policyId: e.policyId,
    policyName,
    number: e.number,
    generatedOn: e.generatedOn,
    additions: e.additions,
    deletions: e.deletions,
  }));
}

const RELATION: Record<MemberClass, string> = {
  self: 'Employee',
  spouse: 'Spouse',
  child: 'Child',
  parent: 'Parent',
};

export async function endorsementFile(
  s: ScopedSession,
  endorsementId: string,
): Promise<{ fileName: string; bytes: Buffer }> {
  requirePermission(s, p['benefits.insurer.export']);
  const [row] = await s.tx
    .select({ e: benefitEndorsements, policyNumber: benefitPolicies.policyNumber })
    .from(benefitEndorsements)
    .innerJoin(benefitPolicies, eq(benefitPolicies.id, benefitEndorsements.policyId))
    .where(
      and(eq(benefitEndorsements.orgId, s.actor.orgId), eq(benefitEndorsements.id, endorsementId)),
    );
  if (!row) throw new NotFoundError();
  const stored = await s.tx
    .select()
    .from(benefitEndorsementLines)
    .where(eq(benefitEndorsementLines.endorsementId, endorsementId));
  const visible = await visiblePeople(
    s,
    stored.map((line) => line.personId),
    p['benefits.insurer.export'],
  );
  const lines = stored.filter((line) => visible.has(line.personId));
  const spec: ImportSpec = {
    key: 'benefits.endorsement',
    version: 1,
    title: 'Insurance additions and deletions',
    sheetName: 'Endorsement',
    permissions: { import: p['benefits.insurer.export'], export: p['benefits.insurer.export'] },
    columns: [
      { key: 'action', header: 'Action', type: 'text', example: 'Add' },
      { key: 'effective', header: 'Effective date', type: 'date', example: '2026-04-01' },
      {
        key: 'employee',
        header: 'Employee code',
        type: 'text',
        example: 'EX0001',
        allowFormulaChars: false,
      },
      {
        key: 'member',
        header: 'Member number',
        type: 'text',
        example: 'M-000001',
        allowFormulaChars: false,
      },
      {
        key: 'name',
        header: 'Member name',
        type: 'text',
        example: 'Demo Person',
        allowFormulaChars: false,
      },
      { key: 'relation', header: 'Relation', type: 'text', example: 'Spouse' },
      { key: 'born', header: 'Date of birth', type: 'date', example: '1990-01-31' },
      { key: 'sum', header: 'Sum insured', type: 'money', example: 300000 },
    ],
    commit: async () => {
      throw new Error('This sheet is export only');
    },
    exportRows: async () =>
      lines
        .map((line) => ({
          line: {
            action: line.action as 'add' | 'delete',
            effectiveDate: line.effectiveDate,
            employeeCode: line.employeeCode,
            memberNumber: line.memberNumber,
            fullName: line.fullName,
            memberClass: line.memberClass,
            dateOfBirth: line.dateOfBirth,
            sumInsuredPaise: line.sumInsuredPaise,
          },
        }))
        .sort((a, b) => byLine(a.line, b.line))
        .map(({ line }): Record<string, CellValue> => ({
          action: line.action === 'add' ? 'Add' : 'Delete',
          effective: line.effectiveDate,
          employee: line.employeeCode ?? undefined,
          member: line.memberNumber,
          name: line.fullName,
          relation: RELATION[line.memberClass],
          born: line.dateOfBirth ?? undefined,
          sum: line.sumInsuredPaise,
        })),
  };
  const out = await exportRecords(s, spec);
  return {
    fileName: `endorsement-${row.policyNumber.replace(/[^A-Za-z0-9-]+/g, '-')}-${row.e.number}.xlsx`,
    bytes: out.bytes,
  };
}
