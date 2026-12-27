import { AccessDeniedError, type ScopedSession } from '@solarhr/core';
import { servedVersionId, type DocumentDeps } from '@solarhr/core/documents';
import { and, asc, eq, gte, inArray, isNull, lte } from '@solarhr/db/orm';
import {
  documents,
  documentTypes,
  documentVersions,
  payrollOutputFiles,
  payrollRuns,
  statutoryChallans,
  statutoryFilingFiles,
  statutoryFilings,
  statutoryMusterFiles,
  statutoryRegisterFiles,
  type VaultExportPlan,
  type VaultPlannedFile,
} from '@solarhr/db';
import { downloadFile, downloadMuster, downloadRegister } from '@solarhr/module-statutory';
import { collect } from './collect';
import { coversEntity } from './context';
import { groupOf } from './groups';
import { holdsNumbers } from './numbers';
import { mayOpen, openerOf } from './sources';

/*
 * The list a bundle is made from, drawn up when it is asked for and fixed from then on: the second
 * user approves these files, and the worker takes no others. A file that appears later, or a right
 * gained later, adds nothing; a right lost, or a file changed, takes it out.
 */

export interface PeriodRecord {
  documentId: string;
  group: 'registers' | 'returns' | 'challans' | 'pay_register';
  /**
   * The source module's own gate: its permission, scope and file checks. It throws where the
   * requester may not have the file, and the record is then counted as left out.
   */
  allowed: (s: ScopedSession, deps: DocumentDeps) => Promise<unknown>;
  /** The file's own right, added for the read once the module has said yes. */
  delegate: boolean;
  /** The rights the module asks, checked without reading anything when the list is drawn up. */
  permissions: string[];
}

export async function periodRecords(
  s: ScopedSession,
  row: { legalEntityId: string; periodFrom: string; periodTo: string },
): Promise<PeriodRecord[]> {
  const orgId = s.actor.orgId;
  const entity = row.legalEntityId;
  const from = row.periodFrom;
  const to = row.periodTo;
  const out: PeriodRecord[] = [];
  const registers = await s.tx
    .select({ id: statutoryRegisterFiles.id, documentId: statutoryRegisterFiles.documentId })
    .from(statutoryRegisterFiles)
    .where(
      and(
        eq(statutoryRegisterFiles.orgId, orgId),
        eq(statutoryRegisterFiles.legalEntityId, entity),
        eq(statutoryRegisterFiles.status, 'ready'),
        gte(statutoryRegisterFiles.month, from),
        lte(statutoryRegisterFiles.month, to),
      ),
    )
    .orderBy(asc(statutoryRegisterFiles.madeAt));
  for (const r of registers) {
    out.push({
      documentId: r.documentId!,
      group: 'registers',
      delegate: true,
      allowed: (session, deps) => downloadRegister(session, { fileId: r.id }, deps),
      permissions: ['statutory.register.read'],
    });
  }
  const musters = await s.tx
    .select({ id: statutoryMusterFiles.id, documentId: statutoryMusterFiles.documentId })
    .from(statutoryMusterFiles)
    .where(
      and(
        eq(statutoryMusterFiles.orgId, orgId),
        eq(statutoryMusterFiles.legalEntityId, entity),
        eq(statutoryMusterFiles.status, 'ready'),
        lte(statutoryMusterFiles.periodFrom, to),
        gte(statutoryMusterFiles.periodTo, from),
      ),
    )
    .orderBy(asc(statutoryMusterFiles.madeAt));
  for (const r of musters) {
    out.push({
      documentId: r.documentId!,
      group: 'registers',
      delegate: true,
      allowed: (session, deps) => downloadMuster(session, { fileId: r.id }, deps),
      permissions: ['statutory.muster.read'],
    });
  }
  const returns = await s.tx
    .select({ id: statutoryFilingFiles.id, documentId: statutoryFilingFiles.documentId })
    .from(statutoryFilingFiles)
    .innerJoin(statutoryFilings, eq(statutoryFilings.id, statutoryFilingFiles.filingId))
    .where(
      and(
        eq(statutoryFilingFiles.orgId, orgId),
        eq(statutoryFilingFiles.status, 'generated'),
        eq(statutoryFilings.legalEntityId, entity),
        lte(statutoryFilings.periodFrom, to),
        gte(statutoryFilings.periodTo, from),
      ),
    )
    .orderBy(asc(statutoryFilingFiles.madeAt));
  for (const r of returns) {
    out.push({
      documentId: r.documentId,
      group: 'returns',
      delegate: true,
      // The statutory module checks the file against its filing before handing it over.
      allowed: (session, deps) => downloadFile(session, { fileId: r.id }, deps),
      permissions: ['statutory.filing.download'],
    });
  }
  const challans = await s.tx
    .select({ documentId: statutoryChallans.proofDocumentId })
    .from(statutoryChallans)
    .where(
      and(
        eq(statutoryChallans.orgId, orgId),
        eq(statutoryChallans.legalEntityId, entity),
        inArray(statutoryChallans.status, ['pending', 'confirmed']),
        gte(statutoryChallans.eventDate, from),
        lte(statutoryChallans.eventDate, to),
      ),
    )
    .orderBy(asc(statutoryChallans.recordedAt));
  for (const r of challans) {
    if (!r.documentId) continue;
    out.push({
      documentId: r.documentId,
      group: 'challans',
      permissions: ['statutory.filing.read'],
      // A proof is opened by the document store's own rule, under the requester's own right.
      delegate: false,
      allowed: async (session) => {
        if (!coversEntity(session, 'statutory.filing.read', entity)) throw new AccessDeniedError();
      },
    });
  }
  const pay = await s.tx
    .select({
      documentId: payrollOutputFiles.documentId,
      runId: payrollOutputFiles.runId,
      kind: payrollOutputFiles.kind,
    })
    .from(payrollOutputFiles)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollOutputFiles.runId))
    .where(
      and(
        eq(payrollOutputFiles.orgId, orgId),
        inArray(payrollOutputFiles.kind, ['register_xlsx', 'register_pdf']),
        eq(payrollRuns.legalEntityId, entity),
        lte(payrollRuns.periodFrom, to),
        gte(payrollRuns.periodTo, from),
      ),
    )
    .orderBy(asc(payrollOutputFiles.createdAt));
  // A register made again replaces the one before: the last of each format per run.
  const latest = new Map(pay.map((r) => [`${r.runId}:${r.kind}`, r.documentId]));
  for (const documentId of latest.values()) {
    out.push({
      documentId,
      group: 'pay_register',
      delegate: true,
      permissions: ['payroll.register.read', 'payroll.result.read', 'payroll.run.read'],
      // The payroll module's rule for its register: both rights, and the run in scope.
      allowed: async (session) => {
        for (const permission of [
          'payroll.register.read',
          'payroll.result.read',
          'payroll.run.read',
        ]) {
          if (!coversEntity(session, permission, entity)) throw new AccessDeniedError();
        }
      },
    });
  }
  return out;
}

type Version = VaultPlannedFile['versions'][number];

async function versionsOf(s: ScopedSession, documentId: string): Promise<Version[]> {
  return s.tx
    .select({
      id: documentVersions.id,
      versionNo: documentVersions.versionNo,
      sha256: documentVersions.sha256,
    })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.orgId, s.actor.orgId),
        eq(documentVersions.documentId, documentId),
        isNull(documentVersions.purgedAt),
      ),
    )
    .orderBy(asc(documentVersions.versionNo));
}

const empty = (at: Date): VaultExportPlan => ({
  at: at.toISOString(),
  files: [],
  withheld: [],
  omitted: {},
});

function add(plan: VaultExportPlan, file: VaultPlannedFile, withhold: boolean): void {
  if (!withhold) plan.files.push(file);
  else {
    plan.withheld.push({
      title: file.title,
      typeName: file.typeName,
      group: file.group,
      sha256: file.versions.map((version) => version.sha256),
    });
  }
}

const omit = (plan: VaultExportPlan, group: string) => {
  plan.omitted[group] = (plan.omitted[group] ?? 0) + 1;
};

export async function planPerson(
  s: ScopedSession,
  personId: string,
  inFull: boolean,
  now: Date = new Date(),
): Promise<VaultExportPlan> {
  const plan = empty(now);
  for (const held of (await collect(s, [personId])).documents) {
    const group = groupOf(held.document.ownerEntityType, held.type.key, held.kit);
    if (!(await mayOpen(s, personId, held))) {
      omit(plan, group);
      continue;
    }
    let versions = await versionsOf(s, held.document.id);
    // A module that hands its file over itself gives the one it serves.
    if (openerOf(held)?.read) {
      const served = await servedVersionId(s, held.document);
      versions = versions.filter((version) => version.id === served);
    }
    if (versions.length === 0) continue;
    add(
      plan,
      {
        documentId: held.document.id,
        group,
        title: held.document.title,
        typeName: held.type.name,
        removed: held.document.status === 'deleted',
        versions,
      },
      !inFull && holdsNumbers(held.type.key, held.kit, held.onPaper),
    );
  }
  return plan;
}

export async function planPeriod(
  s: ScopedSession,
  row: { legalEntityId: string; periodFrom: string; periodTo: string },
  inFull: boolean,
  now: Date = new Date(),
): Promise<VaultExportPlan> {
  const plan = empty(now);
  const seen = new Set<string>();
  for (const record of await periodRecords(s, row)) {
    if (seen.has(record.documentId)) continue;
    seen.add(record.documentId);
    const [found] = await s.tx
      .select({ document: documents, type: documentTypes })
      .from(documents)
      .innerJoin(documentTypes, eq(documentTypes.id, documents.documentTypeId))
      .where(and(eq(documents.orgId, s.actor.orgId), eq(documents.id, record.documentId)));
    if (!found || found.document.status === 'purged') continue;
    if (!record.permissions.every((p) => coversEntity(s, p, row.legalEntityId))) {
      omit(plan, record.group);
      continue;
    }
    const served = await servedVersionId(s, found.document);
    const versions = (await versionsOf(s, record.documentId)).filter((v) => v.id === served);
    if (versions.length === 0) continue;
    add(
      plan,
      {
        documentId: record.documentId,
        group: record.group,
        title: found.document.title,
        typeName: found.type.name,
        removed: found.document.status === 'deleted',
        versions,
      },
      // Returns, registers and the pay register list identity numbers; a challan does not.
      !inFull && record.group !== 'challans',
    );
  }
  return plan;
}
