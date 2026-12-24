import { createHash } from 'node:crypto';
import { z } from 'zod';
import { and, desc, eq, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  agencies,
  applicationReferrals,
  applications,
  documents,
  documentTypes,
  jobOpenings,
  people,
  requisitions,
  rolePermissions,
  roleAssignments,
  roles,
  sourceTypes,
  trackingLinks,
  users,
  type Database,
  type Executor,
} from '@solarhr/db';
import {
  ConflictError,
  consumeRateLimit,
  getFieldCipher,
  hasPermission,
  nextNumber,
  notify,
  NotFoundError,
  SensitiveContentError,
  ScopedSession,
  ValidationError,
  withScope,
  type Actor,
} from '@solarhr/core';
import { recruitmentPermissions as p } from '../permissions';
import { applicationsResource } from '../resources';
import { ensureSequenceFormat } from '../requisitions/service';
import { sourceTypeByKey, STAFF_ENTRY_SOURCES, type SourceKey } from '../sources/service';
import { sessionToday } from '../util';
import { APPLICATION_CONSENT, STAFF_CONSENT_METHODS } from './consent';
import { recruitmentEvents } from './events';
import { runApplicationCreatedHooks } from './hooks';
import { checkApplicantAnswers, screeningAnswersSchema } from '../screening/answers';
import {
  applicationAnswersSchema,
  maskEmail,
  maskPhone,
  normalizePhone,
  RESUME_DOCUMENT_TYPE,
  RESUME_OWNER_TYPE,
} from './validate';

type Row = typeof applications.$inferSelect;

/** Applications a candidate may send in an hour, and applications from one address. A shared office or phone network is common, so the address limit is looser. */
export const APPLY_LIMITS = {
  perCandidate: { window: 3600, max: 6 },
  perAddress: { window: 3600, max: 30 },
} as const;

const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

// ── notifications ────────────────────────────────────────────────────────────────────────────────

/** Staff who should hear about applications for a department: HR with org-wide read and that department's holders. */
async function applicationReaders(
  ex: Executor,
  orgId: string,
  departmentId: string,
  today: string,
): Promise<string[]> {
  const rows = await ex
    .select({ userId: roleAssignments.userId })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(users.userType, 'staff'),
        inArray(rolePermissions.permission, [
          p['recruitment.application.read'],
          'recruitment.*',
          '*',
        ]),
        lte(roleAssignments.effectiveFrom, today),
        or(isNull(roleAssignments.effectiveTo), sql`${roleAssignments.effectiveTo} >= ${today}`),
        or(
          eq(roleAssignments.scopeType, 'all'),
          and(
            eq(roleAssignments.scopeType, 'department'),
            eq(roleAssignments.scopeRef, departmentId),
          ),
        ),
      ),
    );
  return [...new Set(rows.map((r) => r.userId))];
}

/** A notification must never fail the application it announces. */
async function notifyQuietly(
  s: ScopedSession,
  event: (typeof recruitmentEvents)[keyof typeof recruitmentEvents],
  recipients: string[],
  vars: { openingTitle: string; applicationNumber: string },
  path: string | undefined,
) {
  if (recipients.length === 0) return;
  try {
    // A savepoint: a refusal part-way leaves no half-written notification behind.
    await s.tx.transaction((inner) =>
      notify(new ScopedSession(inner, s.actor, getFieldCipher()), {
        event,
        recipients,
        vars,
        ...(path ? { link: { path } } : {}),
      }),
    );
  } catch (error) {
    if (!(error instanceof SensitiveContentError)) throw error;
    await notify(s, {
      event,
      recipients,
      vars: { ...vars, openingTitle: 'a position' },
      ...(path ? { link: { path } } : {}),
    });
  }
}

// ── numbering and shared insert ──────────────────────────────────────────────────────────────────

interface NewApplication {
  opening: typeof jobOpenings.$inferSelect;
  requisition: typeof requisitions.$inferSelect;
  candidateUserId: string | null;
  fullName: string;
  phone: string;
  email: string | null;
  answers: Pick<
    Row,
    | 'totalExperienceYears'
    | 'currentLocation'
    | 'noticePeriodDays'
    | 'solarExperience'
    | 'solarExperienceYears'
    | 'experienceSummary'
  >;
  resumeDocumentId: string | null;
  sourceTypeId: string;
  trackingLinkId: string | null;
  trackingRef: string | null;
  agencyId: string | null;
  referrerPersonId: string | null;
  enteredByUserId: string | null;
  consentMethod: string;
  /** Stored as `extra_answers`: `{ screening: { key: answer } }`. */
  extraAnswers?: Record<string, unknown>;
}

async function insertApplication(s: ScopedSession, input: NewApplication): Promise<Row> {
  const orgId = s.actor.orgId;
  // One time for the operation: the application, its first placement and the placement's history
  // share it. It is the application's clock, not the database's, so the demo story's dates reach them.
  const at = new Date();
  const today = await sessionToday(s);
  await ensureSequenceFormat(s.tx, orgId, 'application', 'APP/{FY_SHORT}/{SEQ:5}');
  const { formatted } = await nextNumber(s.tx, {
    orgId,
    kind: 'application',
    legalEntityId: null,
    onDate: today,
  });
  const [row] = await s.tx
    .insert(applications)
    .values({
      orgId,
      number: formatted,
      openingId: input.opening.id,
      requisitionId: input.opening.requisitionId,
      departmentId: input.opening.departmentId,
      legalEntityId: input.opening.legalEntityId,
      candidateUserId: input.candidateUserId,
      fullName: input.fullName,
      phone: input.phone,
      email: input.email,
      ...input.answers,
      extraAnswers: input.extraAnswers ?? {},
      resumeDocumentId: input.resumeDocumentId,
      sourceTypeId: input.sourceTypeId,
      trackingLinkId: input.trackingLinkId,
      trackingRef: input.trackingRef,
      agencyId: input.agencyId,
      enteredByUserId: input.enteredByUserId,
      consentPurpose: APPLICATION_CONSENT.purpose,
      consentText: APPLICATION_CONSENT.text,
      consentVersion: APPLICATION_CONSENT.version,
      consentMethod: input.consentMethod,
      consentedAt: at,
      submittedAt: at,
      createdAt: at,
      updatedAt: at,
      status: 'new',
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  if (input.referrerPersonId) {
    await s.tx.insert(applicationReferrals).values({
      orgId,
      applicationId: row!.id,
      referrerPersonId: input.referrerPersonId,
      rewardState: 'eligible',
      eligibleOn: today,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    });
  }
  // The audit row names the opening and the source, never the applicant's details.
  await s.audit({
    action: 'recruitment.application.submit',
    entityType: 'recruitment.application',
    entityId: row!.id,
    after: {
      number: formatted,
      openingId: input.opening.id,
      sourceTypeId: input.sourceTypeId,
      enteredByStaff: input.enteredByUserId !== null,
    },
  });
  await runApplicationCreatedHooks(s, row!);
  return row!;
}

async function announce(
  s: ScopedSession,
  row: Row,
  opening: typeof jobOpenings.$inferSelect,
  requisition: typeof requisitions.$inferSelect,
  candidateUserId: string | null,
) {
  const today = await sessionToday(s);
  const staff = new Set(await applicationReaders(s.tx, s.actor.orgId, opening.departmentId, today));
  for (const user of [requisition.hiringManagerUserId, requisition.recruiterUserId]) {
    if (user) staff.add(user);
  }
  const vars = { openingTitle: opening.publicTitle, applicationNumber: row.number };
  await notifyQuietly(
    s,
    recruitmentEvents.received,
    [...staff],
    vars,
    `/staff/hiring/openings/${opening.id}`,
  );
  if (candidateUserId) {
    await notifyQuietly(
      s,
      recruitmentEvents.acknowledged,
      [candidateUserId],
      vars,
      '/candidate/applications',
    );
  }
}

async function referrerExists(ex: Executor, orgId: string, personId: string) {
  const [person] = await ex
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, orgId), eq(people.id, personId)));
  if (!person) throw new ValidationError('errors.recruitment.source.unknownPerson');
}

async function assertOpenForApplications(
  s: ScopedSession,
  openingId: string,
  opts: { slug?: string; staff: boolean },
) {
  const today = await sessionToday(s);
  const [opening] = await s.tx
    .select()
    .from(jobOpenings)
    .where(
      and(
        eq(jobOpenings.orgId, s.actor.orgId),
        opts.slug ? eq(jobOpenings.slug, opts.slug) : eq(jobOpenings.id, openingId),
      ),
    )
    .for('update');
  if (!opening) throw new NotFoundError();
  const [requisition] = await s.tx
    .select()
    .from(requisitions)
    .where(eq(requisitions.id, opening.requisitionId));
  const statusOk = opts.staff
    ? opening.status === 'published' || opening.status === 'unpublished'
    : opening.status === 'published';
  const dateOk = opening.closesOn === null || opening.closesOn >= today;
  const reqOk = requisition?.state === 'approved';
  // Not found, not "closed": a candidate is never told about an opening that is not public.
  if (!opts.staff && !(statusOk && reqOk)) throw new NotFoundError();
  if (!statusOk || !reqOk) throw new ConflictError('errors.recruitment.application.notOpen');
  if (!dateOk) throw new ConflictError('errors.recruitment.application.closedDate');
  return { opening, requisition: requisition! };
}

async function assertNoDuplicate(
  s: ScopedSession,
  openingId: string,
  candidateUserId: string | null,
  phone: string,
) {
  const [dup] = await s.tx
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.openingId, openingId),
        or(
          eq(applications.phone, phone),
          candidateUserId ? eq(applications.candidateUserId, candidateUserId) : sql`false`,
        ),
      ),
    )
    .limit(1);
  if (dup) throw new ConflictError('errors.recruitment.application.duplicate');
}

// ── a candidate applies ──────────────────────────────────────────────────────────────────────────

export const submitApplicationSchema = applicationAnswersSchema.and(
  z.object({
    slug: z.string().min(1).max(120),
    resumeDocumentId: z.uuid(),
    consentAccepted: z.literal(true),
    consentVersion: z.string().max(40),
    trackingRef: z.string().max(40).nullish(),
    /** Answers to the opening's screening questions (WP-15), by question key. */
    screeningAnswers: screeningAnswersSchema,
  }),
);
export type SubmitApplicationInput = z.input<typeof submitApplicationSchema>;

async function enforceRateLimits(db: Database, actor: Actor): Promise<void> {
  const user = await consumeRateLimit(
    db,
    actor.orgId,
    `careers-apply:user:${actor.userId}`,
    APPLY_LIMITS.perCandidate,
  );
  const address = await consumeRateLimit(
    db,
    actor.orgId,
    `careers-apply:ip:${hash(actor.request?.ipAddress ?? 'unknown')}`,
    APPLY_LIMITS.perAddress,
  );
  if (!user.allowed || !address.allowed) {
    throw new ConflictError('errors.recruitment.application.rateLimited');
  }
}

/**
 * A signed-in candidate applies to a published opening. The phone number is the one the candidate
 * verified at sign-in, never one typed into the form. Counted against the per-candidate and the
 * per-address limit before anything else, even when the application is then refused.
 */
export async function submitApplication(
  db: Database,
  actor: Actor,
  raw: SubmitApplicationInput,
): Promise<{ id: string; number: string; openingTitle: string }> {
  if (actor.userType !== 'candidate' || !actor.userId) {
    throw new ConflictError('errors.recruitment.application.candidatesOnly');
  }
  await enforceRateLimits(db, actor);
  const input = submitApplicationSchema.parse(raw);
  if (input.consentVersion !== APPLICATION_CONSENT.version) {
    throw new ValidationError('errors.recruitment.application.consentChanged');
  }
  return withScope(db, actor, async (s) => {
    const candidateUserId = actor.userId!;
    const [account] = await s.tx
      .select({ phone: users.phoneNumber, verified: users.phoneNumberVerified })
      .from(users)
      .where(and(eq(users.orgId, actor.orgId), eq(users.id, candidateUserId)));
    if (!account?.phone || !account.verified) {
      throw new ValidationError('errors.recruitment.application.phoneNotVerified');
    }
    const { opening, requisition } = await assertOpenForApplications(s, '', {
      slug: input.slug,
      staff: false,
    });
    await assertNoDuplicate(s, opening.id, candidateUserId, account.phone);
    // The opening's screening questions (data): required ones answered, options valid.
    const screening = await checkApplicantAnswers(s, opening.id, input.screeningAnswers);

    // The resume must be this candidate's own upload of the right type, used once.
    const [resume] = await s.tx
      .select({ id: documents.id, typeKey: documentTypes.key })
      .from(documents)
      .innerJoin(documentTypes, eq(documentTypes.id, documents.documentTypeId))
      .where(
        and(
          eq(documents.orgId, actor.orgId),
          eq(documents.id, input.resumeDocumentId),
          eq(documents.subjectUserId, candidateUserId),
          eq(documents.ownerEntityType, RESUME_OWNER_TYPE),
          eq(documents.status, 'active'),
        ),
      );
    if (!resume || resume.typeKey !== RESUME_DOCUMENT_TYPE) {
      throw new ValidationError('errors.recruitment.application.resumeInvalid');
    }
    const [used] = await s.tx
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.resumeDocumentId, resume.id))
      .limit(1);
    if (used) throw new ValidationError('errors.recruitment.application.resumeInvalid');

    // Source: a tracking link of this opening decides it; otherwise the career page.
    let sourceTypeId: string | null = null;
    let trackingLinkId: string | null = null;
    let referrerPersonId: string | null = null;
    let trackingRef: string | null = null;
    if (input.trackingRef) {
      const [link] = await s.tx
        .select()
        .from(trackingLinks)
        .where(
          and(
            eq(trackingLinks.orgId, actor.orgId),
            eq(trackingLinks.openingId, opening.id),
            eq(trackingLinks.ref, input.trackingRef),
            eq(trackingLinks.active, true),
          ),
        );
      if (link) {
        sourceTypeId = link.sourceTypeId;
        trackingLinkId = link.id;
        trackingRef = link.ref;
        referrerPersonId = link.referrerPersonId;
      }
    }
    const resolvedSourceTypeId =
      sourceTypeId ?? (await sourceTypeByKey(s.tx, actor.orgId, 'career_page')).id;

    const row = await insertApplication(s, {
      opening,
      requisition,
      candidateUserId,
      fullName: input.fullName,
      phone: account.phone,
      email: input.email ?? null,
      answers: {
        totalExperienceYears: input.totalExperienceYears.toFixed(1),
        currentLocation: input.currentLocation,
        noticePeriodDays: input.noticePeriodDays,
        solarExperience: input.solarExperience,
        solarExperienceYears:
          input.solarExperience && input.solarExperienceYears != null
            ? input.solarExperienceYears.toFixed(1)
            : null,
        experienceSummary: input.experienceSummary || null,
      },
      resumeDocumentId: resume.id,
      sourceTypeId: resolvedSourceTypeId,
      trackingLinkId,
      trackingRef,
      agencyId: null,
      referrerPersonId,
      enteredByUserId: null,
      consentMethod: 'portal',
      ...(Object.keys(screening).length > 0 ? { extraAnswers: { screening } } : {}),
    });
    await announce(s, row, opening, requisition, candidateUserId);
    return { id: row.id, number: row.number, openingTitle: opening.publicTitle };
  });
}

export interface MyApplication {
  id: string;
  number: string;
  openingTitle: string;
  department: string;
  status: string;
  submittedAt: string;
  slug: string | null;
  /** The opening is still taking applications. */
  open: boolean;
}

/** A candidate's own applications and nobody else's. */
export async function listMyApplications(db: Database, actor: Actor): Promise<MyApplication[]> {
  if (actor.userType !== 'candidate' || !actor.userId) return [];
  return withScope(db, actor, async (s) => {
    const today = await sessionToday(s);
    const rows = await s.tx
      .select({ a: applications, o: jobOpenings })
      .from(applications)
      .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
      .where(
        and(eq(applications.orgId, actor.orgId), eq(applications.candidateUserId, actor.userId!)),
      )
      .orderBy(desc(applications.submittedAt));
    const depts = new Map(
      (
        await s.tx.execute<{ id: string; name: string }>(
          sql`select id, name from departments where org_id = ${actor.orgId}`,
        )
      ).rows.map((d) => [d.id, d.name]),
    );
    return rows.map(({ a, o }) => ({
      id: a.id,
      number: a.number,
      openingTitle: o.publicTitle,
      department: depts.get(o.departmentId) ?? '',
      status: a.status,
      submittedAt: a.submittedAt.toISOString(),
      slug: o.slug,
      open: o.status === 'published' && (o.closesOn === null || o.closesOn >= today),
    }));
  });
}

// ── staff ────────────────────────────────────────────────────────────────────────────────────────

export interface ApplicationView {
  id: string;
  number: string;
  openingId: string;
  openingTitle: string;
  fullName: string;
  phone: string;
  email: string | null;
  contactMasked: boolean;
  totalExperienceYears: number | null;
  currentLocation: string | null;
  noticePeriodDays: number | null;
  solarExperience: boolean | null;
  solarExperienceYears: number | null;
  experienceSummary: string | null;
  resumeDocumentId: string | null;
  sourceKey: string;
  sourceName: string;
  trackingLabel: string | null;
  agencyName: string | null;
  referrer: {
    personId: string;
    name: string;
    rewardState: 'eligible' | 'due' | 'paid' | 'not_applicable';
  } | null;
  enteredByStaff: boolean;
  consent: { purpose: string; version: string; method: string; at: string };
  status: string;
  submittedAt: string;
}

async function toViews(s: ScopedSession, rows: Row[]): Promise<ApplicationView[]> {
  if (rows.length === 0) return [];
  const orgId = s.actor.orgId;
  const unmasked = hasPermission(s.actor, p['recruitment.application.contact.read']);
  const ids = rows.map((r) => r.id);
  const types = await s.tx.select().from(sourceTypes).where(eq(sourceTypes.orgId, orgId));
  const openings = await s.tx
    .select({ id: jobOpenings.id, title: jobOpenings.publicTitle })
    .from(jobOpenings)
    .where(
      and(
        eq(jobOpenings.orgId, orgId),
        inArray(
          jobOpenings.id,
          rows.map((r) => r.openingId),
        ),
      ),
    );
  const links = await s.tx
    .select({ id: trackingLinks.id, label: trackingLinks.label })
    .from(trackingLinks)
    .where(eq(trackingLinks.orgId, orgId));
  const agencyRows = await s.tx
    .select({ id: agencies.id, name: agencies.name })
    .from(agencies)
    .where(eq(agencies.orgId, orgId));
  const referrals = await s.tx
    .select({
      applicationId: applicationReferrals.applicationId,
      personId: applicationReferrals.referrerPersonId,
      name: people.fullName,
      rewardState: applicationReferrals.rewardState,
    })
    .from(applicationReferrals)
    .innerJoin(people, eq(people.id, applicationReferrals.referrerPersonId))
    .where(
      and(eq(applicationReferrals.orgId, orgId), inArray(applicationReferrals.applicationId, ids)),
    );
  const typeOf = new Map(types.map((t) => [t.id, t]));
  const openingTitle = new Map(openings.map((o) => [o.id, o.title]));
  const linkLabel = new Map(links.map((l) => [l.id, l.label]));
  const agencyName = new Map(agencyRows.map((a) => [a.id, a.name]));
  const referralOf = new Map(referrals.map((r) => [r.applicationId, r]));
  return rows.map((row) => {
    const referral = referralOf.get(row.id);
    return {
      id: row.id,
      number: row.number,
      openingId: row.openingId,
      openingTitle: openingTitle.get(row.openingId) ?? '',
      fullName: row.fullName,
      phone: unmasked ? row.phone : maskPhone(row.phone),
      email: row.email === null ? null : unmasked ? row.email : maskEmail(row.email),
      contactMasked: !unmasked,
      totalExperienceYears:
        row.totalExperienceYears === null ? null : Number(row.totalExperienceYears),
      currentLocation: row.currentLocation,
      noticePeriodDays: row.noticePeriodDays,
      solarExperience: row.solarExperience,
      solarExperienceYears:
        row.solarExperienceYears === null ? null : Number(row.solarExperienceYears),
      experienceSummary: row.experienceSummary,
      resumeDocumentId: row.resumeDocumentId,
      sourceKey: typeOf.get(row.sourceTypeId)?.key ?? '',
      sourceName: typeOf.get(row.sourceTypeId)?.name ?? '',
      trackingLabel: row.trackingLinkId ? (linkLabel.get(row.trackingLinkId) ?? null) : null,
      agencyName: row.agencyId ? (agencyName.get(row.agencyId) ?? null) : null,
      referrer: referral
        ? { personId: referral.personId, name: referral.name, rewardState: referral.rewardState }
        : null,
      enteredByStaff: row.enteredByUserId !== null,
      consent: {
        purpose: row.consentPurpose,
        version: row.consentVersion,
        method: row.consentMethod,
        at: row.consentedAt.toISOString(),
      },
      status: row.status,
      submittedAt: row.submittedAt.toISOString(),
    };
  });
}

/** Applications in the viewer's scope, newest first; phone and e-mail masked without the permission. */
export async function listApplications(
  s: ScopedSession,
  filter: { openingId?: string | undefined } = {},
): Promise<ApplicationView[]> {
  const rows = await s.list(applicationsResource, {
    where: filter.openingId ? eq(applications.openingId, filter.openingId) : undefined,
    orderBy: [desc(applications.submittedAt)],
    limit: 500,
  });
  return toViews(s, rows);
}

export async function getApplication(
  s: ScopedSession,
  applicationId: string,
): Promise<ApplicationView> {
  const row = await s.get(applicationsResource, applicationId);
  return (await toViews(s, [row]))[0]!;
}

export const enterApplicationSchema = z.object({
  openingId: z.uuid(),
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(8).max(20),
  email: z.email().max(200).nullish(),
  totalExperienceYears: z.number().min(0).max(60).nullish(),
  currentLocation: z.string().trim().max(120).nullish(),
  noticePeriodDays: z.number().int().min(0).max(365).nullish(),
  solarExperience: z.boolean().nullish(),
  solarExperienceYears: z.number().min(0).max(60).nullish(),
  experienceSummary: z.string().trim().max(1500).nullish(),
  sourceKey: z.enum(['walk_in', 'internal_move', 'referral', 'agency', 'job_board']),
  agencyId: z.uuid().nullish(),
  referrerPersonId: z.uuid().nullish(),
  trackingLinkId: z.uuid().nullish(),
  resumeDocumentId: z.uuid().nullish(),
  consentMethod: z.enum(STAFF_CONSENT_METHODS),
  consentConfirmed: z.literal(true),
});
export type EnterApplicationInput = z.input<typeof enterApplicationSchema>;

/**
 * HR enters an application for someone (walk-in, internal move, referral, agency, job board).
 * Marked as entered by staff; the consent HR obtained is recorded with how it was obtained.
 */
export async function enterApplication(
  s: ScopedSession,
  raw: EnterApplicationInput,
): Promise<ApplicationView> {
  const input = enterApplicationSchema.parse(raw);
  if (!STAFF_ENTRY_SOURCES.includes(input.sourceKey as SourceKey)) {
    throw new ValidationError('errors.recruitment.source.unknownType');
  }
  const orgId = s.actor.orgId;
  const phone = normalizePhone(input.phone);
  if (!phone) throw new ValidationError('errors.recruitment.application.badPhone');
  const { opening, requisition } = await assertOpenForApplications(s, input.openingId, {
    staff: true,
  });
  const allowed = await s.allows(applicationsResource, p['recruitment.application.create'], {
    orgId,
    departmentId: opening.departmentId,
    legalEntityId: opening.legalEntityId,
  });
  if (!allowed) throw new NotFoundError();

  const type = await sourceTypeByKey(s.tx, orgId, input.sourceKey);
  if (!type.active) throw new ValidationError('errors.recruitment.source.inactive');
  let agencyId: string | null = null;
  if (input.sourceKey === 'agency') {
    const [agency] = input.agencyId
      ? await s.tx
          .select()
          .from(agencies)
          .where(and(eq(agencies.orgId, orgId), eq(agencies.id, input.agencyId)))
      : [];
    if (!agency || !agency.active)
      throw new ValidationError('errors.recruitment.source.agencyRequired');
    agencyId = agency.id;
  }
  let referrerPersonId: string | null = null;
  if (input.sourceKey === 'referral') {
    if (!input.referrerPersonId) {
      throw new ValidationError('errors.recruitment.source.referrerRequired');
    }
    await referrerExists(s.tx, orgId, input.referrerPersonId);
    referrerPersonId = input.referrerPersonId;
  }
  let trackingLinkId: string | null = null;
  let trackingRef: string | null = null;
  if (input.trackingLinkId) {
    const [link] = await s.tx
      .select()
      .from(trackingLinks)
      .where(
        and(
          eq(trackingLinks.orgId, orgId),
          eq(trackingLinks.openingId, opening.id),
          eq(trackingLinks.id, input.trackingLinkId),
        ),
      );
    if (!link) throw new ValidationError('errors.recruitment.source.unknownLink');
    trackingLinkId = link.id;
    trackingRef = link.ref;
  }
  // A person who already has a candidate account (same verified number) sees this application too.
  const [account] = await s.tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(eq(users.orgId, orgId), eq(users.phoneNumber, phone), eq(users.userType, 'candidate')),
    );
  await assertNoDuplicate(s, opening.id, account?.id ?? null, phone);

  if (input.resumeDocumentId) {
    const [doc] = await s.tx
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.orgId, orgId), eq(documents.id, input.resumeDocumentId)));
    if (!doc) throw new ValidationError('errors.recruitment.application.resumeInvalid');
  }
  if (input.solarExperience && input.solarExperienceYears == null) {
    throw new ValidationError('errors.recruitment.application.bad');
  }
  const row = await insertApplication(s, {
    opening,
    requisition,
    candidateUserId: account?.id ?? null,
    fullName: input.fullName,
    phone,
    email: input.email ?? null,
    answers: {
      totalExperienceYears:
        input.totalExperienceYears == null ? null : input.totalExperienceYears.toFixed(1),
      currentLocation: input.currentLocation || null,
      noticePeriodDays: input.noticePeriodDays ?? null,
      solarExperience: input.solarExperience ?? null,
      solarExperienceYears:
        input.solarExperience && input.solarExperienceYears != null
          ? input.solarExperienceYears.toFixed(1)
          : null,
      experienceSummary: input.experienceSummary || null,
    },
    resumeDocumentId: input.resumeDocumentId ?? null,
    sourceTypeId: type.id,
    trackingLinkId,
    trackingRef,
    agencyId,
    referrerPersonId,
    enteredByUserId: s.actor.userId,
    consentMethod: input.consentMethod,
  });
  await announce(s, row, opening, requisition, account?.id ?? null);
  return (await toViews(s, [row]))[0]!;
}

/** The resume of an application the viewer may see (id only; the file goes through the document store). */
export async function resumeOf(s: ScopedSession, applicationId: string): Promise<string> {
  const row = await s.get(applicationsResource, applicationId);
  if (!row.resumeDocumentId) throw new NotFoundError();
  return row.resumeDocumentId;
}

/** The signed-in candidate's own name and verified phone (for pre-filling and for the review step). */
export async function getCandidateProfile(
  db: Database,
  actor: Actor,
): Promise<{ name: string; phone: string | null }> {
  if (actor.userType !== 'candidate' || !actor.userId) {
    throw new ConflictError('errors.recruitment.application.candidatesOnly');
  }
  return withScope(db, actor, async (s) => {
    const [row] = await s.tx
      .select({ name: users.name, phone: users.phoneNumber, verified: users.phoneNumberVerified })
      .from(users)
      .where(and(eq(users.orgId, actor.orgId), eq(users.id, actor.userId!)));
    return { name: row?.name ?? '', phone: row?.verified ? (row.phone ?? null) : null };
  });
}
