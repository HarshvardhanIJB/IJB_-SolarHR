import { and, eq, gte, isNull, lte, or } from '@solarhr/db/orm';
import {
  departments,
  learningCertificationTypes,
  learningPersonCertifications,
  learningPersonSkills,
  learningRequirements,
  learningSkills,
} from '@solarhr/db';
import { type ScopedSession } from '@solarhr/core';
import { orgToday, peopleInScope, requirePermission, seatedPeople } from './context';
import { readSettings } from './catalogue';
import { learningPermissions as p } from './permissions';
import { certificateState, matrixRow, type MatrixCell } from './pure';

export interface MatrixColumn {
  id: string;
  kind: 'skill' | 'certification';
  name: string;
}

export interface Matrix {
  departments: { id: string; name: string }[];
  departmentId: string | null;
  columns: MatrixColumn[];
  rows: { personId: string; name: string; title: string; cells: MatrixCell[]; gaps: number }[];
  levelNames: string[];
}

/**
 * A department's people against skills and certificates: what each holds (confirmed, and for a
 * certificate still valid) and where their seat asks for more. Columns are what the department's
 * seats require plus whatever its people hold. Only people in the viewer's scope appear.
 */
export async function skillMatrix(
  s: ScopedSession,
  input: { departmentId?: string | undefined },
): Promise<Matrix> {
  requirePermission(s, p['learning.record.read']);
  const reach = await peopleInScope(s, p['learning.record.read']);
  const today = await orgToday(s);
  const seats = [...(await seatedPeople(s, today)).values()].filter((x) => reach.has(x.personId));
  const settings = await readSettings(s);
  const depts = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, s.actor.orgId));
  const present = new Set(seats.map((x) => x.departmentId));
  const options = depts
    .filter((d) => present.has(d.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const departmentId =
    input.departmentId && present.has(input.departmentId)
      ? input.departmentId
      : (options[0]?.id ?? null);
  const members = seats.filter((x) => x.departmentId === departmentId);
  const requirements = await s.tx
    .select()
    .from(learningRequirements)
    .where(
      and(
        eq(learningRequirements.orgId, s.actor.orgId),
        lte(learningRequirements.effectiveFrom, today),
        or(isNull(learningRequirements.effectiveTo), gte(learningRequirements.effectiveTo, today)),
      ),
    );
  const ids = new Set(members.map((m) => m.personId));
  const skills = (
    await s.tx
      .select()
      .from(learningPersonSkills)
      .where(
        and(
          eq(learningPersonSkills.orgId, s.actor.orgId),
          eq(learningPersonSkills.status, 'confirmed'),
        ),
      )
  ).filter((r) => ids.has(r.personId));
  const certificates = (
    await s.tx
      .select()
      .from(learningPersonCertifications)
      .where(
        and(
          eq(learningPersonCertifications.orgId, s.actor.orgId),
          eq(learningPersonCertifications.status, 'confirmed'),
        ),
      )
  ).filter((r) => ids.has(r.personId) && certificateState(r.expiresOn, today, 0) !== 'expired');

  const seatIds = new Set(members.map((m) => m.positionId));
  const asked = requirements.filter((r) => seatIds.has(r.positionId));
  const skillIds = new Set([
    ...asked.flatMap((r) => (r.skillId ? [r.skillId] : [])),
    ...skills.map((r) => r.skillId),
  ]);
  const typeIds = new Set([
    ...asked.flatMap((r) => (r.certificationTypeId ? [r.certificationTypeId] : [])),
    ...certificates.map((r) => r.certificationTypeId),
  ]);
  const skillNames = await s.tx
    .select({ id: learningSkills.id, name: learningSkills.name })
    .from(learningSkills)
    .where(eq(learningSkills.orgId, s.actor.orgId));
  const typeNames = await s.tx
    .select({ id: learningCertificationTypes.id, name: learningCertificationTypes.name })
    .from(learningCertificationTypes)
    .where(eq(learningCertificationTypes.orgId, s.actor.orgId));
  const columns: MatrixColumn[] = [
    ...typeNames
      .filter((t) => typeIds.has(t.id))
      .map((t) => ({ id: t.id, kind: 'certification' as const, name: t.name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    ...skillNames
      .filter((t) => skillIds.has(t.id))
      .map((t) => ({ id: t.id, kind: 'skill' as const, name: t.name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
  const rows = members
    .map((m) => {
      const cells = matrixRow(
        {
          personId: m.personId,
          positionId: m.positionId,
          levels: new Map(
            skills.filter((r) => r.personId === m.personId).map((r) => [r.skillId, r.level]),
          ),
          certificates: new Set(
            certificates.filter((r) => r.personId === m.personId).map((r) => r.certificationTypeId),
          ),
        },
        columns,
        requirements,
      );
      return {
        personId: m.personId,
        name: m.name,
        title: m.title,
        cells,
        gaps: cells.filter((c) => c.gap).length,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    departments: options,
    departmentId,
    columns,
    rows,
    levelNames: settings?.skillLevels ?? [],
  };
}
