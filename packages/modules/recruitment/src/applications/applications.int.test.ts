import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  requestDownload,
  requestOwnedUpload,
  storeDocument,
  storeOwnedDocument,
} from '@solarhr/core/documents';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { AccessDeniedError, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { registerOrgModule } from '@solarhr/module-org';
import {
  APPLICATION_CONSENT,
  APPLY_LIMITS,
  RESUME_OWNER_TYPE,
  closeOpening,
  createTrackingLink,
  enterApplication,
  getApplication,
  getPublicOpening,
  listAgencies,
  listApplications,
  listMyApplications,
  listPublicOpenings,
  listReferrals,
  publishOpening,
  setTrackingLinkActive,
  submitApplication,
  unpublishOpening,
  updateOpening,
  updateReferralReward,
  applicationsResource,
  type SubmitApplicationInput,
} from '../index';
import {
  createCandidate,
  createStaffWithRole,
  seedRecruitmentForTest,
  type TestStaff,
} from '../testing';

registerOrgModule();
const gate = await databaseTestGate();

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

const SLUG = 'quality-engineer-ahmedabad-demo';
const pdf = (extra = 64) =>
  Buffer.concat([Buffer.from('%PDF-1.4\n% invented resume for tests\n'), Buffer.alloc(extra, 32)]);

describe.skipIf(!gate.available)('applications, public pages and sources (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let qaManager: TestStaff;
  let engManager: TestStaff;
  let openingId: string;
  let deptId: string;
  let boardLinkId: string;

  const as = async <R>(
    who: string | TestStaff | Actor,
    work: Parameters<typeof withScope<R>>[2],
  ) => {
    const actor =
      typeof who === 'string' ? await t.actor(who) : 'actor' in who ? await who.actor() : who;
    return withScope(t.client.db, actor, work);
  };

  /** The candidate uploads a resume, as the upload route does: their own session, the resume type. */
  const upload = async (
    candidate: { id: string; actor: () => Promise<Actor> },
    file: { bytes: Buffer; mediaType?: string; name?: string } = { bytes: pdf() },
  ) => {
    const actor = await candidate.actor();
    return withScope(t.client.db, actor, async (s) => {
      const { document } = await storeDocument(
        s,
        {
          typeKey: 'resume',
          ownerEntityType: RESUME_OWNER_TYPE,
          ownerEntityId: candidate.id,
          subjectUserId: candidate.id,
          title: 'Resume',
          fileName: file.name ?? 'resume.pdf',
          mediaType: file.mediaType ?? 'application/pdf',
          bytes: file.bytes,
        },
        { store: storage.store },
      );
      return document.id;
    });
  };

  const answers = (resumeDocumentId: string, extra: Partial<SubmitApplicationInput> = {}) =>
    ({
      slug: SLUG,
      fullName: 'Chitra Demo-Candidate',
      email: 'chitra@example.test',
      totalExperienceYears: 4,
      currentLocation: 'Pune',
      noticePeriodDays: 30,
      solarExperience: true,
      solarExperienceYears: 2,
      experienceSummary: 'Quality checks on rooftop plants.',
      resumeDocumentId,
      consentAccepted: true,
      consentVersion: APPLICATION_CONSENT.version,
      ...extra,
    }) as SubmitApplicationInput;

  const apply = async (
    candidate: { id: string; actor: (r?: { ipAddress?: string }) => Promise<Actor> },
    extra: Partial<SubmitApplicationInput> = {},
    ip?: string,
  ) => {
    const resume = await upload(candidate);
    return submitApplication(
      t.client.db,
      await candidate.actor(ip ? { ipAddress: ip } : undefined),
      answers(resume, extra),
    );
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedRecruitmentForTest(t);
    storage = await createTestObjectStore();
    deptId = t.id('department:QA');
    qaManager = await createStaffWithRole(t, {
      name: 'Qadir Demo-Quality',
      roleKey: 'hiring_manager',
      scope: { department: 'QA' },
    });
    engManager = await createStaffWithRole(t, {
      name: 'Esha Demo-Engineering',
      roleKey: 'hiring_manager',
      scope: { department: 'ENG' },
    });
    const { rows } = await t.client.pool.query(`select id from job_openings where slug = $1`, [
      SLUG,
    ]);
    openingId = rows[0].id;
    const link = await t.client.pool.query(
      `select id from opening_tracking_links where ref = 'demoboard'`,
    );
    boardLinkId = link.rows[0].id;
  });
  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  // ── what the public may see ────────────────────────────────────────────────────────────────────

  it('serves a published opening with an allow-listed set of fields: no budget, seat or requisition', async () => {
    const listing = await listPublicOpenings(t.client.db, t.orgId);
    expect(listing.openings.map((o) => o.slug)).toEqual([SLUG]);
    const found = await getPublicOpening(t.client.db, t.orgId, SLUG);
    expect(found.state).toBe('open');
    if (found.state !== 'open') return;
    expect(Object.keys(found.opening).sort()).toEqual(
      [
        'closesOn',
        'department',
        'description',
        'employmentType',
        'experience',
        'keyRequirements',
        'location',
        'pay',
        'publishedAt',
        'slug',
        'summary',
        'title',
      ].sort(),
    );
    const everything = JSON.stringify([listing, found]);
    expect(everything).not.toMatch(/budget|60000000|84000000|REQ\/|requisition|positionId|POS-\d/i);
    expect(found.opening.pay).toBeNull(); // pay is off by default
  });

  it('shows pay only when HR switched it on and typed a figure for candidates', async () => {
    await as('hradmin', (s) => unpublishOpening(s, openingId));
    await as('hradmin', (s) =>
      updateOpening(s, openingId, { showPay: true, payText: 'INR 6–8 LPA' }),
    );
    await as('hradmin', (s) => publishOpening(s, openingId));
    const found = await getPublicOpening(t.client.db, t.orgId, SLUG);
    expect(found.state === 'open' && found.opening.pay).toBe('INR 6–8 LPA');
    expect(JSON.stringify(found)).not.toMatch(/60000000|84000000/);
    await as('hradmin', (s) => unpublishOpening(s, openingId));
    await as('hradmin', (s) => updateOpening(s, openingId, { showPay: false }));
    await as('hradmin', (s) => publishOpening(s, openingId));
  });

  // ── applying ───────────────────────────────────────────────────────────────────────────────────

  it('enforces resume type, size and content on the server', async () => {
    const candidate = await createCandidate(t, 'Resume Demo-Tester');
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(
      await errorOf(upload(candidate, { bytes: png, mediaType: 'image/png', name: 'a.png' })),
    ).toMatchObject({ code: 'errors.documents.mediaTypeNotAllowed' });
    expect(
      await errorOf(
        upload(candidate, {
          bytes: Buffer.from('<script>alert(1)</script>'),
          mediaType: 'application/pdf',
        }),
      ),
    ).toMatchObject({ code: 'errors.documents.contentMismatch' });
    expect(await errorOf(upload(candidate, { bytes: pdf(5 * 1024 * 1024 + 1) }))).toMatchObject({
      code: 'errors.documents.tooLarge',
    });
    expect(await errorOf(upload(candidate, { bytes: Buffer.alloc(0) }))).toBeInstanceOf(Error);
    // A real PDF and a real .docx (a zip) are fine.
    expect(typeof (await upload(candidate))).toBe('string');
    expect(
      typeof (await upload(candidate, {
        bytes: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40)]),
        mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        name: 'resume.docx',
      })),
    ).toBe('string');
  });

  it('stores an application with the answers, source, consent and status new; refuses a second one; notifies HR and the hiring manager', async () => {
    const candidate = await createCandidate(t, 'Chitra Demo-Candidate');
    const result = await apply(candidate);
    expect(result.number).toMatch(/^APP\/\d{2}-\d{2}\/\d{5}$/);

    const rows = await t.client.pool.query(`select * from applications where id = $1`, [result.id]);
    const row = rows.rows[0];
    expect(row.status).toBe('new');
    expect(row.candidate_user_id).toBe(candidate.id);
    expect(row.phone).toBe(candidate.phone); // the verified number, not typed text
    expect(row.entered_by_user_id).toBeNull();
    expect(row.department_id).toBe(deptId);
    expect(Number(row.total_experience_years)).toBe(4);
    expect(row.solar_experience).toBe(true);
    expect(Number(row.solar_experience_years)).toBe(2);
    expect(row.notice_period_days).toBe(30);
    expect(row.resume_document_id).not.toBeNull();
    expect(row.consent_text).toBe(APPLICATION_CONSENT.text);
    expect(row.consent_purpose).toBe(APPLICATION_CONSENT.purpose);
    expect(row.consent_version).toBe(APPLICATION_CONSENT.version);
    expect(row.consent_method).toBe('portal');
    const source = await t.client.pool.query(
      `select key from recruitment_source_types where id = $1`,
      [row.source_type_id],
    );
    expect(source.rows[0].key).toBe('career_page');

    // No personal details in the audit trail.
    const audit = await t.client.pool.query(
      `select * from audit_log where entity_type = 'recruitment.application' and entity_id = $1`,
      [result.id],
    );
    expect(audit.rowCount).toBeGreaterThan(0);
    expect(JSON.stringify(audit.rows)).not.toContain(candidate.phone);
    expect(JSON.stringify(audit.rows)).not.toContain('chitra@example.test');

    // Notifications: HR and the hiring manager hear about it; the candidate gets an acknowledgement
    // in the app, and an SMS goes to the delivery outbox.
    const received = await t.client.pool.query(
      `select user_id from notifications where event_key = 'recruitment.application.received'`,
    );
    const hrUsers = received.rows.map((r) => r.user_id);
    expect(hrUsers).toContain(t.userId('hradmin'));
    expect(hrUsers).toContain(t.userId('manager')); // the requisition's hiring manager
    expect(hrUsers).toContain(qaManager.id); // holds the department's application read
    expect(hrUsers).not.toContain(candidate.id);
    const ack = await t.client.pool.query(
      `select channel from notification_deliveries where event_key = 'recruitment.application.acknowledged' and user_id = $1`,
      [candidate.id],
    );
    expect(ack.rows.map((r) => r.channel)).toEqual(['sms']);
    const inApp = await t.client.pool.query(
      `select title, body from notifications where event_key = 'recruitment.application.acknowledged' and user_id = $1`,
      [candidate.id],
    );
    expect(inApp.rowCount).toBe(1);
    expect(inApp.rows[0].body).toContain(result.number);

    // Duplicate: same candidate, same opening.
    expect(await errorOf(apply(candidate))).toMatchObject({
      code: 'errors.recruitment.application.duplicate',
    });
    expect(
      (
        await t.client.pool.query(
          `select count(*)::int n from applications where candidate_user_id = $1`,
          [candidate.id],
        )
      ).rows[0].n,
    ).toBe(1);
  });

  it('refuses a resume that is not the candidate’s own, consent that was not given, and unpublished openings', async () => {
    const a = await createCandidate(t, 'Anil Demo-Applicant');
    const b = await createCandidate(t, 'Bela Demo-Applicant');
    const someoneElses = await upload(b);
    expect(
      await errorOf(submitApplication(t.client.db, await a.actor(), answers(someoneElses))),
    ).toMatchObject({ code: 'errors.recruitment.application.resumeInvalid' });
    const own = await upload(a);
    expect(
      await errorOf(
        submitApplication(t.client.db, await a.actor(), {
          ...answers(own),
          consentAccepted: false as never,
        }),
      ),
    ).toBeInstanceOf(Error);
    expect(
      await errorOf(
        submitApplication(t.client.db, await a.actor(), answers(own, { consentVersion: 'old' })),
      ),
    ).toMatchObject({ code: 'errors.recruitment.application.consentChanged' });
    expect(
      await errorOf(
        submitApplication(t.client.db, await a.actor(), answers(own, { slug: 'no-such-opening' })),
      ),
    ).toBeInstanceOf(Error);
    // Staff cannot use the candidate route.
    const staff = await t.actor('hradmin');
    expect(await errorOf(submitApplication(t.client.db, staff, answers(own)))).toMatchObject({
      code: 'errors.recruitment.application.candidatesOnly',
    });
    expect(
      (
        await t.client.pool.query(
          `select count(*)::int n from applications where candidate_user_id in ($1,$2)`,
          [a.id, b.id],
        )
      ).rows[0].n,
    ).toBe(0);
  });

  it('holds rate limits per candidate and per address', async () => {
    // Per candidate: attempts count even when refused for another reason.
    const spammer = await createCandidate(t, 'Sam Demo-Spammer');
    const missing = '00000000-0000-4000-8000-000000000000';
    for (let i = 0; i < APPLY_LIMITS.perCandidate.max; i += 1) {
      const error = await errorOf(
        submitApplication(t.client.db, await spammer.actor(), answers(missing)),
      );
      expect(error).toMatchObject({ code: 'errors.recruitment.application.resumeInvalid' });
    }
    expect(
      await errorOf(submitApplication(t.client.db, await spammer.actor(), answers(missing))),
    ).toMatchObject({ code: 'errors.recruitment.application.rateLimited' });

    // Per address: many candidates behind one address share a (larger) budget.
    const ip = '203.0.113.77';
    const crowd = await Promise.all(
      Array.from({ length: 7 }, (_, i) => createCandidate(t, `Crowd Demo-${i}`)),
    );
    let refused = 0;
    for (let i = 0; i < APPLY_LIMITS.perAddress.max + 3; i += 1) {
      const who = crowd[i % crowd.length]!;
      const error = await errorOf(
        submitApplication(t.client.db, await who.actor({ ipAddress: ip }), answers(missing)),
      );
      if (
        (error as { code?: string } | undefined)?.code ===
        'errors.recruitment.application.rateLimited'
      ) {
        refused += 1;
      }
    }
    expect(refused).toBeGreaterThanOrEqual(3);
    // A candidate from another address is not affected.
    const other = await createCandidate(t, 'Olga Demo-Elsewhere');
    expect(await errorOf(apply(other, {}, '198.51.100.9'))).toBeUndefined();
  });

  it('shows a candidate only their own applications', async () => {
    const mine = await createCandidate(t, 'Mina Demo-Mine');
    const theirs = await createCandidate(t, 'Tara Demo-Theirs');
    await apply(mine);
    await apply(theirs);
    const own = await listMyApplications(t.client.db, await mine.actor());
    expect(own).toHaveLength(1);
    expect(own[0]!.openingTitle).toBe('Quality Engineer');
    const others = await listMyApplications(t.client.db, await theirs.actor());
    expect(others).toHaveLength(1);
    expect(others[0]!.id).not.toBe(own[0]!.id);
    // A candidate holds no permission on the staff views.
    const candidateActor = await mine.actor();
    expect(
      await errorOf(withScope(t.client.db, candidateActor, (s) => s.list(applicationsResource))),
    ).toBeInstanceOf(AccessDeniedError);
    expect(await listMyApplications(t.client.db, await t.actor('hradmin'))).toEqual([]);
  });

  it('another candidate cannot read or add to someone else\u2019s resume, and the generic upload routes refuse the resume owner type', async () => {
    const owner = await createCandidate(t, 'Olive Demo-Owner');
    const other = await createCandidate(t, 'Otto Demo-Other');
    const resumeId = await upload(owner);
    // The other candidate cannot read it (not in their scope).
    expect(
      await errorOf(
        withScope(t.client.db, await other.actor(), (s) => requestDownload(s, resumeId)),
      ),
    ).toBeInstanceOf(Error);
    // The client-driven paths take scope from a registered owner; this owner type is not one, so
    // nobody can use them to attach a file to an application (or to anyone's resume).
    const viaGeneric = withScope(t.client.db, await other.actor(), (s) =>
      requestOwnedUpload(s, {
        typeKey: 'resume',
        ownerEntityType: RESUME_OWNER_TYPE,
        ownerEntityId: owner.id,
        title: 'Resume',
        fileName: 'resume.pdf',
        mediaType: 'application/pdf',
        sizeBytes: 100,
      } as never),
    );
    expect(await errorOf(viaGeneric)).toBeInstanceOf(Error);
    const viaStore = withScope(t.client.db, await other.actor(), (s) =>
      storeOwnedDocument(s, {
        typeKey: 'resume',
        ownerEntityType: RESUME_OWNER_TYPE,
        ownerEntityId: owner.id,
        title: 'Resume',
        fileName: 'resume.pdf',
        mediaType: 'application/pdf',
        bytes: pdf(),
      } as never),
    );
    expect(await errorOf(viaStore)).toBeInstanceOf(Error);
    // And it cannot be attached to an application of theirs.
    expect(
      await errorOf(submitApplication(t.client.db, await other.actor(), answers(resumeId))),
    ).toMatchObject({ code: 'errors.recruitment.application.resumeInvalid' });
  });

  // ── sources ────────────────────────────────────────────────────────────────────────────────────

  it('attributes an application to a tracked job-board link, and ignores an inactive or unknown reference', async () => {
    const viaBoard = await createCandidate(t, 'Bina Demo-Board');
    const result = await apply(viaBoard, { trackingRef: 'demoboard' });
    const view = await as('hradmin', (s) => getApplication(s, result.id));
    expect(view.sourceKey).toBe('job_board');
    expect(view.trackingLabel).toBe('Demo job board');

    const unknown = await createCandidate(t, 'Uma Demo-Unknown');
    const r2 = await apply(unknown, { trackingRef: 'nosuchref' });
    expect((await as('hradmin', (s) => getApplication(s, r2.id))).sourceKey).toBe('career_page');

    await as('hradmin', (s) => setTrackingLinkActive(s, boardLinkId, false));
    const late = await createCandidate(t, 'Lata Demo-Late');
    const r3 = await apply(late, { trackingRef: 'demoboard' });
    expect((await as('hradmin', (s) => getApplication(s, r3.id))).sourceKey).toBe('career_page');
    await as('hradmin', (s) => setTrackingLinkActive(s, boardLinkId, true));
  });

  it('records a referral with the referring employee and the reward state', async () => {
    const referrerPersonId = t.id('person:POS-0003'); // Rohan Demo-Iyer, a seeded employee
    const link = await as('hradmin', (s) =>
      createTrackingLink(s, {
        openingId,
        sourceTypeKey: 'referral',
        label: 'Referred by Rohan',
        referrerPersonId,
      }),
    );
    expect(link.path).toBe(`/careers/${SLUG}?src=${link.ref}`);
    const candidate = await createCandidate(t, 'Ravi Demo-Referred');
    const result = await apply(candidate, { trackingRef: link.ref });
    const view = await as('hradmin', (s) => getApplication(s, result.id));
    expect(view.sourceKey).toBe('referral');
    expect(view.referrer).toMatchObject({ name: 'Rohan Demo-Iyer', rewardState: 'eligible' });

    await as('hradmin', (s) =>
      updateReferralReward(s, {
        applicationId: result.id,
        rewardState: 'due',
        dueOn: '2027-03-01',
      }),
    );
    expect(
      await errorOf(
        as('hradmin', (s) =>
          updateReferralReward(s, { applicationId: result.id, rewardState: 'paid' }),
        ),
      ),
    ).toMatchObject({
      code: 'errors.recruitment.referral.paidDateRequired',
    });
    await as('hradmin', (s) =>
      updateReferralReward(s, {
        applicationId: result.id,
        rewardState: 'paid',
        paidOn: '2027-03-05',
      }),
    );
    const referrals = await as('hradmin', (s) => listReferrals(s));
    expect(referrals.find((r) => r.applicationId === result.id)).toMatchObject({
      rewardState: 'paid',
      paidOn: '2027-03-05',
      referrerName: 'Rohan Demo-Iyer',
    });
    // Only people who may manage sources can change a reward.
    expect(
      await errorOf(
        as(qaManager, (s) =>
          updateReferralReward(s, { applicationId: result.id, rewardState: 'not_applicable' }),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('lets HR enter an application for a walk-in or through an agency, marked as entered by staff, with consent recorded', async () => {
    const walkIn = await as('hradmin', (s) =>
      enterApplication(s, {
        openingId,
        fullName: 'Walter Demo-Walkin',
        phone: '90000 55501',
        email: 'walter@example.test',
        totalExperienceYears: 3,
        currentLocation: 'Ahmedabad',
        sourceKey: 'walk_in',
        consentMethod: 'paper',
        consentConfirmed: true,
      }),
    );
    expect(walkIn.enteredByStaff).toBe(true);
    expect(walkIn.sourceKey).toBe('walk_in');
    expect(walkIn.consent).toMatchObject({ method: 'paper', purpose: 'recruitment' });
    expect(walkIn.phone).toBe('+919000055501');

    const agencies = await as('hradmin', (s) => listAgencies(s));
    const agency = agencies.find((a) => a.name.startsWith('Demo Talent Partners'))!;
    expect(agency.feeTerms).toContain('8.33%');
    expect(agency.feePercent).toBe(8.33);
    const viaAgency = await as('hradmin', (s) =>
      enterApplication(s, {
        openingId,
        fullName: 'Agnes Demo-Agency',
        phone: '+919000055502',
        sourceKey: 'agency',
        agencyId: agency.id,
        consentMethod: 'email',
        consentConfirmed: true,
      }),
    );
    expect(viaAgency.sourceKey).toBe('agency');
    expect(viaAgency.agencyName).toBe(agency.name);
    // An agency source needs an agency; a referral needs the referrer; the same phone twice is refused.
    const missingAgency = await errorOf(
      as('hradmin', (s) =>
        enterApplication(s, {
          openingId,
          fullName: 'No Demo-Agency',
          phone: '+919000055503',
          sourceKey: 'agency',
          consentMethod: 'paper',
          consentConfirmed: true,
        }),
      ),
    );
    expect(missingAgency).toMatchObject({ code: 'errors.recruitment.source.agencyRequired' });
    const missingReferrer = await errorOf(
      as('hradmin', (s) =>
        enterApplication(s, {
          openingId,
          fullName: 'No Demo-Referrer',
          phone: '+919000055504',
          sourceKey: 'referral',
          consentMethod: 'paper',
          consentConfirmed: true,
        }),
      ),
    );
    expect(missingReferrer).toMatchObject({ code: 'errors.recruitment.source.referrerRequired' });
    const samePhone = await errorOf(
      as('hradmin', (s) =>
        enterApplication(s, {
          openingId,
          fullName: 'Walter Again',
          phone: '+919000055501',
          sourceKey: 'walk_in',
          consentMethod: 'paper',
          consentConfirmed: true,
        }),
      ),
    );
    expect(samePhone).toMatchObject({ code: 'errors.recruitment.application.duplicate' });
    // Consent is required to enter one.
    expect(
      await errorOf(
        as('hradmin', (s) =>
          enterApplication(s, {
            openingId,
            fullName: 'No Demo-Consent',
            phone: '+919000055505',
            sourceKey: 'walk_in',
            consentMethod: 'paper',
            consentConfirmed: false as never,
          }),
        ),
      ),
    ).toBeInstanceOf(Error);
  });

  it('masks phone and e-mail for staff without the contact permission, and scopes by department', async () => {
    const forHr = await as('hradmin', (s) => listApplications(s, { openingId }));
    expect(forHr.length).toBeGreaterThan(3);
    expect(forHr.every((a) => !a.contactMasked)).toBe(true);
    expect(forHr.find((a) => a.fullName === 'Walter Demo-Walkin')!.phone).toBe('+919000055501');

    const forManager = await as(qaManager, (s) => listApplications(s, { openingId }));
    expect(forManager.length).toBe(forHr.length);
    const walter = forManager.find((a) => a.fullName === 'Walter Demo-Walkin')!;
    expect(walter.contactMasked).toBe(true);
    expect(walter.phone).toBe('+91 ••••• ••501');
    expect(walter.email).toBe('w•••@example.test');
    expect(JSON.stringify(forManager)).not.toContain('9000055501');
    expect(JSON.stringify(forManager)).not.toContain('walter@example.test');

    // The engineering manager has no business in Quality's applications.
    expect(await as(engManager, (s) => listApplications(s, { openingId }))).toEqual([]);
    expect(await errorOf(as(engManager, (s) => getApplication(s, forHr[0]!.id)))).toBeInstanceOf(
      Error,
    );
  });

  // ── what is served after the opening ends ─────────────────────────────────────────────────────

  it('stops serving an opening when it is unpublished, expires or is closed, and takes no more applications', async () => {
    await as('hradmin', (s) => unpublishOpening(s, openingId));
    expect(await getPublicOpening(t.client.db, t.orgId, SLUG)).toEqual({ state: 'missing' });
    expect((await listPublicOpenings(t.client.db, t.orgId)).openings).toEqual([]);
    const late = await createCandidate(t, 'Late Demo-Arrival');
    expect(await errorOf(apply(late))).toMatchObject({ code: 'errors.core.notFound' });

    await as('hradmin', (s) => publishOpening(s, openingId));
    // A closing date in the past: a clear "no longer open" answer with the title only.
    await t.client.pool.query(`update job_openings set closes_on = '2020-01-01' where id = $1`, [
      openingId,
    ]);
    expect(await getPublicOpening(t.client.db, t.orgId, SLUG)).toEqual({
      state: 'closed',
      title: 'Quality Engineer',
    });
    await t.client.pool.query(`update job_openings set closes_on = '2031-01-01' where id = $1`, [
      openingId,
    ]);
    expect((await getPublicOpening(t.client.db, t.orgId, SLUG)).state).toBe('open');

    await as('hradmin', (s) => closeOpening(s, openingId, 'Hired through another route'));
    expect(await getPublicOpening(t.client.db, t.orgId, SLUG)).toEqual({
      state: 'closed',
      title: 'Quality Engineer',
    });
    expect((await listPublicOpenings(t.client.db, t.orgId)).openings).toEqual([]);
    expect(await getPublicOpening(t.client.db, t.orgId, 'Not A Slug!')).toEqual({
      state: 'missing',
    });
  });
});
