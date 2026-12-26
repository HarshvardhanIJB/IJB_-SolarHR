import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  submitForApproval,
  ValidationError,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import { sha256Hex } from '@solarhr/core/storage';
import { and, desc, eq } from '@solarhr/db/orm';
import { legalEntities, people, users, vaultExports } from '@solarhr/db';
import { personCondition } from '@solarhr/module-people';
import { z } from 'zod';
import { EXPORT_ENTITY, EXPORT_FILE_ACCESS } from './constants';
import { can, coversEntity, delegated, inScope, myPersonIds, need, userOf } from './context';
import { planPeriod, planPerson } from './plan';

/*
 * Asking for a bundle, the second user's decision, and fetching it. Every export is approved. The
 * worker makes the files (see `build.ts`); only the person who asked may download them, for as long
 * as the bundle lasts and their rights are what they were.
 */

export type ExportRow = typeof vaultExports.$inferSelect;

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export const exportInput = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('person'),
    personId: z.uuid(),
    inFull: z.boolean(),
    reason: z.string().trim().min(5).max(200),
  }),
  z.object({
    kind: z.literal('period'),
    legalEntityId: z.uuid(),
    fromMonth: month,
    toMonth: month,
    inFull: z.boolean(),
    reason: z.string().trim().min(5).max(200),
  }),
]);
export type ExportInput = z.infer<typeof exportInput>;

/** What the requester may do, in short: a change to it retires what was made for them. */
export function rightsOf(actor: Actor): string {
  const lines = actor.grants
    .map((g) => `${g.permission}|${g.scopeType}|${g.scopeRef ?? ''}`)
    .sort();
  return sha256Hex(Buffer.from(lines.join('\n')));
}

const lastDay = (ym: string) => {
  const [year, m] = ym.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
};

const REVEALS = [
  'sensitive.aadhaar.reveal',
  'sensitive.pan.reveal',
  'sensitive.bank_account.reveal',
  'sensitive.uan.reveal',
  'sensitive.esic.reveal',
];

export async function requestExport(
  s: ScopedSession,
  raw: ExportInput,
): Promise<{ exportId: string; approvalRequestId: string }> {
  need(s, 'vault.export.request');
  const me = userOf(s);
  const input = exportInput.parse(raw);
  if (input.inFull && !REVEALS.some((permission) => can(s, permission))) {
    throw new ValidationError('errors.vault.cannotReveal');
  }
  let values: typeof vaultExports.$inferInsert;
  if (input.kind === 'person') {
    const [person] = await s.tx
      .select({ id: people.id, name: people.fullName })
      .from(people)
      .where(and(await personCondition(s, 'vault.export.request'), eq(people.id, input.personId)));
    if (!person) throw new NotFoundError();
    // The person a bundle is about neither sees it nor gets it, so they cannot ask for it.
    if ((await myPersonIds(s)).includes(person.id)) {
      throw new ValidationError('errors.vault.exportOwnFile');
    }
    values = {
      orgId: s.actor.orgId,
      kind: 'person',
      personId: person.id,
      label: `File of ${person.name}`,
      inFull: input.inFull,
      reason: input.reason,
      requestedBy: me,
      plan: await planPerson(s, person.id, input.inFull),
    };
  } else {
    const [entity] = await s.tx
      .select({ id: legalEntities.id, name: legalEntities.legalName })
      .from(legalEntities)
      .where(
        and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.id, input.legalEntityId)),
      );
    if (!entity) throw new NotFoundError();
    if (!coversEntity(s, 'vault.export.request', entity.id)) throw new AccessDeniedError();
    if (input.toMonth < input.fromMonth) throw new ValidationError('errors.vault.monthsOrder');
    values = {
      orgId: s.actor.orgId,
      kind: 'period',
      legalEntityId: entity.id,
      periodFrom: `${input.fromMonth}-01`,
      periodTo: lastDay(input.toMonth),
      label: `Statutory records of ${entity.name}, ${input.fromMonth} to ${input.toMonth}`,
      inFull: input.inFull,
      reason: input.reason,
      requestedBy: me,
      plan: await planPeriod(
        s,
        {
          legalEntityId: entity.id,
          periodFrom: `${input.fromMonth}-01`,
          periodTo: lastDay(input.toMonth),
        },
        input.inFull,
      ),
    };
  }
  const [row] = await s.tx.insert(vaultExports).values(values).returning();
  await s.audit({
    action: 'vault.export.request',
    entityType: EXPORT_ENTITY,
    entityId: row!.id,
    metadata: {
      kind: row!.kind,
      personId: row!.personId,
      legalEntityId: row!.legalEntityId,
      periodFrom: row!.periodFrom,
      periodTo: row!.periodTo,
      identifiers: row!.inFull ? 'in full' : 'masked',
      reason: row!.reason,
      listed: row!.plan.files.map((file) => file.documentId),
      withheld: row!.plan.withheld.length,
    },
  });
  const approval = await submitForApproval(s, {
    entityType: EXPORT_ENTITY,
    entityId: row!.id,
    makerId: me,
    title: `Export: ${row!.label}${row!.inFull ? ' (identifiers in full)' : ''}`.slice(0, 200),
    facts: {
      ...(row!.personId ? { subjectId: row!.personId } : {}),
      ...(row!.legalEntityId ? { legalEntityId: row!.legalEntityId } : {}),
    },
  });
  await s.tx
    .update(vaultExports)
    .set({ approvalRequestId: approval.id })
    .where(eq(vaultExports.id, row!.id));
  return { exportId: row!.id, approvalRequestId: approval.id };
}

/** The approval's outcome. Approval needs the named permission as well as the workflow's route. */
export async function decideExport(
  session: ScopedSession,
  trusted: ScopedSession,
  exportId: string,
  status: 'approved' | 'rejected' | 'withdrawn',
  now: Date = new Date(),
): Promise<void> {
  if (status === 'approved') {
    need(session, 'vault.export.approve');
    const [asked] = await trusted.tx
      .select({ personId: vaultExports.personId, legalEntityId: vaultExports.legalEntityId })
      .from(vaultExports)
      .where(and(eq(vaultExports.orgId, trusted.actor.orgId), eq(vaultExports.id, exportId)));
    const about = {
      personIds: asked?.personId ? [asked.personId] : [],
      legalEntityId: asked?.legalEntityId ?? null,
    };
    if (!(await inScope(session, 'vault.export.approve', about))) throw new AccessDeniedError();
  }
  const [row] = await trusted.tx
    .update(vaultExports)
    .set({ status, decidedBy: session.actor.userId, decidedAt: now })
    .where(
      and(
        eq(vaultExports.orgId, trusted.actor.orgId),
        eq(vaultExports.id, exportId),
        eq(vaultExports.status, 'pending'),
      ),
    )
    .returning({ id: vaultExports.id, inFull: vaultExports.inFull });
  if (!row) throw new ConflictError('errors.vault.alreadyDecided');
  await trusted.audit({
    action: `vault.export.${status}`,
    entityType: EXPORT_ENTITY,
    entityId: exportId,
    metadata: {
      decidedBy: session.actor.userId,
      identifiers: row.inFull ? 'in full' : 'masked',
    },
  });
}

export interface ExportView {
  id: string;
  kind: 'person' | 'period';
  label: string;
  reason: string;
  inFull: boolean;
  status: string;
  requestedByName: string;
  mine: boolean;
  createdAt: Date;
  expiresAt: Date | null;
  errorCode: string | null;
  approvalRequestId: string | null;
  parts: { part: number; fileName: string; sha256: string; sizeBytes: number }[];
  files: number;
  omitted: Record<string, number>;
  /** What the second user approves: per group the count and kinds (never titles). */
  listed: Record<string, { count: number; kinds: string[] }>;
  withheld: number;
  /** Approved files that were gone or made again before the bundle was made. */
  gone: number;
}

function listedOf(files: readonly { group: string; typeName: string }[]): ExportView['listed'] {
  const out: ExportView['listed'] = {};
  for (const file of files) {
    const group = (out[file.group] ??= { count: 0, kinds: [] });
    group.count += 1;
    if (!group.kinds.includes(file.typeName)) group.kinds.push(file.typeName);
  }
  return out;
}

/** Own requests, and for an approver everyone's; never one about the viewer themselves. */
export async function listExports(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<ExportView[]> {
  if (!can(s, 'vault.export.request') && !can(s, 'vault.export.approve')) {
    throw new AccessDeniedError();
  }
  const me = userOf(s);
  const mine = await myPersonIds(s);
  const rows = await s.tx
    .select({ row: vaultExports, requestedByName: users.name })
    .from(vaultExports)
    .innerJoin(users, eq(users.id, vaultExports.requestedBy))
    .where(
      and(
        eq(vaultExports.orgId, s.actor.orgId),
        can(s, 'vault.export.approve') ? undefined : eq(vaultExports.requestedBy, me),
      ),
    )
    .orderBy(desc(vaultExports.createdAt))
    .limit(200);
  const now = options.now ?? new Date();
  const shown: typeof rows = [];
  for (const one of rows) {
    const { row } = one;
    if (row.personId && mine.includes(row.personId)) continue;
    const about = {
      personIds: row.personId ? [row.personId] : [],
      legalEntityId: row.legalEntityId,
    };
    if (row.requestedBy !== me && !(await inScope(s, 'vault.export.approve', about))) continue;
    shown.push(one);
  }
  return shown.map(({ row, requestedByName }) => {
    const gone = row.status === 'ready' && row.expiresAt !== null && row.expiresAt <= now;
    return {
      id: row.id,
      kind: row.kind as 'person' | 'period',
      label: row.label,
      reason: row.reason,
      inFull: row.inFull,
      status: gone ? 'expired' : row.status,
      requestedByName,
      mine: row.requestedBy === me,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      errorCode: row.errorCode,
      approvalRequestId: row.approvalRequestId,
      parts: (row.parts ?? []).map((part, i) => ({
        part: i + 1,
        fileName: part.fileName,
        sha256: part.sha256,
        sizeBytes: part.sizeBytes,
      })),
      files: row.manifest?.files.length ?? 0,
      omitted: row.manifest?.omitted ?? row.plan.omitted,
      listed: listedOf(row.plan.files),
      withheld: row.plan.withheld.length,
      gone: row.manifest?.gone ?? 0,
    };
  });
}

/** A short-lived link to one part, for whoever asked for it and nobody else. Audited. */
export async function downloadExport(
  s: ScopedSession,
  input: { exportId: string; part: number },
  options: { deps?: DocumentDeps; now?: Date } = {},
): Promise<{ url: string; fileName: string }> {
  need(s, 'vault.export.request');
  const [row] = await s.tx
    .select()
    .from(vaultExports)
    .where(
      and(
        eq(vaultExports.orgId, s.actor.orgId),
        eq(vaultExports.id, input.exportId),
        // Another person's export is "not found".
        eq(vaultExports.requestedBy, userOf(s)),
      ),
    );
  if (!row) throw new NotFoundError();
  if (row.status === 'expired' || (row.expiresAt && row.expiresAt <= (options.now ?? new Date()))) {
    throw new ConflictError('errors.vault.expired');
  }
  const part = row.parts?.[input.part - 1];
  if (row.status !== 'ready' || !part) throw new ConflictError('errors.vault.notReady');
  if (row.manifest?.rights !== rightsOf(s.actor)) {
    throw new ConflictError('errors.vault.rightsChanged');
  }
  const link = await requestDownload(
    delegated(s, [EXPORT_FILE_ACCESS, 'documents.document.read', 'documents.sensitive.read']),
    part.documentId,
    { noStore: true },
    options.deps ?? {},
  );
  await s.audit({
    action: 'vault.export.download',
    entityType: EXPORT_ENTITY,
    entityId: row.id,
    metadata: {
      part: input.part,
      sha256: part.sha256,
      identifiers: row.inFull ? 'in full' : 'masked',
    },
  });
  return { url: link.url, fileName: link.fileName };
}
