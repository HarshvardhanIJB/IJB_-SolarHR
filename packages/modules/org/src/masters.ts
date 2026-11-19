import { asc, eq, and } from '@solarhr/db/orm';
import { costCentres, designations, grades } from '@solarhr/db';
import { ConflictError, ValidationError, type ScopedSession } from '@solarhr/core';
import { costCentresResource, designationsResource, gradesResource } from './resources';

/*
 * Reference data (ORG-01): grades (code, rank, label), designations, cost centres. The grade
 * policy matrix (ORG-08) is not here: its values live in rule packs.
 */

function stripUndefined<T extends Record<string, unknown>>(
  input: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as never;
}

const CODE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,23}$/;

function assertCode(code: string): string {
  const trimmed = code.trim();
  if (!CODE.test(trimmed)) throw new ValidationError('errors.org.badCode');
  return trimmed.toUpperCase().replace(/\s+/g, '-');
}

async function assertUnique(
  s: ScopedSession,
  table: typeof grades | typeof designations | typeof costCentres,
  code: string,
  exceptId?: string,
) {
  const rows = await s.tx
    .select({ id: table.id })
    .from(table as typeof grades)
    .where(and(eq(table.orgId, s.actor.orgId), eq(table.code, code)));
  if (rows.some((row) => row.id !== exceptId)) throw new ConflictError('errors.org.duplicateCode');
}

export const listGrades = (s: ScopedSession) =>
  s.list(gradesResource, { orderBy: [asc(grades.rank)] });
export const listDesignations = (s: ScopedSession) =>
  s.list(designationsResource, { orderBy: [asc(designations.name)] });
export const listCostCentres = (s: ScopedSession) =>
  s.list(costCentresResource, { orderBy: [asc(costCentres.code)] });

export async function createGrade(
  s: ScopedSession,
  input: { code: string; label: string; rank: number },
) {
  const code = assertCode(input.code);
  await assertUnique(s, grades, code);
  return s.create(gradesResource, {
    code,
    label: input.label.trim(),
    rank: input.rank,
    active: true,
  });
}

export async function updateGrade(
  s: ScopedSession,
  id: string,
  input: { label?: string | undefined; rank?: number | undefined; active?: boolean | undefined },
) {
  return s.update(gradesResource, id, stripUndefined(input));
}

export async function createDesignation(s: ScopedSession, input: { code: string; name: string }) {
  const code = assertCode(input.code);
  await assertUnique(s, designations, code);
  return s.create(designationsResource, { code, name: input.name.trim(), active: true });
}

export async function updateDesignation(
  s: ScopedSession,
  id: string,
  input: { name?: string | undefined; active?: boolean | undefined },
) {
  return s.update(designationsResource, id, stripUndefined(input));
}

export async function createCostCentre(s: ScopedSession, input: { code: string; name: string }) {
  const code = assertCode(input.code);
  await assertUnique(s, costCentres, code);
  return s.create(costCentresResource, { code, name: input.name.trim(), active: true });
}

export async function updateCostCentre(
  s: ScopedSession,
  id: string,
  input: { name?: string | undefined; active?: boolean | undefined },
) {
  return s.update(costCentresResource, id, stripUndefined(input));
}
