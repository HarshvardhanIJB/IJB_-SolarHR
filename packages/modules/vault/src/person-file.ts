import { NotFoundError, type ScopedSession } from '@solarhr/core';
import type { DocumentDeps } from '@solarhr/core/documents';
import { buildEvidencePdf } from '@solarhr/core/esign';
import { and, asc, eq, ilike } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import { personCondition } from '@solarhr/module-people';
import { activeChecklist } from './checklist';
import { collect, type HeldDocument } from './collect';
import { checkFile, gapsIn, recordsOf, type CheckLine } from './completeness';
import { FILE_AUDIT, FILE_GROUPS, type EmploymentKind, type FileGroup } from './constants';
import { orgToday, seatsOf } from './context';
import { evidenceOf } from './evidence';
import { groupOf } from './groups';
import { linkTo, mayOpen, openerOf } from './sources';

/*
 * One person's file: everything held, grouped, with what is missing. Only what the viewer could
 * already open is listed; the rest is a count per group, with no titles.
 */

export interface FileItem {
  documentId: string;
  title: string;
  typeName: string;
  status: 'active' | 'deleted' | 'purge_due' | 'purged';
  createdAt: Date;
  expiresOn: string | null;
  expired: boolean;
  signed: boolean;
  onPaper: boolean;
  versions: number;
  /** The source module shows this to staff only with a reason. */
  needsReason: boolean;
}

export interface FileGroupView {
  key: FileGroup;
  items: FileItem[];
  /** Held but not openable by this viewer. */
  hidden: number;
}

export interface PersonFile {
  person: { id: string; name: string; employmentType: EmploymentKind | null };
  groups: FileGroupView[];
  checklist: CheckLine[];
  gaps: number;
}

export async function visiblePerson(
  s: ScopedSession,
  personId: string,
): Promise<{ id: string; name: string }> {
  const [person] = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(await personCondition(s, 'vault.file.read'), eq(people.id, personId)));
  if (!person) throw new NotFoundError();
  return person;
}

/** Names to pick a file from, among the people the viewer may see. */
export async function findPeople(
  s: ScopedSession,
  query: string,
): Promise<{ id: string; name: string }[]> {
  const text = query.trim();
  const scope = await personCondition(s, 'vault.file.read');
  return s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(
      and(scope, text ? ilike(people.fullName, `%${text.replace(/[\\%_]/g, '\\$&')}%`) : undefined),
    )
    .orderBy(asc(people.fullName), asc(people.id))
    .limit(20);
}

/** Which of these the viewer may open, asked one at a time on the one connection. */
export async function openable(
  s: ScopedSession,
  personId: string,
  held: readonly HeldDocument[],
): Promise<Set<string>> {
  const visible = new Set<string>();
  for (const one of held) {
    if (await mayOpen(s, personId, one)) visible.add(one.document.id);
  }
  return visible;
}

export async function getPersonFile(
  s: ScopedSession,
  personId: string,
  options: { now?: Date } = {},
): Promise<PersonFile> {
  const person = await visiblePerson(s, personId);
  const today = await orgToday(s, options.now);
  const collected = await collect(s, [personId]);
  const records = recordsOf(collected, personId);
  const visible = await openable(s, personId, records.documents);
  const employmentType = (await seatsOf(s, today, [personId])).get(personId)?.employmentType;
  const rules = employmentType ? ((await activeChecklist(s)).get(employmentType) ?? []) : [];
  const checklist = checkFile(rules, records, today, visible);
  const groups = FILE_GROUPS.map((key) => {
    const inGroup = records.documents.filter(
      (held) => groupOf(held.document.ownerEntityType, held.type.key, held.kit) === key,
    );
    return {
      key,
      hidden: inGroup.filter((held) => !visible.has(held.document.id)).length,
      items: inGroup
        .filter((held) => visible.has(held.document.id))
        .map((held) => ({
          documentId: held.document.id,
          title: held.document.title,
          typeName: held.type.name,
          status: held.document.status,
          createdAt: held.document.createdAt,
          expiresOn: held.document.expiresOn,
          expired: held.document.expiresOn !== null && held.document.expiresOn < today,
          signed: held.signed,
          onPaper: held.onPaper,
          versions: held.versions,
          needsReason: openerOf(held)?.needsReason ?? false,
        })),
    };
  });
  await s.audit({
    action: 'vault.file.view',
    // Its own kind of record: it does not mix into the employee's activity list.
    entityType: FILE_AUDIT,
    entityId: personId,
    metadata: { listed: visible.size },
  });
  return {
    person: { ...person, employmentType: employmentType ?? null },
    groups,
    checklist,
    gaps: gapsIn(checklist),
  };
}

/** The document of a person's file the viewer named, or "not found" if it is not theirs to open. */
export async function heldInFile(
  s: ScopedSession,
  personId: string,
  documentId: string,
): Promise<HeldDocument> {
  await visiblePerson(s, personId);
  const held = (await collect(s, [personId])).documents.find(
    (one) => one.document.id === documentId,
  );
  if (!held || !(await mayOpen(s, personId, held))) throw new NotFoundError();
  return held;
}

/** A link to one document of the file, through its module's own read (which audits it). */
export async function openFileDocument(
  s: ScopedSession,
  input: { personId: string; documentId: string; reason?: string | undefined },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  const held = await heldInFile(s, input.personId, input.documentId);
  return linkTo(s, held, input.reason, deps);
}

export interface FileSignature {
  signerName: string;
  method: 'typed' | 'drawn' | 'paper';
  signedAt: Date;
}

/** The signatures on one document of the file. Module-made files (payslips) carry none. */
async function signaturesOf(s: ScopedSession, personId: string, documentId: string) {
  const person = await visiblePerson(s, personId);
  const held = await heldInFile(s, personId, documentId);
  const opener = openerOf(held);
  if (opener?.read) return [];
  const reader = opener?.unlock ? await opener.unlock(s, held, {}) : s;
  return evidenceOf(reader, person.name, held);
}

export async function fileSignatures(
  s: ScopedSession,
  input: { personId: string; documentId: string },
): Promise<FileSignature[]> {
  return (await signaturesOf(s, input.personId, input.documentId)).map((one) => ({
    signerName: one.signerName,
    method: one.method,
    signedAt: one.signedAt,
  }));
}

/** The evidence page of one of them, as a PDF. Audited. */
export async function fileEvidencePdf(
  s: ScopedSession,
  input: { personId: string; documentId: string; index: number },
): Promise<{ bytes: Uint8Array; fileName: string }> {
  const one = (await signaturesOf(s, input.personId, input.documentId))[input.index];
  if (!one) throw new NotFoundError();
  await s.audit({
    action: 'vault.evidence',
    entityType: 'documents.document',
    entityId: input.documentId,
    metadata: { method: one.method, reference: one.reference },
  });
  return {
    bytes: await buildEvidencePdf(one),
    fileName: `evidence-${one.reference ?? 'paper'}-${input.index + 1}.pdf`,
  };
}
