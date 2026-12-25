import { z } from 'zod';
import { eq } from '@solarhr/db/orm';
import { offerVersions } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  revealPermission,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import {
  buildDocumentHtml,
  mergeTemplate,
  parseFields,
  TemplateError,
  validateTemplateDefinition,
  validateTemplateHtml,
} from '@solarhr/core/templates';
import { loadApplication, requirePermission, requireStaff, userNames } from './context';
import type { Figure } from './figures';
import { entityLetter } from './letter';
import { AUDIT, offersPermissions as p } from './permissions';
import {
  buildLetterSource,
  openSource,
  openWording,
  reworded,
  sealWording,
  templateOf,
  versionFigures,
} from './source';
import {
  addEvent,
  canActOn,
  currentVersion,
  loadOfferByApplication,
  loadOfferRow,
  versionsOf,
  type OfferRow,
  type VersionRow,
} from './views';
import {
  assembleBody,
  diffParagraphs,
  paragraphsOf,
  splitBody,
  WORDING_LIMITS,
  type FixedPart,
  type ParagraphChange,
} from './wording';

/*
 * HR's rewording of one version's letter, and what the approver reads of it. Only a draft can be
 * reworded; what was submitted stays as it was, and a new version starts from it.
 */

export const wordingInput = z.strictObject({
  blocks: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('text'),
          text: z.string().max(WORDING_LIMITS.text),
          subject: z.boolean().optional(),
        }),
        z.strictObject({ kind: z.literal('fixed'), ref: z.number().int().min(0).max(100) }),
      ]),
    )
    .max(WORDING_LIMITS.blocks),
});
export type WordingInput = z.input<typeof wordingInput>;

export type EditorBlock =
  | { kind: 'text'; text: string; subject?: boolean | undefined }
  | { kind: 'fixed'; ref: number; part: FixedPart; preview: string };

export interface WordingDraft {
  versionNo: number;
  /** False once submitted: the words can be read but not changed until a new version is saved. */
  editable: boolean;
  blocks: EditorBlock[];
  edited: boolean;
  editedByName: string | null;
  editedAt: string | null;
  /** The company's standard letter was republished since this rewording began. */
  standardChanged: boolean;
  /** The merge fields that may be written as `{{key}}`. */
  fields: { key: string; label: string }[];
  figures: Figure[];
}

async function editableOffer(
  s: ScopedSession,
  applicationId: string,
  lock: boolean,
): Promise<{ offer: OfferRow; version: VersionRow }> {
  await loadApplication(s, applicationId, p['offers.offer.manage']);
  const offer = await loadOfferByApplication(s, applicationId, p['offers.offer.manage'], { lock });
  if (!offer) throw new NotFoundError();
  return { offer, version: await currentVersion(s, offer, { lock }) };
}

/** The current wording as blocks, for the editor. */
export async function loadWording(s: ScopedSession, applicationId: string): Promise<WordingDraft> {
  requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const { offer, version } = await editableOffer(s, applicationId, false);
  const orgId = s.actor.orgId;
  const template = await templateOf(s, version);
  const body = await openWording(orgId, version.wordingEnc);
  const names = await userNames(s.tx, orgId, [version.wordingBy]);
  if (body !== null) {
    await s.audit({
      action: 'reveal',
      entityType: AUDIT.offer,
      entityId: offer.id,
      metadata: {
        field: 'wording',
        kind: 'salary',
        versionNo: version.versionNo,
        reason: 'draft_edit',
      },
    });
  }
  return {
    versionNo: version.versionNo,
    editable: offer.state === 'draft' && version.status === 'draft',
    blocks: splitBody(body ?? template.version.bodyHtml).map((b) =>
      b.kind === 'text' ? b : { kind: b.kind, ref: b.ref, part: b.part, preview: b.preview },
    ),
    edited: body !== null,
    editedByName: version.wordingBy ? (names.get(version.wordingBy) ?? null) : null,
    editedAt: version.wordingAt?.toISOString() ?? null,
    standardChanged: template.stale,
    fields: parseFields(template.version.fields)
      .filter((f) => !f.key.startsWith('annex'))
      .map((f) => ({ key: f.key, label: f.label })),
    figures: await versionFigures(s, version),
  };
}

export interface SavedWording {
  /** False when a typed figure disagrees with the proposal: nothing was stored. */
  saved: boolean;
  edited: boolean;
  figures: Figure[];
}

async function store(
  s: ScopedSession,
  offer: OfferRow,
  version: VersionRow,
  values: { wordingEnc: string | null; wordingTemplateVersionId: string | null },
  paragraphsChanged: number,
): Promise<void> {
  const userId = requireStaff(s);
  const edited = values.wordingEnc !== null;
  await s.tx
    .update(offerVersions)
    .set({
      ...values,
      wordingBy: edited ? userId : null,
      wordingAt: edited ? new Date() : null,
      updatedBy: userId,
    })
    .where(eq(offerVersions.id, version.id));
  await addEvent(s, {
    offerId: offer.id,
    versionId: version.id,
    kind: edited ? 'wording_changed' : 'wording_reset',
  });
  // Who and when, and how much: never the words, which can hold amounts.
  await s.audit({
    action: 'offers.version.reword',
    entityType: AUDIT.version,
    entityId: version.id,
    metadata: {
      offerId: offer.id,
      versionNo: version.versionNo,
      standard: !edited,
      paragraphsChanged,
    },
  });
}

/**
 * Saves a rewording of the draft. The fixed parts must all stay, the body passes the template
 * service's checks (every required field still in it, no undeclared one), and a figure that
 * disagrees with the proposal refuses the save.
 */
export async function saveWording(
  s: ScopedSession,
  applicationId: string,
  raw: WordingInput,
): Promise<SavedWording> {
  requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const parsed = wordingInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.offers.invalidWording');
  const { offer, version } = await editableOffer(s, applicationId, true);
  if (offer.state !== 'draft' || version.status !== 'draft')
    throw new ConflictError('errors.offers.notDraft');
  const template = await templateOf(s, version);
  const assembled = assembleBody(splitBody(template.version.bodyHtml), parsed.data.blocks);
  if ('problem' in assembled)
    throw new ValidationError(`errors.offers.wording.${assembled.problem}`);
  validateTemplateDefinition({
    subject: template.version.subject,
    bodyHtml: assembled.html,
    fields: parseFields(template.version.fields),
  });
  // Every field the standard letter prints must still be in the body: the check above also counts
  // the template's subject line, which is not printed.
  const kept = new Set(validateTemplateHtml(assembled.html).placeholders);
  const lost = validateTemplateHtml(template.version.bodyHtml).placeholders.filter(
    (key) => !kept.has(key),
  );
  if (lost.length > 0) throw new TemplateError('errors.templates.unusedField', lost);

  // The same blocks in the same places: a paragraph moved past the table is a change too.
  const shape = (html: string) =>
    JSON.stringify(
      splitBody(html).map((b) => (b.kind === 'text' ? [b.text, Boolean(b.subject)] : b.ref)),
    );
  const unchanged = shape(assembled.html) === shape(template.version.bodyHtml);
  const orgId = s.actor.orgId;
  const next = {
    ...version,
    wordingEnc: unchanged ? null : await sealWording(orgId, assembled.html),
    wordingTemplateVersionId: unchanged ? null : template.version.id,
  };
  const figures = await versionFigures(s, next);
  if (figures.some((f) => f.verdict === 'refused'))
    return { saved: false, edited: version.wordingEnc !== null, figures };
  await store(
    s,
    offer,
    version,
    {
      wordingEnc: next.wordingEnc,
      wordingTemplateVersionId: next.wordingTemplateVersionId,
    },
    reworded(assembled.html, template.version.bodyHtml).length,
  );
  return { saved: true, edited: !unchanged, figures };
}

/** Puts the draft back to the standard letter as it is published now. */
export async function resetWording(s: ScopedSession, applicationId: string): Promise<void> {
  requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const { offer, version } = await editableOffer(s, applicationId, true);
  if (offer.state !== 'draft' || version.status !== 'draft')
    throw new ConflictError('errors.offers.notDraft');
  await store(s, offer, version, { wordingEnc: null, wordingTemplateVersionId: null }, 0);
}

export interface OfferWording {
  versionNo: number;
  edited: boolean;
  editedByName: string | null;
  editedAt: string | null;
  /** Paragraph by paragraph against the standard letter it was reworded from. */
  changes: ParagraphChange[];
  figures: Figure[];
  /** The letter as it prints (or will print), for a sandboxed frame. */
  html: string;
}

/**
 * What the approver reads before deciding: the letter as it will print, the rewording against the
 * standard letter, and the typed figures. For the person who builds offers or anyone who may reveal
 * pay in scope; the letter holds the amounts, so each read is audited.
 */
export async function getOfferWording(
  s: ScopedSession,
  offerId: string,
  input: { versionNo?: number | undefined } = {},
): Promise<OfferWording> {
  requireStaff(s);
  requirePermission(s, p['offers.offer.read']);
  const offer = await loadOfferRow(s, offerId, p['offers.offer.read']);
  const mayRead =
    (await canActOn(s, p['offers.offer.manage'], offer)) ||
    (await canActOn(s, revealPermission('salary'), offer));
  if (!mayRead) throw new AccessDeniedError();
  const versions = await versionsOf(s, offer.id);
  const version = versions.find((v) => v.versionNo === (input.versionNo ?? offer.currentVersionNo));
  if (!version) throw new NotFoundError();
  const orgId = s.actor.orgId;
  await s.audit({
    action: 'reveal',
    entityType: AUDIT.offer,
    entityId: offer.id,
    metadata: { field: 'letter', kind: 'salary', versionNo: version.versionNo, reason: 'wording' },
  });

  const template = await templateOf(s, version);
  const frozen = version.letterSourceEnc ? await openSource(orgId, version.letterSourceEnc) : null;
  const built = frozen ?? (await buildLetterSource(s, offer, version)).source;
  const entity = await entityLetter(s.tx, orgId, offer.legalEntityId);
  const merged = mergeTemplate(
    {
      subject: template.version.subject,
      bodyHtml: built.bodyHtml,
      fields: parseFields(template.version.fields),
    },
    built.data,
    {
      reveal: true,
      system: {
        letterNumber: 'PREVIEW',
        issueDate: '',
        entityName: entity.tradeName || entity.legalName,
      },
    },
  );
  const names = await userNames(s.tx, orgId, [version.wordingBy]);
  const edited = version.wordingEnc !== null;
  return {
    versionNo: version.versionNo,
    edited,
    editedByName: version.wordingBy ? (names.get(version.wordingBy) ?? null) : null,
    editedAt: version.wordingAt?.toISOString() ?? null,
    changes: edited
      ? diffParagraphs(paragraphsOf(template.version.bodyHtml), paragraphsOf(built.bodyHtml))
      : [],
    figures: await versionFigures(s, version),
    html: buildDocumentHtml({
      title: template.template.name,
      bodyHtml: merged.bodyHtml,
      entity,
      letterNumber: 'PREVIEW',
      fontCss: '',
    }),
  };
}
