import {
  AccessDeniedError,
  DomainError,
  loadActor,
  NotFoundError,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import {
  readDocument,
  removeGeneratedDocument,
  storeDocument,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { buildEvidencePdf, type SignatureEvidence } from '@solarhr/core/esign';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, ne, or } from '@solarhr/db/orm';
import {
  documents,
  documentTypes,
  documentVersions,
  employmentDetails,
  employments,
  orgs,
  payrollOutputFiles,
  payrollRuns,
  statutoryChallans,
  statutoryFilingFiles,
  statutoryFilings,
  statutoryMusterFiles,
  statutoryRegisterFiles,
  vaultExports,
  type Database,
  type VaultExportPart,
} from '@solarhr/db';
import { downloadFile, downloadMuster, downloadRegister } from '@solarhr/module-statutory';
import {
  listBankAccounts,
  listIdentifiers,
  revealBankAccount,
  revealIdentifier,
} from '@solarhr/module-people';
import { makeBundle, pathNamer, type BundleFile, type BundleInfo } from './bundle';
import { collect } from './collect';
import {
  EXPORT_DOCUMENT_TYPE,
  EXPORT_ENTITY,
  EXPORT_FILE_ACCESS,
  EXPORT_KEEP_DAYS,
  EXPORT_OWNER_TYPE,
  EXPORT_PART_BYTES,
} from './constants';
import { coversEntity, delegated, need } from './context';
import { evidenceOf, nameOf } from './evidence';
import { rightsOf, type ExportRow } from './exports';
import { groupOf } from './groups';
import { visiblePerson } from './person-file';
import { mayOpen, openerOf } from './sources';

/*
 * The worker's part: make each approved bundle with the requester's rights as they are now, store
 * it as a restricted file, and remove it when it expires. A file that cannot be read, or fails its
 * hash, fails the whole export: a bundle is complete or it is not handed over.
 */

interface Gathered {
  files: BundleFile[];
  summary: [string, string][];
  omitted: Record<string, number>;
  signatures: number;
}

const day = (at: Date) => at.toISOString().slice(0, 10);
const extensionOf = (fileName: string) => /\.[A-Za-z0-9]{1,5}$/.exec(fileName)?.[0] ?? '';

const signatureLine = (e: SignatureEvidence) =>
  `${e.signerName}, ${e.method === 'paper' ? 'on paper' : e.method}, ${day(e.signedAt)}`;

/** The person's identifiers as the requester would see them; in full only where they may reveal. */
async function identifierLines(
  s: ScopedSession,
  personId: string,
  inFull: boolean,
  reason: string,
): Promise<[string, string][]> {
  const lines: [string, string][] = [];
  const why = `Records export: ${reason}`.slice(0, 200);
  const hidden = (error: unknown) =>
    error instanceof AccessDeniedError || error instanceof NotFoundError;
  try {
    const ids = await listIdentifiers(s, personId);
    const labels = { aadhaar: 'Aadhaar', pan: 'PAN', uan: 'UAN', esic: 'ESIC number' } as const;
    for (const kind of Object.keys(labels) as (keyof typeof labels)[]) {
      const current = ids.kinds[kind]?.current;
      if (!current) continue;
      const value =
        inFull && ids.canReveal[kind]
          ? await revealIdentifier(s, personId, current.id, why)
          : current.masked;
      lines.push([labels[kind], value]);
    }
  } catch (error) {
    if (!hidden(error)) throw error;
    lines.push(['Identity numbers', 'not visible to the person who asked']);
  }
  try {
    const bank = await listBankAccounts(s, personId);
    if (bank.current) {
      const value =
        inFull && bank.canReveal
          ? await revealBankAccount(s, personId, bank.current.id, why)
          : bank.current.masked;
      lines.push(['Salary account', `${value}, ${bank.current.ifsc}`]);
    }
  } catch (error) {
    if (!hidden(error)) throw error;
    lines.push(['Salary account', 'not visible to the person who asked']);
  }
  return lines;
}

async function gatherPerson(
  s: ScopedSession,
  row: ExportRow,
  deps: DocumentDeps,
): Promise<Gathered> {
  const personId = row.personId!;
  const person = await visiblePerson(s, personId);
  const [job] = await s.tx
    .select({
      code: employmentDetails.employeeCode,
      type: employmentDetails.employmentType,
      joined: employmentDetails.dateOfJoining,
    })
    .from(employments)
    .innerJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        eq(employments.personId, personId),
        isNull(employments.continuedByEmploymentId),
      ),
    )
    .orderBy(desc(employments.startDate))
    .limit(1);
  const summary: [string, string][] = [
    ['Name', person.name],
    ['Employee code', job?.code ?? ''],
    ['Kind of employment', job?.type ?? ''],
    ['Date of joining', job?.joined ?? ''],
    ...(await identifierLines(s, personId, row.inFull, row.reason)),
  ];

  const files: BundleFile[] = [];
  const omitted: Record<string, number> = {};
  const name = pathNamer();
  let signatureCount = 0;
  for (const held of (await collect(s, [personId])).documents) {
    const group = groupOf(held.document.ownerEntityType, held.type.key, held.kit);
    if (!(await mayOpen(s, personId, held))) {
      omitted[group] = (omitted[group] ?? 0) + 1;
      continue;
    }
    const opener = openerOf(held);
    const read: { bytes: Buffer; fileName: string; version: number | null; created: Date }[] = [];
    let evidence: SignatureEvidence[] = [];
    try {
      if (opener?.read) {
        const why = `Records export: ${row.reason}`.slice(0, 200);
        const file = await opener.read(s, held, why, deps);
        read.push({ ...file, version: null, created: held.document.createdAt });
      } else {
        const reader = opener?.unlock ? await opener.unlock(s, held, deps) : s;
        const versions = await reader.tx
          .select({ id: documentVersions.id })
          .from(documentVersions)
          .where(
            and(
              eq(documentVersions.orgId, s.actor.orgId),
              eq(documentVersions.documentId, held.document.id),
              isNull(documentVersions.purgedAt),
            ),
          )
          .orderBy(asc(documentVersions.versionNo));
        for (const { id } of versions) {
          const file = await readDocument(reader, held.document.id, { versionId: id }, deps);
          read.push({
            bytes: file.bytes,
            fileName: file.version.fileName,
            version: file.version.versionNo,
            created: file.version.createdAt,
          });
        }
        evidence = await evidenceOf(reader, person.name, held);
      }
    } catch (error) {
      // The module's own check said no after all: counted as left out, not a failed export.
      if (!(error instanceof AccessDeniedError || error instanceof NotFoundError)) throw error;
      omitted[group] = (omitted[group] ?? 0) + 1;
      continue;
    }
    const lines = evidence.map(signatureLine);
    for (const file of read) {
      const suffix = file.version === null ? '' : ` v${file.version}`;
      files.push({
        path: name(
          group,
          `${day(file.created)} ${held.document.title}${suffix}${extensionOf(file.fileName)}`,
        ),
        bytes: file.bytes,
        group,
        title: held.document.title,
        typeName: held.type.name,
        documentId: held.document.id,
        version: file.version,
        created: day(file.created),
        expires: held.document.expiresOn ?? '',
        signatures: lines,
      });
    }
    for (const one of evidence) {
      signatureCount += 1;
      files.push({
        path: name(
          'evidence',
          `${day(one.signedAt)} ${held.document.title} - ${one.signerName}.pdf`,
        ),
        bytes: await buildEvidencePdf(one),
        group: 'evidence',
        title: held.document.title,
        typeName: 'Signature evidence',
        documentId: held.document.id,
        version: null,
        created: day(one.signedAt),
        expires: '',
        signatures: [signatureLine(one)],
      });
    }
  }
  return { files, summary, omitted, signatures: signatureCount };
}

interface PeriodRecord {
  documentId: string;
  group: 'registers' | 'returns' | 'challans' | 'pay_register';
  /**
   * The source module's own gate: its permission, scope and file checks. It throws where the
   * requester may not have the file, and the record is then counted as left out.
   */
  allowed: (s: ScopedSession, deps: DocumentDeps) => Promise<unknown>;
  /** The file's own right, added for the read once the module has said yes. */
  delegate: boolean;
}

async function periodRecords(s: ScopedSession, row: ExportRow): Promise<PeriodRecord[]> {
  const orgId = s.actor.orgId;
  const entity = row.legalEntityId!;
  const from = row.periodFrom!;
  const to = row.periodTo!;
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

async function gatherPeriod(
  s: ScopedSession,
  row: ExportRow,
  deps: DocumentDeps,
): Promise<Gathered> {
  if (!coversEntity(s, 'vault.export.request', row.legalEntityId!)) throw new AccessDeniedError();
  const files: BundleFile[] = [];
  const omitted: Record<string, number> = {};
  const name = pathNamer();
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
    try {
      await record.allowed(s, deps);
    } catch (error) {
      if (!(error instanceof AccessDeniedError || error instanceof NotFoundError)) throw error;
      omitted[record.group] = (omitted[record.group] ?? 0) + 1;
      continue;
    }
    const access = delegated(s, [
      'documents.document.read',
      'documents.sensitive.read',
      ...(record.delegate && found.type.readPermission ? [found.type.readPermission] : []),
    ]);
    const file = await readDocument(access, record.documentId, {}, deps);
    files.push({
      path: name(
        record.group,
        `${day(file.version.createdAt)} ${found.document.title}${extensionOf(file.version.fileName)}`,
      ),
      bytes: file.bytes,
      group: record.group,
      title: found.document.title,
      typeName: found.type.name,
      documentId: record.documentId,
      version: file.version.versionNo,
      created: day(file.version.createdAt),
      expires: found.document.expiresOn ?? '',
      signatures: [],
    });
  }
  return {
    files,
    summary: [
      ['Records', row.label],
      ['From', row.periodFrom!],
      ['To', row.periodTo!],
    ],
    omitted,
    signatures: 0,
  };
}

export interface VaultSweepDeps extends DocumentDeps {
  /** A smaller part size, for tests. */
  partBytes?: number;
}

export interface VaultSweepResult {
  made: number;
  failed: number;
  expired: number;
}

const STALE_CLAIM_MS = 30 * 60_000;

/** A pass that outlived its claim: another one has the request now. */
class Superseded extends Error {}

const stillMine = (id: string, claimedAt: Date) =>
  and(
    eq(vaultExports.id, id),
    eq(vaultExports.status, 'running'),
    eq(vaultExports.claimedAt, claimedAt),
  );

/** Stored bundles no ready request points at: expired, failed after storing, or never recorded. */
async function removeLeftFiles(db: Database, deps: DocumentDeps, result: VaultSweepResult) {
  const left = await db
    .select({ id: documents.id, orgId: documents.orgId, exportId: documents.ownerEntityId })
    .from(documents)
    .leftJoin(vaultExports, eq(vaultExports.id, documents.ownerEntityId))
    .where(
      and(
        eq(documents.ownerEntityType, EXPORT_OWNER_TYPE),
        ne(documents.status, 'purged'),
        or(
          isNull(vaultExports.id),
          inArray(vaultExports.status, ['approved', 'failed', 'expired']),
        ),
      ),
    )
    .limit(200);
  for (const file of left) {
    try {
      await withScope(db, systemActor(file.orgId), async (s) => {
        await removeGeneratedDocument(
          s,
          { documentId: file.id, reason: 'Export bundle no longer kept' },
          deps,
        );
        await s.audit({
          action: 'vault.export.removed',
          entityType: EXPORT_ENTITY,
          entityId: file.exportId,
          metadata: { documentId: file.id },
        });
      });
    } catch {
      // Tried again next pass; one file must not hold up everybody's.
      result.failed += 1;
    }
  }
}

async function make(db: Database, row: ExportRow, deps: VaultSweepDeps, now: Date): Promise<void> {
  // The requester's rights as they are now: a role taken away since asking takes the files with it.
  const actor = await loadActor(db, { orgId: row.orgId, userId: row.requestedBy });
  if (!actor.active) throw new AccessDeniedError();
  const { gathered, info } = await withScope(db, actor, async (s) => {
    need(s, 'vault.export.request');
    const found =
      row.kind === 'person' ? await gatherPerson(s, row, deps) : await gatherPeriod(s, row, deps);
    const header: BundleInfo = {
      title: row.label,
      madeAt: now.toISOString(),
      requestedBy: await nameOf(s, row.requestedBy),
      approvedBy: await nameOf(s, row.decidedBy),
      reason: row.reason,
      identifiers: row.inFull ? 'in full' : 'masked',
      summary: found.summary,
      omitted: found.omitted,
    };
    return { gathered: found, info: header };
  });
  const bundle = await makeBundle(info, gathered.files, deps.partBytes ?? EXPORT_PART_BYTES);
  const stored: VaultExportPart[] = [];
  for (const part of bundle.parts) {
    const fileName = `export-${day(now)}-part-${part.part}-of-${bundle.parts.length}.zip`;
    // One transaction a part: a later failure leaves rows the sweep finds, never a bare object.
    const saved = await withScope(db, actor, (s) =>
      storeDocument(
        delegated(s, ['documents.document.upload', 'documents.sensitive.read', EXPORT_FILE_ACCESS]),
        {
          typeKey: EXPORT_DOCUMENT_TYPE,
          ownerEntityType: EXPORT_OWNER_TYPE,
          ownerEntityId: row.id,
          title: `Records export, part ${part.part} of ${bundle.parts.length}`,
          fileName,
          mediaType: 'application/zip',
          bytes: part.bytes,
          source: 'generated',
        },
        deps,
      ),
    );
    stored.push({
      documentId: saved.document.id,
      fileName,
      sha256: saved.version.sha256,
      sizeBytes: saved.version.sizeBytes,
    });
  }
  await withScope(db, actor, async (s) => {
    const recorded = await s.tx
      .update(vaultExports)
      .set({
        status: 'ready',
        readyAt: now,
        expiresAt: new Date(now.getTime() + EXPORT_KEEP_DAYS * 86_400_000),
        errorCode: null,
        parts: stored,
        manifest: {
          files: bundle.entries,
          omitted: gathered.omitted,
          signatures: gathered.signatures,
          rights: rightsOf(actor),
        },
      })
      .where(stillMine(row.id, now))
      .returning({ id: vaultExports.id });
    if (recorded.length === 0) throw new Superseded();
    await s.audit({
      action: 'vault.export.build',
      entityType: EXPORT_ENTITY,
      entityId: row.id,
      metadata: {
        identifiers: row.inFull ? 'in full' : 'masked',
        omitted: gathered.omitted,
        parts: stored.map((part) => part.sha256),
        files: bundle.entries.map((entry) => ({
          path: entry.path,
          sha256: entry.sha256,
          documentId: entry.documentId,
          part: entry.part,
        })),
      },
    });
  });
}

const auditStatus = (
  db: Database,
  orgId: string,
  exportId: string,
  action: string,
  metadata: Record<string, string>,
) =>
  withScope(db, systemActor(orgId), async (s) => {
    await s.audit({ action, entityType: EXPORT_ENTITY, entityId: exportId, metadata });
  });

/** The worker's pass: closes what has expired, removes its files, makes what is approved. */
export async function runVaultSweep(
  db: Database,
  options: { deps?: VaultSweepDeps; now?: Date } = {},
): Promise<VaultSweepResult> {
  const deps = options.deps ?? {};
  const now = options.now ?? new Date();
  const result: VaultSweepResult = { made: 0, failed: 0, expired: 0 };
  const old = await db
    .update(vaultExports)
    .set({ status: 'expired' })
    .where(and(eq(vaultExports.status, 'ready'), lte(vaultExports.expiresAt, now)))
    .returning({ id: vaultExports.id, orgId: vaultExports.orgId });
  result.expired = old.length;
  for (const gone of old) {
    await auditStatus(db, gone.orgId, gone.id, 'vault.export.expired', {});
  }
  // A worker that stopped half way leaves a claim behind: it is taken again.
  await db
    .update(vaultExports)
    .set({ status: 'approved' })
    .where(
      and(
        eq(vaultExports.status, 'running'),
        lt(vaultExports.claimedAt, new Date(now.getTime() - STALE_CLAIM_MS)),
      ),
    );
  await removeLeftFiles(db, deps, result);
  const waiting = await db
    .select({ row: vaultExports })
    .from(vaultExports)
    .innerJoin(orgs, eq(orgs.id, vaultExports.orgId))
    .where(eq(vaultExports.status, 'approved'))
    .orderBy(asc(vaultExports.decidedAt))
    .limit(5);
  for (const { row } of waiting) {
    const claimed = await db
      .update(vaultExports)
      .set({ status: 'running', claimedAt: now })
      .where(and(eq(vaultExports.id, row.id), eq(vaultExports.status, 'approved')))
      .returning({ id: vaultExports.id });
    if (claimed.length === 0) continue;
    try {
      await make(db, row, deps, now);
      result.made += 1;
    } catch (error) {
      if (error instanceof Superseded) continue;
      const errorCode = error instanceof DomainError ? error.code : 'errors.vault.failed';
      await db
        .update(vaultExports)
        .set({ status: 'failed', errorCode })
        .where(stillMine(row.id, now));
      await auditStatus(db, row.orgId, row.id, 'vault.export.failed', { errorCode });
      result.failed += 1;
    }
  }
  return result;
}
