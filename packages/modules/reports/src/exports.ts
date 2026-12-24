import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, lt, lte, ne, or } from '@solarhr/db/orm';
import { documents, orgs, reportExports, type Database } from '@solarhr/db';
import {
  ConflictError,
  DomainError,
  getSubjectResolver,
  hasPermission,
  loadActor,
  NotFoundError,
  ScopedSession,
  systemActor,
  ValidationError,
  AccessDeniedError,
  getFieldCipher,
  withScope,
  type Grant,
} from '@solarhr/core';
import {
  removeGeneratedDocument,
  requestDownload,
  storeDocument,
  type DocumentDeps,
} from '@solarhr/core/documents';
import type { PdfRenderer } from '@solarhr/core/templates';
import {
  AUDIT_EXPORT,
  DIRECT_EXPORT_MAX_ROWS,
  DOCUMENT_TYPE,
  EXCEL_MAX_ROWS,
  EXPORT_KEEP_DAYS,
  FILE_ACCESS,
  OWNER_TYPE,
  PDF_MAX_ROWS,
  XLSX_TYPE,
} from './constants';
import { fileNameOf, pdfHtml, workbookOf } from './files';
import { findReport, mayOpen, type ReportDefinition } from './registry';
import { openDefinition, runReport, type ReportResult, type RunOptions } from './run';

/*
 * Taking a report away. A small Excel file is made in the request and sent back; a large one, and
 * every PDF, is made by the worker under the requester's own rights as they are at that moment,
 * stored as a restricted document and offered to that person alone for a few days. Every file
 * leaves a record of who took which report, with which filters and how many rows.
 */

export type ExportFormat = 'xlsx' | 'pdf';

export interface ExportRequest {
  id: string;
  filters?: Readonly<Record<string, string>> | undefined;
  format: ExportFormat;
}

export type ExportOutcome =
  | { kind: 'file'; fileName: string; mediaType: string; base64: string; rows: number }
  | { kind: 'queued'; exportId: string; rows: number };

export interface ExportOptions extends RunOptions {
  /** The direct-download limit; tests lower it to reach the worker path with a few rows. */
  directLimit?: number;
}

const rowLimit = (format: ExportFormat) => (format === 'pdf' ? PDF_MAX_ROWS : EXCEL_MAX_ROWS);

const need = (s: ScopedSession, permission: string) => {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
};
const userOf = (s: ScopedSession): string => {
  if (!s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
};

/**
 * What the person may see, as one value: their grants, for a grant limited to their team who is in
 * it, and whatever else the report names (delegations). A file made under one value is not handed
 * out under another.
 */
async function rightsOf(s: ScopedSession, definition: ReportDefinition): Promise<string> {
  const grants = s.actor.grants.map((g) =>
    [g.permission, g.scopeType, g.scopeRef ?? '', [...g.departmentIds].sort().join(',')].join('|'),
  );
  const team = s.actor.grants.some((g) => g.scopeType === 'team')
    ? await getSubjectResolver().team({ db: s.tx, actor: s.actor })
    : [];
  const other = (await definition.rights?.(s)) ?? '';
  return createHash('sha256')
    .update(JSON.stringify([[...new Set(grants)].sort(), [...team].sort(), other]))
    .digest('hex');
}

/** Extra rights for this module's own file, never for a caller's read. */
function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  const grant = (permission: string): Grant => ({
    permission,
    scopeType: 'all',
    scopeRef: null,
    departmentIds: [],
    roleKey: 'reports',
  });
  return new ScopedSession(
    s.tx,
    { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] },
    getFieldCipher(),
  );
}

export async function requestExport(
  s: ScopedSession,
  input: ExportRequest,
  options: ExportOptions = {},
): Promise<ExportOutcome> {
  need(s, 'reports.report.export');
  const report = await runReport(s, input, options);
  const rows = report.rows.length;
  if (rows > rowLimit(input.format)) throw new ValidationError('errors.reports.tooLarge');
  const record = { reportId: report.id, format: input.format, filters: report.filters, rows };
  if (input.format === 'xlsx' && rows <= (options.directLimit ?? DIRECT_EXPORT_MAX_ROWS)) {
    const bytes = await workbookOf(s, report);
    await s.audit({
      action: 'reports.export',
      entityType: AUDIT_EXPORT,
      entityId: randomUUID(),
      metadata: { ...record, delivery: 'download' },
    });
    return {
      kind: 'file',
      fileName: fileNameOf(report, 'xlsx'),
      mediaType: XLSX_TYPE,
      base64: bytes.toString('base64'),
      rows,
    };
  }
  const [row] = await s.tx
    .insert(reportExports)
    .values({
      orgId: s.actor.orgId,
      requestedBy: userOf(s),
      reportId: report.id,
      format: input.format,
      filters: report.filters,
    })
    .returning({ id: reportExports.id });
  await s.audit({
    action: 'reports.export.requested',
    entityType: AUDIT_EXPORT,
    entityId: row!.id,
    metadata: { ...record, delivery: 'worker' },
  });
  return { kind: 'queued', exportId: row!.id, rows };
}

export interface ExportView {
  id: string;
  reportId: string;
  title: string;
  format: ExportFormat;
  status: 'queued' | 'running' | 'ready' | 'failed' | 'expired';
  rows: number | null;
  errorCode: string | null;
  askedAt: string;
  expiresAt: string | null;
}

/** The requester's own files, newest first. Nobody lists another person's. */
export async function listMyExports(
  s: ScopedSession,
  options: RunOptions = {},
): Promise<ExportView[]> {
  need(s, 'reports.report.export');
  const now = options.now ?? new Date();
  const rows = await s.tx
    .select()
    .from(reportExports)
    .where(and(eq(reportExports.orgId, s.actor.orgId), eq(reportExports.requestedBy, userOf(s))))
    .orderBy(desc(reportExports.createdAt))
    .limit(20);
  return rows.map((r) => ({
    id: r.id,
    reportId: r.reportId,
    title: findReport(r.reportId)?.title ?? r.reportId,
    format: r.format as ExportFormat,
    status:
      r.status === 'ready' && r.expiresAt && r.expiresAt <= now
        ? 'expired'
        : (r.status as ExportView['status']),
    rows: r.rowCount,
    errorCode: r.errorCode,
    askedAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt?.toISOString() ?? null,
  }));
}

/**
 * A short-lived link to a ready file, for the person who asked for it and nobody else (another
 * person's export is "not found"). Refused once the file has expired, or if the requester may no
 * longer open that report.
 */
export async function downloadExport(
  s: ScopedSession,
  input: { id: string },
  options: RunOptions & { deps?: DocumentDeps } = {},
): Promise<{ url: string; fileName: string }> {
  need(s, 'reports.report.export');
  const [row] = await s.tx
    .select()
    .from(reportExports)
    .where(
      and(
        eq(reportExports.orgId, s.actor.orgId),
        eq(reportExports.id, input.id),
        eq(reportExports.requestedBy, userOf(s)),
      ),
    );
  if (!row) throw new NotFoundError();
  const definition = findReport(row.reportId);
  if (!definition || !mayOpen(s.actor, definition)) throw new AccessDeniedError();
  if (row.status === 'expired' || (row.expiresAt && row.expiresAt <= (options.now ?? new Date())))
    throw new ConflictError('errors.reports.expired');
  if (row.status !== 'ready' || !row.documentId) throw new ConflictError('errors.reports.notReady');
  if (row.rights !== (await rightsOf(s, definition)))
    throw new ConflictError('errors.reports.rightsChanged');
  const access = delegated(s, [FILE_ACCESS, 'documents.document.read', 'documents.sensitive.read']);
  const link = await requestDownload(access, row.documentId, {}, options.deps ?? {});
  await s.audit({
    action: 'reports.export.downloaded',
    entityType: AUDIT_EXPORT,
    entityId: row.id,
    metadata: {
      reportId: row.reportId,
      format: row.format,
      filters: row.filters,
      rows: row.rowCount,
    },
  });
  return { url: link.url, fileName: link.fileName };
}

export interface SweepDeps extends DocumentDeps {
  /** Without one, PDF requests wait for a worker that has it. */
  renderer?: PdfRenderer;
}

export interface SweepResult {
  made: number;
  failed: number;
  expired: number;
}

const STALE_CLAIM_MS = 15 * 60_000;

/** A pass that outlived its claim: another one has the request now. */
class Superseded extends Error {}

/** The request, only while this pass still holds it. */
const stillMine = (id: string, claimedAt: Date) =>
  and(
    eq(reportExports.id, id),
    eq(reportExports.status, 'running'),
    eq(reportExports.claimedAt, claimedAt),
  );

/** The rights this module uses on its own files: read them back, and remove them. */
const OWN_FILES = [
  FILE_ACCESS,
  'documents.document.read',
  'documents.sensitive.read',
  'documents.document.delete',
] as const;

const removeFile = (s: ScopedSession, documentId: string, deps: DocumentDeps) =>
  removeGeneratedDocument(
    delegated(s, OWN_FILES),
    { documentId, reason: 'Report file no longer kept' },
    deps,
  );

/**
 * Every stored export file that no ready request points at, whatever became of its request: expired,
 * failed after the file was stored, left by a worker that stopped, or never recorded at all. A pass
 * that is making a file (running) is left alone.
 */
async function removeLeftFiles(db: Database, deps: SweepDeps, result: SweepResult) {
  const left = await db
    .select({ documentId: documents.id, orgId: documents.orgId, exportId: documents.ownerEntityId })
    .from(documents)
    .leftJoin(reportExports, eq(reportExports.id, documents.ownerEntityId))
    .where(
      and(
        eq(documents.ownerEntityType, OWNER_TYPE),
        ne(documents.status, 'purged'),
        or(
          isNull(reportExports.id),
          inArray(reportExports.status, ['queued', 'failed', 'expired']),
          and(eq(reportExports.status, 'ready'), ne(reportExports.documentId, documents.id)),
        ),
      ),
    )
    .limit(200);
  for (const file of left) {
    try {
      await withScope(db, systemActor(file.orgId), async (s) => {
        await removeFile(s, file.documentId, deps);
        await s.audit({
          action: 'reports.export.removed',
          entityType: AUDIT_EXPORT,
          entityId: file.exportId,
          metadata: { documentId: file.documentId },
        });
      });
    } catch {
      // Tried again next pass; one file must not hold up everybody's.
      result.failed += 1;
    }
  }
}

/** The worker's pass: removes files no longer kept, then makes what is waiting. Safe to repeat. */
export async function runExportSweep(
  db: Database,
  options: { deps?: SweepDeps; now?: Date } = {},
): Promise<SweepResult> {
  const deps = options.deps ?? {};
  const now = options.now ?? new Date();
  const result: SweepResult = { made: 0, failed: 0, expired: 0 };

  // A request past its date is closed first; its file is then one nothing points at.
  const old = await db
    .update(reportExports)
    .set({ status: 'expired' })
    .where(and(eq(reportExports.status, 'ready'), lte(reportExports.expiresAt, now)))
    .returning({ id: reportExports.id });
  result.expired = old.length;

  // A worker that stopped half way leaves a claim behind: it is taken again.
  await db
    .update(reportExports)
    .set({ status: 'queued' })
    .where(
      and(
        eq(reportExports.status, 'running'),
        lt(reportExports.claimedAt, new Date(now.getTime() - STALE_CLAIM_MS)),
      ),
    );

  await removeLeftFiles(db, deps, result);

  const waiting = await db
    .select({ row: reportExports, timezone: orgs.timezone })
    .from(reportExports)
    .innerJoin(orgs, eq(orgs.id, reportExports.orgId))
    .where(
      and(
        eq(reportExports.status, 'queued'),
        inArray(reportExports.format, deps.renderer ? ['xlsx', 'pdf'] : ['xlsx']),
      ),
    )
    .orderBy(asc(reportExports.createdAt))
    .limit(10);
  for (const { row } of waiting) {
    const claimed = await db
      .update(reportExports)
      .set({ status: 'running', claimedAt: now })
      .where(and(eq(reportExports.id, row.id), eq(reportExports.status, 'queued')))
      .returning({ id: reportExports.id });
    if (claimed.length === 0) continue;
    try {
      await makeFile(db, row, deps, now);
      result.made += 1;
    } catch (error) {
      // Another pass has it: its state is that pass's to set.
      if (error instanceof Superseded) continue;
      await db
        .update(reportExports)
        .set({
          status: 'failed',
          errorCode: error instanceof DomainError ? error.code : 'errors.reports.failed',
        })
        .where(stillMine(row.id, now));
      result.failed += 1;
    }
  }
  return result;
}

async function makeFile(
  db: Database,
  row: typeof reportExports.$inferSelect,
  deps: SweepDeps,
  now: Date,
): Promise<void> {
  // The requester's rights as they are now: a role taken away since asking takes the file with it.
  const actor = await loadActor(db, { orgId: row.orgId, userId: row.requestedBy });
  if (!actor.active) throw new AccessDeniedError();
  const { report, rights } = await withScope(db, actor, async (s) => {
    need(s, 'reports.report.export');
    const made: ReportResult = await runReport(
      s,
      { id: row.reportId, filters: row.filters },
      { now },
    );
    return { report: made, rights: await rightsOf(s, openDefinition(s, row.reportId)) };
  });
  const format = row.format as ExportFormat;
  // The list may have grown since it was asked for.
  if (report.rows.length > rowLimit(format)) throw new ValidationError('errors.reports.tooLarge');
  let bytes: Buffer;
  if (format === 'pdf') {
    const renderer = deps.renderer!;
    bytes = Buffer.from(
      await renderer.render({ html: pdfHtml(report, renderer.fontCss), footerLeft: report.title }),
    );
  } else {
    bytes = await withScope(db, actor, (s) => workbookOf(s, report));
  }
  const documentId = await withScope(db, actor, async (s) => {
    const stored = await storeDocument(
      delegated(s, [FILE_ACCESS, 'documents.document.upload', 'documents.sensitive.read']),
      {
        typeKey: DOCUMENT_TYPE,
        ownerEntityType: OWNER_TYPE,
        ownerEntityId: row.id,
        title: `${report.title} (${format === 'pdf' ? 'PDF' : 'Excel'})`,
        fileName: fileNameOf(report, format),
        mediaType: format === 'pdf' ? 'application/pdf' : XLSX_TYPE,
        bytes,
        source: 'generated',
      },
      deps,
    );
    return stored.document.id;
  });
  try {
    await withScope(db, actor, async (s) => {
      const recorded = await s.tx
        .update(reportExports)
        .set({
          status: 'ready',
          rowCount: report.rows.length,
          rights,
          documentId,
          readyAt: now,
          expiresAt: new Date(now.getTime() + EXPORT_KEEP_DAYS * 86_400_000),
        })
        // `now` is this pass's claim.
        .where(stillMine(row.id, now))
        .returning({ id: reportExports.id });
      if (recorded.length === 0) throw new Superseded();
      await s.audit({
        action: 'reports.export',
        entityType: AUDIT_EXPORT,
        entityId: row.id,
        metadata: {
          reportId: row.reportId,
          format,
          filters: row.filters,
          rows: report.rows.length,
          delivery: 'worker',
        },
      });
    });
  } catch (error) {
    // Nothing points at the file: it goes now, or with a later pass if it cannot.
    await withScope(db, systemActor(row.orgId), (s) => removeFile(s, documentId, deps)).catch(
      () => undefined,
    );
    throw error;
  }
}
