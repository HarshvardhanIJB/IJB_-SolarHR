import { and, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  gradeStructureMaps,
  grades,
  locations,
  salaryComponents,
  salaryStructures,
  salaryStructureVersions,
  type StructureComponentSnapshot,
  type StructureValidationSummary,
} from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  resubmitRequest,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { approvalIdsFor, orgToday, requireDate, requirePermission, submitChange } from './common';
import {
  AUDIT,
  GRADE_STRUCTURE,
  STRUCTURE_VERSION,
  compensationPermissions as p,
} from './permissions';
import { gradeById, listGrades, policyBook, salaryBand } from './policy';
import { COMPONENT_CODE } from './structure-model';
import { validateStructure, type StructureReport } from './validate';

/*
 * Structures and templates per grade (CMP-02). A structure is an identity with append-only,
 * effective-dated versions. A version is a draft while it is designed; submitting it validates it
 * (formulas, cycles, wage rule across the bands of the grades it serves) and sends it for
 * approval; the approved version becomes current from its date and ends the one before it.
 * A grade maps to a default structure by effective date, also through approval.
 */

export class StructureInvalidError extends ValidationError {
  constructor(readonly report: StructureReport) {
    super('errors.compensation.structureInvalid');
  }
}

const snapshotSchema = z.strictObject({
  code: z.string().regex(COMPONENT_CODE),
  revision: z.number().int().min(1),
  label: z.string().trim().min(1).max(120),
  category: z.string().min(1).max(64),
  formula: z.string().trim().min(1).max(4000),
  eligibility: z.string().trim().max(4000).nullish(),
  paid: z.boolean(),
  taxable: z.boolean(),
  prorate: z.boolean(),
});

export const draftInput = z.strictObject({
  effectiveFrom: z.string(),
  changeNote: z.string().trim().max(500).default(''),
  components: z.array(snapshotSchema).max(60),
  /** Grade codes the structure serves: the check runs across their bands. */
  grades: z.array(z.string().min(1).max(64)).max(30).default([]),
  /** Extra sample annual pay levels, in paise (text). */
  levels: z
    .array(z.string().regex(/^\d{1,15}$/))
    .max(8)
    .default([]),
});
export type DraftInput = z.input<typeof draftInput>;

function normalise(
  components: z.output<typeof draftInput>['components'],
): StructureComponentSnapshot[] {
  return components.map((c) => ({
    ...c,
    eligibility: c.eligibility?.trim() ? c.eligibility : null,
  }));
}

export interface VersionView {
  id: string;
  structureId: string;
  versionNo: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: (typeof salaryStructureVersions.$inferSelect)['status'];
  components: StructureComponentSnapshot[];
  changeNote: string;
  validation: StructureValidationSummary | null;
  createdBy: string | null;
  submittedAt: string | null;
  approvalRequestId: string | null;
}

export interface StructureView {
  id: string;
  code: string;
  name: string;
  description: string | null;
  active: boolean;
  /** The version in force today, if any. */
  currentVersion: { id: string; versionNo: number; effectiveFrom: string } | null;
  /** The newest version that is not yet approved (draft or pending). */
  openVersion: { id: string; versionNo: number; status: string } | null;
  gradeCodes: string[];
}

type VersionRow = typeof salaryStructureVersions.$inferSelect;

function versionView(r: VersionRow, approvals: Map<string, string>): VersionView {
  return {
    id: r.id,
    structureId: r.structureId,
    versionNo: r.versionNo,
    effectiveFrom: r.effectiveFrom,
    effectiveTo: r.effectiveTo,
    status: r.status,
    components: r.components,
    changeNote: r.changeNote,
    validation: r.validation,
    createdBy: r.createdBy,
    submittedAt: r.submittedAt?.toISOString() ?? null,
    approvalRequestId: approvals.get(r.id) ?? null,
  };
}

export async function listStructures(s: ScopedSession): Promise<StructureView[]> {
  requirePermission(s, p['compensation.structure.read']);
  const today = await orgToday(s.tx, s.actor.orgId);
  const structures = await s.tx
    .select()
    .from(salaryStructures)
    .where(eq(salaryStructures.orgId, s.actor.orgId))
    .orderBy(salaryStructures.code);
  const versions = structures.length
    ? await s.tx
        .select()
        .from(salaryStructureVersions)
        .where(eq(salaryStructureVersions.orgId, s.actor.orgId))
        .orderBy(desc(salaryStructureVersions.versionNo))
    : [];
  const maps = await s.tx
    .select({ structureId: gradeStructureMaps.structureId, code: grades.code })
    .from(gradeStructureMaps)
    .innerJoin(grades, eq(grades.id, gradeStructureMaps.gradeId))
    .where(
      and(
        eq(gradeStructureMaps.orgId, s.actor.orgId),
        inArray(gradeStructureMaps.status, ['active', 'superseded']),
        sql`${gradeStructureMaps.effectiveFrom} <= ${today}::date and (${gradeStructureMaps.effectiveTo} is null or ${gradeStructureMaps.effectiveTo} >= ${today}::date)`,
      ),
    );
  return structures.map((st) => {
    const mine = versions.filter((v) => v.structureId === st.id);
    const current = mine.find(
      (v) =>
        (v.status === 'active' || v.status === 'superseded') &&
        v.effectiveFrom <= today &&
        (v.effectiveTo === null || v.effectiveTo >= today),
    );
    const open = mine.find((v) => v.status === 'draft' || v.status === 'pending');
    return {
      id: st.id,
      code: st.code,
      name: st.name,
      description: st.description,
      active: st.active,
      currentVersion: current
        ? { id: current.id, versionNo: current.versionNo, effectiveFrom: current.effectiveFrom }
        : null,
      openVersion: open ? { id: open.id, versionNo: open.versionNo, status: open.status } : null,
      gradeCodes: maps.filter((m) => m.structureId === st.id).map((m) => m.code),
    };
  });
}

export async function getStructure(
  s: ScopedSession,
  id: string,
): Promise<{ structure: StructureView; versions: VersionView[] }> {
  requirePermission(s, p['compensation.structure.read']);
  const list = await listStructures(s);
  const structure = list.find((x) => x.id === id);
  if (!structure) throw new NotFoundError();
  const rows = await s.tx
    .select()
    .from(salaryStructureVersions)
    .where(
      and(
        eq(salaryStructureVersions.orgId, s.actor.orgId),
        eq(salaryStructureVersions.structureId, id),
      ),
    )
    .orderBy(desc(salaryStructureVersions.versionNo));
  const approvals = await approvalIdsFor(
    s,
    STRUCTURE_VERSION,
    rows.map((r) => r.id),
  );
  return { structure, versions: rows.map((r) => versionView(r, approvals)) };
}

export async function getVersion(s: ScopedSession, versionId: string): Promise<VersionView> {
  requirePermission(s, p['compensation.structure.read']);
  const row = await versionRow(s, versionId);
  const approvals = await approvalIdsFor(s, STRUCTURE_VERSION, [row.id]);
  return versionView(row, approvals);
}

async function versionRow(s: ScopedSession, id: string): Promise<VersionRow> {
  const [row] = await s.tx
    .select()
    .from(salaryStructureVersions)
    .where(
      and(eq(salaryStructureVersions.orgId, s.actor.orgId), eq(salaryStructureVersions.id, id)),
    );
  if (!row) throw new NotFoundError();
  return row;
}

export const structureInput = z.strictObject({
  code: z.string().regex(/^[A-Za-z0-9_-]{2,32}$/),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).nullish(),
});

export async function createStructure(
  s: ScopedSession,
  raw: z.input<typeof structureInput>,
): Promise<{ id: string }> {
  requirePermission(s, p['compensation.structure.manage']);
  const parsed = structureInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.compensation.invalidStructure');
  const [exists] = await s.tx
    .select({ id: salaryStructures.id })
    .from(salaryStructures)
    .where(
      and(eq(salaryStructures.orgId, s.actor.orgId), eq(salaryStructures.code, parsed.data.code)),
    );
  if (exists) throw new ConflictError('errors.compensation.structureExists');
  const [row] = await s.tx
    .insert(salaryStructures)
    .values({
      orgId: s.actor.orgId,
      code: parsed.data.code,
      name: parsed.data.name,
      description: parsed.data.description ?? null,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: salaryStructures.id });
  await s.audit({
    action: 'compensation.structure.create',
    entityType: AUDIT.structure,
    entityId: row!.id,
    metadata: { code: parsed.data.code },
  });
  return { id: row!.id };
}

/** The band of each named grade on a date (for the validator's levels). */
async function servedGrades(s: ScopedSession, codes: readonly string[], asOf: string) {
  const book = await policyBook(s);
  const all = await listGrades(s);
  return codes.map((code) => {
    const grade = all.find((g) => g.code === code);
    if (!grade) throw new ValidationError('errors.compensation.unknownGrade');
    const band = salaryBand(book, code, asOf);
    return { code, band: band ? { minPaise: band.minPaise, maxPaise: band.maxPaise } : null };
  });
}

/** States the organisation works in (locations), so the wage rule is checked under each. */
export async function workStates(s: ScopedSession): Promise<string[]> {
  const rows = await s.tx
    .selectDistinct({ state: locations.stateCode })
    .from(locations)
    .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.active, true)));
  return rows.map((r) => r.state).sort();
}

export async function validateVersionContent(
  s: ScopedSession,
  input: {
    components: readonly StructureComponentSnapshot[];
    effectiveFrom: string;
    effectiveTo: string | null;
    grades: readonly string[];
    levels: readonly string[];
  },
): Promise<StructureReport> {
  const book = await policyBook(s);
  return validateStructure(book, {
    components: input.components,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: input.effectiveTo,
    grades: await servedGrades(s, input.grades, input.effectiveFrom),
    levels: input.levels.map((l) => BigInt(l)),
    states: [null, ...(await workStates(s))],
  });
}

function summaryOf(
  report: StructureReport,
  grades: readonly string[],
  levels: readonly string[],
): StructureValidationSummary {
  return {
    ok: report.ok,
    checkedAt: new Date().toISOString(),
    blocking:
      report.diagnostics.length +
      report.engineProblems.length +
      report.findings.length +
      report.unchecked.length,
    warnings: report.warnings.length,
    grades: [...grades],
    levels: [...levels],
  };
}

export const summaryGrades = (v: StructureValidationSummary | null): string[] => v?.grades ?? [];
export const summaryLevels = (v: StructureValidationSummary | null): string[] => v?.levels ?? [];

async function checkLibrary(s: ScopedSession, components: readonly StructureComponentSnapshot[]) {
  // Each component must come from a revision that exists in the library (the formula may be
  // overridden for this structure).
  const codes = [...new Set(components.map((c) => c.code))];
  if (codes.length === 0) return;
  const rows = await s.tx
    .select({ code: salaryComponents.code, revision: salaryComponents.revision })
    .from(salaryComponents)
    .where(and(eq(salaryComponents.orgId, s.actor.orgId), inArray(salaryComponents.code, codes)));
  for (const c of components) {
    if (!rows.some((r) => r.code === c.code && r.revision === c.revision))
      throw new ValidationError('errors.compensation.unknownComponent');
  }
}

/** Starts a draft version of a structure (the next version number). */
export async function createDraftVersion(
  s: ScopedSession,
  structureId: string,
  raw: DraftInput,
): Promise<{ id: string; report: StructureReport }> {
  requirePermission(s, p['compensation.structure.manage']);
  const parsed = draftInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.compensation.invalidDraft');
  const input = { ...parsed.data, components: normalise(parsed.data.components) };
  requireDate(input.effectiveFrom);
  const [structure] = await s.tx
    .select({ id: salaryStructures.id, code: salaryStructures.code })
    .from(salaryStructures)
    .where(and(eq(salaryStructures.orgId, s.actor.orgId), eq(salaryStructures.id, structureId)));
  if (!structure) throw new NotFoundError();
  const open = await s.tx
    .select({ id: salaryStructureVersions.id })
    .from(salaryStructureVersions)
    .where(
      and(
        eq(salaryStructureVersions.structureId, structureId),
        inArray(salaryStructureVersions.status, ['draft', 'pending']),
      ),
    );
  if (open.length > 0) throw new ConflictError('errors.compensation.draftOpen');
  await checkLibrary(s, input.components);
  const [last] = await s.tx
    .select({ no: salaryStructureVersions.versionNo })
    .from(salaryStructureVersions)
    .where(eq(salaryStructureVersions.structureId, structureId))
    .orderBy(desc(salaryStructureVersions.versionNo))
    .limit(1);
  const report = await validateVersionContent(s, {
    components: input.components,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: null,
    grades: input.grades,
    levels: input.levels,
  });
  const [row] = await s.tx
    .insert(salaryStructureVersions)
    .values({
      orgId: s.actor.orgId,
      structureId,
      versionNo: (last?.no ?? 0) + 1,
      effectiveFrom: input.effectiveFrom,
      status: 'draft',
      components: input.components,
      changeNote: input.changeNote,
      validation: summaryOf(report, input.grades, input.levels),
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: salaryStructureVersions.id });
  await s.audit({
    action: 'compensation.structure.draft',
    entityType: AUDIT.structure,
    entityId: structureId,
    metadata: {
      versionId: row!.id,
      structure: structure.code,
      components: input.components.length,
    },
  });
  return { id: row!.id, report };
}

/** Saves a draft (validates, never blocks saving). */
export async function saveDraftVersion(
  s: ScopedSession,
  versionId: string,
  raw: DraftInput,
): Promise<{ report: StructureReport }> {
  requirePermission(s, p['compensation.structure.manage']);
  const parsed = draftInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.compensation.invalidDraft');
  const input = { ...parsed.data, components: normalise(parsed.data.components) };
  requireDate(input.effectiveFrom);
  const row = await versionRow(s, versionId);
  if (row.status !== 'draft') throw new ConflictError('errors.compensation.notDraft');
  await checkLibrary(s, input.components);
  const report = await validateVersionContent(s, {
    components: input.components,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: null,
    grades: input.grades,
    levels: input.levels,
  });
  await s.tx
    .update(salaryStructureVersions)
    .set({
      effectiveFrom: input.effectiveFrom,
      components: input.components,
      changeNote: input.changeNote,
      validation: summaryOf(report, input.grades, input.levels),
      updatedBy: s.actor.userId,
    })
    .where(eq(salaryStructureVersions.id, versionId));
  await s.audit({
    action: 'compensation.structure.save',
    entityType: AUDIT.structure,
    entityId: row.structureId,
    metadata: { versionId, components: input.components.length },
  });
  return { report };
}

export async function discardDraftVersion(s: ScopedSession, versionId: string): Promise<void> {
  requirePermission(s, p['compensation.structure.manage']);
  const row = await versionRow(s, versionId);
  if (row.status !== 'draft') throw new ConflictError('errors.compensation.notDraft');
  await s.tx
    .update(salaryStructureVersions)
    .set({ status: 'withdrawn', updatedBy: s.actor.userId })
    .where(eq(salaryStructureVersions.id, versionId));
  await s.audit({
    action: 'compensation.structure.discard',
    entityType: AUDIT.structure,
    entityId: row.structureId,
    metadata: { versionId },
  });
}

/** Validates a stored draft (or any version) with its saved grades and levels. */
export async function validateStoredVersion(
  s: ScopedSession,
  versionId: string,
): Promise<StructureReport> {
  requirePermission(s, p['compensation.structure.read']);
  const row = await versionRow(s, versionId);
  return validateVersionContent(s, {
    components: row.components,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    grades: summaryGrades(row.validation),
    levels: summaryLevels(row.validation),
  });
}

/**
 * Submits a draft for approval. An invalid structure cannot be submitted: the error carries the
 * report (which components, and by how much).
 */
export async function submitStructureVersion(
  s: ScopedSession,
  versionId: string,
): Promise<{ approvalRequestId: string }> {
  requirePermission(s, p['compensation.structure.manage']);
  const row = await versionRow(s, versionId);
  if (row.status !== 'draft') throw new ConflictError('errors.compensation.notDraft');
  const report = await validateVersionContent(s, {
    components: row.components,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: null,
    grades: summaryGrades(row.validation),
    levels: summaryLevels(row.validation),
  });
  if (!report.ok) throw new StructureInvalidError(report);
  const [structure] = await s.tx
    .select({ code: salaryStructures.code, name: salaryStructures.name })
    .from(salaryStructures)
    .where(eq(salaryStructures.id, row.structureId));
  await s.tx
    .update(salaryStructureVersions)
    .set({
      status: 'pending',
      submittedAt: new Date(),
      validation: summaryOf(report, summaryGrades(row.validation), summaryLevels(row.validation)),
      updatedBy: s.actor.userId,
    })
    .where(eq(salaryStructureVersions.id, versionId));
  await s.audit({
    action: 'compensation.structure.submit',
    entityType: AUDIT.structure,
    entityId: row.structureId,
    metadata: { versionId, versionNo: row.versionNo },
  });
  const [sentBack] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, STRUCTURE_VERSION),
        eq(approvalRequests.entityId, versionId),
        eq(approvalRequests.status, 'sent_back'),
      ),
    );
  if (sentBack) {
    const resubmitted = await resubmitRequest(s, sentBack.id);
    return { approvalRequestId: resubmitted.id };
  }
  const approval = await submitChange(s, {
    entityType: STRUCTURE_VERSION,
    entityId: versionId,
    verb: `Salary structure ${structure?.code ?? ''} v${row.versionNo}`,
  });
  return { approvalRequestId: approval.id };
}

// ----------------------------------------------------------------------------- grade mapping

export interface GradeMapView {
  id: string;
  gradeId: string;
  gradeCode: string;
  structureId: string;
  structureCode: string;
  structureName: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: (typeof gradeStructureMaps.$inferSelect)['status'];
  approvalRequestId: string | null;
}

export async function listGradeMaps(s: ScopedSession): Promise<GradeMapView[]> {
  requirePermission(s, p['compensation.structure.read']);
  const rows = await s.tx
    .select({
      id: gradeStructureMaps.id,
      gradeId: gradeStructureMaps.gradeId,
      gradeCode: grades.code,
      rank: grades.rank,
      structureId: gradeStructureMaps.structureId,
      structureCode: salaryStructures.code,
      structureName: salaryStructures.name,
      effectiveFrom: gradeStructureMaps.effectiveFrom,
      effectiveTo: gradeStructureMaps.effectiveTo,
      status: gradeStructureMaps.status,
    })
    .from(gradeStructureMaps)
    .innerJoin(grades, eq(grades.id, gradeStructureMaps.gradeId))
    .innerJoin(salaryStructures, eq(salaryStructures.id, gradeStructureMaps.structureId))
    .where(eq(gradeStructureMaps.orgId, s.actor.orgId))
    .orderBy(grades.rank, desc(gradeStructureMaps.effectiveFrom));
  const approvals = await approvalIdsFor(
    s,
    GRADE_STRUCTURE,
    rows.map((r) => r.id),
  );
  return rows.map(({ rank: _rank, ...r }) => ({
    ...r,
    approvalRequestId: approvals.get(r.id) ?? null,
  }));
}

/** The structure version in force on a date (approved, dates covering it). */
export async function versionInForce(
  s: ScopedSession,
  structureId: string,
  asOf: string,
): Promise<VersionRow | null> {
  const [row] = await s.tx
    .select()
    .from(salaryStructureVersions)
    .where(
      and(
        eq(salaryStructureVersions.orgId, s.actor.orgId),
        eq(salaryStructureVersions.structureId, structureId),
        inArray(salaryStructureVersions.status, ['active', 'superseded']),
        sql`${salaryStructureVersions.effectiveFrom} <= ${asOf}::date and (${salaryStructureVersions.effectiveTo} is null or ${salaryStructureVersions.effectiveTo} >= ${asOf}::date)`,
      ),
    );
  return row ?? null;
}

/** The default structure of a grade on a date, with the version in force. */
export async function defaultStructureFor(
  s: ScopedSession,
  gradeId: string,
  asOf: string,
): Promise<{ structureId: string; code: string; name: string; version: VersionRow | null } | null> {
  const [row] = await s.tx
    .select({
      structureId: gradeStructureMaps.structureId,
      code: salaryStructures.code,
      name: salaryStructures.name,
    })
    .from(gradeStructureMaps)
    .innerJoin(salaryStructures, eq(salaryStructures.id, gradeStructureMaps.structureId))
    .where(
      and(
        eq(gradeStructureMaps.orgId, s.actor.orgId),
        eq(gradeStructureMaps.gradeId, gradeId),
        inArray(gradeStructureMaps.status, ['active', 'superseded']),
        sql`${gradeStructureMaps.effectiveFrom} <= ${asOf}::date and (${gradeStructureMaps.effectiveTo} is null or ${gradeStructureMaps.effectiveTo} >= ${asOf}::date)`,
      ),
    );
  if (!row) return null;
  return { ...row, version: await versionInForce(s, row.structureId, asOf) };
}

/** Checks a structure version against a grade's band: the same validator, for one grade. */
export async function validateForGrade(
  s: ScopedSession,
  version: VersionRow,
  gradeCode: string,
  asOf: string,
): Promise<StructureReport> {
  return validateVersionContent(s, {
    components: version.components,
    effectiveFrom: asOf,
    effectiveTo: null,
    grades: [gradeCode],
    levels: summaryLevels(version.validation),
  });
}

export async function proposeGradeMap(
  s: ScopedSession,
  input: { gradeId: string; structureId: string; effectiveFrom: string },
): Promise<{ id: string; approvalRequestId: string }> {
  requirePermission(s, p['compensation.structure.manage']);
  const effectiveFrom = requireDate(input.effectiveFrom);
  const grade = await gradeById(s, input.gradeId);
  const [structure] = await s.tx
    .select()
    .from(salaryStructures)
    .where(
      and(eq(salaryStructures.orgId, s.actor.orgId), eq(salaryStructures.id, input.structureId)),
    );
  if (!structure) throw new NotFoundError();
  const version = await versionInForce(s, structure.id, effectiveFrom);
  if (!version) throw new ValidationError('errors.compensation.noApprovedVersion');
  const report = await validateForGrade(s, version, grade.code, effectiveFrom);
  if (!report.ok) throw new StructureInvalidError(report);
  const [open] = await s.tx
    .select({ id: gradeStructureMaps.id })
    .from(gradeStructureMaps)
    .where(and(eq(gradeStructureMaps.gradeId, grade.id), eq(gradeStructureMaps.status, 'pending')));
  if (open) throw new ConflictError('errors.compensation.changePending');
  const [row] = await s.tx
    .insert(gradeStructureMaps)
    .values({
      orgId: s.actor.orgId,
      gradeId: grade.id,
      structureId: structure.id,
      effectiveFrom,
      status: 'pending',
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: gradeStructureMaps.id });
  await s.audit({
    action: 'compensation.grade_structure.propose',
    entityType: AUDIT.gradeMap,
    entityId: row!.id,
    metadata: { grade: grade.code, structure: structure.code, effectiveFrom },
  });
  const approval = await submitChange(s, {
    entityType: GRADE_STRUCTURE,
    entityId: row!.id,
    verb: `Default structure for ${grade.code}: ${structure.code}`,
  });
  return { id: row!.id, approvalRequestId: approval.id };
}
