import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or } from '@solarhr/db/orm';
import {
  departments,
  documentUploadIntents,
  documents as documentsTable,
  learningCertificationTypes,
  learningPersonCertifications,
  learningPersonSkills,
  learningRequirements,
  learningSkills,
  locations,
  people,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ScopedSession,
  ValidationError,
  getFieldCipher,
} from '@solarhr/core';
import {
  completeUpload,
  requestUpload,
  storeDocument,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { AUDIT, CERTIFICATE_DOCUMENT_TYPE, CERTIFICATION_OWNER, PATHS } from './constants';
import {
  audit,
  inScope,
  lineOfActor,
  orgToday,
  originalFile,
  ownPersonOrNull,
  peopleInScope,
  personNames,
  requireInScope,
  requireOwnOrInScope,
  requirePermission,
  seatedPeople,
  send,
  trustedSession,
} from './context';
import { readSettings } from './catalogue';
import { learningEvents } from './events';
import { learningPermissions as p } from './permissions';
import { certificateState, daysBetween, olderCertificate, type CertificateState } from './pure';

export type RecordStatus = 'proposed' | 'confirmed' | 'rejected' | 'superseded' | 'withdrawn';

export interface SkillRecord {
  id: string;
  personId: string;
  skillId: string;
  name: string;
  category: string;
  level: number;
  levelName: string;
  status: RecordStatus;
  note: string;
  decisionNote: string;
  canDecide: boolean;
  canWithdraw: boolean;
}

export interface CertificationRecord {
  id: string;
  personId: string;
  certificationTypeId: string;
  name: string;
  safetyCritical: boolean;
  requiresDocument: boolean;
  issuer: string;
  certificateNumber: string;
  issuedOn: string;
  expiresOn: string | null;
  state: CertificateState;
  daysLeft: number | null;
  /** `corrected`: it was confirmed and a correction has replaced it. */
  status: RecordStatus | 'corrected';
  hasDocument: boolean;
  /** The file in hand, so a confirmation is of what was looked at. */
  documentId: string | null;
  decisionNote: string;
  canDecide: boolean;
  canWithdraw: boolean;
  canUpload: boolean;
  /** A confirmed one the viewer may put right. */
  canCorrect: boolean;
}

/** The days before expiry from which a certificate reads as "expiring": the earliest reminder. */
export async function warnDays(s: ScopedSession): Promise<number> {
  const settings = await readSettings(s);
  return settings ? Math.max(0, ...settings.certReminderDays) : 0;
}

interface Viewer {
  userId: string | null;
  ownPersonId: string | null;
  confirmable: Map<string, string>;
}

async function viewer(s: ScopedSession): Promise<Viewer> {
  const own = await ownPersonOrNull(s);
  return {
    userId: s.actor.userId ?? null,
    ownPersonId: own?.personId ?? null,
    confirmable: await peopleInScope(s, p['learning.record.confirm']),
  };
}

/** Anyone who may confirm over the person may, except the person themself. */
const decidable = (v: Viewer, row: { status: string; personId: string }) =>
  row.status === 'proposed' && row.personId !== v.ownPersonId && v.confirmable.has(row.personId);

async function skillRecords(
  s: ScopedSession,
  personIds: readonly string[],
  statuses: readonly RecordStatus[],
): Promise<SkillRecord[]> {
  if (personIds.length === 0) return [];
  const rows = await s.tx
    .select({
      row: learningPersonSkills,
      name: learningSkills.name,
      category: learningSkills.category,
    })
    .from(learningPersonSkills)
    .innerJoin(learningSkills, eq(learningSkills.id, learningPersonSkills.skillId))
    .where(
      and(
        eq(learningPersonSkills.orgId, s.actor.orgId),
        inArray(learningPersonSkills.personId, [...personIds]),
        inArray(learningPersonSkills.status, [...statuses]),
      ),
    )
    .orderBy(asc(learningSkills.name), desc(learningPersonSkills.createdAt));
  const settings = await readSettings(s);
  const v = await viewer(s);
  return rows.map(({ row, name, category }) => ({
    id: row.id,
    personId: row.personId,
    skillId: row.skillId,
    name,
    category,
    level: row.level,
    levelName: settings?.skillLevels[row.level - 1] ?? String(row.level),
    status: row.status as RecordStatus,
    note: row.note,
    decisionNote: row.decisionNote,
    canDecide: decidable(v, row),
    canWithdraw: row.status === 'proposed' && row.proposedBy === v.userId,
  }));
}

async function certificationRecords(
  s: ScopedSession,
  personIds: readonly string[],
  statuses: readonly RecordStatus[],
): Promise<CertificationRecord[]> {
  if (personIds.length === 0) return [];
  const rows = await s.tx
    .select({ row: learningPersonCertifications, type: learningCertificationTypes })
    .from(learningPersonCertifications)
    .innerJoin(
      learningCertificationTypes,
      eq(learningCertificationTypes.id, learningPersonCertifications.certificationTypeId),
    )
    .where(
      and(
        eq(learningPersonCertifications.orgId, s.actor.orgId),
        inArray(learningPersonCertifications.personId, [...personIds]),
        inArray(learningPersonCertifications.status, [...statuses]),
      ),
    )
    .orderBy(asc(learningCertificationTypes.name), desc(learningPersonCertifications.createdAt));
  const today = await orgToday(s);
  const warn = await warnDays(s);
  const v = await viewer(s);
  // A proposal the person took back is gone; a confirmed one only leaves that way by a correction.
  const shown = rows.filter(({ row }) => row.status !== 'withdrawn' || row.decidedBy !== null);
  return shown.map(({ row, type }) => ({
    id: row.id,
    personId: row.personId,
    certificationTypeId: row.certificationTypeId,
    name: type.name,
    safetyCritical: type.safetyCritical,
    requiresDocument: type.requiresDocument,
    issuer: row.issuer,
    certificateNumber: row.certificateNumber,
    issuedOn: row.issuedOn,
    expiresOn: row.expiresOn,
    state: certificateState(row.expiresOn, today, warn),
    daysLeft: row.expiresOn ? daysBetween(today, row.expiresOn) : null,
    status: row.status === 'withdrawn' ? ('corrected' as const) : (row.status as RecordStatus),
    hasDocument: row.documentId !== null,
    documentId: row.documentId,
    decisionNote: row.decisionNote,
    canDecide: decidable(v, row),
    canWithdraw: row.status === 'proposed' && row.proposedBy === v.userId,
    canUpload:
      row.status === 'proposed' && (row.proposedBy === v.userId || row.personId === v.ownPersonId),
    canCorrect:
      row.status === 'confirmed' &&
      row.personId !== v.ownPersonId &&
      v.confirmable.has(row.personId),
  }));
}

export interface PersonLearningRecord {
  personId: string;
  personName: string;
  own: boolean;
  skills: SkillRecord[];
  certifications: CertificationRecord[];
  canPropose: boolean;
}

/** One person's skills and certificates: their own, or somebody in the viewer's scope. */
export async function personRecord(
  s: ScopedSession,
  personId: string,
): Promise<PersonLearningRecord> {
  const { own } = await requireOwnOrInScope(s, personId, p['learning.record.read']);
  const names = await personNames(s, [personId]);
  const statuses: RecordStatus[] = ['proposed', 'confirmed', 'rejected'];
  return {
    personId,
    personName: names.get(personId) ?? '',
    own,
    skills: await skillRecords(s, [personId], statuses),
    certifications: await certificationRecords(s, [personId], [...statuses, 'withdrawn']),
    canPropose: own || (await inScope(s, personId, p['learning.record.confirm'])),
  };
}

/**
 * Who may write a record for a person: the person themself (it then waits for a confirmer), or
 * somebody who may confirm for them, HR or their manager (they are then the second person and it is
 * confirmed at once). True when it is the person's own.
 */
async function mayRecordFor(s: ScopedSession, personId: string): Promise<boolean> {
  const own = await ownPersonOrNull(s);
  if (own?.personId === personId) {
    requirePermission(s, p['learning.self.use']);
    return true;
  }
  if (!(await inScope(s, personId, p['learning.record.confirm']))) throw new NotFoundError();
  return false;
}

export interface SkillProposal {
  personId: string;
  skillId: string;
  level: number;
  note: string;
}

export async function proposeSkill(
  s: ScopedSession,
  input: SkillProposal,
): Promise<{ id: string }> {
  const own = await mayRecordFor(s, input.personId);
  const [skill] = await s.tx
    .select()
    .from(learningSkills)
    .where(and(eq(learningSkills.orgId, s.actor.orgId), eq(learningSkills.id, input.skillId)));
  if (!skill?.active) throw new ValidationError('errors.learning.notInCatalogue');
  const settings = await readSettings(s);
  if (
    !Number.isInteger(input.level) ||
    input.level < 1 ||
    input.level > (settings?.skillLevels.length ?? 0)
  ) {
    throw new ValidationError('errors.learning.badLevel');
  }
  const [waiting] = await s.tx
    .select({ id: learningPersonSkills.id })
    .from(learningPersonSkills)
    .where(
      and(
        eq(learningPersonSkills.orgId, s.actor.orgId),
        eq(learningPersonSkills.personId, input.personId),
        eq(learningPersonSkills.skillId, input.skillId),
        eq(learningPersonSkills.status, 'proposed'),
      ),
    );
  if (waiting) throw new ConflictError('errors.learning.alreadyWaiting');
  const [row] = await s.tx
    .insert(learningPersonSkills)
    .values({
      orgId: s.actor.orgId,
      ...input,
      note: input.note.trim(),
      proposedBy: s.actor.userId!,
    })
    .returning({ id: learningPersonSkills.id });
  await audit(s, 'propose', AUDIT.personSkill, row!.id, {
    personId: input.personId,
    skillId: input.skillId,
    level: input.level,
  });
  if (!own) await confirmRecorded(s, 'skill', row!.id);
  return row!;
}

export interface CertificationProposal {
  personId: string;
  certificationTypeId: string;
  issuer: string;
  certificateNumber: string;
  issuedOn: string;
  expiresOn: string | null;
}

/** What a certificate must say, for a new record and for a correction. Returns the issuer. */
async function checkCertificate(
  s: ScopedSession,
  input: { issuer: string; issuedOn: string; expiresOn: string | null },
  validityMonths: number | null,
): Promise<string> {
  const issuer = input.issuer.trim();
  if (!issuer) throw new ValidationError('errors.learning.issuerRequired');
  const today = await orgToday(s);
  if (input.issuedOn > today || (input.expiresOn && input.expiresOn < input.issuedOn)) {
    throw new ValidationError('errors.learning.badDates');
  }
  if (validityMonths !== null && !input.expiresOn) {
    throw new ValidationError('errors.learning.expiryRequired');
  }
  return issuer;
}

export async function proposeCertification(
  s: ScopedSession,
  input: CertificationProposal,
): Promise<{ id: string }> {
  const own = await mayRecordFor(s, input.personId);
  const [type] = await s.tx
    .select()
    .from(learningCertificationTypes)
    .where(
      and(
        eq(learningCertificationTypes.orgId, s.actor.orgId),
        eq(learningCertificationTypes.id, input.certificationTypeId),
      ),
    );
  if (!type?.active) throw new ValidationError('errors.learning.notInCatalogue');
  const issuer = await checkCertificate(s, input, type.validityMonths);
  const [waiting] = await s.tx
    .select({ id: learningPersonCertifications.id })
    .from(learningPersonCertifications)
    .where(
      and(
        eq(learningPersonCertifications.orgId, s.actor.orgId),
        eq(learningPersonCertifications.personId, input.personId),
        eq(learningPersonCertifications.certificationTypeId, input.certificationTypeId),
        eq(learningPersonCertifications.status, 'proposed'),
      ),
    );
  if (waiting) throw new ConflictError('errors.learning.alreadyWaiting');
  const [row] = await s.tx
    .insert(learningPersonCertifications)
    .values({
      orgId: s.actor.orgId,
      ...input,
      issuer,
      certificateNumber: input.certificateNumber.trim(),
      proposedBy: s.actor.userId!,
    })
    .returning({ id: learningPersonCertifications.id });
  await audit(s, 'propose', AUDIT.personCertification, row!.id, {
    personId: input.personId,
    certificationTypeId: input.certificationTypeId,
    issuedOn: input.issuedOn,
    expiresOn: input.expiresOn,
  });
  // With nothing to attach it counts at once; otherwise when the recorder adds the file.
  if (!own && !type.requiresDocument) await confirmRecorded(s, 'certification', row!.id);
  return row!;
}

async function findCertification(s: ScopedSession, id: string) {
  const [row] = await s.tx
    .select()
    .from(learningPersonCertifications)
    .where(
      and(
        eq(learningPersonCertifications.orgId, s.actor.orgId),
        eq(learningPersonCertifications.id, id),
      ),
    );
  if (!row) throw new NotFoundError();
  return row;
}

/** Only the person or whoever proposed it attaches the certificate, and only while it waits. */
async function ownUpload(s: ScopedSession, id: string) {
  const row = await findCertification(s, id);
  const own = await ownPersonOrNull(s);
  if (row.proposedBy !== s.actor.userId && row.personId !== own?.personId) {
    throw new NotFoundError();
  }
  if (row.status !== 'proposed') throw new ConflictError('errors.learning.alreadyDecided');
  return row;
}

/**
 * The caller, able to file the one document checked above: a manager records a certificate for
 * their report but holds the document permission only for their own. Only ever used after
 * `ownUpload` (the record's subject or whoever recorded it).
 */
const filer = (s: ScopedSession): ScopedSession =>
  new ScopedSession(
    s.tx,
    {
      ...s.actor,
      grants: [
        ...s.actor.grants,
        {
          permission: 'documents.document.upload',
          scopeType: 'all',
          scopeRef: null,
          departmentIds: [],
          roleKey: 'learning.certificate',
        },
      ],
    },
    getFieldCipher(),
  );

/** A certificate somebody else recorded counts as soon as its file is there. */
async function confirmIfRecorded(
  s: ScopedSession,
  row: { id: string; personId: string; proposedBy: string },
): Promise<void> {
  const own = await ownPersonOrNull(s);
  if (row.proposedBy !== s.actor.userId || row.personId === own?.personId) return;
  if (!(await inScope(s, row.personId, p['learning.record.confirm']))) return;
  await confirmRecorded(s, 'certification', row.id);
}

export interface FileInput {
  fileName: string;
  mediaType: string;
  sizeBytes: number;
}

export async function requestCertificateUpload(
  s: ScopedSession,
  certificationId: string,
  file: FileInput,
  deps: DocumentDeps = {},
) {
  const row = await ownUpload(s, certificationId);
  const today = await orgToday(s);
  const seat = (await seatedPeople(s, today)).get(row.personId);
  const [type] = await s.tx
    .select({ name: learningCertificationTypes.name })
    .from(learningCertificationTypes)
    .where(eq(learningCertificationTypes.id, row.certificationTypeId));
  return requestUpload(
    filer(s),
    {
      typeKey: CERTIFICATE_DOCUMENT_TYPE,
      ownerEntityType: CERTIFICATION_OWNER,
      ownerEntityId: row.id,
      // The person is the subject, so their own and their team's scopes apply to the file.
      subjectUserId: row.personId,
      legalEntityId: seat?.legalEntityId ?? null,
      departmentId: seat?.departmentId ?? null,
      title: type?.name ?? 'Certificate',
      fileName: file.fileName,
      mediaType: file.mediaType,
      sizeBytes: file.sizeBytes,
      expiresOn: null,
    },
    deps,
  );
}

export async function completeCertificateUpload(
  s: ScopedSession,
  certificationId: string,
  intentId: string,
  deps: DocumentDeps = {},
): Promise<{ documentId: string }> {
  const row = await ownUpload(s, certificationId);
  const [intent] = await s.tx
    .select({
      ownerId: documentUploadIntents.ownerEntityId,
      ownerType: documentUploadIntents.ownerEntityType,
    })
    .from(documentUploadIntents)
    .where(
      and(eq(documentUploadIntents.orgId, s.actor.orgId), eq(documentUploadIntents.id, intentId)),
    );
  if (!intent || intent.ownerId !== row.id || intent.ownerType !== CERTIFICATION_OWNER) {
    throw new NotFoundError();
  }
  const result = await completeUpload(filer(s), intentId, deps);
  if (result.status === 'rejected') throw new ValidationError(result.code);
  await s.tx
    .update(learningPersonCertifications)
    .set({ documentId: result.document.id })
    .where(eq(learningPersonCertifications.id, row.id));
  await audit(s, 'attach', AUDIT.personCertification, row.id, { documentId: result.document.id });
  await confirmIfRecorded(s, row);
  return { documentId: result.document.id };
}

/**
 * Files a certificate from bytes already in hand (server code such as the demo story; the screens
 * upload through `requestCertificateUpload`). The same rules apply.
 */
export async function storeCertificateFile(
  s: ScopedSession,
  certificationId: string,
  file: { fileName: string; mediaType: string; bytes: Uint8Array },
  deps: DocumentDeps = {},
): Promise<{ documentId: string }> {
  const row = await ownUpload(s, certificationId);
  const seat = (await seatedPeople(s, await orgToday(s))).get(row.personId);
  const [type] = await s.tx
    .select({ name: learningCertificationTypes.name })
    .from(learningCertificationTypes)
    .where(eq(learningCertificationTypes.id, row.certificationTypeId));
  const { document } = await storeDocument(
    filer(s),
    {
      // The person's own certificate (the screens' upload path stores the same file as an upload).
      source: 'upload',
      typeKey: CERTIFICATE_DOCUMENT_TYPE,
      ownerEntityType: CERTIFICATION_OWNER,
      ownerEntityId: row.id,
      subjectUserId: row.personId,
      legalEntityId: seat?.legalEntityId ?? null,
      departmentId: seat?.departmentId ?? null,
      title: type?.name ?? 'Certificate',
      fileName: file.fileName,
      mediaType: file.mediaType,
      bytes: file.bytes,
    },
    deps,
  );
  await s.tx
    .update(learningPersonCertifications)
    .set({ documentId: document.id })
    .where(eq(learningPersonCertifications.id, row.id));
  await audit(s, 'attach', AUDIT.personCertification, row.id, { documentId: document.id });
  await confirmIfRecorded(s, row);
  return { documentId: document.id };
}

/** A short-lived link to the certificate, for the person, their manager and HR. */
export async function certificateDownload(
  s: ScopedSession,
  certificationId: string,
  deps: DocumentDeps = {},
) {
  const row = await findCertification(s, certificationId);
  await requireOwnOrInScope(s, row.personId, p['learning.record.read']);
  if (!row.documentId) throw new NotFoundError();
  const [file] = await s.tx
    .select({ owner: documentsTable.ownerEntityId })
    .from(documentsTable)
    .where(
      and(
        eq(documentsTable.orgId, s.actor.orgId),
        eq(documentsTable.id, row.documentId),
        eq(documentsTable.ownerEntityType, CERTIFICATION_OWNER),
      ),
    );
  if (!file?.owner) throw new NotFoundError();
  // Filed for this record, or for the one of the same person that a correction replaced.
  const filedFor = await findCertification(s, file.owner);
  if (filedFor.personId !== row.personId) throw new NotFoundError();
  await audit(s, 'download', AUDIT.personCertification, row.id, { documentId: row.documentId });
  return originalFile(trustedSession(s), row.documentId, deps);
}

export type RecordKind = 'skill' | 'certification';

export async function withdrawRecord(
  s: ScopedSession,
  kind: RecordKind,
  id: string,
): Promise<void> {
  requirePermission(s, p['learning.self.use']);
  const userId = s.actor.userId!;
  const rows =
    kind === 'skill'
      ? await s.tx
          .update(learningPersonSkills)
          .set({ status: 'withdrawn' })
          .where(
            and(
              eq(learningPersonSkills.orgId, s.actor.orgId),
              eq(learningPersonSkills.id, id),
              eq(learningPersonSkills.status, 'proposed'),
              eq(learningPersonSkills.proposedBy, userId),
            ),
          )
          .returning({ id: learningPersonSkills.id })
      : await s.tx
          .update(learningPersonCertifications)
          .set({ status: 'withdrawn' })
          .where(
            and(
              eq(learningPersonCertifications.orgId, s.actor.orgId),
              eq(learningPersonCertifications.id, id),
              eq(learningPersonCertifications.status, 'proposed'),
              eq(learningPersonCertifications.proposedBy, userId),
            ),
          )
          .returning({ id: learningPersonCertifications.id });
  if (rows.length === 0) throw new NotFoundError();
  await audit(s, 'withdraw', kind === 'skill' ? AUDIT.personSkill : AUDIT.personCertification, id);
}

export interface Decision {
  kind: RecordKind;
  id: string;
  confirm: boolean;
  note: string;
  /** For a certificate: the file the confirmer looked at (left out by server code). */
  documentId?: string | null | undefined;
}

/** Refuses the person themself, anyone who does not reach them, and anything already answered. */
async function checkDecision(
  s: ScopedSession,
  input: Decision,
  row: { personId: string; status: string },
): Promise<void> {
  await requireInScope(s, row.personId, p['learning.record.confirm']);
  if (row.status !== 'proposed') throw new ConflictError('errors.learning.alreadyDecided');
  const own = await ownPersonOrNull(s);
  // Nobody confirms their own, HR included.
  if (row.personId === own?.personId) throw new AccessDeniedError('errors.learning.ownRecord');
  if (!input.confirm && !input.note.trim()) {
    throw new ValidationError('errors.learning.reasonRequired');
  }
}

/** `older`: confirmed as true, but not the current one, so it goes straight to history. */
const decisionValues = (s: ScopedSession, input: Decision, older = false) => ({
  status: !input.confirm ? 'rejected' : older ? 'superseded' : 'confirmed',
  decidedBy: s.actor.userId!,
  decidedAt: new Date(),
  decisionNote: input.note.trim(),
});

async function decideSkill(s: ScopedSession, input: Decision) {
  const [row] = await s.tx
    .select()
    .from(learningPersonSkills)
    .where(
      and(eq(learningPersonSkills.orgId, s.actor.orgId), eq(learningPersonSkills.id, input.id)),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  await checkDecision(s, input, row);
  const [skill] = await s.tx
    .select({ name: learningSkills.name })
    .from(learningSkills)
    .where(eq(learningSkills.id, row.skillId));
  const [current] = await s.tx
    .select({ createdAt: learningPersonSkills.createdAt })
    .from(learningPersonSkills)
    .where(
      and(
        eq(learningPersonSkills.orgId, s.actor.orgId),
        eq(learningPersonSkills.personId, row.personId),
        eq(learningPersonSkills.skillId, row.skillId),
        eq(learningPersonSkills.status, 'confirmed'),
      ),
    );
  // A proposal that waited while a newer level was recorded does not put the old one back.
  const older = current !== undefined && row.createdAt < current.createdAt;
  if (input.confirm && !older) {
    const replaced = await s.tx
      .update(learningPersonSkills)
      .set({ status: 'superseded' })
      .where(
        and(
          eq(learningPersonSkills.orgId, s.actor.orgId),
          eq(learningPersonSkills.personId, row.personId),
          eq(learningPersonSkills.skillId, row.skillId),
          eq(learningPersonSkills.status, 'confirmed'),
        ),
      )
      .returning({ id: learningPersonSkills.id });
    for (const old of replaced) {
      await audit(s, 'supersede', AUDIT.personSkill, old.id, { by: row.id });
    }
  }
  await s.tx
    .update(learningPersonSkills)
    .set(decisionValues(s, input, older))
    .where(eq(learningPersonSkills.id, row.id));
  return { personId: row.personId, item: skill?.name ?? '', older };
}

async function decideCertification(s: ScopedSession, input: Decision) {
  const [row] = await s.tx
    .select()
    .from(learningPersonCertifications)
    .where(
      and(
        eq(learningPersonCertifications.orgId, s.actor.orgId),
        eq(learningPersonCertifications.id, input.id),
      ),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  await checkDecision(s, input, row);
  const [type] = await s.tx
    .select()
    .from(learningCertificationTypes)
    .where(eq(learningCertificationTypes.id, row.certificationTypeId));
  if (input.confirm) {
    if (type?.requiresDocument && !row.documentId) {
      throw new ValidationError('errors.learning.documentRequired');
    }
    // The person may swap the file while it waits: only the one looked at is confirmed.
    if (input.documentId !== undefined && input.documentId !== row.documentId) {
      throw new ConflictError('errors.learning.fileChanged');
    }
  }
  const [current] = await s.tx
    .select({
      issuedOn: learningPersonCertifications.issuedOn,
      expiresOn: learningPersonCertifications.expiresOn,
    })
    .from(learningPersonCertifications)
    .where(
      and(
        eq(learningPersonCertifications.orgId, s.actor.orgId),
        eq(learningPersonCertifications.personId, row.personId),
        eq(learningPersonCertifications.certificationTypeId, row.certificationTypeId),
        eq(learningPersonCertifications.status, 'confirmed'),
      ),
    );
  // An older certificate filed later is kept as history; the newer one stays the current one.
  const older = current !== undefined && olderCertificate(row, current);
  if (input.confirm && !older) {
    const replaced = await s.tx
      .update(learningPersonCertifications)
      .set({ status: 'superseded' })
      .where(
        and(
          eq(learningPersonCertifications.orgId, s.actor.orgId),
          eq(learningPersonCertifications.personId, row.personId),
          eq(learningPersonCertifications.certificationTypeId, row.certificationTypeId),
          eq(learningPersonCertifications.status, 'confirmed'),
        ),
      )
      .returning({ id: learningPersonCertifications.id });
    for (const old of replaced) {
      await audit(s, 'supersede', AUDIT.personCertification, old.id, { by: row.id });
    }
  }
  await s.tx
    .update(learningPersonCertifications)
    .set(decisionValues(s, input, older))
    .where(eq(learningPersonCertifications.id, row.id));
  return { personId: row.personId, item: type?.name ?? '', older };
}

/** Applies a confirmation or refusal, writes its audit entry and tells the person. */
async function applyDecision(
  s: ScopedSession,
  input: Decision,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  const decided =
    input.kind === 'skill' ? await decideSkill(s, input) : await decideCertification(s, input);
  await audit(
    s,
    input.confirm ? 'confirm' : 'reject',
    input.kind === 'skill' ? AUDIT.personSkill : AUDIT.personCertification,
    input.id,
    { personId: decided.personId, ...metadata },
  );
  const outcome = !input.confirm
    ? 'not confirmed'
    : decided.older
      ? 'confirmed as an older record'
      : 'confirmed';
  await tellPerson(s, decided.personId, decided.item, outcome);
}

async function tellPerson(
  s: ScopedSession,
  personId: string,
  item: string,
  outcome: string,
): Promise<void> {
  const [person] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(eq(people.id, personId));
  if (!person?.userId) return;
  await send(s, {
    event: learningEvents.decided,
    recipients: [person.userId],
    vars: { item, outcome },
    link: { path: PATHS.mine },
  });
}

/** What HR or a manager recorded for somebody else: they are the second person. */
async function confirmRecorded(s: ScopedSession, kind: RecordKind, id: string): Promise<void> {
  await applyDecision(s, { kind, id, confirm: true, note: '' }, { recordedForAnother: true });
}

/**
 * The answer to a record that waits (what a person proposed for themself). Never by the person it
 * is about. A confirmed record replaces the person's earlier confirmed one of the same skill or type.
 */
export async function decideRecord(s: ScopedSession, input: Decision): Promise<void> {
  requirePermission(s, p['learning.record.confirm']);
  await applyDecision(s, input);
}

export interface Correction {
  id: string;
  issuer: string;
  certificateNumber: string;
  issuedOn: string;
  expiresOn: string | null;
  reason: string;
}

/**
 * Puts a confirmed certificate right: the new record replaces the one it names whatever the dates
 * say, keeps its file, and is confirmed by whoever makes it. Never by the person it is about.
 */
export async function correctCertification(
  s: ScopedSession,
  input: Correction,
): Promise<{ id: string }> {
  requirePermission(s, p['learning.record.confirm']);
  const [row] = await s.tx
    .select()
    .from(learningPersonCertifications)
    .where(
      and(
        eq(learningPersonCertifications.orgId, s.actor.orgId),
        eq(learningPersonCertifications.id, input.id),
      ),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  await requireInScope(s, row.personId, p['learning.record.confirm']);
  const own = await ownPersonOrNull(s);
  if (row.personId === own?.personId) throw new AccessDeniedError('errors.learning.ownRecord');
  if (row.status !== 'confirmed') throw new ConflictError('errors.learning.cannotCorrect');
  const reason = input.reason.trim();
  if (!reason) throw new ValidationError('errors.learning.reasonRequired');
  const [type] = await s.tx
    .select()
    .from(learningCertificationTypes)
    .where(eq(learningCertificationTypes.id, row.certificationTypeId));
  const issuer = await checkCertificate(s, input, type!.validityMonths);
  if (type!.requiresDocument && !row.documentId) {
    throw new ValidationError('errors.learning.documentRequired');
  }
  await s.tx
    .update(learningPersonCertifications)
    .set({ status: 'withdrawn' })
    .where(eq(learningPersonCertifications.id, row.id));
  const [made] = await s.tx
    .insert(learningPersonCertifications)
    .values({
      orgId: s.actor.orgId,
      personId: row.personId,
      certificationTypeId: row.certificationTypeId,
      issuer,
      certificateNumber: input.certificateNumber.trim(),
      issuedOn: input.issuedOn,
      expiresOn: input.expiresOn,
      documentId: row.documentId,
      status: 'confirmed',
      proposedBy: s.actor.userId!,
      decidedBy: s.actor.userId!,
      decidedAt: new Date(),
      decisionNote: reason,
    })
    .returning({ id: learningPersonCertifications.id });
  await audit(s, 'corrected', AUDIT.personCertification, row.id, {
    personId: row.personId,
    by: made!.id,
  });
  await audit(s, 'correct', AUDIT.personCertification, made!.id, {
    personId: row.personId,
    corrects: row.id,
    reason,
    issuedOn: input.issuedOn,
    expiresOn: input.expiresOn,
  });
  await tellPerson(s, row.personId, type!.name, 'corrected');
  return made!;
}

export interface Proposals {
  skills: (SkillRecord & { personName: string })[];
  certifications: (CertificationRecord & { personName: string })[];
}

/** Proposals the viewer may answer. */
export async function listProposals(s: ScopedSession): Promise<Proposals> {
  requirePermission(s, p['learning.record.confirm']);
  const reach = await peopleInScope(s, p['learning.record.confirm']);
  const ids = [...reach.keys()];
  const named = <T extends { personId: string; canDecide: boolean }>(rows: T[]) =>
    rows.filter((r) => r.canDecide).map((r) => ({ ...r, personName: reach.get(r.personId) ?? '' }));
  return {
    skills: named(await skillRecords(s, ids, ['proposed'])),
    certifications: named(await certificationRecords(s, ids, ['proposed'])),
  };
}

export interface ExpiryRow {
  personId: string;
  personName: string;
  certification: string;
  safetyCritical: boolean;
  expiresOn: string | null;
  state: CertificateState | 'missing';
  daysLeft: number | null;
  department: string;
  site: string;
  /** The seat asks for this certificate. */
  required: boolean;
  inTeam: boolean;
}

export interface ExpiryList {
  rows: ExpiryRow[];
  sites: string[];
  today: string;
  warnDays: number;
}

/**
 * Who holds an expired or soon-to-expire certificate, and who holds a seat that asks for one they do
 * not validly hold. For the people in the viewer's scope; each row says whether they are in the
 * viewer's own reporting line and at which site they work.
 */
export async function expiryList(s: ScopedSession): Promise<ExpiryList> {
  requirePermission(s, p['learning.record.read']);
  const reach = await peopleInScope(s, p['learning.record.read']);
  const own = await ownPersonOrNull(s);
  if (own) reach.delete(own.personId);
  const today = await orgToday(s);
  const warn = await warnDays(s);
  const seats = await seatedPeople(s, today);
  const line = await lineOfActor(s);
  const depts = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, s.actor.orgId));
  const places = await s.tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(eq(locations.orgId, s.actor.orgId));
  const deptName = new Map(depts.map((d) => [d.id, d.name]));
  const siteName = new Map(places.map((d) => [d.id, d.name]));
  const types = await s.tx
    .select()
    .from(learningCertificationTypes)
    .where(eq(learningCertificationTypes.orgId, s.actor.orgId));
  const typeById = new Map(types.map((t) => [t.id, t]));
  const held = await s.tx
    .select()
    .from(learningPersonCertifications)
    .where(
      and(
        eq(learningPersonCertifications.orgId, s.actor.orgId),
        eq(learningPersonCertifications.status, 'confirmed'),
      ),
    );
  const required = await s.tx
    .select()
    .from(learningRequirements)
    .where(
      and(
        eq(learningRequirements.orgId, s.actor.orgId),
        lte(learningRequirements.effectiveFrom, today),
        or(isNull(learningRequirements.effectiveTo), gte(learningRequirements.effectiveTo, today)),
        isNotNull(learningRequirements.certificationTypeId),
      ),
    );

  const rows: ExpiryRow[] = [];
  for (const [personId, personName] of reach) {
    const seat = seats.get(personId);
    if (!seat) continue;
    const mine = held.filter((c) => c.personId === personId);
    const asked = new Set(
      required.filter((r) => r.positionId === seat.positionId).map((r) => r.certificationTypeId!),
    );
    const wanted = new Set([...asked, ...mine.map((c) => c.certificationTypeId)]);
    for (const typeId of wanted) {
      const type = typeById.get(typeId);
      if (!type) continue;
      const record = mine.find((c) => c.certificationTypeId === typeId);
      const state = record ? certificateState(record.expiresOn, today, warn) : 'missing';
      if (state === 'valid') continue;
      rows.push({
        personId,
        personName,
        certification: type.name,
        safetyCritical: type.safetyCritical,
        expiresOn: record?.expiresOn ?? null,
        state,
        daysLeft: record?.expiresOn ? daysBetween(today, record.expiresOn) : null,
        department: deptName.get(seat.departmentId) ?? '',
        site: (seat.locationId && siteName.get(seat.locationId)) || '',
        required: asked.has(typeId),
        inTeam: line.has(personId),
      });
    }
  }
  const rank = { missing: 0, expired: 1, expiring: 2, valid: 3 };
  rows.sort(
    (a, b) =>
      rank[a.state] - rank[b.state] ||
      (a.expiresOn ?? '').localeCompare(b.expiresOn ?? '') ||
      a.personName.localeCompare(b.personName),
  );
  return {
    rows,
    sites: [...new Set(rows.map((r) => r.site).filter(Boolean))].sort(),
    today,
    warnDays: warn,
  };
}
