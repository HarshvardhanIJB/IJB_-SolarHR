import { eq } from '@solarhr/db/orm';
import { generatedDocuments, orgs } from '@solarhr/db';
import { businessDate, hasPermission } from '../access/actor';
import type { ScopedSession } from '../access/scope';
import { legalEntitiesResource } from '../resources';
import { storeDocument, type DocumentDeps } from '../documents/service';
import { nextNumber } from '../sequences/sequences';
import { getObjectStore, type ObjectStore } from '../storage';
import { AccessDeniedError, NotFoundError } from '../errors';
import { formatDate, TemplateError, type MergeData } from './fields';
import { entityImages } from './images';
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
  content?:
    | {
        templateVersionId: string;
        bodyHtml?: string | undefined;
        /** Printing a letter again: the number, date and letterhead it was first printed with. */
        as?: PrintedAs | undefined;
      }
    | undefined;
}

/**
 * What a letter takes from the moment it is printed, not from its template or its data. Sealed by
 * the printing with the document's id, so a reprint can only repeat what was printed on it: a
 * number or a date written in by a caller is refused.
 */
export interface PrintedAs {
  documentId: string;
  seal: string;
  issueDate: string;
  letterNumber: string | null;
  entity: LetterEntity;
  logoFileKey: string | null;
  letterheadFileKey: string | null;
}

export interface GeneratedDocument {
  documentId: string;
  versionId: string;
  letterNumber: string | null;
  mergeDataHash: string;
  templateVersionId: string;
  printedAs: PrintedAs;
}

export interface GenerateDeps extends DocumentDeps {
  renderer: PdfRenderer;
}

async function loadBranding(
  s: ScopedSession,
  legalEntityId: string,
  store: ObjectStore,
  as: PrintedAs | undefined,
) {
  let entity: LetterEntity;
  let logoFileKey: string | null;
  let letterheadFileKey: string | null;
  if (as) {
    ({ entity, logoFileKey, letterheadFileKey } = as);
  } else {
    const row = await s.get(legalEntitiesResource, legalEntityId);
    entity = {
      legalName: row.legalName,
      tradeName: row.tradeName,
      cin: row.cin,
      addressLines: [row.addressLine1, row.addressLine2, `${row.city} ${row.pincode}`].filter(
        (line): line is string => Boolean(line),
      ),
    };
    ({ logoFileKey, letterheadFileKey } = row);
  }
  return {
    entity,
    logoFileKey,
    letterheadFileKey,
    ...(await entityImages({ logoFileKey, letterheadFileKey }, store)),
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
  const as = input.content?.as;
  if (as && (input.documentId !== as.documentId || as.seal !== sealOf(as)))
    throw new TemplateError('errors.templates.notThatDocument');
  const issueDate =
    as?.issueDate ??
    input.issueDate ??
    businessDate(org?.timezone ?? 'UTC', (deps.now ?? (() => new Date()))());
  const branding = await loadBranding(s, input.legalEntityId, store, as);

  const letterNumber = as
    ? as.letterNumber
    : template.numberKind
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
        entityAddress: branding.entity.addressLines.join(', '),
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
    entity: branding.entity,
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
    printedAs: sealed({
      documentId: stored.document.id,
      issueDate,
      letterNumber,
      entity: branding.entity,
      logoFileKey: branding.logoFileKey,
      letterheadFileKey: branding.letterheadFileKey,
    }),
  };
}

/** Keyed, with a fixed order of parts, so it reads the same after a round trip through JSON. */
function sealOf(p: Omit<PrintedAs, 'seal'>): string {
  const e = p.entity;
  return hashMergeData({
    '@printed': JSON.stringify([
      p.documentId,
      p.issueDate,
      p.letterNumber,
      [e.legalName, e.tradeName ?? null, e.cin ?? null, e.addressLines],
      p.logoFileKey,
      p.letterheadFileKey,
    ]),
  });
}

const sealed = (p: Omit<PrintedAs, 'seal'>): PrintedAs => ({ ...p, seal: sealOf(p) });
