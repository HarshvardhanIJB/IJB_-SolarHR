import { z } from 'zod';
import { and, asc, desc, eq } from '@solarhr/db/orm';
import {
  agencies,
  applicationReferrals,
  applications,
  jobOpenings,
  people,
  sourceTypes,
  trackingLinks,
  type Executor,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import {
  agenciesResource,
  applicationsResource,
  openingsResource,
  referralsResource,
  sourceTypesResource,
  trackingLinksResource,
} from '../resources';
import { assertDate, paiseText, randomRef } from '../util';

/*
 * REC-04 Sources. Source types are data (career page, referral, agency, job board, walk-in,
 * internal move). Agencies are a small master with their fee terms. Job boards and referrers get
 * named tracking links into an opening; a referral records the referring employee and the
 * reward's progress (paying it is a later package).
 */

export const SOURCE_KEYS = [
  'career_page',
  'referral',
  'agency',
  'job_board',
  'walk_in',
  'internal_move',
] as const;
export type SourceKey = (typeof SOURCE_KEYS)[number];

/** Types HR can pick when entering an application for someone. */
export const STAFF_ENTRY_SOURCES: readonly SourceKey[] = [
  'walk_in',
  'internal_move',
  'referral',
  'agency',
  'job_board',
];

export async function sourceTypeByKey(ex: Executor, orgId: string, key: string) {
  const [row] = await ex
    .select()
    .from(sourceTypes)
    .where(and(eq(sourceTypes.orgId, orgId), eq(sourceTypes.key, key)));
  if (!row) throw new NotFoundError('errors.recruitment.source.unknownType');
  return row;
}

export async function listSourceTypes(s: ScopedSession) {
  return s.list(sourceTypesResource, { orderBy: [asc(sourceTypes.name)] });
}

export async function setSourceTypeActive(s: ScopedSession, sourceTypeId: string, active: boolean) {
  const row = await s.get(sourceTypesResource, sourceTypeId);
  if (row.key === 'career_page' && !active) {
    throw new ValidationError('errors.recruitment.source.careerPageRequired');
  }
  return s.update(sourceTypesResource, sourceTypeId, { active });
}

// ── agencies ─────────────────────────────────────────────────────────────────────────────────────

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

export const agencySchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    contactName: optionalText(120),
    contactEmail: z
      .string()
      .trim()
      .max(200)
      .nullish()
      .transform((v) => v || null)
      .refine((v) => v === null || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)),
    contactPhone: optionalText(30),
    feeTerms: optionalText(1000),
    feePercent: z.number().min(0).max(100).nullish(),
    feeFixedPaise: z
      .union([z.bigint(), z.string().regex(/^\d{1,15}$/)])
      .nullish()
      .transform((v) => (v == null ? null : BigInt(v))),
    agreementFrom: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullish(),
    agreementTo: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullish(),
    active: z.boolean().default(true),
  })
  .refine((a) => a.feePercent == null || a.feeFixedPaise == null, {
    message: 'Give a percentage or a fixed fee, not both',
    path: ['feePercent'],
  })
  .refine((a) => !a.agreementFrom || !a.agreementTo || a.agreementTo >= a.agreementFrom, {
    message: 'The agreement cannot end before it starts',
    path: ['agreementTo'],
  });
export type AgencyInput = z.input<typeof agencySchema>;

export interface AgencyView {
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  feeTerms: string | null;
  feePercent: number | null;
  feeFixedPaise: string | null;
  agreementFrom: string | null;
  agreementTo: string | null;
  active: boolean;
}

const agencyView = (row: typeof agencies.$inferSelect): AgencyView => ({
  id: row.id,
  name: row.name,
  contactName: row.contactName,
  contactEmail: row.contactEmail,
  contactPhone: row.contactPhone,
  feeTerms: row.feeTerms,
  feePercent: row.feePercent === null ? null : Number(row.feePercent),
  feeFixedPaise: row.feeFixedPaise === null ? null : paiseText(row.feeFixedPaise),
  agreementFrom: row.agreementFrom,
  agreementTo: row.agreementTo,
  active: row.active,
});

function agencyValues(input: z.output<typeof agencySchema>) {
  if (input.agreementFrom) assertDate(input.agreementFrom);
  if (input.agreementTo) assertDate(input.agreementTo);
  return {
    name: input.name,
    contactName: input.contactName,
    contactEmail: input.contactEmail,
    contactPhone: input.contactPhone,
    feeTerms: input.feeTerms,
    feePercent: input.feePercent == null ? null : input.feePercent.toFixed(2),
    feeFixedPaise: input.feeFixedPaise,
    agreementFrom: input.agreementFrom ?? null,
    agreementTo: input.agreementTo ?? null,
    active: input.active,
  };
}

export async function listAgencies(s: ScopedSession): Promise<AgencyView[]> {
  return (await s.list(agenciesResource, { orderBy: [asc(agencies.name)] })).map(agencyView);
}

export async function createAgency(s: ScopedSession, raw: AgencyInput): Promise<AgencyView> {
  const input = agencySchema.parse(raw);
  const [dup] = await s.list(agenciesResource, { where: eq(agencies.name, input.name), limit: 1 });
  if (dup) throw new ConflictError('errors.recruitment.agency.nameTaken');
  return agencyView(await s.create(agenciesResource, agencyValues(input)));
}

export async function updateAgency(
  s: ScopedSession,
  agencyId: string,
  raw: AgencyInput,
): Promise<AgencyView> {
  const input = agencySchema.parse(raw);
  const [dup] = await s.list(agenciesResource, { where: eq(agencies.name, input.name), limit: 2 });
  if (dup && dup.id !== agencyId) throw new ConflictError('errors.recruitment.agency.nameTaken');
  return agencyView(await s.update(agenciesResource, agencyId, agencyValues(input)));
}

// ── tracking links ───────────────────────────────────────────────────────────────────────────────

export const trackingLinkSchema = z.object({
  openingId: z.uuid(),
  sourceTypeKey: z.enum(['job_board', 'referral', 'agency', 'career_page']),
  label: z.string().trim().min(2).max(80),
  referrerPersonId: z.uuid().nullish(),
});
export type TrackingLinkInput = z.input<typeof trackingLinkSchema>;

/** A named link into an opening: `/careers/<slug>?src=<ref>`. The opening must have a page. */
export async function createTrackingLink(s: ScopedSession, raw: TrackingLinkInput) {
  const input = trackingLinkSchema.parse(raw);
  const opening = await s.get(openingsResource, input.openingId);
  if (opening.status === 'closed') throw new ConflictError('errors.recruitment.opening.closed');
  const type = await sourceTypeByKey(s.tx, s.actor.orgId, input.sourceTypeKey);
  if (!type.active) throw new ValidationError('errors.recruitment.source.inactive');
  if (input.referrerPersonId) {
    const [person] = await s.tx
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, input.referrerPersonId)));
    if (!person) throw new ValidationError('errors.recruitment.source.unknownPerson');
  }
  const [dup] = await s.tx
    .select({ id: trackingLinks.id })
    .from(trackingLinks)
    .where(and(eq(trackingLinks.openingId, opening.id), eq(trackingLinks.label, input.label)));
  if (dup) throw new ConflictError('errors.recruitment.source.labelTaken');
  const link = await s.create(trackingLinksResource, {
    openingId: opening.id,
    sourceTypeId: type.id,
    label: input.label,
    ref: randomRef(8),
    referrerPersonId: input.referrerPersonId ?? null,
    active: true,
  });
  return { ...link, path: opening.slug ? `/careers/${opening.slug}?src=${link.ref}` : null };
}

export async function setTrackingLinkActive(s: ScopedSession, linkId: string, active: boolean) {
  return s.update(trackingLinksResource, linkId, { active });
}

// ── referral rewards ─────────────────────────────────────────────────────────────────────────────

export const rewardSchema = z.object({
  applicationId: z.uuid(),
  rewardState: z.enum(['eligible', 'due', 'paid', 'not_applicable']),
  eligibleOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish(),
  dueOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish(),
  paidOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish(),
  note: z.string().trim().max(500).nullish(),
});
export type RewardInput = z.input<typeof rewardSchema>;

/** Records where a referral reward stands. Paying it out is a later package. */
export async function updateReferralReward(s: ScopedSession, raw: RewardInput) {
  const input = rewardSchema.parse(raw);
  for (const d of [input.eligibleOn, input.dueOn, input.paidOn]) if (d) assertDate(d);
  if (input.rewardState === 'paid' && !input.paidOn) {
    throw new ValidationError('errors.recruitment.referral.paidDateRequired');
  }
  const [referral] = await s.list(referralsResource, {
    where: eq(applicationReferrals.applicationId, input.applicationId),
    limit: 1,
  });
  if (!referral) throw new NotFoundError();
  return s.update(referralsResource, referral.id, {
    rewardState: input.rewardState,
    eligibleOn: input.eligibleOn ?? null,
    dueOn: input.dueOn ?? null,
    paidOn: input.paidOn ?? null,
    note: input.note ?? null,
  });
}

export interface ReferralView {
  applicationId: string;
  applicationNumber: string;
  applicantName: string;
  openingId: string;
  openingTitle: string;
  referrerPersonId: string;
  referrerName: string;
  rewardState: 'eligible' | 'due' | 'paid' | 'not_applicable';
  eligibleOn: string | null;
  dueOn: string | null;
  paidOn: string | null;
  note: string | null;
}

/** Referrals on applications the viewer may see, newest first. */
export async function listReferrals(s: ScopedSession): Promise<ReferralView[]> {
  const rows = await s.tx
    .select({
      r: applicationReferrals,
      a: applications,
      title: jobOpenings.publicTitle,
      referrer: people.fullName,
    })
    .from(applicationReferrals)
    .innerJoin(applications, eq(applications.id, applicationReferrals.applicationId))
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .innerJoin(people, eq(people.id, applicationReferrals.referrerPersonId))
    .where(
      and(
        await s.where(applicationsResource, 'recruitment.application.read'),
        eq(applicationReferrals.orgId, s.actor.orgId),
      ),
    )
    .orderBy(desc(applicationReferrals.createdAt));
  return rows.map(({ r, a, title, referrer }) => ({
    applicationId: a.id,
    applicationNumber: a.number,
    applicantName: a.fullName,
    openingId: a.openingId,
    openingTitle: title,
    referrerPersonId: r.referrerPersonId,
    referrerName: referrer,
    rewardState: r.rewardState,
    eligibleOn: r.eligibleOn,
    dueOn: r.dueOn,
    paidOn: r.paidOn,
    note: r.note,
  }));
}
