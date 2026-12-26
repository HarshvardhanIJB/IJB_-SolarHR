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
import { loadApplication, loadSeat, requirePermission, requireStaff, userNames } from './context';
import {
  factsFor,
  figureReads,
  recordFiguresRead,
  waitingExtension,
  waitingStep,
} from './figure-reads';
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
  diffLetter,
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
  edited: boolean;
  /** Every figure typed into it, set beside the proposal; the approver will tick that they read them. */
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
 * Saves a rewording of the draft. The fixed parts must all stay and the body passes the template
 * service's checks (every required field still in it, no undeclared one). Typed figures are never
 * a reason to refuse: they are listed, here and to the approver.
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
  return { edited: !unchanged, figures };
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
  /** There are typed figures and this person has not yet ticked that they read them. */
  figuresToRead: boolean;
  /** Who has, for the record. */
  figuresReadBy: string[];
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
  const stored = frozen ?? (await buildLetterSource(s, offer, version)).source;
  // What prints now carries the date as extended, or as asked while that waits.
  const validUntil = extension?.toDate ?? version.extendedUntil;
  const built = validUntil ? { ...stored, data: { ...stored.data, validUntil } } : stored;
  const seat = await loadSeat(s.tx, orgId, offer.positionId, version.joiningDate);
  const entity = await entityLetter(s.tx, orgId, offer.legalEntityId ?? seat.legalEntityId);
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
  // A longer validity waiting for a decision: the figures are read against the new date.
  const extension = await waitingExtension(s, offer.id, version.id);
  const figures = await versionFigures(
    s,
    version,
    extension ? await factsFor(s, version, extension.toDate) : undefined,
  );
  const reads = await figureReads(s, version.id);
  const forThis = reads.filter((r) => r.extensionId === (extension?.id ?? null));
  const step = await waitingStep(s, version.id, extension?.id ?? null);
  const names = await userNames(s.tx, orgId, [version.wordingBy, ...forThis.map((r) => r.by)]);
  const edited = version.wordingEnc !== null;
  return {
    versionNo: version.versionNo,
    edited,
    editedByName: version.wordingBy ? (names.get(version.wordingBy) ?? null) : null,
    editedAt: version.wordingAt?.toISOString() ?? null,
    changes: edited
      ? diffLetter(splitBody(template.version.bodyHtml), splitBody(built.bodyHtml))
      : [],
    figures,
    // Asked of each approver at each step: nothing to tick once no step is waiting.
    figuresToRead:
      step !== null &&
      figures.length > 0 &&
      !forThis.some((r) => r.by === s.actor.userId && r.stepId === step),
    figuresReadBy: [...new Set(forThis.map((r) => names.get(r.by ?? '') ?? ''))].filter(Boolean),
    html: buildDocumentHtml({
      title: template.template.name,
      bodyHtml: merged.bodyHtml,
      entity,
      letterNumber: 'PREVIEW',
      fontCss: '',
    }),
  };
}

/**
 * The approver's tick: "I have read the figures typed into this letter", kept with the list. Asked
 * of everyone who approves a letter holding any, before their approval counts.
 */
export async function confirmTypedFigures(
  s: ScopedSession,
  offerId: string,
  input: { versionNo: number },
): Promise<{ count: number }> {
  const userId = requireStaff(s);
  // The same people who may read the letter may say they read it; this call reads it again.
  const review = await getOfferWording(s, offerId, { versionNo: input.versionNo });
  const offer = await loadOfferRow(s, offerId, p['offers.offer.read']);
  const version = (await versionsOf(s, offer.id)).find((v) => v.versionNo === input.versionNo);
  if (!version) throw new NotFoundError();
  if (review.figuresToRead) {
    const extension = await waitingExtension(s, offer.id, version.id);
    const stepId = await waitingStep(s, version.id, extension?.id ?? null);
    if (stepId) {
      await recordFiguresRead(s, {
        offerId: offer.id,
        versionId: version.id,
        extensionId: extension?.id ?? null,
        stepId,
        userId,
        figures: review.figures,
      });
    }
  }
  return { count: review.figures.length };
}
