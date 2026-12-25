import { eq } from '@solarhr/db/orm';
import { generatedDocuments, orgs } from '@solarhr/db';
import { businessDate, hasPermission } from '../access/actor';
import type { ScopedSession } from '../access/scope';
import { legalEntitiesResource } from '../resources';
import { storeDocument, type DocumentDeps } from '../documents/service';
import { contentMatchesMediaType } from '../documents/media';
import { nextNumber } from '../sequences/sequences';
import { getObjectStore, type ObjectStore } from '../storage';
import { AccessDeniedError, NotFoundError } from '../errors';
import { formatDate, type MergeData } from './fields';
import { buildDocumentHtml, pageSpecSchema, type LetterEntity, type PageSpec } from './layout';
import { hashMergeData, mergeTemplate, parseFields } from './merge';
import { templatePermissions } from './permissions';
import { getPrintableVersion, getPublishedVersion } from './service';

/** Renders HTML to a PDF. The implementation (headless Chromium) lives in `@solarhr/core/pdf`. */
export interface PdfRenderer {
  /** `@font-face` rules the layout embeds, so rendering needs no network. */
  readonly fontCss: string;
  render(input: {
    html: string;
    footerLeft?: string;
    /** Paper size, orientation and margins; A4 portrait with a letter's margins when left out. */
    page?: PageSpec | undefined;
    /** Lines at the top right of every page. The page number then sits under them. */
    header?: { right?: readonly string[] | undefined } | undefined;
    /**
     * Ask for the page number explicitly: a page whose bottom margin cannot hold the foot line
     * (under 12.5 mm) is then refused instead of printing without one. Left out, the foot line is
     * drawn where the margin holds it and left out where it does not.
     */
    pageNumbers?: boolean | undefined;
  }): Promise<Buffer>;
}

export interface GenerateInput {
  templateKey: string;
  data: MergeData;
  legalEntityId: string;
  ownerEntityType: string;
  ownerEntityId: string;
  subjectUserId?: string | null | undefined;
  departmentId?: string | null | undefined;
  /** Defaults to the merged subject, then the template name. */
  title?: string | undefined;
  /** Business date printed on the letter and used for the number period. */
  issueDate?: string | undefined;
  documentTypeKey?: string | undefined;
  /** Print sensitive fields unmasked. Honoured only if the actor holds `templates.field.reveal`. */
  revealSensitive?: boolean | undefined;
  /** Adds a version to an existing document instead of creating one. */
  documentId?: string | undefined;
  /**
   * For server code that froze a letter earlier (an approved offer): print from this version of the
   * template, which may since have been retired, optionally with its body reworded. Fields, subject
   * and page stay the version's own, and the body goes through the same validators and escaping as a
   * template's. Never fill it from a request: no router accepts it.
   */
  content?: { templateVersionId: string; bodyHtml?: string | undefined } | undefined;
}

export interface GeneratedDocument {
  documentId: string;
  versionId: string;
  letterNumber: string | null;
  mergeDataHash: string;
  templateVersionId: string;
}

export interface GenerateDeps extends DocumentDeps {
  renderer: PdfRenderer;
}

function imageDataUri(bytes: Buffer | null): string | null {
  if (!bytes) return null;
  for (const mediaType of ['image/png', 'image/jpeg'] as const) {
    if (contentMatchesMediaType(bytes, mediaType)) {
      return `data:${mediaType};base64,${bytes.toString('base64')}`;
    }
  }
  return null;
}

async function loadBranding(s: ScopedSession, legalEntityId: string, store: ObjectStore) {
  const entity = await s.get(legalEntitiesResource, legalEntityId);
  const letter: LetterEntity = {
    legalName: entity.legalName,
    tradeName: entity.tradeName,
    cin: entity.cin,
    addressLines: [
      entity.addressLine1,
      entity.addressLine2,
      `${entity.city} ${entity.pincode}`,
    ].filter((line): line is string => Boolean(line)),
  };
  const fetchImage = async (key: string | null) =>
    key ? imageDataUri(await store.get(key)) : null;
  return {
    entity,
    letter,
    logo: await fetchImage(entity.logoFileKey),
    letterhead: await fetchImage(entity.letterheadFileKey),
  };
}

/**
 * Generates a PDF from the published version of a template and files it in the document store.
 * Records the exact template version and a keyed hash of the merge data, takes the letter number
 * in the same transaction (a failed render releases it), and masks sensitive fields unless the
 * actor may reveal them. Run it in the worker or in tests: it needs a browser (`renderer`).
 */
export async function generateDocument(
  s: ScopedSession,
  input: GenerateInput,
  deps: GenerateDeps,
): Promise<GeneratedDocument> {
  if (!hasPermission(s.actor, templatePermissions['templates.document.generate'])) {
    throw new AccessDeniedError();
  }
  const store = deps.store ?? getObjectStore();
  const { template, version } = input.content
    ? await getPrintableVersion(s, input.templateKey, input.content.templateVersionId)
    : await getPublishedVersion(s, input.templateKey);
  const fields = parseFields(version.fields);
  const reveal =
    (input.revealSensitive ?? false) &&
    hasPermission(s.actor, templatePermissions['templates.field.reveal']);

  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  const issueDate =
    input.issueDate ?? businessDate(org?.timezone ?? 'UTC', (deps.now ?? (() => new Date()))());
  const branding = await loadBranding(s, input.legalEntityId, store);

  const letterNumber = template.numberKind
    ? (
        await nextNumber(s.tx, {
          orgId: s.actor.orgId,
          kind: template.numberKind,
          legalEntityId: input.legalEntityId,
          onDate: issueDate,
        })
      ).formatted
    : null;

  const merged = mergeTemplate(
    { subject: version.subject, bodyHtml: input.content?.bodyHtml ?? version.bodyHtml, fields },
    input.data,
    {
      reveal,
      system: {
        letterNumber: letterNumber ?? '',
        issueDate: formatDate(issueDate, 'dd MMM yyyy'),
        entityName: branding.entity.tradeName || branding.entity.legalName,
        entityAddress: branding.letter.addressLines.join(', '),
        entityCin: branding.entity.cin ?? '',
      },
    },
  );
  const title = input.title ?? (merged.subject.trim() || template.name);
  // The template's own page (a landscape table, an A3 sheet); letters stay A4 portrait.
  const declared = pageSpecSchema.safeParse((version.options as { page?: unknown } | null)?.page);
  const page = declared.success ? declared.data : undefined;
  const html = buildDocumentHtml({
    title,
    bodyHtml: merged.bodyHtml,
    entity: branding.letter,
    logoDataUri: branding.logo,
    letterheadDataUri: branding.letterhead,
    letterNumber,
    issueDateText: formatDate(issueDate, 'dd MMM yyyy'),
    fontCss: deps.renderer.fontCss,
    page,
  });
  const pdf = await deps.renderer.render({
    html,
    page,
    footerLeft: [letterNumber, branding.entity.tradeName || branding.entity.legalName]
      .filter(Boolean)
      .join(' · '),
  });

  const documentTypeKey = input.documentTypeKey ?? template.documentTypeKey;
  if (!documentTypeKey) throw new NotFoundError('errors.templates.noDocumentType');
  const stored = await storeDocument(
    s,
    {
      typeKey: documentTypeKey,
      documentId: input.documentId,
      ownerEntityType: input.ownerEntityType,
      ownerEntityId: input.ownerEntityId,
      subjectUserId: input.subjectUserId,
      legalEntityId: input.legalEntityId,
      departmentId: input.departmentId,
      title,
      fileName: `${template.key}-${letterNumber?.replace(/[^\w-]/g, '-') ?? issueDate}.pdf`,
      mediaType: 'application/pdf',
      bytes: pdf,
      source: 'generated',
    },
    deps,
  );
  const mergeDataHash = hashMergeData(input.data);
  await s.tx.insert(generatedDocuments).values({
    orgId: s.actor.orgId,
    templateVersionId: version.id,
    documentId: stored.document.id,
    documentVersionId: stored.version.id,
    legalEntityId: input.legalEntityId,
    subjectUserId: input.subjectUserId ?? null,
    letterNumber,
    mergeDataHash,
    generatedBy: s.actor.userId,
  });
  await s.audit({
    action: 'template.generate',
    entityType: 'templates.template_version',
    entityId: version.id,
    metadata: {
      documentId: stored.document.id,
      letterNumber,
      mergeDataHash,
      revealedSensitive: reveal,
    },
  });
  return {
    documentId: stored.document.id,
    versionId: stored.version.id,
    letterNumber,
    mergeDataHash,
    templateVersionId: version.id,
  };
}
