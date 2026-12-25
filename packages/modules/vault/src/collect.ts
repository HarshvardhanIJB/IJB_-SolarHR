import type { ScopedSession } from '@solarhr/core';
import type { DocumentRow, DocumentTypeRow } from '@solarhr/core/documents';
import { and, eq, inArray, ne, sql } from '@solarhr/db/orm';
import {
  documents,
  documentTypes,
  documentVersions,
  onboardingCases,
  onboardingForms,
  onboardingItemDocuments,
  onboardingItems,
} from '@solarhr/db';
import { EXPORT_OWNER_TYPE } from './constants';
import { uuidList } from './context';
import type { Held } from './sources';

/*
 * Everything the product holds about some people, read once: the documents (through the view
 * `document_persons`), which of them carry a signature, and the joining records a checklist line
 * can point at. It decides nothing about who may see what.
 */

export interface HeldDocument extends Held {
  personId: string;
  /** An electronic signature, or a form HR recorded as signed on paper. */
  signed: boolean;
  onPaper: boolean;
  versions: number;
}

export interface OnboardingEntry {
  personId: string;
  key: string;
  status: string;
  documentIds: string[];
}

export interface FormEntry {
  personId: string;
  kind: string;
  documentId: string | null;
  signState: string;
  itemStatus: string;
}

export interface Collected {
  documents: HeldDocument[];
  items: OnboardingEntry[];
  forms: FormEntry[];
}

export async function collect(s: ScopedSession, personIds: readonly string[]): Promise<Collected> {
  if (personIds.length === 0) return { documents: [], items: [], forms: [] };
  const orgId = s.actor.orgId;
  const links = await s.tx.execute<{ person_id: string; document_id: string }>(sql`
    select distinct person_id, document_id from document_persons
     where org_id = ${orgId}::uuid and person_id in (${uuidList(personIds)})`);
  const documentIds = [...new Set(links.rows.map((row) => row.document_id))];
  const rows =
    documentIds.length === 0
      ? []
      : await s.tx
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.orgId, orgId),
              inArray(documents.id, documentIds),
              ne(documents.status, 'purged'),
              ne(documents.ownerEntityType, EXPORT_OWNER_TYPE),
            ),
          )
          .orderBy(documents.createdAt, documents.id);
  const types = new Map<string, DocumentTypeRow>(
    (await s.tx.select().from(documentTypes).where(eq(documentTypes.orgId, orgId))).map((type) => [
      type.id,
      type,
    ]),
  );
  const versions =
    documentIds.length === 0
      ? []
      : await s.tx
          .select({ documentId: documentVersions.documentId, source: documentVersions.source })
          .from(documentVersions)
          .where(
            and(
              eq(documentVersions.orgId, orgId),
              inArray(documentVersions.documentId, documentIds),
            ),
          );
  const count = new Map<string, number>();
  const signed = new Set<string>();
  for (const version of versions) {
    count.set(version.documentId, (count.get(version.documentId) ?? 0) + 1);
    if (version.source === 'signed') signed.add(version.documentId);
  }

  const ofCases = and(
    eq(onboardingCases.orgId, orgId),
    inArray(onboardingCases.personId, [...personIds]),
  );
  const itemRows = await s.tx
    .select({
      personId: onboardingCases.personId,
      itemId: onboardingItems.id,
      key: onboardingItems.key,
      status: onboardingItems.status,
      documentId: onboardingItemDocuments.documentId,
    })
    .from(onboardingItems)
    .innerJoin(onboardingCases, eq(onboardingCases.id, onboardingItems.caseId))
    .leftJoin(onboardingItemDocuments, eq(onboardingItemDocuments.itemId, onboardingItems.id))
    .where(and(ofCases, eq(onboardingItems.kind, 'document')));
  const items = new Map<string, OnboardingEntry>();
  for (const row of itemRows) {
    const entry = items.get(row.itemId) ?? {
      personId: row.personId,
      key: row.key,
      status: row.status,
      documentIds: [],
    };
    if (row.documentId) entry.documentIds.push(row.documentId);
    items.set(row.itemId, entry);
  }
  const forms: FormEntry[] = await s.tx
    .select({
      personId: onboardingCases.personId,
      kind: onboardingForms.kind,
      documentId: onboardingForms.documentId,
      signState: onboardingForms.signState,
      itemStatus: onboardingItems.status,
    })
    .from(onboardingForms)
    .innerJoin(onboardingCases, eq(onboardingCases.id, onboardingForms.caseId))
    .innerJoin(onboardingItems, eq(onboardingItems.id, onboardingForms.itemId))
    .where(and(ofCases, eq(onboardingForms.superseded, false)));
  const paper = new Set<string>();
  for (const form of forms) {
    if (!form.documentId) continue;
    if (form.signState === 'paper') paper.add(form.documentId);
    if (form.signState !== 'unsigned') signed.add(form.documentId);
  }

  const byId = new Map<string, DocumentRow>(rows.map((row) => [row.id, row]));
  const held: HeldDocument[] = [];
  for (const link of links.rows) {
    const document = byId.get(link.document_id);
    const type = document && types.get(document.documentTypeId);
    if (!document || !type) continue;
    held.push({
      personId: link.person_id,
      document,
      type,
      signed: signed.has(document.id),
      onPaper: paper.has(document.id),
      versions: count.get(document.id) ?? 0,
    });
  }
  held.sort(
    (a, b) =>
      a.document.createdAt.getTime() - b.document.createdAt.getTime() ||
      a.document.id.localeCompare(b.document.id),
  );
  return { documents: held, items: [...items.values()], forms };
}
