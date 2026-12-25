import { and, eq } from '@solarhr/db/orm';
import { documentTemplateVersions } from '@solarhr/db';
import { getFieldCipher, NotFoundError, type ScopedSession } from '@solarhr/core';
import {
  getPublishedVersion,
  hashMergeData,
  mergeTemplate,
  parseFields,
} from '@solarhr/core/templates';
import { openBreakdown, type StoredBreakdown } from './compute';
import { trustedSession } from './context';
import { scanFigures, type Figure, type FigureFacts } from './figures';
import { factsOf, offerMergeData, type LetterFacts } from './letter';
import { LETTER_SOURCE_PURPOSE, OFFER_LETTER_TEMPLATE, WORDING_PURPOSE } from './permissions';
import { openPay, type OfferRow, type VersionRow } from './views';
import { paragraphsOf } from './wording';

/*
 * What a version's letter is printed from. While the version is a draft that is the standard letter
 * (or HR's rewording of it) and the facts as they stand. Submitting freezes body and values, sealed,
 * with a keyed hash: the approver sees that, the worker prints that and nothing else, so a template
 * published or a name changed after approval does not reach the candidate.
 */

export interface LetterSource {
  templateVersionId: string;
  bodyHtml: string;
  /** Merge values as text (money in paise). */
  data: Record<string, string>;
}

/** The keyed hash of a frozen source: the merge values are low in entropy, so it is never plain. */
export const hashSource = (source: LetterSource): string =>
  hashMergeData({
    ...source.data,
    '@body': source.bodyHtml,
    '@template': source.templateVersionId,
  });

// The same cipher as the sealed breakdown: typed text and merge values can hold amounts.
const seal = (orgId: string, purpose: string, value: string) =>
  getFieldCipher().encrypt(value, { orgId, purpose });
const open = (orgId: string, purpose: string, envelope: string) =>
  getFieldCipher().decrypt(envelope, { orgId, purpose });

export const sealSource = (orgId: string, source: LetterSource) =>
  seal(orgId, LETTER_SOURCE_PURPOSE, JSON.stringify(source));
export const openSource = async (orgId: string, envelope: string): Promise<LetterSource> =>
  JSON.parse(await open(orgId, LETTER_SOURCE_PURPOSE, envelope)) as LetterSource;

export const sealWording = (orgId: string, bodyHtml: string) =>
  seal(orgId, WORDING_PURPOSE, bodyHtml);
export const openWording = async (
  orgId: string,
  envelope: string | null,
): Promise<string | null> => (envelope === null ? null : open(orgId, WORDING_PURPOSE, envelope));

/**
 * The template a version's letter is printed from: the one its rewording (or its submitted source)
 * was made against, else the one published now.
 */
export async function templateOf(
  s: ScopedSession,
  version: { wordingTemplateVersionId: string | null; wordingEnc: string | null; status: string },
) {
  const published = await getPublishedVersion(trustedSession(s), OFFER_LETTER_TEMPLATE);
  const pinned = version.wordingEnc !== null || version.status !== 'draft';
  if (!pinned || !version.wordingTemplateVersionId) return { ...published, stale: false };
  const [row] = await s.tx
    .select()
    .from(documentTemplateVersions)
    .where(
      and(
        eq(documentTemplateVersions.orgId, s.actor.orgId),
        eq(documentTemplateVersions.id, version.wordingTemplateVersionId),
      ),
    );
  if (!row) throw new NotFoundError('errors.templates.notPublished');
  return { template: published.template, version: row, stale: row.id !== published.version.id };
}

export type SourceVersion = VersionRow;

/** The source of a version as it would be frozen now. Checks the body and values before answering. */
export async function buildLetterSource(
  s: ScopedSession,
  offer: OfferRow,
  version: SourceVersion,
): Promise<{ source: LetterSource; facts: LetterFacts; legalEntityId: string | null }> {
  const orgId = s.actor.orgId;
  const { facts, legalEntityId } = await factsOf(s.tx, orgId, offer, version);
  const template = await templateOf(s, version);
  const bodyHtml = (await openWording(orgId, version.wordingEnc)) ?? template.version.bodyHtml;
  const data = offerMergeData(facts);
  mergeTemplate(
    {
      subject: template.version.subject,
      bodyHtml,
      fields: parseFields(template.version.fields),
    },
    data,
    { reveal: true },
  );
  return {
    facts,
    legalEntityId,
    source: {
      templateVersionId: template.version.id,
      bodyHtml,
      data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])),
    },
  };
}

/** The values a typed figure is compared with. */
export function figureFacts(input: {
  annualPayPaise: bigint;
  breakdown: StoredBreakdown;
  joiningDate: string;
  validUntil: string;
  probationMonths: number | null;
  noticeDays: number | null;
}): FigureFacts {
  const totals = input.breakdown.totals;
  const monthly = [BigInt(totals.gross), BigInt(totals.net), BigInt(totals.cost)];
  return {
    monthlyPaise: [input.annualPayPaise / 12n, ...monthly],
    annualPaise: [input.annualPayPaise, ...monthly.map((v) => v * 12n)],
    joiningDate: input.joiningDate,
    validUntil: input.validUntil,
    probationMonths: input.probationMonths,
    noticeDays: input.noticeDays,
  };
}

/** The paragraphs HR wrote or changed: the standard letter's own words are not scanned. */
export function reworded(bodyHtml: string, standardHtml: string): string[] {
  const standard = new Set(paragraphsOf(standardHtml));
  return paragraphsOf(bodyHtml).filter((text) => !standard.has(text));
}

/** The figures typed into a version's rewording, against the values it is proposed with. */
export async function versionFigures(
  s: ScopedSession,
  version: VersionRow,
  facts?: FigureFacts,
): Promise<Figure[]> {
  const orgId = s.actor.orgId;
  const body = await openWording(orgId, version.wordingEnc);
  if (body === null) return [];
  const template = await templateOf(s, version);
  return scanFigures(
    reworded(body, template.version.bodyHtml),
    facts ??
      figureFacts({
        annualPayPaise: await openPay(orgId, version.annualPayEnc),
        breakdown: await openBreakdown(orgId, version.breakdownEnc),
        joiningDate: version.joiningDate,
        validUntil: version.validUntil,
        probationMonths: version.probationMonths,
        noticeDays: version.noticeDays,
      }),
  );
}
