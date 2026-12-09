import { z } from 'zod';
import { and, desc, eq } from '@solarhr/db/orm';
import { assetHoldings, assetReports, people } from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import {
  completeUpload,
  listDocuments,
  requestDownload,
  requestUpload,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { AUDIT, DOCUMENT_TYPES, REPORT_OWNER_TYPE } from './constants';
import {
  delegated,
  myPersonId,
  orgToday,
  reportsResource,
  requireUser,
  trustedSession,
  usersGranted,
} from './context';
import { holdingViews } from './handover';
import { assetEvents, notifyQuietly } from './notify';
import { assetsPermissions as p } from './permissions';
import { REPORT_KINDS } from './pure/constants';

/* The holder says something is lost or damaged; asset staff record what was done about it. */

export const reportInput = z.object({
  holdingId: z.uuid(),
  kind: z.enum(REPORT_KINDS),
  occurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().trim().min(5).max(500),
});

export async function reportProblem(
  s: ScopedSession,
  raw: z.input<typeof reportInput>,
): Promise<{ id: string }> {
  const parsed = reportInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.assets.invalid');
  const input = parsed.data;
  const userId = requireUser(s);
  const personId = await myPersonId(s);
  if (!personId) throw new NotFoundError();
  const t = trustedSession(s);
  const today = await orgToday(s.tx, s.actor.orgId);
  if (input.occurredOn > today) throw new ValidationError('errors.assets.futureDate');
  const [holding] = await t.tx
    .select()
    .from(assetHoldings)
    .where(and(eq(assetHoldings.id, input.holdingId), eq(assetHoldings.personId, personId)))
    .for('update');
  if (!holding) throw new NotFoundError();
  if (holding.outcome !== 'held') throw new ConflictError('errors.assets.alreadyReturned');
  const [open] = await t.tx
    .select({ id: assetReports.id })
    .from(assetReports)
    .where(and(eq(assetReports.holdingId, holding.id), eq(assetReports.status, 'open')));
  if (open) throw new ConflictError('errors.assets.requestOpen');
  const [row] = await t.tx
    .insert(assetReports)
    .values({
      orgId: s.actor.orgId,
      holdingId: holding.id,
      personId,
      kind: input.kind,
      occurredOn: input.occurredOn,
      description: input.description,
      legalEntityId: holding.legalEntityId,
      departmentId: holding.departmentId,
      createdBy: userId,
      updatedBy: userId,
    })
    .returning({ id: assetReports.id });
  await s.audit({
    action: 'assets.report.create',
    entityType: AUDIT.report,
    entityId: row!.id,
    after: { holdingId: holding.id, kind: input.kind, status: 'open' },
  });
  const [item] = await holdingViews(t, eq(assetHoldings.id, holding.id));
  const [person] = await t.tx
    .select({ name: people.fullName })
    .from(people)
    .where(eq(people.id, personId));
  await notifyQuietly(
    s,
    assetEvents.report,
    await usersGranted(t, p['assets.register.manage'], today),
    { personName: person!.name, itemName: item!.typeName },
    '/staff/assets/reports',
  );
  return { id: row!.id };
}

export interface ReportView {
  id: string;
  holdingId: string;
  personId: string;
  personName: string;
  item: string;
  assetId: string | null;
  kind: 'lost' | 'damaged';
  occurredOn: string;
  description: string;
  status: 'open' | 'closed';
  resolution: string | null;
}

async function views(s: ScopedSession, where: ReturnType<typeof and>): Promise<ReportView[]> {
  const rows = await s.tx
    .select({ report: assetReports, personName: people.fullName })
    .from(assetReports)
    .innerJoin(people, eq(people.id, assetReports.personId))
    .where(and(eq(assetReports.orgId, s.actor.orgId), where))
    .orderBy(desc(assetReports.createdAt))
    .limit(200);
  const out: ReportView[] = [];
  for (const { report, personName } of rows) {
    const [item] = await holdingViews(s, eq(assetHoldings.id, report.holdingId));
    out.push({
      id: report.id,
      holdingId: report.holdingId,
      personId: report.personId,
      personName,
      item: item?.description ?? '',
      assetId: item?.assetId ?? null,
      kind: report.kind as ReportView['kind'],
      occurredOn: report.occurredOn,
      description: report.description,
      status: report.status as ReportView['status'],
      resolution: report.resolution,
    });
  }
  return out;
}

export async function listReports(
  s: ScopedSession,
  input: { status?: 'open' | 'closed' | undefined } = {},
): Promise<ReportView[]> {
  const scope = await s.where(reportsResource, p['assets.register.read']);
  return views(s, and(scope, input.status ? eq(assetReports.status, input.status) : undefined));
}

export async function myReports(s: ScopedSession): Promise<ReportView[]> {
  const personId = await myPersonId(s);
  if (!personId) return [];
  const t = trustedSession(s);
  return views(t, and(eq(assetReports.personId, personId)));
}

export async function closeReport(
  s: ScopedSession,
  reportId: string,
  resolution: string,
): Promise<void> {
  const text = resolution.trim();
  if (text.length < 5 || text.length > 300)
    throw new ValidationError('errors.assets.reasonRequired');
  const [report] = await s.tx
    .select()
    .from(assetReports)
    .where(
      and(
        await s.where(reportsResource, p['assets.register.manage']),
        eq(assetReports.id, reportId),
      ),
    )
    .for('update');
  if (!report) throw new NotFoundError();
  if (report.status !== 'open') throw new ConflictError('errors.assets.notPending');
  if (report.personId === (await myPersonId(s))) throw new ConflictError('errors.assets.ownItems');
  await s.tx
    .update(assetReports)
    .set({
      status: 'closed',
      resolution: text,
      resolvedAt: new Date(),
      resolvedBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .where(eq(assetReports.id, reportId));
  await s.audit({
    action: 'assets.report.close',
    entityType: AUDIT.report,
    entityId: reportId,
    before: { status: 'open' },
    after: { status: 'closed' },
  });
}

/** Whether the signed-in person owns the report, or asset staff in scope may open it. */
async function reportAccess(s: ScopedSession, reportId: string) {
  const t = trustedSession(s);
  const [report] = await t.tx.select().from(assetReports).where(eq(assetReports.id, reportId));
  if (!report) throw new NotFoundError();
  const own = (await myPersonId(s)) === report.personId;
  if (!own && !(await s.allows(reportsResource, p['assets.register.read'], report)))
    throw new NotFoundError();
  return { report, own };
}

const PHOTO_GRANTS = ['documents.document.read', 'documents.document.upload'] as const;

export async function requestReportPhoto(
  s: ScopedSession,
  reportId: string,
  input: { fileName: string; mediaType: string; sizeBytes: number },
  deps: DocumentDeps = {},
) {
  const { report, own } = await reportAccess(s, reportId);
  if (!own) throw new NotFoundError();
  return requestUpload(
    delegated(s, PHOTO_GRANTS),
    {
      typeKey: DOCUMENT_TYPES.photo,
      ownerEntityType: REPORT_OWNER_TYPE,
      ownerEntityId: report.id,
      subjectUserId: report.personId,
      legalEntityId: report.legalEntityId,
      departmentId: report.departmentId,
      title: 'Photo with a report',
      fileName: input.fileName,
      mediaType: input.mediaType,
      sizeBytes: input.sizeBytes,
    },
    deps,
  );
}

export async function completeReportPhoto(
  s: ScopedSession,
  reportId: string,
  intentId: string,
  deps: DocumentDeps = {},
) {
  const { own } = await reportAccess(s, reportId);
  if (!own) throw new NotFoundError();
  return completeUpload(delegated(s, PHOTO_GRANTS), intentId, deps);
}

export async function reportPhotos(s: ScopedSession, reportId: string) {
  await reportAccess(s, reportId);
  const rows = await listDocuments(delegated(s, PHOTO_GRANTS), {
    ownerEntityType: REPORT_OWNER_TYPE,
    ownerEntityId: reportId,
  });
  return rows.map((r) => ({ id: r.document.id, title: r.document.title }));
}

export async function reportPhotoLink(
  s: ScopedSession,
  reportId: string,
  documentId: string,
  deps: DocumentDeps = {},
) {
  const photos = await reportPhotos(s, reportId);
  if (!photos.some((d) => d.id === documentId)) throw new NotFoundError();
  return requestDownload(delegated(s, PHOTO_GRANTS), documentId, {}, deps);
}
