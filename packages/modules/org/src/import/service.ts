import { createHash } from 'node:crypto';
import { z } from 'zod';
import { and, desc, eq, isNotNull, isNull } from '@solarhr/db/orm';
import {
  approvalRequests,
  departments,
  employments,
  grades,
  importRuns,
  legalEntities,
  orgImportBatches,
  people,
  positions,
  positionVersions,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  assertEntityOpenOn,
  ConflictError,
  defineApprovalEntity,
  departmentsResource,
  NotFoundError,
  resubmitRequest,
  submitForApproval,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { nextPositionCode } from '../changes';
import { maskPhone } from '../people';
import { orgPermissions as p } from '../permissions';
import { gradesResource } from '../resources';
import { departmentHeadNode, loadNodes } from '../structure';
import { assertDate, holdsOrgWide, orgToday } from '../util';
import { buildAnnotatedHierarchy } from './annotated';
import { parseHierarchyWorkbook } from './parse';
import { buildPlan, suggestMapping } from './plan';
import {
  emptyDecisions,
  type HierarchyRow,
  type ImportDecisions,
  type ImportMapping,
  type ImportPlan,
  type Masters,
} from './types';

/*
 * The hierarchy import (ORG-03): upload → map → dry run with the review list → fix or accept →
 * submit for approval → a second person approves → everything is written in the approval's
 * transaction (all or nothing). The workbook's rows are kept on the batch (they hold personal
 * data and are never written to the audit log); re-importing the same file is refused and a seat
 * that was imported before is never created twice.
 */

export const IMPORT_ENTITY_TYPE = 'org.import_batch';
export const SPEC_KEY = 'org.hierarchy';
const BATCH_AUDIT = 'org.import_batch';

function requireOrgWide(s: ScopedSession, permission: string) {
  if (!holdsOrgWide(s, permission)) throw new AccessDeniedError();
}

type BatchRow = typeof orgImportBatches.$inferSelect;

async function loadBatch(
  s: ScopedSession,
  id: string,
  permission: string,
  lock = false,
): Promise<BatchRow> {
  requireOrgWide(s, permission);
  const query = s.tx
    .select()
    .from(orgImportBatches)
    .where(and(eq(orgImportBatches.orgId, s.actor.orgId), eq(orgImportBatches.id, id)));
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return row;
}

export async function loadMasters(ex: Executor, orgId: string): Promise<Masters> {
  const deps = await ex
    .select({ id: departments.id, code: departments.code, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, orgId));
  const grs = await ex
    .select({ id: grades.id, code: grades.code, label: grades.label, rank: grades.rank })
    .from(grades)
    .where(eq(grades.orgId, orgId));
  const ents = await ex
    .select({
      id: legalEntities.id,
      code: legalEntities.code,
      legalName: legalEntities.legalName,
    })
    .from(legalEntities)
    // A closed entity is not offered: a row naming it is an unknown entity, held for review.
    .where(and(eq(legalEntities.orgId, orgId), isNull(legalEntities.closedOn)));
  const seats = await ex
    .select({ ref: positions.importRef })
    .from(positions)
    .where(and(eq(positions.orgId, orgId), isNotNull(positions.importRef)));
  const ppl = await ex
    .select({ id: people.id, fullName: people.fullName })
    .from(people)
    .where(eq(people.orgId, orgId));
  return {
    departments: deps,
    grades: grs,
    entities: ents,
    importedSeats: new Set(seats.map((row) => row.ref!)),
    people: ppl,
  };
}

const mappingSchema: z.ZodType<ImportMapping> = z.object({
  effectiveFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  defaultEntityId: z.uuid().nullable().optional(),
  entities: z.record(z.string(), z.uuid().nullable()),
  departments: z.record(
    z.string(),
    z.union([
      z.object({ id: z.uuid() }),
      z.object({
        create: z.object({
          code: z.string().trim().min(2).max(20),
          name: z.string().trim().min(1).max(120),
        }),
      }),
    ]),
  ),
  grades: z.record(
    z.string(),
    z.union([
      z.object({ id: z.uuid() }),
      z.object({
        create: z.object({
          code: z.string().trim().min(1).max(24),
          label: z.string().trim().min(1).max(80),
          rank: z.number().int().min(0).max(99),
        }),
      }),
    ]),
  ),
}) as z.ZodType<ImportMapping>;

const overridesSchema = z.object({
  entityByRow: z.record(z.string(), z.uuid().nullable()).optional(),
  departmentByRow: z
    .record(
      z.string(),
      z.union([z.object({ id: z.uuid() }), z.object({ key: z.string().max(200) })]),
    )
    .optional(),
  phoneByRow: z.record(z.string(), z.string().max(30).nullable()).optional(),
  reportsTo: z.record(z.string(), z.number().int().nullable()).optional(),
  dropPersonRows: z.array(z.number().int()).optional(),
});

function planOf(batch: BatchRow, masters: Masters): ImportPlan {
  return buildPlan(
    batch.rows as HierarchyRow[],
    batch.mapping as unknown as ImportMapping,
    (batch.decisions as unknown as ImportDecisions) ?? emptyDecisions(),
    masters,
  );
}

/** What the client sees of the plan: phone numbers are masked. */
function clientPlan(plan: ImportPlan) {
  return {
    ...plan,
    positions: plan.positions.map(({ person, ...seat }) => ({
      ...seat,
      person: person
        ? {
            name: person.name,
            email: person.email,
            phoneMasked: maskPhone(person.phone),
            hasPhone: Boolean(person.phone),
          }
        : null,
    })),
  };
}

export interface BatchSummary {
  id: string;
  status: BatchRow['status'];
  fileName: string;
  rowCount: number;
  createdAt: string;
  submittedAt: string | null;
  committedAt: string | null;
}

export async function listBatches(s: ScopedSession): Promise<BatchSummary[]> {
  requireOrgWide(s, p['org.import.read']);
  const rows = await s.tx
    .select()
    .from(orgImportBatches)
    .where(eq(orgImportBatches.orgId, s.actor.orgId))
    .orderBy(desc(orgImportBatches.createdAt))
    .limit(50);
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    fileName: row.fileName,
    rowCount: (row.rows as unknown[]).length,
    createdAt: row.createdAt.toISOString(),
    submittedAt: row.submittedAt?.toISOString() ?? null,
    committedAt: row.committedAt?.toISOString() ?? null,
  }));
}

export type UploadOutcome =
  { status: 'created'; batchId: string } | { status: 'already_imported'; batchId: string };

/** Reads the workbook and opens a batch with a suggested mapping. The same file is never imported twice. */
export async function uploadHierarchy(
  s: ScopedSession,
  file: { fileName: string; bytes: Uint8Array },
): Promise<UploadOutcome> {
  requireOrgWide(s, p['org.import.manage']);
  const sha = createHash('sha256').update(file.bytes).digest('hex');
  const [committed] = await s.tx
    .select({ id: orgImportBatches.id })
    .from(orgImportBatches)
    .where(
      and(
        eq(orgImportBatches.orgId, s.actor.orgId),
        eq(orgImportBatches.fileSha256, sha),
        eq(orgImportBatches.status, 'committed'),
      ),
    );
  if (committed) return { status: 'already_imported', batchId: committed.id };
  const parsed = await parseHierarchyWorkbook(file.bytes);
  const masters = await loadMasters(s.tx, s.actor.orgId);
  const mapping = suggestMapping(parsed.rows, masters);
  mapping.effectiveFrom = await orgToday(s.tx, s.actor.orgId);
  const [row] = await s.tx
    .insert(orgImportBatches)
    .values({
      orgId: s.actor.orgId,
      specKey: SPEC_KEY,
      fileName: file.fileName.slice(0, 200),
      fileSha256: sha,
      rows: parsed.rows as unknown[],
      mapping: mapping as unknown as Record<string, unknown>,
      decisions: emptyDecisions() as unknown as Record<string, unknown>,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: orgImportBatches.id });
  await s.audit({
    action: 'org.import.upload',
    entityType: BATCH_AUDIT,
    entityId: row!.id,
    metadata: { fileName: file.fileName.slice(0, 200), fileSha256: sha, rows: parsed.rows.length },
  });
  return { status: 'created', batchId: row!.id };
}

export interface BatchState {
  id: string;
  status: BatchRow['status'];
  fileName: string;
  createdBy: string | null;
  mapping: ImportMapping;
  decisions: ImportDecisions;
  plan: ReturnType<typeof clientPlan>;
  /** Choices for the mapping and fix controls. */
  masters: {
    departments: { id: string; code: string; name: string }[];
    grades: { id: string; code: string; label: string; rank: number }[];
    entities: { id: string; code: string; legalName: string }[];
  };
  /** Workbook labels found in the file, with how many rows use each. */
  labels: {
    remarks: { key: string; text: string; rows: number }[];
    departments: { key: string; text: string; rows: number }[];
    grades: { key: string; text: string; rows: number }[];
  };
  approval: { requestId: string; status: string } | null;
  summary: Record<string, unknown> | null;
}

function countLabels(
  rows: HierarchyRow[],
  pick: (row: HierarchyRow) => string | null,
  key: (text: string) => string,
) {
  const found = new Map<string, { key: string; text: string; rows: number }>();
  for (const row of rows) {
    const text = pick(row)?.trim();
    if (!text) continue;
    const k = key(text);
    const entry = found.get(k) ?? { key: k, text, rows: 0 };
    entry.rows += 1;
    found.set(k, entry);
  }
  return [...found.values()];
}

export async function getBatch(s: ScopedSession, id: string): Promise<BatchState> {
  const batch = await loadBatch(s, id, p['org.import.read']);
  const masters = await loadMasters(s.tx, s.actor.orgId);
  const plan = planOf(batch, masters);
  const [approval] = await s.tx
    .select({ id: approvalRequests.id, status: approvalRequests.status })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, IMPORT_ENTITY_TYPE),
        eq(approvalRequests.entityId, id),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  const rows = batch.rows as HierarchyRow[];
  const { normKey } = await import('./plan');
  return {
    id: batch.id,
    status: batch.status,
    fileName: batch.fileName,
    createdBy: batch.createdBy,
    mapping: batch.mapping as unknown as ImportMapping,
    decisions: batch.decisions as unknown as ImportDecisions,
    plan: clientPlan(plan),
    masters: {
      departments: masters.departments.sort((a, b) => a.name.localeCompare(b.name)),
      grades: [...masters.grades].sort((a, b) => a.rank - b.rank),
      entities: masters.entities,
    },
    labels: {
      remarks: countLabels(rows, (r) => r.remark, normKey),
      departments: countLabels(rows, (r) => r.dept, normKey),
      grades: countLabels(
        rows,
        (r) => r.grade,
        (t) => normKey(t).replace(/ /g, ''),
      ),
    },
    approval: approval ? { requestId: approval.id, status: approval.status } : null,
    summary: batch.summary,
  };
}

async function editableBatch(s: ScopedSession, id: string): Promise<BatchRow> {
  const batch = await loadBatch(s, id, p['org.import.manage'], true);
  if (batch.status !== 'draft') throw new ConflictError('errors.org.import.notDraft');
  return batch;
}

async function saveBatch(
  s: ScopedSession,
  batch: BatchRow,
  patch: { mapping?: ImportMapping; decisions?: ImportDecisions },
  audit: Record<string, unknown>,
) {
  await s.tx
    .update(orgImportBatches)
    .set({
      ...(patch.mapping ? { mapping: patch.mapping as unknown as Record<string, unknown> } : {}),
      ...(patch.decisions
        ? { decisions: patch.decisions as unknown as Record<string, unknown> }
        : {}),
      updatedBy: s.actor.userId,
    })
    .where(eq(orgImportBatches.id, batch.id));
  await s.audit({
    action: 'org.import.update',
    entityType: BATCH_AUDIT,
    entityId: batch.id,
    metadata: audit,
  });
}

/** Replaces the mapping (entities, departments, grades, start date). Resets item decisions about masters. */
export async function setMapping(s: ScopedSession, id: string, raw: unknown) {
  const batch = await editableBatch(s, id);
  const mapping = mappingSchema.parse(raw);
  if (mapping.effectiveFrom) assertDate(mapping.effectiveFrom);
  const masters = await loadMasters(s.tx, s.actor.orgId);
  const known = {
    entities: new Set(masters.entities.map((e) => e.id)),
    departments: new Set(masters.departments.map((d) => d.id)),
    grades: new Set(masters.grades.map((g) => g.id)),
  };
  for (const target of Object.values(mapping.entities))
    if (target && !known.entities.has(target))
      throw new ValidationError('errors.org.unknownReference');
  if (mapping.defaultEntityId && !known.entities.has(mapping.defaultEntityId))
    throw new ValidationError('errors.org.unknownReference');
  for (const target of Object.values(mapping.departments))
    if ('id' in target && !known.departments.has(target.id))
      throw new ValidationError('errors.org.unknownReference');
  for (const target of Object.values(mapping.grades))
    if ('id' in target && !known.grades.has(target.id))
      throw new ValidationError('errors.org.unknownReference');
  await saveBatch(s, batch, { mapping }, { change: 'mapping' });
}

export interface OverrideInput {
  kind: 'entity' | 'department' | 'phone' | 'reportsTo' | 'dropPerson';
  row: number;
  value?: unknown;
  /** The review item this fixes, marked "fixed". */
  itemKey?: string;
}

/** A fix: sets one override (entity, department, phone, reporting line, drop a duplicate person). */
export async function applyFix(s: ScopedSession, id: string, input: OverrideInput) {
  const batch = await editableBatch(s, id);
  const decisions = structuredClone(
    (batch.decisions as unknown as ImportDecisions) ?? emptyDecisions(),
  );
  const o = (decisions.overrides ??= {});
  const key = String(input.row);
  const rows = batch.rows as HierarchyRow[];
  if (!rows.some((row) => row.rowNumber === input.row)) throw new NotFoundError();
  switch (input.kind) {
    case 'entity':
      (o.entityByRow ??= {})[key] = z
        .uuid()
        .nullable()
        .parse(input.value ?? null);
      break;
    case 'department':
      (o.departmentByRow ??= {})[key] = overridesSchema.shape.departmentByRow
        .unwrap()
        .valueType.parse(input.value);
      break;
    case 'phone':
      (o.phoneByRow ??= {})[key] = z
        .string()
        .max(30)
        .nullable()
        .parse(input.value ?? null);
      break;
    case 'reportsTo':
      (o.reportsTo ??= {})[key] = z
        .number()
        .int()
        .nullable()
        .parse(input.value ?? null);
      break;
    case 'dropPerson':
      o.dropPersonRows = [...new Set([...(o.dropPersonRows ?? []), input.row])];
      break;
  }
  if (input.itemKey) decisions.items[input.itemKey] = 'fixed';
  await saveBatch(s, batch, { decisions }, { change: 'fix', kind: input.kind, row: input.row });
}

/** Accepts (or re-opens) review items as they are. */
export async function decideItems(
  s: ScopedSession,
  id: string,
  keys: string[],
  status: 'accepted' | 'open',
) {
  const batch = await editableBatch(s, id);
  const decisions = structuredClone(
    (batch.decisions as unknown as ImportDecisions) ?? emptyDecisions(),
  );
  for (const key of keys.slice(0, 500)) {
    if (status === 'open') delete decisions.items[key];
    else decisions.items[key] = 'accepted';
  }
  await saveBatch(s, batch, { decisions }, { change: 'decide', status, count: keys.length });
}

/** The review list as an annotated workbook (rows as read, items next to them). */
export async function annotatedHierarchy(s: ScopedSession, id: string): Promise<Buffer> {
  const batch = await loadBatch(s, id, p['org.import.read']);
  const plan = planOf(batch, await loadMasters(s.tx, s.actor.orgId));
  return buildAnnotatedHierarchy(batch.rows as HierarchyRow[], plan.items, new Date());
}

/** Sends the prepared import for approval. Every item that needs a decision must have one. */
export async function submitBatch(s: ScopedSession, id: string) {
  const batch = await editableBatch(s, id);
  const plan = planOf(batch, await loadMasters(s.tx, s.actor.orgId));
  if (plan.stats.blocking > 0) throw new ValidationError('errors.org.import.openItems');
  if (plan.stats.positions - plan.stats.existing === 0)
    throw new ValidationError('errors.org.import.nothingNew');
  const [open] = await s.tx
    .select({ id: approvalRequests.id, status: approvalRequests.status })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, IMPORT_ENTITY_TYPE),
        eq(approvalRequests.entityId, id),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  const title = `Import organisation hierarchy: ${plan.stats.positions - plan.stats.existing} positions`;
  const facts = {
    positions: plan.stats.positions - plan.stats.existing,
    departments: plan.stats.departments,
  };
  let requestId: string;
  if (open?.status === 'sent_back') {
    requestId = (await resubmitRequest(s, open.id, { facts, title })).id;
  } else {
    requestId = (
      await submitForApproval(s, {
        entityType: IMPORT_ENTITY_TYPE,
        entityId: id,
        makerId: batch.createdBy ?? s.actor.userId!,
        title,
        facts,
      })
    ).id;
  }
  await s.tx
    .update(orgImportBatches)
    .set({ status: 'submitted', submittedAt: new Date(), updatedBy: s.actor.userId })
    .where(eq(orgImportBatches.id, id));
  await s.audit({
    action: 'org.import.submit',
    entityType: BATCH_AUDIT,
    entityId: id,
    metadata: { requestId, positions: plan.stats.positions, items: plan.items.length },
  });
  return { approvalRequestId: requestId };
}

// ── commit ───────────────────────────────────────────────────────────────────────────────────────

export interface CommitSummary {
  positions: number;
  people: number;
  vacant: number;
  departmentsCreated: number;
  gradesCreated: number;
  skippedExisting: number;
  unconfirmedLines: number;
}

/**
 * Writes the approved batch: missing masters, seats with their first version, people and
 * employments, and the reporting lines (flagged until confirmed). Runs in the approval's
 * transaction, so a failure leaves nothing behind (and the approval itself does not happen).
 */
export async function commitBatch(
  trusted: ScopedSession,
  batchId: string,
  approvedBy: string | null,
): Promise<CommitSummary> {
  const orgId = trusted.actor.orgId;
  const [batch] = await trusted.tx
    .select()
    .from(orgImportBatches)
    .where(and(eq(orgImportBatches.orgId, orgId), eq(orgImportBatches.id, batchId)))
    .for('update');
  if (!batch) throw new NotFoundError();
  if (batch.status !== 'submitted') throw new ConflictError('errors.org.import.notSubmitted');
  const [already] = await trusted.tx
    .select({ id: importRuns.id })
    .from(importRuns)
    .where(
      and(
        eq(importRuns.orgId, orgId),
        eq(importRuns.specKey, SPEC_KEY),
        eq(importRuns.idempotencyKey, batch.fileSha256),
      ),
    );
  if (already) throw new ConflictError('errors.org.import.alreadyImported');

  const masters = await loadMasters(trusted.tx, orgId);
  const plan = planOf(batch, masters);
  if (plan.stats.blocking > 0) throw new ValidationError('errors.org.import.openItems');
  const mapping = batch.mapping as unknown as ImportMapping;
  const startDate = mapping.effectiveFrom ?? (await orgToday(trusted.tx, orgId));
  const by = batch.createdBy;

  // 1. Master data the import creates (each created once, however many rows use it).
  const departmentIds = new Map<string, string>();
  const gradeIds = new Map<string, string>();
  let departmentsCreated = 0;
  let gradesCreated = 0;
  for (const seat of plan.positions) {
    if (!seat.department || !seat.grade) throw new ValidationError('errors.org.import.openItems');
    if ('create' in seat.department) {
      const key = `new:${seat.department.create.name.toLowerCase()}`;
      if (!departmentIds.has(key)) {
        const created = await trusted.create(departmentsResource, {
          code: seat.department.create.code,
          name: seat.department.create.name,
          parentId: null,
          active: true,
        });
        departmentIds.set(key, created.id);
        departmentsCreated += 1;
      }
    }
    if ('create' in seat.grade) {
      const key = seat.grade.create.code;
      if (!gradeIds.has(key)) {
        const created = await trusted.create(gradesResource, {
          ...seat.grade.create,
          active: true,
        });
        gradeIds.set(key, created.id);
        gradesCreated += 1;
      }
    }
  }
  const departmentOf = (seat: (typeof plan.positions)[number]) =>
    'id' in seat.department!
      ? seat.department.id
      : departmentIds.get(`new:${seat.department!.create.name.toLowerCase()}`)!;
  const gradeOf = (seat: (typeof plan.positions)[number]) =>
    'id' in seat.grade! ? seat.grade.id : gradeIds.get(seat.grade!.create.code)!;

  // 2. Seats that are new (a seat imported before is left alone).
  const fresh = plan.positions.filter((seat) => !seat.exists);
  const positionIdByRow = new Map<number, string>();
  const existingRefs = await trusted.tx
    .select({ id: positions.id, ref: positions.importRef })
    .from(positions)
    .where(and(eq(positions.orgId, orgId), isNotNull(positions.importRef)));
  const existingByRef = new Map(existingRefs.map((row) => [row.ref!, row.id]));
  for (const seat of plan.positions) {
    if (seat.exists && existingByRef.has(seat.importRef))
      positionIdByRow.set(seat.rowNumber, existingByRef.get(seat.importRef)!);
  }
  const codes = new Map<number, string>();
  for (const seat of fresh) {
    const code = await nextPositionCode(trusted.tx, orgId, startDate);
    const [row] = await trusted.tx
      .insert(positions)
      .values({ orgId, code, importRef: seat.importRef, createdBy: by, updatedBy: by })
      .returning({ id: positions.id });
    positionIdByRow.set(seat.rowNumber, row!.id);
    codes.set(seat.rowNumber, code);
  }

  // A seat on an entity closed before the start date is refused, whatever the plan said earlier.
  for (const seat of fresh) {
    await assertEntityOpenOn(
      trusted.tx,
      orgId,
      seat.entityId,
      startDate,
      'errors.org.entityClosed',
      'update',
    );
  }
  // 3. First version of every new seat, with its (unconfirmed) reporting line and head flag.
  const nodes = await loadNodes(trusted.tx, orgId, startDate);
  const headTaken = new Set<string>();
  for (const seat of fresh) {
    const departmentId = departmentOf(seat);
    const hasHead = departmentHeadNode(nodes, departmentId) !== null || headTaken.has(departmentId);
    const isHead = seat.isHead && !hasHead;
    if (isHead) headTaken.add(departmentId);
    await trusted.tx.insert(positionVersions).values({
      orgId,
      positionId: positionIdByRow.get(seat.rowNumber)!,
      effectiveFrom: startDate,
      status: 'active',
      title: seat.title,
      departmentId,
      gradeId: gradeOf(seat),
      legalEntityId: seat.entityId,
      reportsToPositionId:
        seat.reportsToRow === null ? null : (positionIdByRow.get(seat.reportsToRow) ?? null),
      reportsToInferred: seat.reportsToRow !== null && seat.reportsToInferred,
      isDepartmentHead: isHead,
      changeReason: 'Hierarchy import',
      createdBy: by,
      updatedBy: by,
    });
    await trusted.audit({
      action: 'org.position.import',
      entityType: 'org.position',
      entityId: positionIdByRow.get(seat.rowNumber)!,
      after: {
        code: codes.get(seat.rowNumber)!,
        title: seat.title,
        importRef: seat.importRef,
        vacant: seat.vacant,
      },
      metadata: { batchId, approvedBy },
    });
  }

  // 4. People and employments.
  let peopleCreated = 0;
  for (const seat of fresh) {
    if (!seat.person) continue;
    const [existing] = await trusted.tx
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, orgId), eq(people.importRef, seat.person.importRef)));
    let personId = existing?.id;
    if (!personId) {
      const [created] = await trusted.tx
        .insert(people)
        .values({
          orgId,
          fullName: seat.person.name,
          workEmail: seat.person.email,
          phone: seat.person.phone,
          importRef: seat.person.importRef,
          createdBy: by,
          updatedBy: by,
        })
        .returning({ id: people.id });
      personId = created!.id;
      peopleCreated += 1;
    }
    await trusted.tx.insert(employments).values({
      orgId,
      personId,
      positionId: positionIdByRow.get(seat.rowNumber)!,
      startDate,
      source: 'import',
      createdBy: by,
      updatedBy: by,
    });
  }

  const summary: CommitSummary = {
    positions: fresh.length,
    people: peopleCreated,
    vacant: fresh.filter((seat) => seat.vacant).length,
    departmentsCreated,
    gradesCreated,
    skippedExisting: plan.positions.length - fresh.length,
    unconfirmedLines: fresh.filter((seat) => seat.reportsToRow !== null && seat.reportsToInferred)
      .length,
  };
  await trusted.tx.insert(importRuns).values({
    orgId,
    specKey: SPEC_KEY,
    specVersion: 1,
    fileName: batch.fileName,
    fileSha256: batch.fileSha256,
    idempotencyKey: batch.fileSha256,
    rowCount: plan.positions.length,
    warningCount: plan.items.filter((item) => item.severity === 'warning').length,
    summary: summary as unknown as Record<string, unknown>,
    committedBy: approvedBy,
  });
  await trusted.tx
    .update(orgImportBatches)
    .set({
      status: 'committed',
      committedAt: new Date(),
      summary: summary as unknown as Record<string, unknown>,
    })
    .where(eq(orgImportBatches.id, batchId));
  await trusted.audit({
    action: 'org.import.commit',
    entityType: BATCH_AUDIT,
    entityId: batchId,
    metadata: { ...summary, approvedBy, fileSha256: batch.fileSha256 },
  });
  return summary;
}

async function setBatchStatus(
  trusted: ScopedSession,
  batchId: string,
  status: 'draft' | 'rejected',
) {
  await trusted.tx
    .update(orgImportBatches)
    .set({ status })
    .where(and(eq(orgImportBatches.orgId, trusted.actor.orgId), eq(orgImportBatches.id, batchId)));
  await trusted.audit({
    action: `org.import.${status === 'draft' ? 'reopen' : 'reject'}`,
    entityType: BATCH_AUDIT,
    entityId: batchId,
  });
}

let registered = false;
export function registerImportApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: IMPORT_ENTITY_TYPE,
    subject: 'none',
    noSubjectReason: 'An import creates many positions; it is not a change about one person.',
    readPermission: p['org.import.read'],
    onApproved: async ({ trusted, request, session }) => {
      await commitBatch(trusted, request.entityId, session.actor.userId);
    },
    onRejected: ({ trusted, request }) => setBatchStatus(trusted, request.entityId, 'rejected'),
    onSentBack: ({ trusted, request }) => setBatchStatus(trusted, request.entityId, 'draft'),
    onWithdrawn: ({ trusted, request }) => setBatchStatus(trusted, request.entityId, 'draft'),
  });
}
