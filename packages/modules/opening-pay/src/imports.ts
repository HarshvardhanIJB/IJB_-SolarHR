import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { openingPayBatches, openingPayRecords, type OpeningPayIssue } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  resubmitRequest,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import {
  buildAnnotatedWorkbook,
  buildTemplateWorkbook,
  readWorkbook,
  validateTable,
} from '@solarhr/core/excel';
import { entitySpans, openRunMonths, type OpeningMonth } from '@solarhr/module-payroll-run';
import { BATCH_AUDIT, BATCH_ENTITY } from './constants';
import { currentYear, peopleInScope, requireFigures, taxYearOn, type TaxYear } from './context';
import { sealMonths, unsealMonths } from './data';
import { openingPayPermissions as p } from './permissions';
import { approvedVersions, entitiesIn, firstLockedMonths } from './rules';
import { monthRows, openingPaySpec, type MonthRow, type RemovalRow } from './spec';

/*
 * Bringing figures in: an uploaded file is dry-run, and a clean one is held as pending records (the
 * file itself is never stored). The uploader sends it for approval; a second person approves. A
 * statement that there was no earlier pay goes the same way, without a file.
 */

export type BatchRow = typeof openingPayBatches.$inferSelect;

const MAX_ISSUES = 200;

export async function templateWorkbook(s: ScopedSession, now = new Date()): Promise<Buffer> {
  requireFigures(s, p['opening_pay.figures.prepare']);
  return buildTemplateWorkbook(openingPaySpec, { s, now });
}

export interface UploadResult {
  batchId: string;
  status: BatchRow['status'];
  /** True when this exact file is already an import: nothing was added. */
  alreadyUploaded: boolean;
  rowCount: number;
  peopleCount: number;
  errors: OpeningPayIssue[];
  warnings: OpeningPayIssue[];
  /** The workbook with the problems marked, for download now (it is not kept). */
  annotated: Buffer | null;
}

function byPerson(rows: readonly MonthRow[]): MonthRow[][] {
  const groups = new Map<string, MonthRow[]>();
  for (const row of rows) {
    const key = `${row.personId}:${row.legalEntityId}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()];
}

async function yearNow(s: ScopedSession): Promise<TaxYear> {
  const { taxYear } = await currentYear(s);
  if (!taxYear) throw new ConflictError('errors.openingPay.noTaxYear');
  return taxYear;
}

export async function uploadFigures(
  s: ScopedSession,
  input: { fileName: string; bytes: Uint8Array; note?: string | undefined },
  options: { now?: Date } = {},
): Promise<UploadResult> {
  requireFigures(s, p['opening_pay.figures.prepare']);
  const year = await yearNow(s);
  const sha = createHash('sha256').update(input.bytes).digest('hex');
  const [same] = await s.tx
    .select()
    .from(openingPayBatches)
    .where(
      and(
        eq(openingPayBatches.orgId, s.actor.orgId),
        eq(openingPayBatches.fileSha256, sha),
        inArray(openingPayBatches.status, ['dry_run_clean', 'awaiting_approval']),
      ),
    );
  if (same)
    return {
      batchId: same.id,
      status: same.status,
      alreadyUploaded: true,
      rowCount: same.rowCount,
      peopleCount: same.peopleCount,
      errors: [],
      warnings: [],
      annotated: null,
    };

  const now = options.now ?? new Date();
  const table = await readWorkbook(openingPaySpec, input.bytes);
  const result = await validateTable(openingPaySpec, { s, now }, table);
  const errors = result.issues.filter((i) => i.severity === 'error');
  const warnings = result.issues.filter((i) => i.severity === 'warning');
  const clean = errors.length === 0;
  const read = clean ? await monthRows(result.rows, { s, now }) : null;
  const groups = byPerson(read?.accepted ?? []);
  const removals: readonly RemovalRow[] = read?.removals ?? [];
  const people = new Set(groups.map((g) => g[0]!.personId)).size;
  const personIds = [...new Set(groups.map((g) => g[0]!.personId))];
  const before = await approvedVersions(s, personIds, year.label);
  const paidFrom = await firstLockedMonths(s, personIds, year);
  const annotated =
    result.issues.length > 0
      ? await buildAnnotatedWorkbook(openingPaySpec, table, result.issues, now)
      : null;
  const [batch] = await s.tx
    .insert(openingPayBatches)
    .values({
      orgId: s.actor.orgId,
      taxYear: year.label,
      taxYearStart: year.start,
      taxYearEnd: year.end,
      kind: 'figures',
      status: clean ? 'dry_run_clean' : 'dry_run_errors',
      fileName: input.fileName.slice(0, 200),
      fileSha256: sha,
      rowCount: result.rows.length,
      peopleCount: people,
      issues: result.issues.slice(0, MAX_ISSUES).map((i) => ({
        severity: i.severity,
        row: i.row,
        ...(i.column ? { column: i.column } : {}),
        code: i.code,
        message: i.message,
      })),
      note: input.note?.trim().slice(0, 300) || null,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  for (const rows of groups) {
    const first = rows[0]!;
    const key = `${first.personId}:${first.legalEntityId}`;
    const months = rows.map((r) => r.month);
    // Months this product has paid since they were approved cannot be given again: they are kept
    // as they were, so a correction never drops one.
    const old = before.get(key);
    const locked = paidFrom.get(key);
    if (old?.dataEnc && locked !== undefined) {
      const given = new Set(months.map((m) => m.month));
      for (const m of await unsealMonths(s, old.dataEnc))
        if (m.month >= locked && !given.has(m.month)) months.push(m);
    }
    await s.tx.insert(openingPayRecords).values({
      orgId: s.actor.orgId,
      batchId: batch!.id,
      personId: first.personId,
      legalEntityId: first.legalEntityId,
      taxYear: year.label,
      kind: 'figures',
      status: 'pending',
      months: months.map((m) => m.month).sort(),
      removals: removals
        .filter((r) => r.personId === first.personId && r.legalEntityId === first.legalEntityId)
        .map((r) => ({ month: r.month, reason: r.reason })),
      dataEnc: await sealMonths(s, months),
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    });
  }
  await s.audit({
    action: 'opening_pay.upload',
    entityType: BATCH_AUDIT,
    entityId: batch!.id,
    metadata: {
      fileName: input.fileName.slice(0, 200),
      fileSha256: sha,
      rows: result.rows.length,
      people,
      errors: errors.length,
      warnings: warnings.length,
    },
  });
  return {
    batchId: batch!.id,
    status: batch!.status,
    alreadyUploaded: false,
    rowCount: result.rows.length,
    peopleCount: people,
    errors,
    warnings,
    annotated,
  };
}

export async function loadBatch(s: ScopedSession, id: string, lock = false): Promise<BatchRow> {
  const query = s.tx
    .select()
    .from(openingPayBatches)
    .where(and(eq(openingPayBatches.orgId, s.actor.orgId), eq(openingPayBatches.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw new NotFoundError();
  return row;
}

/** Only the maker of an import sends or drops it. */
async function ownBatch(s: ScopedSession, id: string): Promise<BatchRow> {
  requireFigures(s, p['opening_pay.figures.prepare']);
  const batch = await loadBatch(s, id, true);
  if (batch.createdBy !== s.actor.userId)
    throw new ConflictError('errors.openingPay.notYourImport');
  return batch;
}

export async function submitBatch(
  s: ScopedSession,
  id: string,
): Promise<{ approvalRequestId: string }> {
  const batch = await ownBatch(s, id);
  if (batch.status !== 'dry_run_clean') throw new ConflictError('errors.openingPay.notReady');
  const entities = await s.tx
    .selectDistinct({ id: openingPayRecords.legalEntityId })
    .from(openingPayRecords)
    .where(eq(openingPayRecords.batchId, id));
  const facts = {
    people: batch.peopleCount,
    ...(entities.length === 1 ? { legalEntityId: entities[0]!.id } : {}),
  };
  const title =
    batch.kind === 'figures'
      ? `Pay and tax of earlier months, tax year ${batch.taxYear}`
      : `No earlier pay this year, tax year ${batch.taxYear}`;
  const open = (
    await s.tx.execute<{ id: string; status: string }>(
      sql`select id, status from approval_requests
          where org_id = ${s.actor.orgId}::uuid and entity_type = ${BATCH_ENTITY} and entity_id = ${id}
          order by created_at desc limit 1`,
    )
  ).rows[0];
  const requestId =
    open?.status === 'sent_back'
      ? (await resubmitRequest(s, open.id, { facts, title })).id
      : (
          await submitForApproval(s, {
            entityType: BATCH_ENTITY,
            entityId: id,
            makerId: batch.createdBy!,
            title,
            facts,
          })
        ).id;
  await s.tx
    .update(openingPayBatches)
    .set({
      status: 'awaiting_approval',
      approvalRequestId: requestId,
      submittedAt: new Date(),
      updatedBy: s.actor.userId,
    })
    .where(eq(openingPayBatches.id, id));
  await s.audit({
    action: 'opening_pay.submit',
    entityType: BATCH_AUDIT,
    entityId: id,
    metadata: { requestId, people: batch.peopleCount },
  });
  return { approvalRequestId: requestId };
}

/** Marks an import and its pending records as not used (a rejected or dropped one). */
export async function rejectRecords(s: ScopedSession, batch: BatchRow): Promise<void> {
  await s.tx
    .update(openingPayRecords)
    .set({ status: 'rejected' })
    .where(and(eq(openingPayRecords.batchId, batch.id), eq(openingPayRecords.status, 'pending')));
  await s.tx
    .update(openingPayBatches)
    .set({ status: 'rejected', decidedAt: new Date() })
    .where(eq(openingPayBatches.id, batch.id));
}

/** Drops an import that has not been sent (a better file is coming). */
export async function discardBatch(s: ScopedSession, id: string): Promise<void> {
  const batch = await ownBatch(s, id);
  if (batch.status !== 'dry_run_clean' && batch.status !== 'dry_run_errors')
    throw new ConflictError('errors.openingPay.notReady');
  await rejectRecords(s, batch);
  await s.audit({ action: 'opening_pay.discard', entityType: BATCH_AUDIT, entityId: id });
}

/**
 * "There was no earlier pay this year" for chosen people, sent for approval at once: the other way
 * to account for the months before this product paid them. Where figures are already approved for
 * someone, they are not replaced: a new version of them keeps every row as it is and adds the
 * stated months with nothing paid. Being figures, those go as an import of their own, beside the
 * statement for the others.
 */
export async function recordNoEarlierPay(
  s: ScopedSession,
  input: {
    personIds: readonly string[];
    reason: string;
    /** State it for the months before this one only (default: before the current month). */
    before?: string | undefined;
  },
): Promise<{
  batchId: string;
  approvalRequestId: string;
  /** The import of the figure holders, where the others have a statement of their own. */
  figures?: { batchId: string; approvalRequestId: string };
}> {
  requireFigures(s, p['opening_pay.figures.prepare']);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300)
    throw new ValidationError('errors.openingPay.reasonNeeded');
  const ids = [...new Set(input.personIds)];
  if (ids.length === 0) throw new ValidationError('errors.openingPay.nobody');
  const now = await currentYear(s);
  // A statement for the months before a named month is of that month's tax year.
  const named = input.before ? taxYearOn(now.book, `${input.before}-01`) : null;
  const year = named ? { ...now, taxYear: named, runMonth: input.before! } : now;
  if (!year.taxYear) throw new ConflictError('errors.openingPay.noTaxYear');
  const reach = await peopleInScope(s, p['opening_pay.figures.prepare'], ids);
  if (reach.size !== ids.length) throw new NotFoundError();
  // Nobody prepares their own: refused whole, so that nothing goes on with a name left out unseen.
  if ([...reach.values()].some((person) => person.userId === s.actor.userId))
    throw new AccessDeniedError('errors.openingPay.ownStatement');
  const spans = await entitySpans(s, ids);
  const held = await s.tx
    .select({ status: openingPayRecords.status })
    .from(openingPayRecords)
    .where(
      and(
        eq(openingPayRecords.orgId, s.actor.orgId),
        eq(openingPayRecords.taxYear, year.taxYear.label),
        inArray(openingPayRecords.status, ['pending', 'approved']),
        inArray(openingPayRecords.personId, ids),
      ),
    );
  if (held.some((h) => h.status === 'pending'))
    throw new ConflictError('errors.openingPay.alreadyWaiting');

  const locked = await firstLockedMonths(s, ids, year.taxYear);
  // A month an unlocked run is still to pay someone for is not stated: "paid nothing" would work a
  // later month's tax without that pay. It is left to the run, and where that leaves nothing new to
  // state for someone, the whole statement is refused.
  const running = await openRunMonths(s, ids, year.taxYear);
  const approved = await approvedVersions(s, ids, year.taxYear.label);
  const before = input.before && input.before < year.month ? input.before : year.runMonth;
  const statements: { personId: string; legalEntityId: string; months: string[] }[] = [];
  const confirmed: { personId: string; legalEntityId: string; months: OpeningMonth[] }[] = [];
  let holder = false;
  for (const personId of ids) {
    const months = new Map<string, string[]>();
    let leftToRun = false;
    for (let month = year.taxYear.start.slice(0, 7); month < before; month = nextMonth(month))
      for (const entity of entitiesIn(spans.get(personId) ?? [], month)) {
        const paidFrom = locked.get(`${personId}:${entity}`);
        if (paidFrom !== undefined && month >= paidFrom) continue;
        if (running.has(`${personId}:${month}`)) {
          leftToRun = true;
          continue;
        }
        months.set(entity, [...(months.get(entity) ?? []), month]);
      }
    const anyNew = [...months].some(([entity, list]) => {
      const had = approved.get(`${personId}:${entity}`)?.months ?? [];
      return list.some((month) => !had.includes(month));
    });
    if (leftToRun && !anyNew) throw new ConflictError('errors.openingPay.openRun');
    if (months.size === 0) throw new ConflictError('errors.openingPay.nothingToState');
    for (const [legalEntityId, list] of months) {
      const old = approved.get(`${personId}:${legalEntityId}`);
      if (old?.kind === 'figures' && old.dataEnc) {
        holder = true;
        const added = list.filter((month) => !old.months.includes(month));
        // Nothing left to say about them: the others go on without them.
        if (added.length === 0) continue;
        const kept = await unsealMonths(s, old.dataEnc);
        confirmed.push({
          personId,
          legalEntityId,
          months: [...kept, ...added.map((month) => nothingPaid(month, kept[0]!.regime))],
        });
        continue;
      }
      // A later statement keeps every month an approved one already named.
      for (const month of old?.months ?? []) if (!list.includes(month)) list.push(month);
      list.sort();
      statements.push({ personId, legalEntityId, months: list });
    }
  }
  if (statements.length === 0 && confirmed.length === 0)
    throw new ConflictError(
      holder ? 'errors.openingPay.hasFigures' : 'errors.openingPay.nothingToState',
    );

  const taxYear = year.taxYear;
  const send = async (
    kind: 'figures' | 'no_earlier_pay',
    records: readonly { personId: string; legalEntityId: string; months: unknown[] }[],
  ) => {
    const peopleCount = new Set(records.map((r) => r.personId)).size;
    const [batch] = await s.tx
      .insert(openingPayBatches)
      .values({
        orgId: s.actor.orgId,
        taxYear: taxYear.label,
        taxYearStart: taxYear.start,
        taxYearEnd: taxYear.end,
        kind,
        status: 'dry_run_clean',
        rowCount: records.length,
        peopleCount,
        note: reason,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      })
      .returning({ id: openingPayBatches.id });
    for (const r of records) {
      const figures = kind === 'figures' ? (r.months as OpeningMonth[]) : null;
      await s.tx.insert(openingPayRecords).values({
        orgId: s.actor.orgId,
        batchId: batch!.id,
        personId: r.personId,
        legalEntityId: r.legalEntityId,
        taxYear: taxYear.label,
        kind,
        status: 'pending',
        months: figures ? figures.map((m) => m.month).sort() : (r.months as string[]),
        ...(figures ? { dataEnc: await sealMonths(s, figures) } : {}),
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      });
    }
    await s.audit({
      action: 'opening_pay.statement',
      entityType: BATCH_AUDIT,
      entityId: batch!.id,
      metadata: { people: peopleCount, reason },
    });
    return { batchId: batch!.id, ...(await submitBatch(s, batch!.id)) };
  };
  const stated = statements.length > 0 ? await send('no_earlier_pay', statements) : null;
  const restated = confirmed.length > 0 ? await send('figures', confirmed) : null;
  return stated ? { ...stated, ...(restated ? { figures: restated } : {}) } : restated!;
}

/** A month in which nothing was paid, under the regime the person's figures are on. */
const nothingPaid = (month: string, regime: OpeningMonth['regime']): OpeningMonth => ({
  month,
  taxableSalary: 0n,
  tds: 0n,
  professionalTax: 0n,
  basicSalary: 0n,
  hraReceived: 0n,
  gross: 0n,
  bonusWage: 0n,
  paidDays: '0',
  regime,
  esiCovered: false,
});

function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
