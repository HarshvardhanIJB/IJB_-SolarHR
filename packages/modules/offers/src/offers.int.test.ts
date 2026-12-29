import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readDocument, storeDocument } from '@solarhr/core/documents';
import { createChromiumPdfRenderer, type ChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  approveRequest,
  getRequestDetail,
  businessDate,
  createDelegation,
  rejectRequest,
  systemActor,
  sendBackRequest,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { registerOrgModule } from '@solarhr/module-org';
import { seedCompensationForTest } from '@solarhr/module-compensation/testing';
import {
  APPLICATION_CONSENT,
  RESUME_OWNER_TYPE,
  moveApplication,
  submitApplication,
  type SubmitApplicationInput,
} from '@solarhr/module-recruitment';
import {
  createCandidate,
  createStaffWithRole,
  seedRecruitmentForTest,
  type TestStaff,
  openingOnOwnSeat,
} from '@solarhr/module-recruitment/testing';
import {
  OfferSubmitError,
  acceptOffer,
  declineOffer,
  evaluateDraft,
  confirmTypedFigures,
  getLetterLink,
  getMyOffer,
  getMyOfferLetter,
  getOfferById,
  getOfferForApplication,
  getOfferWording,
  getShareLink,
  getWorkspace,
  issueAppointmentLetter,
  listMyOffers,
  listOffers,
  loadDraft,
  loadWording,
  offerForSigningRequest,
  offerStatutoryCover,
  offerTermsFor,
  processAppointmentLetter,
  recordDidNotJoin,
  undoDidNotJoin,
  registerOfferAcceptedHook,
  requestExtension,
  requestOfferRevision,
  requeueLetter,
  resetWording,
  revealOffer,
  runLetterSweep,
  runOfferSweep,
  saveProposal,
  saveWording,
  sendOffer,
  submitProposal,
  takeBackProposal,
  updateOfferSettings,
  withdrawOffer,
  type OfferAccepted,
  type WordingInput,
} from './index';
import { addDays } from './state';
import { seedOffersForTest } from './testing';
import { LINE_NAMES, lineKeyOf, lineName } from './line-names';
import { BREAKDOWN_PURPOSE } from './permissions';
import { pdfText } from './pdf-text';
import { openSource, sealSource } from './source';

registerOrgModule();

/** An offer id whose last block is a letter and eleven digits (see the send test). */
const LINK_LIKE_OFFER_ID = 'c41f6b20-9a7e-4d13-b2c8-a12345678901';

const gate = await databaseTestGate();

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );
const codeOf = async (promise: Promise<unknown>) => {
  const error = await errorOf(promise);
  return error instanceof Error ? ((error as { code?: string }).code ?? error.message) : undefined;
};

const SLUG = 'quality-engineer-ahmedabad-demo';
// Dates are the organisation's, relative to its own today (never the UTC date): the test passes at any
// hour. The statutory demo packs cover the months ahead, so a fixed far-future date would not check.
const TODAY = businessDate('Asia/Kolkata');
const JOIN = addDays(TODAY, 30);
const VALID = addDays(TODAY, 14);
const at = (date: string, hour = 5) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00Z`);
/** Demo policy: L6 band is ₹3,00,000 to ₹12,00,000; the requisition budget is ₹6,00,000 to ₹8,40,000. */
const rupees = (n: number) => (BigInt(n) * 100n).toString();
const INSIDE = rupees(700_000);
const OVER_BUDGET = rupees(1_000_000);
const OVER_BAND = rupees(1_500_000);
const pdf = () =>
  Buffer.concat([Buffer.from('%PDF-1.4\n% invented resume for tests\n'), Buffer.alloc(64, 32)]);

describe.skipIf(!gate.available)('offers (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let renderer: ChromiumPdfRenderer;
  let maker: TestStaff;
  let approver: TestStaff;
  let director: TestStaff;
  let reader: TestStaff;
  let locationId: string;
  const apps: Record<
    string,
    { id: string; candidate: Awaited<ReturnType<typeof createCandidate>> }
  > = {};
  const deps = () => ({ store: storage.store });

  const as = async <R>(
    who: string | TestStaff | Actor,
    work: Parameters<typeof withScope<R>>[2],
  ) => {
    const actor =
      typeof who === 'string' ? await t.actor(who) : 'actor' in who ? await who.actor() : who;
    return withScope(t.client.db, actor, work);
  };
  const q = async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await t.client.pool.query(sql, params)).rows as R[];
  const asCandidate = (key: string) => apps[key]!.candidate.actor();

  let applicants = 0;
  const apply = async (key: string, name: string, slug = SLUG) => {
    // An address each: the careers page limits how many may apply from one.
    const ipAddress = `10.20.${(applicants += 1)}.1`;
    const candidate = await createCandidate(t, name);
    const resume = await withScope(t.client.db, await candidate.actor(), async (s) => {
      const { document } = await storeDocument(
        s,
        {
          typeKey: 'resume',
          ownerEntityType: RESUME_OWNER_TYPE,
          ownerEntityId: candidate.id,
          subjectUserId: candidate.id,
          title: 'Resume',
          fileName: 'resume.pdf',
          mediaType: 'application/pdf',
          bytes: pdf(),
        },
        { store: storage.store },
      );
      return document.id;
    });
    const from = { ...(await candidate.actor()), request: { ipAddress } };
    const result = await submitApplication(t.client.db, from, {
      slug,
      fullName: name,
      email: `${key}@example.test`,
      totalExperienceYears: 4,
      currentLocation: 'Pune',
      noticePeriodDays: 30,
      solarExperience: true,
      solarExperienceYears: 2,
      experienceSummary: 'Quality checks on rooftop plants.',
      resumeDocumentId: resume,
      consentAccepted: true,
      consentVersion: APPLICATION_CONSENT.version,
    } as SubmitApplicationInput);
    apps[key] = { id: result.id, candidate };
    return result.id;
  };

  /** An application in the offer stage with an approved hire decision, as the earlier packages leave it. */
  const readyApp = async (key: string, name: string, slug?: string) => {
    const id = await apply(key, name, slug);
    await q(
      `insert into hiring_decisions (org_id, application_id, candidate_id, department_id, legal_entity_id,
                                     decision, rationale, status, proposed_by, decided_at)
       select a.org_id, a.id, p.candidate_id, a.department_id, a.legal_entity_id,
              'hire', 'Invented rationale for tests.', 'approved', $2, now()
         from applications a join application_pipeline p on p.application_id = a.id
        where a.id = $1`,
      [id, t.userId('hradmin')],
    );
    await as('hradmin', (s) =>
      moveApplication(s, { applicationId: id, toKind: 'offer' }, { via: 'service' }),
    );
    return id;
  };

  const input = (annualPay = INSIDE, extra: Record<string, unknown> = {}) => ({
    annualPay,
    joiningDate: JOIN,
    validUntil: VALID,
    locationId,
    ...extra,
  });

  /** The approver's "I have read the typed figures", for whichever request this is. */
  const tick = async (who: TestStaff | string, requestId: string) => {
    const [target] = await q<{ offer_id: string; version_no: number }>(
      `select v.offer_id, v.version_no from approval_requests r
         join offer_versions v on v.id = r.entity_id
            or v.id in (select version_id from offer_extensions x where x.id = r.entity_id)
        where r.id = $1`,
      [requestId],
    );
    if (target) {
      await as(who, (s) =>
        confirmTypedFigures(s, target.offer_id, { versionNo: target.version_no }),
      );
    }
  };

  /** The decisions of a request, one approver per step, until nothing is left. */
  const approveFully = async (requestId: string) => {
    const approvers: (TestStaff | string)[] = [approver, director];
    for (let i = 0; i < 6; i++) {
      const rows = await q<{ status: string }>(
        `select status from approval_requests where id = $1`,
        [requestId],
      );
      if (rows[0]!.status === 'approved') return;
      let done = false;
      for (const who of approvers) {
        try {
          await tick(who, requestId);
          await as(who, (s) => approveRequest(s, requestId));
          done = true;
          break;
        } catch {
          // the next approver in the list may hold this step
        }
      }
      if (!done) throw new Error('no approver could decide the step');
    }
  };

  /** Builds, submits, approves and makes the letter for one application; returns the offer id. */
  const approvedOffer = async (key: string, pay = INSIDE, extra: Record<string, unknown> = {}) => {
    const appId = apps[key]!.id;
    await as(maker, (s) => saveProposal(s, appId, input(pay, extra)));
    const { approvalRequestId, offerId } = await as(maker, (s) => submitProposal(s, appId));
    await approveFully(approvalRequestId);
    const swept = await runLetterSweep(t.client.db, { renderer, ...deps() });
    expect(swept.failed).toBe(0);
    return offerId;
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedRecruitmentForTest(t);
    await seedCompensationForTest(t);
    await seedOffersForTest(t);
    storage = await createTestObjectStore();
    locationId = (
      await q<{ id: string }>(
        `select id from locations where org_id = $1 and active order by code limit 1`,
        [t.orgId],
      )
    )[0]!.id;
    renderer = createChromiumPdfRenderer();
    maker = await createStaffWithRole(t, { name: 'Hana Demo-Maker', roleKey: 'hr_executive' });
    approver = await createStaffWithRole(t, { name: 'Anil Demo-Approver', roleKey: 'hr_admin' });
    director = await createStaffWithRole(t, { name: 'Dina Demo-Director', roleKey: 'director' });
    reader = await createStaffWithRole(t, {
      name: 'Rohan Demo-Reader',
      roleKey: 'hiring_manager',
      scope: { department: 'QA' },
    });
    // Only one offer for a seat can be out, so those whose offers are sent have a seat of their own.
    // The others, and "main", share the seeded one; "after" shares the no-show's, to take it up.
    const seats = new Map<string, string>();
    for (const key of [
      'revision',
      'decline',
      'expiry',
      'withdraw',
      'wording',
      'extend',
      'dated',
      'answered',
      'tampered',
      'noshow',
      'racing',
    ])
      seats.set(key, await openingOnOwnSeat(t.client.pool, t.orgId, SLUG, key));
    seats.set('after', seats.get('noshow')!);
    await Promise.all(
      [
        'main',
        'sendback',
        'takeback',
        'revision',
        'senior',
        'band',
        'budget',
        'wage',
        'expiry',
        'withdraw',
        'decline',
        'other',
        'wording',
        'extend',
        'noshow',
        'after',
        'dated',
        'answered',
        'racing',
        'tampered',
      ].map((k, i) => readyApp(k, `Cand${i} Demo-Applicant`, seats.get(k))),
    );
  });
  afterAll(async () => {
    await renderer?.close();
    await storage?.cleanup?.();
    await t?.drop();
  });

  // ── the proposal ───────────────────────────────────────────────────────────────────────────────

  it('opens the builder for an application in the offer stage with an approved decision', async () => {
    const ws = await as(maker, (s) => getWorkspace(s, apps.main!.id));
    expect(ws.eligibility.ok).toBe(true);
    expect(ws.seat.gradeCode).toBe('L6');
    expect(ws.structure?.code).toBe('STD');
    expect(BigInt(ws.budget.maxPaise)).toBe(84_000_000n);
    expect(ws.defaults.validUntil).not.toBeNull();
  });

  it('refuses an application that is not in the offer stage or has no approved decision', async () => {
    const id = await apply('early', 'Early Demo-Applicant');
    expect(await codeOf(as(maker, (s) => saveProposal(s, id, input())))).toBe(
      'errors.offers.notEligible',
    );
    const ws = await as(maker, (s) => getWorkspace(s, id));
    expect(ws.eligibility.reasons).toEqual(['not_in_offer_stage', 'no_approved_decision']);
  });

  it('shows the breakdown from the engine, the band place, the budget and the wage rule live', async () => {
    const ev = await as(maker, (s) => evaluateDraft(s, apps.main!.id, input()));
    expect(ev.wage.ok).toBe(true);
    expect(ev.bandPlace?.state).toBe('within');
    expect(ev.budgetState).toBe('within');
    expect(ev.flags).toEqual({ bandException: false, budgetException: false });
    expect(ev.structure?.code).toBe('STD');
    expect(ev.terms.probationMonths).not.toBeNull();
    expect(ev.breakdown!.lines.length).toBeGreaterThan(3);
    // Every engine line this structure produces has a name, so no key reaches a screen or a letter.
    for (const line of ev.breakdown!.lines) {
      const key = lineKeyOf(line.label);
      if (key !== null) expect(LINE_NAMES[key], line.label).toBeTruthy();
      expect(lineName(line)).not.toContain('payroll.');
    }
    // The engine rounds each month by its rounding rule: twelve months stay within a rupee a month of the annual figure.
    const gap = BigInt(INSIDE) - BigInt(ev.breakdown!.totals.gross) * 12n;
    expect(gap >= -1200n && gap <= 1200n).toBe(true);
    expect(BigInt(ev.breakdown!.totals.net)).toBeGreaterThan(0n);
    // Counts per fifth of the band, never an amount or a name.
    expect(ev.peers!.byFifth).toHaveLength(5);
    expect(Object.keys(ev.peers!).sort()).toEqual([
      'above',
      'below',
      'byFifth',
      'gradeCode',
      'proposalFifth',
      'total',
    ]);
  });

  it('marks the exceptions and wants a reason for them', async () => {
    const over = await as(maker, (s) => evaluateDraft(s, apps.band!.id, input(OVER_BAND)));
    expect(over.flags).toEqual({ bandException: true, budgetException: true });
    expect(over.problems).toContain('exception_reason_required');
    const budgetOnly = await as(maker, (s) => evaluateDraft(s, apps.band!.id, input(OVER_BUDGET)));
    expect(budgetOnly.flags).toEqual({ bandException: false, budgetException: true });
  });

  it('seals the pay at rest and never shows it unmasked in a view', async () => {
    const id = apps.main!.id;
    // The main offer gets an id whose last block reads as a letter and eleven digits: the guard once
    // took such a link for a bank account and refused the offer e-mail (about one offer in sixty). The
    // send test below pins that it goes out. Only around this one insert, in this test database.
    await q(`alter table offers alter column id set default '${LINK_LIKE_OFFER_ID}'::uuid`);
    try {
      await as(maker, (s) => saveProposal(s, id, input(INSIDE, { currentPay: rupees(600_000) })));
    } finally {
      await q(`alter table offers alter column id set default gen_random_uuid()`);
    }
    const rows = await q<Record<string, string>>(
      `select annual_pay_enc, current_pay_enc, breakdown_enc from offer_versions v join offers o on o.id = v.offer_id where o.application_id = $1`,
      [id],
    );
    for (const value of Object.values(rows[0]!)) {
      expect(value).not.toContain(INSIDE);
      expect(value).not.toContain('700000');
      expect(value.length).toBeGreaterThan(30);
    }
    const view = await as(maker, (s) => getOfferForApplication(s, id));
    expect(view!.versions[0]!.annualPay).toBe('••••••');
    expect(view!.versions[0]!.currentPay).toBe('••••••');
    expect(JSON.stringify(view)).not.toContain('700000');
    expect(JSON.stringify(view)).not.toContain('7,00,000');
    // The audit trail has no amount either.
    const audit = await q<{ metadata: unknown; after: unknown }>(
      `select metadata, after from audit_log where entity_type like 'offers.%'`,
    );
    expect(JSON.stringify(audit)).not.toContain('700000');
  });

  it('gives the maker back the draft, and logs it like a reveal', async () => {
    const draft = await as(maker, (s) => loadDraft(s, apps.main!.id));
    expect(draft!.annualPay).toBe(INSIDE);
    expect(draft!.currentPay).toBe(rupees(600_000));
    const logged = await q(
      `select 1 from audit_log where action = 'reveal' and metadata->>'reason' = 'draft_edit'`,
    );
    expect(logged.length).toBeGreaterThan(0);
  });

  it('refuses a proposal that breaks the wage rule, with the reason, whatever the exception reason says', async () => {
    const id = apps.wage!.id;
    // A pay far under the band leaves the fixed allowances above the share the wage definition allows.
    const low = rupees(60_000);
    const ev = await as(maker, (s) =>
      evaluateDraft(s, id, input(low, { exceptionReason: 'Special case with a long reason.' })),
    );
    expect(ev.wage.ok).toBe(false);
    expect(ev.wage.problems.length).toBeGreaterThan(0);
    await as(maker, (s) =>
      saveProposal(s, id, input(low, { exceptionReason: 'Special case with a long reason.' })),
    );
    const error = (await errorOf(as(maker, (s) => submitProposal(s, id)))) as OfferSubmitError;
    expect(error).toBeInstanceOf(OfferSubmitError);
    expect(error.code).toBe('errors.offers.wageRule');
    expect(error.problems).toContain('wage_rule');
    expect(error.wage.length).toBeGreaterThan(0);
    // Nothing was sent to approval.
    const open = await q(
      `select 1 from approval_requests where entity_type = 'offers.offer_version' and status = 'pending'
                          and entity_id in (select v.id from offer_versions v join offers o on o.id = v.offer_id where o.application_id = $1)`,
      [id],
    );
    expect(open).toHaveLength(0);
  });

  it('wants the place of work before a proposal can be submitted, but saves a draft without it', async () => {
    const id = apps.senior!.id;
    const saved = await as(maker, (s) => saveProposal(s, id, input(INSIDE, { locationId: null })));
    expect(saved.problems).toContain('no_location');
    const error = (await errorOf(as(maker, (s) => submitProposal(s, id)))) as OfferSubmitError;
    expect(error.problems).toEqual(['no_location']);
    // Choosing it makes the same draft ready; it is submitted later by the routing test.
    const again = await as(maker, (s) => saveProposal(s, id, input()));
    expect(again.problems).toEqual([]);
    expect(again.newVersion).toBe(false);
  });

  it('needs a reason to submit an exception', async () => {
    const id = apps.band!.id;
    await as(maker, (s) => saveProposal(s, id, input(OVER_BAND)));
    const error = (await errorOf(as(maker, (s) => submitProposal(s, id)))) as OfferSubmitError;
    expect(error.problems).toEqual(['exception_reason_required']);
  });

  // ── approval ───────────────────────────────────────────────────────────────────────────────────

  it('routes a clean offer to HR review only, and the maker cannot approve it', async () => {
    const appId = apps.main!.id;
    const { approvalRequestId, offerId } = await as(maker, (s) => submitProposal(s, appId));
    const steps = await q<{ name: string; status: string }>(
      `select name, status from approval_request_steps where request_id = $1 and status <> 'skipped' order by step_order`,
      [approvalRequestId],
    );
    expect(steps.map((x) => x.name)).toEqual(['HR review']);
    expect(await codeOf(as(maker, (s) => approveRequest(s, approvalRequestId)))).toBeDefined();
    await as(approver, (s) => approveRequest(s, approvalRequestId));
    const view = await as('hradmin', (s) => getOfferById(s, offerId));
    expect(view.state).toBe('approved');
    expect(view.versions[0]!.status).toBe('approved');
  });

  it('routes by the exceptions and the grade rank, all from the workflow data', async () => {
    const steps = async (appKey: string, pay: string, extra: Record<string, unknown> = {}) => {
      const id = apps[appKey]!.id;
      await as(maker, (s) => saveProposal(s, id, input(pay, extra)));
      const { approvalRequestId } = await as(maker, (s) => submitProposal(s, id));
      const rows = await q<{ name: string }>(
        `select name from approval_request_steps where request_id = $1 and status <> 'skipped' order by step_order`,
        [approvalRequestId],
      );
      return rows.map((r) => r.name);
    };
    expect(
      await steps('band', OVER_BAND, {
        exceptionReason: 'Scarce skill; matches the best offer we lost.',
      }),
    ).toEqual([
      'HR review',
      'Director approval (outside the grade band)',
      'Director approval (over the requisition budget)',
    ]);
    expect(
      await steps('budget', OVER_BUDGET, { exceptionReason: 'Two competing offers in hand.' }),
    ).toEqual(['HR review', 'Director approval (over the requisition budget)']);
    // A change of the workflow's own data changes the routing: the senior-grade step reads the rank from it.
    await q(
      `update approval_workflow_steps set conditions = '[{"fact":"gradeRank","op":"lte","value":6}]'::jsonb
        where name = 'Director approval (senior grade)'`,
    );
    expect(await steps('senior', INSIDE)).toEqual([
      'HR review',
      'Director approval (senior grade)',
    ]);
    await q(
      `update approval_workflow_steps set conditions = '[{"fact":"gradeRank","op":"lte","value":3}]'::jsonb
        where name = 'Director approval (senior grade)'`,
    );
  });

  it('sends a proposal back to draft with the comment; the changed proposal is a new version and a new approval', async () => {
    const id = apps.sendback!.id;
    await as(maker, (s) => saveProposal(s, id, input()));
    const first = await as(maker, (s) => submitProposal(s, id));
    await as(approver, (s) =>
      sendBackRequest(s, first.approvalRequestId, { comment: 'Please lower the joining date.' }),
    );
    let view = await as(maker, (s) => getOfferForApplication(s, id));
    expect(view!.state).toBe('draft');
    expect(view!.versions[0]!.status).toBe('returned');
    expect(view!.versions[0]!.returnedComment).toBe('Please lower the joining date.');
    // Saving again after the send-back is a new version; the old one stays as it was.
    const saved = await as(maker, (s) =>
      saveProposal(s, id, input(rupees(720_000), { joiningDate: addDays(TODAY, 28) })),
    );
    expect(saved.newVersion).toBe(true);
    expect(saved.versionNo).toBe(2);
    const second = await as(maker, (s) => submitProposal(s, id));
    expect(second.approvalRequestId).not.toBe(first.approvalRequestId);
    view = await as(maker, (s) => getOfferForApplication(s, id));
    const [v2, v1] = view!.versions;
    expect(v1!.status).toBe('superseded');
    expect(v2!.status).toBe('pending');
    expect(v2!.changes).toContainEqual({ field: 'annualPay', direction: 'up' });
    expect(v2!.changes).toContainEqual({
      field: 'joiningDate',
      from: JOIN,
      to: addDays(TODAY, 28),
    });
    expect(JSON.stringify(v2!.changes)).not.toContain('720000');
  });

  it('lets the maker take a proposal back out of approval', async () => {
    const id = apps.takeback!.id;
    await as(maker, (s) => saveProposal(s, id, input()));
    const { offerId } = await as(maker, (s) => submitProposal(s, id));
    await as(maker, (s) => takeBackProposal(s, offerId));
    const view = await as(maker, (s) => getOfferById(s, offerId));
    expect(view.state).toBe('draft');
    expect(view.versions[0]!.status).toBe('returned');
  });

  it('does not let another approval decision move an offer that was taken back', async () => {
    const id = apps.takeback!.id;
    const found = await q<{ id: string }>(
      `select r.id from approval_requests r join offer_versions v on v.id = r.entity_id join offers o on o.id = v.offer_id
        where o.application_id = $1 and r.status = 'withdrawn'`,
      [id],
    );
    const requestId = found[0]!.id;
    expect(
      await codeOf(
        as(approver, (s) => rejectRequest(s, requestId, { comment: 'Too late to say.' })),
      ),
    ).toBeDefined();
  });

  // ── the letter, sending, the candidate ─────────────────────────────────────────────────────────

  it('makes the letter once approved, as a document owned by the offer with its read permission set on the server', async () => {
    const swept = await runLetterSweep(t.client.db, { renderer, ...deps() });
    expect(swept.ready).toBeGreaterThanOrEqual(1);
    const [row] = await q<Record<string, string>>(
      `select d.id as document_id, d.owner_entity_type, d.owner_entity_id, d.subject_user_id, d.department_id, ty.read_permission, v.letter_state
         from offer_versions v join offers o on o.id = v.offer_id
         join documents d on d.id = v.letter_document_id join document_types ty on ty.id = d.document_type_id
        where o.application_id = $1`,
      [apps.main!.id],
    );
    expect(row!.letter_state).toBe('ready');
    expect(row!.owner_entity_type).toBe('offers.offer');
    expect(row!.subject_user_id).toBe(apps.main!.candidate.id);
    expect(row!.read_permission).toBe('sensitive.salary.reveal');
    // The letter text carries the figures and the annexure.
    const bytes = await withScope(
      t.client.db,
      systemActor(t.orgId),
      async (s) => (await readDocument(s, row!.document_id as string, {}, deps())).bytes,
    );
    const text = await pdfText(bytes);
    expect(text).toContain('Offer of employment');
    expect(text).toContain('7,00,000');
    expect(text).toContain('Annexure A');
    expect(text).toContain('Net monthly pay');
    // The annexure names every line; no engine key is printed.
    expect(text).not.toContain('payroll.');
    expect(text).toContain('PF (employee)');
  });

  it('sends the offer through the message service and gives a link to copy; only the letter-ready offer can be sent', async () => {
    const offer = await as('hradmin', (s) => getOfferForApplication(s, apps.main!.id));
    expect(offer!.id).toBe(LINK_LIKE_OFFER_ID);
    const sent = await as(maker, (s) => sendOffer(s, offer!.id, deps()));
    expect(sent.link).toContain(`/candidate/offers/${offer!.id}`);
    // The link's last block is a letter and eleven digits; the message still goes out.
    expect(sent).toMatchObject({ email: 'sent', sms: 'sent', refusedReason: null });
    const mail = await q<{ body: string; channel: string }>(
      `select body, channel from notification_deliveries where event_key = 'recruitment.candidate.message' order by created_at desc limit 2`,
    );
    // The text is the short SMS template with its fields filled in, not the e-mail or a bare template.
    const text = mail.find((m) => m.channel === 'sms')!.body;
    expect(text).toMatch(/^Hi \S+, your offer for .+ is ready\. Sign in with your phone /);
    expect(text).toContain(`/candidate/offers/${offer!.id}`);
    expect(text).not.toContain('{{');
    expect(mail.some((m) => m.body.includes(`/candidate/offers/${offer!.id}`))).toBe(true);
    expect(mail.map((m) => m.body).join(' ')).not.toMatch(/700000|7,00,000/);
    const link = await as(maker, (s) => getShareLink(s, offer!.id));
    expect(link.link).toBe(sent.link);
    expect(await codeOf(as(maker, (s) => sendOffer(s, offer!.id, deps())))).toBe(
      'errors.offers.notApproved',
    );
  });

  it('shows the offer only to the candidate it belongs to, and only once sent', async () => {
    const offer = await as('hradmin', (s) => getOfferForApplication(s, apps.main!.id));
    const mine = await getMyOffer(t.client.db, await asCandidate('main'), offer!.id);
    expect(mine.state).toBe('sent');
    expect(mine.annualPayPaise).toBe(INSIDE);
    expect(mine.breakdown.lines.length).toBeGreaterThan(3);
    expect(mine.canRespond).toBe(true);
    // Another candidate, and a candidate asking for an offer that was never sent, get "not found".
    expect(
      await codeOf(getMyOffer(t.client.db, await asCandidate('other'), offer!.id)),
    ).toBeDefined();
    const unsent = await as('hradmin', (s) => getOfferForApplication(s, apps.band!.id));
    expect(
      await codeOf(getMyOffer(t.client.db, await asCandidate('band'), unsent!.id)),
    ).toBeDefined();
    expect((await listMyOffers(t.client.db, await asCandidate('other'))).length).toBe(0);
    expect((await listMyOffers(t.client.db, await asCandidate('main'))).map((o) => o.id)).toEqual([
      offer!.id,
    ]);
    // Staff cannot use the candidate surface, and the candidate cannot reach the staff one.
    expect(
      await codeOf(getMyOffer(t.client.db, await t.actor('hradmin'), offer!.id)),
    ).toBeDefined();
    expect(
      await codeOf(
        withScope(t.client.db, await asCandidate('main'), (s) => getOfferById(s, offer!.id)),
      ),
    ).toBeDefined();
    // The candidate can open the PDF; another candidate cannot.
    const letter = await getMyOfferLetter(
      t.client.db,
      await asCandidate('main'),
      offer!.id,
      deps(),
    );
    expect(letter.url).toContain('http');
    expect(
      await codeOf(getMyOfferLetter(t.client.db, await asCandidate('other'), offer!.id, deps())),
    ).toBeDefined();
    const viewed = await q(`select 1 from offer_events where offer_id = $1 and kind = 'viewed'`, [
      offer!.id,
    ]);
    expect(viewed).toHaveLength(1);
  });

  it('lets only the candidate it belongs to sign; the signer is the session, never a name in the request', async () => {
    const offer = await as('hradmin', (s) => getOfferForApplication(s, apps.main!.id));
    const hook: OfferAccepted[] = [];
    registerOfferAcceptedHook(async (_s, e) => {
      hook.push(e);
    });
    expect(
      await codeOf(
        acceptOffer(
          t.client.db,
          await asCandidate('other'),
          {
            offerId: offer!.id,
            method: 'typed',
            typedName: 'Cand9 Demo-Applicant',
            consentAccepted: true,
          },
          deps(),
        ),
      ),
    ).toBeDefined();
    expect(
      await codeOf(
        acceptOffer(
          t.client.db,
          await asCandidate('main'),
          {
            offerId: offer!.id,
            method: 'typed',
            typedName: 'Cand0 Demo-Applicant',
            consentAccepted: false as never,
          },
          deps(),
        ),
      ),
    ).toBe('errors.offers.invalidResponse');
    const done = await acceptOffer(
      t.client.db,
      await asCandidate('main'),
      {
        offerId: offer!.id,
        method: 'typed',
        typedName: 'Cand0 Demo-Applicant',
        consentAccepted: true,
      },
      deps(),
    );
    expect(done.offerId).toBe(offer!.id);
    expect(hook).toHaveLength(1);
    expect(hook[0]!.applicationId).toBe(apps.main!.id);
    const view = await as('hradmin', (s) => getOfferById(s, offer!.id));
    expect(view.state).toBe('accepted');
    const [sig] = await q<{ signer_user_id: string }>(
      `select s.signer_user_id from signatures s join offer_versions v on v.signing_request_id = s.request_id join offers o on o.id = v.offer_id where o.id = $1`,
      [offer!.id],
    );
    expect(sig!.signer_user_id).toBe(apps.main!.candidate.id);
    // A second signature is refused.
    expect(
      await codeOf(
        acceptOffer(
          t.client.db,
          await asCandidate('main'),
          {
            offerId: offer!.id,
            method: 'typed',
            typedName: 'Cand0 Demo-Applicant',
            consentAccepted: true,
          },
          deps(),
        ),
      ),
    ).toBe('errors.offers.notOpen');
  });

  it('lets only one offer for a seat be out at a time, however many are approved', async () => {
    const seat = await openingOnOwnSeat(t.client.pool, t.orgId, SLUG, 'shared');
    await readyApp('first', 'Isha Demo-First', seat);
    await readyApp('second', 'Jai Demo-Second', seat);
    await readyApp('third', 'Kiran Demo-Third', seat);
    const first = await approvedOffer('first');
    const second = await approvedOffer('second');
    const send = (id: string) => as(maker, (s) => sendOffer(s, id, deps()));

    await send(first);
    // The next candidate's offer is still submitted and approved while the first is out.
    const third = await approvedOffer('third');
    expect(await codeOf(send(second))).toBe('errors.offers.seatTaken.sent');
    // Withdrawing the first frees the seat for the second.
    await as(maker, (s) => withdrawOffer(s, first, { reason: 'The candidate asked for time.' }));
    await send(second);
    expect(await codeOf(send(third))).toBe('errors.offers.seatTaken.sent');

    const accept = async () =>
      acceptOffer(
        t.client.db,
        await asCandidate('second'),
        { offerId: second, method: 'typed', typedName: 'Jai Demo-Second', consentAccepted: true },
        deps(),
      );
    // Two out at once can only date from before this rule: once one is accepted, the other cannot be.
    const setThird = (state: string) =>
      q(`update offers set state = $2 where id = $1`, [third, state]);
    await setThird('accepted');
    expect(await codeOf(accept())).toBe('errors.offers.notAvailable');
    expect((await as(maker, (s) => getOfferById(s, second))).acceptRefused).toMatchObject({
      reason: 'seat_taken',
    });
    await setThird('approved');
    await accept();
    expect(await codeOf(send(third))).toBe('errors.offers.seatTaken.accepted');
  });

  it('tells joining which statutory covers apply, without an amount, from the esi pack own line', async () => {
    const none = await as('hradmin', (s) => offerStatutoryCover(s, apps.main!.id));
    expect(none).toEqual({ esi: false });
    // Not accepted, or no permission: refused.
    expect(await codeOf(as('hradmin', (s) => offerStatutoryCover(s, apps.band!.id)))).toBeDefined();
    expect(await codeOf(as(maker, (s) => offerStatutoryCover(s, apps.main!.id)))).toBeDefined();
    // A breakdown that carries an ESI line (put there for the test, and put back) says so.
    const { getFieldCipher } = await import('@solarhr/core');
    const [row] = await q<{ id: string; enc: string }>(
      `select v.id, v.breakdown_enc as enc from offer_versions v join offers o on o.accepted_version_id = v.id where o.application_id = $1`,
      [apps.main!.id],
    );
    const cipher = getFieldCipher();
    const ctx = { orgId: t.orgId, purpose: BREAKDOWN_PURPOSE };
    const stored = JSON.parse(await cipher.decrypt(row!.enc, ctx));
    stored.lines.push({
      code: 'esi.employee',
      label: 'payroll.line.esi.employee',
      section: 'statutory',
      effect: 'deduction',
      amount: '15000',
    });
    const patched = await cipher.encrypt(JSON.stringify(stored), ctx);
    const swap = async (enc: string) => {
      await q(`alter table offer_versions disable trigger offer_versions_guard`);
      await q(`update offer_versions set breakdown_enc = $2 where id = $1`, [row!.id, enc]);
      await q(`alter table offer_versions enable trigger offer_versions_guard`);
    };
    await swap(patched);
    try {
      const cover = await as('hradmin', (s) => offerStatutoryCover(s, apps.main!.id));
      expect(cover).toEqual({ esi: true });
      expect(JSON.stringify(cover)).not.toMatch(/\d{4}/);
    } finally {
      await swap(row!.enc);
    }
  });

  it('gives joining the agreed terms, with the pay as a figure it can pass on, and nothing sets hired', async () => {
    const terms = await as('hradmin', (s) => offerTermsFor(s, apps.main!.id));
    expect(terms.annualPay).toBe(INSIDE);
    expect(terms.joiningDate).toBe(JOIN);
    expect(terms.grade.code).toBe('L6');
    expect(terms.structure.code).toBe('STD');
    expect(terms.seat.title.length).toBeGreaterThan(0);
    const stage = await q<{ kind: string }>(
      `select st.kind from application_pipeline p join opening_stages st on st.id = p.stage_id where p.application_id = $1`,
      [apps.main!.id],
    );
    expect(stage[0]!.kind).toBe('offer');
    // Not accepted: no terms. No permission: refused.
    expect(await codeOf(as('hradmin', (s) => offerTermsFor(s, apps.band!.id)))).toBeDefined();
    expect(await codeOf(as(maker, (s) => offerTermsFor(s, apps.main!.id)))).toBeDefined();
    const logged = await q(`select 1 from audit_log where action = 'offers.terms.read'`);
    expect(logged.length).toBeGreaterThan(0);
  });

  it('issues the appointment letter of an accepted offer, made by the worker', async () => {
    const { id } = await as(maker, (s) =>
      issueAppointmentLetter(s, {
        applicationId: apps.main!.id,
        employeeCode: 'DEMO0001',
        reportingTo: 'Qadir Demo-Quality',
      }),
    );
    expect(
      await codeOf(as(maker, (s) => issueAppointmentLetter(s, { applicationId: apps.band!.id }))),
    ).toBeDefined();
    const swept = await runLetterSweep(t.client.db, { renderer, ...deps() });
    expect(swept.ready).toBeGreaterThanOrEqual(1);
    const [row] = await q<{ status: string; document_id: string }>(
      `select status, document_id from appointment_letters where id = $1`,
      [id],
    );
    expect(row!.status).toBe('ready');
    expect(row!.document_id).toBeTruthy();
  });

  // ── reveal, masking, permissions ───────────────────────────────────────────────────────────────

  it('reveals pay only with the permission and a reason, writing the audit row first', async () => {
    const offer = await as('hradmin', (s) => getOfferForApplication(s, apps.main!.id));
    // HR executives hold no reveal permission; hiring managers see nothing of the pay.
    expect(
      await codeOf(as(maker, (s) => revealOffer(s, offer!.id, { reason: 'Checking the figure.' }))),
    ).toBeDefined();
    expect(
      await codeOf(
        as(reader, (s) => revealOffer(s, offer!.id, { reason: 'Checking the figure.' })),
      ),
    ).toBeDefined();
    expect(await codeOf(as('hradmin', (s) => revealOffer(s, offer!.id, { reason: 'no' })))).toBe(
      'errors.offers.reasonRequired',
    );
    const before = await q(
      `select 1 from audit_log where action = 'reveal' and entity_type = 'offers.offer' and metadata->>'reason' = 'Checking the figure.'`,
    );
    const revealed = await as('hradmin', (s) =>
      revealOffer(s, offer!.id, { reason: 'Checking the figure.' }),
    );
    expect(revealed.annualPayPaise).toBe(INSIDE);
    expect(revealed.currentPayPaise).toBe(rupees(600_000));
    expect(revealed.changeBasisPoints).toBe(1666);
    const after = await q(
      `select metadata from audit_log where action = 'reveal' and entity_type = 'offers.offer' and metadata->>'reason' = 'Checking the figure.'`,
    );
    expect(after.length).toBe(before.length + 1);
    expect(JSON.stringify(after)).not.toContain('700000');
  });

  it('lets a scoped reader see the offer masked and nothing outside their scope', async () => {
    const list = await as(reader, (s) => listOffers(s));
    expect(list.every((r) => r.annualPay === '••••••')).toBe(true);
    const outside = await createStaffWithRole(t, {
      name: 'Eng Demo-Reader',
      roleKey: 'hiring_manager',
      scope: { department: 'ENG' },
    });
    expect(await as(outside, (s) => listOffers(s))).toHaveLength(0);
    const offer = await as('hradmin', (s) => getOfferForApplication(s, apps.main!.id));
    expect(await codeOf(as(outside, (s) => getOfferById(s, offer!.id)))).toBeDefined();
  });

  it('gives the approval reference only to someone who may open the request', async () => {
    const offer = (await as(maker, (s) => getOfferForApplication(s, apps.main!.id)))!;
    expect(offer.approval).not.toBeNull();
    const request = offer.approval!.requestId;
    expect((await as(approver, (s) => getOfferById(s, offer.id))).approval?.requestId).toBe(
      request,
    );
    // A hiring manager may read the offer and is neither its maker nor one of its approvers.
    const read = await as(reader, (s) => getOfferById(s, offer.id));
    expect(read.approval).toBeNull();
    // Nor by way of a version's row.
    expect(read.versions.map((v) => [v.approvalRequestId, v.approvalStatus])).toEqual(
      read.versions.map(() => [null, null]),
    );
    const seen = await as(approver, (s) => getOfferById(s, offer.id));
    expect(seen.versions.map((v) => v.approvalRequestId)).toContain(request);
    expect(await codeOf(as(reader, (s) => getRequestDetail(s, request)))).toBe(
      'errors.core.notFound',
    );
  });

  it('refuses every service to someone without the permission', async () => {
    const plain = await createStaffWithRole(t, {
      name: 'Plain Demo-Employee',
      roleKey: 'employee',
    });
    const id = apps.main!.id;
    const offerId = (await as('hradmin', (s) => getOfferForApplication(s, id)))!.id;
    const calls: Record<string, () => Promise<unknown>> = {
      getWorkspace: () => as(plain, (s) => getWorkspace(s, id)),
      evaluateDraft: () => as(plain, (s) => evaluateDraft(s, id, input())),
      saveProposal: () => as(plain, (s) => saveProposal(s, id, input())),
      loadDraft: () => as(plain, (s) => loadDraft(s, id)),
      submitProposal: () => as(plain, (s) => submitProposal(s, id)),
      takeBackProposal: () => as(plain, (s) => takeBackProposal(s, offerId)),
      sendOffer: () => as(plain, (s) => sendOffer(s, offerId, deps())),
      getShareLink: () => as(plain, (s) => getShareLink(s, offerId)),
      getLetterLink: () => as(plain, (s) => getLetterLink(s, offerId, {}, deps())),
      withdrawOffer: () =>
        as(plain, (s) => withdrawOffer(s, offerId, { reason: 'Because of a long reason.' })),
      listOffers: () => as(plain, (s) => listOffers(s)),
      getOfferById: () => as(plain, (s) => getOfferById(s, offerId)),
      revealOffer: () =>
        as(plain, (s) => revealOffer(s, offerId, { reason: 'Checking the figure.' })),
      offerTermsFor: () => as(plain, (s) => offerTermsFor(s, id)),
      offerStatutoryCover: () => as(plain, (s) => offerStatutoryCover(s, id)),
      issueAppointmentLetter: () =>
        as(plain, (s) => issueAppointmentLetter(s, { applicationId: id })),
      updateOfferSettings: () =>
        as(maker, (s) => updateOfferSettings(s, { validityDays: 5, reminderDays: [1] })),
    };
    for (const [name, call] of Object.entries(calls)) {
      expect(await codeOf(call()), name).toBeDefined();
    }
  });

  // ── versions, revision, expiry, reminders, withdrawal ──────────────────────────────────────────

  it('keeps versions append-only: submitted content cannot change and nothing is deleted', async () => {
    const [v] = await q<{ id: string }>(
      `select v.id from offer_versions v join offers o on o.id = v.offer_id where o.application_id = $1 and v.version_no = 1`,
      [apps.main!.id],
    );
    const attempt = (sql: string) => errorOf(t.client.pool.query(sql, [v!.id]));
    expect(
      await attempt(`update offer_versions set joining_date = '2031-01-01' where id = $1`),
    ).toBeDefined();
    expect(
      await attempt(`update offer_versions set annual_pay_enc = 'x' where id = $1`),
    ).toBeDefined();
    expect(await attempt(`update offer_versions set status = 'draft' where id = $1`)).toBeDefined();
    // The application role cannot delete versions or touch the history.
    const c = await t.client.pool.connect();
    try {
      await c.query('begin');
      await c.query('set local role solarhr_app');
      await c.query(`select set_config('app.org_id', $1, true)`, [t.orgId]);
      expect(await errorOf(c.query(`delete from offer_versions`))).toBeDefined();
      await c.query('rollback');
      await c.query('begin');
      await c.query('set local role solarhr_app');
      await c.query(`select set_config('app.org_id', $1, true)`, [t.orgId]);
      expect(await errorOf(c.query(`update offer_events set note = 'x'`))).toBeDefined();
      await c.query('rollback');
    } finally {
      c.release();
    }
  });

  it('turns a revision request into a new version that goes through approval again', async () => {
    const id = apps.revision!.id;
    const offerId = await approvedOffer('revision');
    await as(maker, (s) => sendOffer(s, offerId, deps()));
    const result = await requestOfferRevision(t.client.db, await asCandidate('revision'), {
      offerId,
      note: 'Could the joining date move by a week?',
    });
    expect(result.state).toBe('revision_requested');
    const [signing] = await q<{ status: string }>(
      `select r.status from signing_requests r join offer_versions v on v.signing_request_id = r.id where v.offer_id = $1`,
      [offerId],
    );
    expect(signing!.status).toBe('cancelled');
    const saved = await as(maker, (s) =>
      saveProposal(s, id, input(INSIDE, { joiningDate: addDays(JOIN, 7) })),
    );
    expect(saved.newVersion).toBe(true);
    const second = await as(maker, (s) => submitProposal(s, id));
    await approveFully(second.approvalRequestId);
    const view = await as('hradmin', (s) => getOfferById(s, offerId));
    expect(view.state).toBe('approved');
    expect(view.versions.map((v) => [v.versionNo, v.status])).toEqual([
      [2, 'approved'],
      [1, 'superseded'],
    ]);
    expect(
      view.events.some((e) => e.kind === 'revision_requested' && e.note?.includes('joining date')),
    ).toBe(true);
  });

  it('records a decline with the reason', async () => {
    const offerId = await approvedOffer('decline');
    await as(maker, (s) => sendOffer(s, offerId, deps()));
    await declineOffer(t.client.db, await asCandidate('decline'), {
      offerId,
      reason: 'I accepted another job.',
    });
    const view = await as('hradmin', (s) => getOfferById(s, offerId));
    expect(view.state).toBe('declined');
    expect(view.events.find((e) => e.kind === 'declined')?.note).toBe('I accepted another job.');
    expect(
      await codeOf(
        as(maker, (s) => withdrawOffer(s, offerId, { reason: 'Because of a long reason.' })),
      ),
    ).toBe('errors.offers.badTransition');
  });

  it('expires an offer past its validity date and sends reminders from the settings, each once', async () => {
    const offerId = await approvedOffer('expiry');
    await as(maker, (s) => sendOffer(s, offerId, deps()));
    const before = await runOfferSweep(t.client.db, { now: at(TODAY) });
    expect(before).toEqual({ expired: 0, reminded: 0, errors: 0 });
    // Three days before the validity date: the first reminder; the same run twice sends once.
    const first = await runOfferSweep(t.client.db, { now: at(addDays(VALID, -3)) });
    expect(first.reminded).toBe(1);
    const again = await runOfferSweep(t.client.db, { now: at(addDays(VALID, -3), 9) });
    expect(again.reminded).toBe(0);
    const next = await runOfferSweep(t.client.db, { now: at(addDays(VALID, -1)) });
    expect(next.reminded).toBe(1);
    const reminders = await q(
      `select lead_days from offer_reminders where offer_id = $1 order by lead_days`,
      [offerId],
    );
    expect(reminders.map((r) => (r as { lead_days: number }).lead_days)).toEqual([1, 3]);
    // The validity date itself is still valid; the day after, the offer expires, once.
    expect((await runOfferSweep(t.client.db, { now: at(VALID, 17) })).expired).toBe(0);
    const late = await runOfferSweep(t.client.db, { now: at(addDays(VALID, 1)) });
    expect(late.expired).toBe(1);
    expect((await runOfferSweep(t.client.db, { now: at(addDays(VALID, 2)) })).expired).toBe(0);
    const view = await as('hradmin', (s) => getOfferById(s, offerId));
    expect(view.state).toBe('expired');
    // An expired offer cannot be accepted any more.
    expect(
      await codeOf(
        acceptOffer(
          t.client.db,
          await asCandidate('expiry'),
          {
            offerId,
            method: 'typed',
            typedName: 'Cand7 Demo-Applicant',
            consentAccepted: true,
          },
          deps(),
        ),
      ),
    ).toBeDefined();
  });

  it('withdraws an offer at once before acceptance, but an accepted offer needs approval', async () => {
    const offerId = await approvedOffer('withdraw');
    await as(maker, (s) => sendOffer(s, offerId, deps()));
    const early = await as(maker, (s) =>
      withdrawOffer(s, offerId, { reason: 'The seat was frozen for now.' }),
    );
    expect(early.state).toBe('withdrawn');
    expect(await codeOf(as(maker, (s) => withdrawOffer(s, offerId, { reason: 'short' })))).toBe(
      'errors.offers.reasonRequired',
    );
    // The accepted offer of the first candidate: the request waits for approval; the maker cannot approve it.
    const mainId = (await as('hradmin', (s) => getOfferForApplication(s, apps.main!.id)))!.id;
    const asked = await as(maker, (s) =>
      withdrawOffer(s, mainId, { reason: 'The candidate was found unsuitable.' }),
    );
    expect(asked.state).toBe('withdrawal_pending');
    expect(
      await codeOf(as(maker, (s) => approveRequest(s, asked.approvalRequestId!))),
    ).toBeDefined();
    await as(approver, (s) => approveRequest(s, asked.approvalRequestId!));
    expect((await as('hradmin', (s) => getOfferById(s, mainId))).state).toBe('withdrawal_pending');
    await as(director, (s) => approveRequest(s, asked.approvalRequestId!));
    expect((await as('hradmin', (s) => getOfferById(s, mainId))).state).toBe('withdrawn');
    expect(await codeOf(as('hradmin', (s) => offerTermsFor(s, apps.main!.id)))).toBeDefined();
  });

  it('changes how long offers stay open and when reminders go, as data', async () => {
    const out = await as('hradmin', (s) =>
      updateOfferSettings(s, { validityDays: 10, reminderDays: [5, 2] }),
    );
    // The company maximum stays as it was when it is not named.
    expect(out).toEqual({ validityDays: 10, maxValidityDays: 30, reminderDays: [5, 2] });
    expect(
      await codeOf(
        as('hradmin', (s) => updateOfferSettings(s, { validityDays: 3, reminderDays: [5] })),
      ),
    ).toBe('errors.offers.invalidSettings');
    await as('hradmin', (s) => updateOfferSettings(s, { validityDays: 7, reminderDays: [3, 1] }));
  });

  it('writes an audit entry for every state change, and none carries an amount', async () => {
    const actions = await q<{ action: string }>(
      `select distinct action from audit_log where entity_type like 'offers.%'`,
    );
    const names = actions.map((a) => a.action);
    for (const expected of [
      'offers.offer.create',
      'offers.version.submit',
      'offers.version.approve',
      'offers.version.send_back',
      'offers.version.take_back',
      'offers.offer.send',
      'offers.offer.accept',
      'offers.offer.request_revision',
      'offers.offer.decline',
      'offers.offer.expire',
      'offers.offer.withdraw',
      'offers.offer.request_withdrawal',
      'offers.letter.generate',
    ]) {
      expect(names, expected).toContain(expected);
    }
    const all = await q(
      `select metadata, before, after from audit_log where entity_type like 'offers.%'`,
    );
    expect(JSON.stringify(all)).not.toMatch(/700000|7,00,000|600000|6,00,000/);
  });

  // ── one candidate's wording ────────────────────────────────────────────────────────────────────

  /** The draft's blocks as the editor would send them back, with paragraphs put after the greeting. */
  const blocksWith = async (appId: string, ...paragraphs: string[]) => {
    const draft = await as(maker, (s) => loadWording(s, appId));
    const blocks: WordingInput['blocks'] = draft.blocks.map((b) =>
      b.kind === 'text' ? b : { kind: 'fixed', ref: b.ref },
    );
    blocks.splice(2, 0, ...paragraphs.map((text) => ({ kind: 'text' as const, text })));
    return blocks;
  };
  const save = (appId: string, blocks: WordingInput['blocks']) =>
    as(maker, (s) => saveWording(s, appId, { blocks }));
  const versionRow = async (offerId: string) =>
    (
      await q<Record<string, unknown>>(
        `select v.* from offer_versions v join offers o on o.id = v.offer_id
          where o.id = $1 and v.version_no = o.current_version_no`,
        [offerId],
      )
    )[0]!;
  const letterText = async (documentId: unknown) =>
    pdfText(
      (
        await withScope(t.client.db, systemActor(t.orgId), (s) =>
          readDocument(s, String(documentId), {}, deps()),
        )
      ).bytes,
    );
  const sweep = () => runLetterSweep(t.client.db, { renderer, ...deps() });
  /** Runs a change the database's guard refuses, to show that the service catches it too. */
  const tampered = async (sql: string, params: unknown[]) => {
    await q('alter table offer_versions disable trigger offer_versions_guard');
    try {
      await q(sql, params);
    } finally {
      await q('alter table offer_versions enable trigger offer_versions_guard');
    }
  };
  const accept = async (key: string, offerId: string, extra: Record<string, unknown> = {}) =>
    acceptOffer(
      t.client.db,
      await asCandidate(key),
      { offerId, method: 'typed', typedName: 'Demo Candidate', consentAccepted: true, ...extra },
      deps(),
    );
  const BONUS = 'We will pay a one-time joining bonus of ₹50,000.';
  let wordingOffer: string;

  it('rewords one draft, keeping the fixed parts and refusing a figure that disagrees', async () => {
    const id = apps.wording!.id;
    wordingOffer = (await as(maker, (s) => saveProposal(s, id, input()))).offerId;
    const draft = await as(maker, (s) => loadWording(s, id));
    expect(draft.editable).toBe(true);
    expect(draft.edited).toBe(false);
    expect(draft.blocks.flatMap((b) => (b.kind === 'fixed' ? [b.part] : []))).toEqual(
      expect.arrayContaining(['table', 'signature', 'annexure']),
    );

    const typed = await save(id, await blocksWith(id, 'Your annual salary will be ₹9,00,000.'));
    expect(typed.figures).toMatchObject([
      { kind: 'money', differs: true, proposal: { term: 'annualPay', value: INSIDE } },
    ]);
    await as(maker, (s) => resetWording(s, id));

    const blocks = await blocksWith(id);
    expect(
      await codeOf(
        save(
          id,
          blocks.filter((b) => b.kind !== 'fixed'),
        ),
      ),
    ).toBe('errors.offers.wording.fixed_parts');
    expect(
      await codeOf(
        save(
          id,
          blocks.filter((b) => !(b.kind === 'text' && b.text.startsWith('Dear'))),
        ),
      ),
    ).toBe('errors.templates.unusedField');
    expect(await codeOf(save(id, await blocksWith(id, 'Ask for {{currentPay}}.')))).toBe(
      'errors.templates.undeclaredField',
    );
    // The template's subject names the position too, but it is not printed: the body must.
    const unnamed = blocks
      .filter((b) => !(b.kind === 'text' && b.subject))
      .map((b) =>
        b.kind === 'text' ? { ...b, text: b.text.replace('**{{positionTitle}}**', 'a role') } : b,
      );
    expect(await codeOf(save(id, unnamed))).toBe('errors.templates.unusedField');
    // Moving a paragraph past the table is a change, though the words are the same.
    const table = blocks.findIndex((b) => b.kind === 'fixed');
    const moved = [...blocks];
    [moved[table], moved[table + 1]] = [moved[table + 1]!, moved[table]!];
    expect(await save(id, moved)).toMatchObject({ edited: true });
    await as(maker, (s) => resetWording(s, id));

    const saved = await save(id, await blocksWith(id, BONUS));
    expect(saved.edited).toBe(true);
    // The bonus and its "one-time": both typed, both listed.
    expect(saved.figures.map((f) => f.text)).toEqual(['one', '₹50,000']);
    const row = await versionRow(wordingOffer);
    expect(String(row.wording_enc)).not.toContain('bonus');
    expect(row.wording_by).toBe(maker.id);
    const audit = await q(`select metadata from audit_log where action = 'offers.version.reword'`);
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toContain('bonus');
    // Only someone who builds offers rewords them.
    expect(await codeOf(as(reader, (s) => loadWording(s, id)))).toBe('errors.core.accessDenied');
  });

  it('shows the approver the changes; the next round starts from them and rechecks the figures', async () => {
    const id = apps.wording!.id;
    const agreeing = 'Your annual salary is ₹7,00,000.';
    await save(id, await blocksWith(id, agreeing));
    const first = await as(maker, (s) => submitProposal(s, id));

    const read = await as(director, (s) => getOfferWording(s, wordingOffer));
    expect(read.changes.filter((c) => c.kind === 'added').map((c) => c.text)).toEqual([
      agreeing,
      BONUS,
    ]);
    expect(read.figures.map((f) => [f.text, f.differs])).toEqual([
      ['₹7,00,000', false],
      ['one', false],
      ['₹50,000', true],
    ]);
    expect(read.figuresToRead).toBe(true);
    // No approval counts until this approver says they read them.
    expect(await codeOf(as(approver, (s) => approveRequest(s, first.approvalRequestId)))).toBe(
      'errors.offers.figuresUnread',
    );
    await tick(director, first.approvalRequestId);
    // Someone else's tick is not theirs.
    expect(await codeOf(as(approver, (s) => approveRequest(s, first.approvalRequestId)))).toBe(
      'errors.offers.figuresUnread',
    );
    expect(read.html).toContain('one-time joining bonus');
    expect(await codeOf(as(reader, (s) => getOfferWording(s, wordingOffer)))).toBe(
      'errors.core.accessDenied',
    );
    // Submitted words cannot be changed, by the service or around it.
    expect(await codeOf(as(maker, (s) => saveWording(s, id, { blocks: [] })))).toBe(
      'errors.offers.notDraft',
    );
    await expect(
      q(`update offer_versions set wording_enc = null where offer_id = $1`, [wordingOffer]),
    ).rejects.toThrow();

    // Standing in for an approver passes on the decision, not the right to read pay figures.
    const deputy = await createStaffWithRole(t, {
      name: 'Devi Demo-Deputy',
      roleKey: 'hr_executive',
    });
    // Approvals are handed over between colleagues only. Staff hold the colleague read, which the
    // people module's seed gives in a real organisation and this database has not run.
    await q(
      `insert into role_permissions (org_id, role_id, permission)
       select $1, r.id, 'people.celebrations.read' from roles r
        where r.org_id = $1 and r.key in ('hr_admin', 'hr_executive', 'hiring_manager')
       on conflict do nothing`,
      [t.orgId],
    );
    for (const delegate of [reader, deputy]) {
      await as('admin', (s) =>
        createDelegation(s, {
          delegatorId: approver.id,
          delegateId: delegate.id,
          startsOn: TODAY,
          endsOn: addDays(TODAY, 1),
        }),
      );
    }
    const actions = () =>
      q(`select action from approval_actions where request_id = $1 and action = 'approve'`, [
        first.approvalRequestId,
      ]);
    expect(await codeOf(as(reader, (s) => approveRequest(s, first.approvalRequestId)))).toBe(
      'errors.offers.figuresNoAccess',
    );
    expect(await actions()).toEqual([]);
    expect(await as(reader, (s) => getOfferById(s, wordingOffer))).toMatchObject({
      figuresNoAccess: true,
      figuresToRead: false,
    });
    // One who may read them is asked to tick, like anyone.
    expect(await as(deputy, (s) => getOfferById(s, wordingOffer))).toMatchObject({
      figuresNoAccess: false,
      figuresToRead: true,
    });
    expect(await codeOf(as(deputy, (s) => approveRequest(s, first.approvalRequestId)))).toBe(
      'errors.offers.figuresUnread',
    );

    // Sending it back needs neither the figures nor a tick.
    await as(reader, (s) =>
      sendBackRequest(s, first.approvalRequestId, { comment: 'Raise the pay a little.' }),
    );
    const next = await as(maker, (s) => saveProposal(s, id, input(rupees(720_000))));
    expect(next.versionNo).toBe(2);
    expect(next.problems).toEqual([]);
    const carried = await as(maker, (s) => loadWording(s, id));
    expect(carried.edited).toBe(true);
    expect(carried.blocks.some((b) => b.kind === 'text' && b.text === BONUS)).toBe(true);
    // The carried pay figure now disagrees, and is shown as disagreeing.
    expect(carried.figures.find((f) => f.text === '₹7,00,000')?.differs).toBe(true);

    const fixed = (await blocksWith(id)).filter((b) => !(b.kind === 'text' && b.text === agreeing));
    await save(id, fixed);
    const second = await as(maker, (s) => submitProposal(s, id));
    await tick(approver, second.approvalRequestId);
    await as(approver, (s) => approveRequest(s, second.approvalRequestId));
    const after = await as(approver, (s) => getOfferWording(s, wordingOffer));
    expect(after.figuresToRead).toBe(false);
    expect(after.figuresReadBy).toEqual(['Anil Demo-Approver']);
    const [record] = await q<{ metadata: unknown }>(
      `select metadata from audit_log where action = 'offers.version.figures_read'
        order by occurred_at desc limit 1`,
    );
    expect(record!.metadata).toMatchObject({ count: 2, differing: 1 });
    expect(JSON.stringify(record)).not.toContain('50,000');
  });

  it('prints, sends and signs exactly what was approved', async () => {
    const appId = apps.wording!.id;
    // Changed after approval: neither may reach the letter.
    await q(`update applications set full_name = 'Renamed Demo-Person' where id = $1`, [appId]);
    await q(
      `update document_template_versions set status = 'retired', retired_at = now()
        where status = 'published' and template_id =
          (select id from document_templates where org_id = $1 and key = 'offers_offer_letter')`,
      [t.orgId],
    );
    await q(
      `insert into document_template_versions
         (org_id, template_id, version_no, status, subject, body_html, fields, options, published_at)
       select org_id, template_id, version_no + 1, 'published', subject,
              body_html || '<p>A sentence added after approval.</p>', fields, options, now()
         from document_template_versions where status = 'retired' and template_id =
          (select id from document_templates where org_id = $1 and key = 'offers_offer_letter')`,
      [t.orgId],
    );

    // A frozen source that no longer matches its hash is not printed.
    const { letter_hash: hash } = await versionRow(wordingOffer);
    await tampered(
      `update offer_versions set letter_hash = 'x' where offer_id = $1 and version_no = 2`,
      [wordingOffer],
    );
    expect((await sweep()).failed).toBe(1);
    await tampered(
      `update offer_versions set letter_hash = $2 where offer_id = $1 and version_no = 2`,
      [wordingOffer, hash],
    );
    await as(maker, (s) => requeueLetter(s, wordingOffer));
    expect((await sweep()).failed).toBe(0);

    const row = await versionRow(wordingOffer);
    const text = await letterText(row.letter_document_id);
    expect(text).toContain('one-time joining bonus');
    expect(text).not.toContain('added after approval');
    expect(text).not.toContain('Renamed');
    const stored = await q<{ sha256: string }>(
      `select sha256 from document_versions where document_id = $1`,
      [row.letter_document_id],
    );
    expect(stored.map((v) => v.sha256)).toContain(row.letter_sha256);
    await expect(
      q(`update offer_versions set letter_sha256 = 'x' where id = $1`, [row.id]),
    ).rejects.toThrow();

    await tampered(`update offer_versions set letter_sha256 = 'x' where id = $1`, [row.id]);
    expect(await codeOf(as(maker, (s) => sendOffer(s, wordingOffer, deps())))).toBe(
      'errors.offers.letterChanged',
    );
    await tampered(`update offer_versions set letter_sha256 = $2 where id = $1`, [
      row.id,
      row.letter_sha256,
    ]);
    await as(maker, (s) => sendOffer(s, wordingOffer, deps()));
    await tampered(`update offer_versions set letter_sha256 = 'x' where id = $1`, [row.id]);
    expect(await codeOf(accept('wording', wordingOffer))).toBe('errors.offers.letterChanged');
    await tampered(`update offer_versions set letter_sha256 = $2 where id = $1`, [
      row.id,
      row.letter_sha256,
    ]);
    await accept('wording', wordingOffer);
    const [signature] = await q<{ base: string }>(
      `select v.sha256 as base from signing_requests r join document_versions v on v.id = r.base_version_id
        where r.id = (select signing_request_id from offer_versions where id = $1)`,
      [row.id],
    );
    expect(signature!.base).toBe(row.letter_sha256);

    // The history a hiring manager reads names no sealed list, seal or stored file.
    const seen = await as(reader, (s) => getOfferById(s, wordingOffer));
    const kinds = seen.events.map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['figures_read', 'letter_ready']));
    expect(seen.events.find((e) => e.kind === 'letter_ready')!.detail).toEqual({});
    expect(Object.keys(seen.events.find((e) => e.kind === 'figures_read')!.detail).sort()).toEqual([
      'count',
      'differing',
    ]);
    const sent = JSON.stringify(seen);
    for (const hidden of ['printedAs', '"seal"', 'logoFileKey', 'letterheadFileKey', '"list"'])
      expect(sent).not.toContain(hidden);
  });

  // ── validity ───────────────────────────────────────────────────────────────────────────────────

  it('holds a new offer to the company maximum', async () => {
    await as('hradmin', (s) =>
      updateOfferSettings(s, { validityDays: 7, maxValidityDays: 10, reminderDays: [3, 1] }),
    );
    const id = apps.extend!.id;
    const saved = await as(maker, (s) => saveProposal(s, id, input()));
    expect(saved.problems).toEqual(['validity_too_long']);
    const error = (await errorOf(as(maker, (s) => submitProposal(s, id)))) as OfferSubmitError;
    expect(error.problems).toEqual(['validity_too_long']);
    await as('hradmin', (s) =>
      updateOfferSettings(s, { validityDays: 7, maxValidityDays: 30, reminderDays: [3, 1] }),
    );
  });

  it('extends a sent offer only with a reason and the approver, then has the new letter signed', async () => {
    const offerId = await approvedOffer('extend');
    const ask = (who: TestStaff, validUntil: string, reason = 'Waiting for a relieving letter.') =>
      as(who, (s) => requestExtension(s, offerId, { validUntil, reason }));
    expect(await codeOf(ask(maker, addDays(TODAY, 18)))).toBe('errors.offers.notSent');
    await as(maker, (s) => sendOffer(s, offerId, deps()));
    expect(await codeOf(ask(maker, addDays(TODAY, 18), 'short'))).toBe(
      'errors.offers.reasonRequired',
    );
    expect(await codeOf(ask(maker, VALID))).toBe('errors.offers.extension.notLater');
    expect(await codeOf(ask(maker, addDays(TODAY, 31)))).toBe('errors.offers.extension.tooLong');
    const limit = (maxValidityDays: number) =>
      as('hradmin', (s) =>
        updateOfferSettings(s, { validityDays: 7, maxValidityDays, reminderDays: [3, 1] }),
      );
    await limit(60);
    expect(await codeOf(ask(maker, addDays(JOIN, 1)))).toBe('errors.offers.extension.afterJoining');
    await limit(30);
    // One that has run out is not lengthened, whether or not the sweep has seen it yet.
    const { id: versionId } = await versionRow(offerId);
    const until = (day: string) =>
      tampered(`update offer_versions set valid_until = $2 where id = $1`, [versionId, day]);
    await until(addDays(TODAY, -1));
    expect(await codeOf(ask(maker, addDays(TODAY, 18)))).toBe('errors.offers.expired');
    await until(VALID);

    // An offer approved before letters were frozen is not printed again with today's wording.
    const frozen = await versionRow(offerId);
    await tampered(`update offer_versions set letter_source_enc = null where id = $1`, [frozen.id]);
    expect(await codeOf(ask(maker, addDays(TODAY, 18)))).toBe('errors.offers.extension.notFrozen');
    await tampered(`update offer_versions set letter_source_enc = $2 where id = $1`, [
      frozen.id,
      frozen.letter_source_enc,
    ]);
    const firstText = await letterText(frozen.letter_document_id);

    const before = await as(maker, (s) => getOfferById(s, offerId));
    const seen = await getMyOfferLetter(t.client.db, await asCandidate('extend'), offerId, deps());
    // Asked by someone who holds the approver's role: they still cannot decide it themselves.
    const asked = await ask(approver, addDays(TODAY, 18));
    expect(await codeOf(ask(maker, addDays(TODAY, 19)))).toBe(
      'errors.offers.extension.alreadyAsked',
    );
    expect(await codeOf(as(approver, (s) => approveRequest(s, asked.approvalRequestId)))).toBe(
      'errors.approvals.makerChecker',
    );
    // Approved too late for the old date: refused, and nothing moves.
    await until(addDays(TODAY, -1));
    expect(await codeOf(as('hradmin', (s) => approveRequest(s, asked.approvalRequestId)))).toBe(
      'errors.offers.expired',
    );
    await until(VALID);
    await as('hradmin', (s) => approveRequest(s, asked.approvalRequestId));
    // The standard letter is changed while the new date waits to be printed.
    await q(
      `update document_template_versions set status = 'retired', retired_at = now()
        where status = 'published' and template_id =
          (select id from document_templates where org_id = $1 and key = 'offers_offer_letter')`,
      [t.orgId],
    );
    await q(
      `insert into document_template_versions
         (org_id, template_id, version_no, status, subject, body_html, fields, options, published_at)
       select org_id, template_id, version_no + 1, 'published', subject,
              body_html || '<p>Changed while the extension waited.</p>', fields, options, now()
         from document_template_versions where template_id =
          (select id from document_templates where org_id = $1 and key = 'offers_offer_letter')
        order by version_no desc limit 1`,
      [t.orgId],
    );
    // Still sent and still readable while the worker prints, even once the old date has passed.
    await runOfferSweep(t.client.db, { now: at(addDays(VALID, 1)) });
    expect((await getMyOffer(t.client.db, await asCandidate('extend'), offerId)).state).toBe(
      'sent',
    );
    expect((await sweep()).failed).toBe(0);

    const after = await getMyOffer(t.client.db, await asCandidate('extend'), offerId);
    expect(after.validUntil).toBe(addDays(TODAY, 18));
    expect(after.extendedFrom).toBe(VALID);
    const reread = await getMyOfferLetter(
      t.client.db,
      await asCandidate('extend'),
      offerId,
      deps(),
    );
    expect(reread.letterRef).not.toBe(seen.letterRef);
    // The reissued letter is the approved one: same words, number and date of issue.
    const text = await letterText((await versionRow(offerId)).letter_document_id);
    expect(text).not.toContain('Changed while the extension waited');
    const ref = /Ref: (\S+)/.exec(firstText)![1]!;
    expect(text).toContain(`Ref: ${ref}`);
    expect(text).toContain(/Date: (\d+ \w+ \d{4})/.exec(firstText)![0]);
    expect(text).not.toBe(firstText);
    const [old] = await q<{ status: string; cancel_reason: string }>(
      `select * from signing_requests where id = $1`,
      [seen.letterRef],
    );
    expect(old!.status).toBe('cancelled');
    expect(JSON.stringify(old)).toContain('replaced');
    expect(
      await offerForSigningRequest(t.client.db, await asCandidate('extend'), seen.letterRef),
    ).toEqual({ offerId });
    expect(
      await offerForSigningRequest(t.client.db, await asCandidate('wording'), seen.letterRef),
    ).toBeNull();
    const view = await as(maker, (s) => getOfferById(s, offerId));
    expect(view.versions[0]!.validUntil).toBe(addDays(TODAY, 18));
    expect(view.versions[0]!.extendedFrom).toBe(before.versions[0]!.validUntil);
    expect(view.events.map((e) => e.kind)).toContain('extended');
    // Signing wants the new letter opened: no reference, or the old one, is refused.
    expect(await codeOf(accept('extend', offerId))).toBe('errors.offers.letterUnread');
    expect(await codeOf(accept('extend', offerId, { letterRef: seen.letterRef }))).toBe(
      'errors.offers.letterReplaced',
    );
    // The old date passes without expiring it; the new one holds.
    expect((await runOfferSweep(t.client.db, { now: at(addDays(VALID, 1)) })).errors).toBe(0);
    expect((await as(maker, (s) => getOfferById(s, offerId))).state).toBe('sent');
    await accept('extend', offerId, { letterRef: reread.letterRef });
  });

  it('has the approver of a new date read a typed old date before approving', async () => {
    const id = apps.dated!.id;
    await as(maker, (s) => saveProposal(s, id, input()));
    const [y, m, d] = VALID.split('-');
    const dated = `We would like to hear from you before ${d}/${m}/${y}.`;
    await save(id, await blocksWith(id, dated));
    const { approvalRequestId, offerId } = await as(maker, (s) => submitProposal(s, id));
    await approveFully(approvalRequestId);
    expect((await sweep()).failed).toBe(0);
    await as(maker, (s) => sendOffer(s, offerId, deps()));
    const asked = await as(maker, (s) =>
      requestExtension(s, offerId, {
        validUntil: addDays(TODAY, 18),
        reason: 'Waiting for a relieving letter.',
      }),
    );
    // The tick given for the offer does not cover the new date.
    expect(await codeOf(as(approver, (s) => approveRequest(s, asked.approvalRequestId)))).toBe(
      'errors.offers.figuresUnread',
    );
    const read = await as(approver, (s) => getOfferWording(s, offerId));
    expect(read.figures.find((f) => f.kind === 'date')).toMatchObject({ differs: true });
    await tick(approver, asked.approvalRequestId);
    await as(approver, (s) => approveRequest(s, asked.approvalRequestId));
  });

  it('takes a waiting extension out of the approver’s inbox when the offer is answered', async () => {
    const offerId = await approvedOffer('answered');
    await as(maker, (s) => sendOffer(s, offerId, deps()));
    const asked = await as(maker, (s) =>
      requestExtension(s, offerId, {
        validUntil: addDays(TODAY, 18),
        reason: 'Waiting for a relieving letter.',
      }),
    );
    const opened = await getMyOfferLetter(
      t.client.db,
      await asCandidate('answered'),
      offerId,
      deps(),
    );
    await accept('answered', offerId, { letterRef: opened.letterRef });
    expect(
      await q(`select status from approval_requests where id = $1`, [asked.approvalRequestId]),
    ).toEqual([{ status: 'withdrawn' }]);
    expect(await q(`select status from offer_extensions where offer_id = $1`, [offerId])).toEqual([
      { status: 'cancelled' },
    ]);
  });

  it('prints nothing from an altered source, says so, and drops the notice with that version', async () => {
    const offerId = await approvedOffer('tampered');
    await as(maker, (s) => sendOffer(s, offerId, deps()));
    const asked = await as(maker, (s) =>
      requestExtension(s, offerId, {
        validUntil: addDays(TODAY, 18),
        reason: 'Waiting for a relieving letter.',
      }),
    );
    await approveFully(asked.approvalRequestId);
    const row = await versionRow(offerId);
    const source = await openSource(t.orgId, String(row.letter_source_enc));
    const altered = await sealSource(t.orgId, {
      ...source,
      data: { ...source.data, candidateName: 'Someone Else' },
    });
    const setSource = (envelope: unknown) =>
      tampered(`update offer_versions set letter_source_enc = $2 where id = $1`, [
        row.id,
        envelope,
      ]);
    const printed = () =>
      q(`select id from document_versions where document_id = $1`, [row.letter_document_id]);
    const before = await printed();
    await setSource(altered);
    expect((await sweep()).failed).toBe(1);
    await setSource(row.letter_source_enc);
    expect(await printed()).toHaveLength(before.length);
    const failed = await as(maker, (s) => getOfferById(s, offerId));
    expect(failed.extension?.status).toBe('failed');
    expect(failed.events.map((e) => e.kind)).toContain('extension_failed');
    expect(failed.versions[0]!.validUntil).toBe(VALID);
    expect(failed.state).toBe('sent');

    // The old date passes; the next version's screen says nothing of the failure.
    await runOfferSweep(t.client.db, { now: at(addDays(VALID, 1)) });
    expect((await as(maker, (s) => getOfferById(s, offerId))).state).toBe('expired');
    await as(maker, (s) => saveProposal(s, apps.tampered!.id, input()));
    expect((await as(maker, (s) => getOfferById(s, offerId))).extension).toBeNull();
  });

  // ── did not join ───────────────────────────────────────────────────────────────────────────────

  it('closes a no-show without printing anything more, and the requisition can offer again', async () => {
    const offerId = await approvedOffer('noshow');
    await as(maker, (s) => sendOffer(s, offerId, deps()));
    const id = apps.noshow!.id;
    expect(
      await codeOf(as(maker, (s) => recordDidNotJoin(s, id, { reason: 'Did not report.' }))),
    ).toBe('errors.offers.badTransition');
    await accept('noshow', offerId);
    await as('hradmin', (s) => issueAppointmentLetter(s, { applicationId: id }));
    expect(
      await codeOf(as(reader, (s) => recordDidNotJoin(s, id, { reason: 'Did not report.' }))),
    ).toBe('errors.core.accessDenied');
    const done = await as(maker, (s) => recordDidNotJoin(s, id, { reason: 'Did not report.' }));
    expect(done).toEqual({ offerId, appointmentsCancelled: 1 });
    expect((await sweep()).ready).toBe(0);
    // Even one left queued is not printed: the worker looks at the offer itself.
    const [letter] = await q<{ id: string }>(
      `update appointment_letters set status = 'queued' where offer_id = $1 returning id`,
      [offerId],
    );
    expect(await processAppointmentLetter(t.client.db, letter!.id, { renderer, ...deps() })).toBe(
      'skipped',
    );
    expect(
      await q(`select status, document_id from appointment_letters where id = $1`, [letter!.id]),
    ).toEqual([{ status: 'cancelled', document_id: null }]);
    const view = await as(maker, (s) => getOfferById(s, offerId));
    expect(view.state).toBe('did_not_join');
    expect(view.didNotJoin).toMatchObject({ on: TODAY, reason: 'Did not report.' });
    // The signed letter stays.
    expect(
      (await getMyOfferLetter(t.client.db, await asCandidate('noshow'), offerId, deps())).url,
    ).toBeTruthy();
    expect(await codeOf(as('hradmin', (s) => offerTermsFor(s, id)))).toBeDefined();
    const [requisition] = await q<{ state: string }>(
      `select r.state from requisitions r join offers o on o.requisition_id = r.id where o.id = $1`,
      [offerId],
    );
    expect(requisition!.state).toBe('approved');
    const again = await as(maker, (s) => saveProposal(s, apps.after!.id, input()));
    expect(again.problems).toEqual([]);
  });

  it('prints no appointment letter for someone marked while it was being drawn', async () => {
    const offerId = await approvedOffer('racing');
    await as(maker, (s) => sendOffer(s, offerId, deps()));
    await accept('racing', offerId);
    const id = apps.racing!.id;
    const { id: letterId } = await as('hradmin', (s) =>
      issueAppointmentLetter(s, { applicationId: id }),
    );
    // The mark lands between the worker's first look at the offer and its write.
    const slow = {
      fontCss: renderer.fontCss,
      render: async (page: Parameters<ChromiumPdfRenderer['render']>[0]) => {
        await as(maker, (s) => recordDidNotJoin(s, id, { reason: 'Did not report.' }));
        return renderer.render(page);
      },
    };
    expect(
      await processAppointmentLetter(t.client.db, letterId, { renderer: slow, ...deps() }),
    ).toBe('skipped');
    expect(
      await q(`select status, document_id from appointment_letters where id = $1`, [letterId]),
    ).toEqual([{ status: 'cancelled', document_id: null }]);
  });

  // Last in the file: these put offers into states by hand and run the sweep past their dates.
  describe('one offer out per seat', () => {
    const send = (id: string) => as(maker, (s) => sendOffer(s, id, deps()));
    const held = 'errors.offers.seatTaken.revision_requested';

    /** Two approved offers, not yet sent, for one seat of their own. */
    const pair = async (key: string) => {
      const seat = await openingOnOwnSeat(t.client.pool, t.orgId, SLUG, key);
      await readyApp(`${key}-a`, 'Lata Demo-First', seat);
      await readyApp(`${key}-b`, 'Mohan Demo-Waiting', seat);
      return { a: await approvedOffer(`${key}-a`), b: await approvedOffer(`${key}-b`) };
    };
    const askForRevision = async (key: string, offerId: string) =>
      requestOfferRevision(t.client.db, await asCandidate(key), {
        offerId,
        note: 'A later joining date would help, please.',
      });
    const revise = (key: string, extra: Record<string, unknown> = {}) =>
      as(maker, (s) => saveProposal(s, apps[key]!.id, input(rupees(720_000), extra)));

    describe('while the first is with its candidate or accepted', () => {
      let both: { a: string; b: string };
      beforeAll(async () => {
        both = await pair('states');
        await send(both.a);
      });

      it.each(['sent', 'revision_requested', 'accepted', 'withdrawal_pending'])(
        'refuses to send the second while the first is %s',
        async (state) => {
          await q(`update offers set state = $2 where id = $1`, [both.a, state]);
          expect(await codeOf(send(both.b))).toBe(`errors.offers.seatTaken.${state}`);
          await q(`update offers set state = 'sent' where id = $1`, [both.a]);
        },
      );
    });

    it('lets exactly one of two sends at the same moment through', async () => {
      const { a, b } = await pair('race');
      const results = await Promise.allSettled([send(a), send(b)]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect((refused.reason as { code?: string }).code).toBe('errors.offers.seatTaken.sent');
      expect(
        await q(`select 1 from offers where id in ($1, $2) and state = 'sent'`, [a, b]),
      ).toHaveLength(1);
    });

    it('keeps the seat for an offer being revised, from the reply until it is sent again', async () => {
      const { a, b } = await pair('revised');
      await send(a);
      await askForRevision('revised-a', a);
      expect(await codeOf(send(b))).toBe(held);
      await revise('revised-a');
      expect(await codeOf(send(b))).toBe(held);
      const submit = () => as(maker, (s) => submitProposal(s, apps['revised-a']!.id));
      // Rejected is still on its way back: HR revises it again.
      const turnedDown = await submit();
      await as(approver, (s) =>
        rejectRequest(s, turnedDown.approvalRequestId, { comment: 'Not at this figure.' }),
      );
      const [rejected] = await q<{ state: string }>(`select state from offers where id = $1`, [a]);
      expect(rejected!.state).toBe('rejected');
      expect(await codeOf(send(b))).toBe(held);
      await revise('revised-a');
      const { approvalRequestId } = await submit();
      expect(await codeOf(send(b))).toBe(held);
      await approveFully(approvalRequestId);
      expect(await codeOf(send(b))).toBe(held);
      expect((await runLetterSweep(t.client.db, { renderer, ...deps() })).failed).toBe(0);
      await send(a);
      expect(await codeOf(send(b))).toBe('errors.offers.seatTaken.sent');
    });

    it('refuses to undo "did not join" against a revision still in draft', async () => {
      const { a, b } = await pair('undone');
      await send(b);
      await acceptOffer(
        t.client.db,
        await asCandidate('undone-b'),
        { offerId: b, method: 'typed', typedName: 'Mohan Demo-Waiting', consentAccepted: true },
        deps(),
      );
      const appId = apps['undone-b']!.id;
      await as(maker, (s) => recordDidNotJoin(s, appId, { reason: 'Did not report on the day.' }));
      // The seat is free again: the other goes out, and its candidate asks for a change.
      await send(a);
      await askForRevision('undone-a', a);
      await revise('undone-a');
      const undo = () =>
        as('hradmin', (s) =>
          undoDidNotJoin(s, appId, { reason: 'Marked in error.', reopened: [] }),
        );
      expect(await codeOf(undo())).toBe(held);
      await as(maker, (s) => withdrawOffer(s, a, { reason: 'The seat is taken after all.' }));
      await undo();
      const [back] = await q<{ state: string }>(`select state from offers where id = $1`, [b]);
      expect(back!.state).toBe('accepted');
    });

    it('frees the seat when HR withdraws the revision', async () => {
      const { a, b } = await pair('dropped');
      await send(a);
      await askForRevision('dropped-a', a);
      await revise('dropped-a');
      await as(maker, (s) => withdrawOffer(s, a, { reason: 'The seat goes to someone else.' }));
      await send(b);
    });

    it('frees the seat when what the candidate had lapses, and leaves the revision as it was', async () => {
      const { a, b } = await pair('lapsed');
      await send(a);
      await askForRevision('lapsed-a', a);
      // The revision is open for longer than what the candidate had: the old date is the one that counts.
      await revise('lapsed-a', { validUntil: addDays(VALID, 5) });
      await runOfferSweep(t.client.db, { now: at(VALID) });
      expect(await codeOf(send(b))).toBe(held);
      const seatReleased = async () => (await as(maker, (s) => getOfferById(s, a))).seatReleased;
      expect(await seatReleased()).toBeNull();
      await runOfferSweep(t.client.db, { now: at(addDays(VALID, 2)) });
      const [first] = await q<{ state: string }>(`select state from offers where id = $1`, [a]);
      expect(first!.state).toBe('draft');
      // The offer's screen says so, with the date the candidate's copy ran to.
      expect(await seatReleased()).toEqual({ openUntil: VALID });
      await send(b);
    });

    it('sends and accepts nothing for a seat still filled on the joining date', async () => {
      const seat = await openingOnOwnSeat(t.client.pool, t.orgId, SLUG, 'occupied');
      await readyApp('occupied-a', 'Nisha Demo-Ahead', seat);
      const offer = await approvedOffer('occupied-a');
      const [employment] = await q<{ id: string }>(
        `with person as (
           insert into people (org_id, full_name) values ($1, 'Omar Demo-Leaver') returning id
         )
         insert into employments (org_id, person_id, position_id, start_date, source)
         select $1, person.id, o.position_id, '2024-04-01', 'manual'
           from person, offers o where o.id = $2
         returning id`,
        [t.orgId, offer],
      );
      const lastDay = (date: string | null) =>
        q(`update employments set end_date = $2 where id = $1`, [employment!.id, date]);

      expect(await codeOf(send(offer))).toBe('errors.offers.seatFilled');
      await lastDay(JOIN);
      expect(await codeOf(send(offer))).toBe('errors.offers.seatFilled');
      // Gone the day before the new person starts: hiring ahead of a leaver works.
      await lastDay(addDays(JOIN, -1));
      await send(offer);

      const accept = async () =>
        acceptOffer(
          t.client.db,
          await asCandidate('occupied-a'),
          {
            offerId: offer,
            method: 'typed',
            typedName: 'Nisha Demo-Ahead',
            consentAccepted: true,
          },
          deps(),
        );
      // The leaver stays after all: the candidate is turned away, and HR hears of it once.
      await lastDay(null);
      expect(await codeOf(accept())).toBe('errors.offers.notAvailable');
      expect(await codeOf(accept())).toBe('errors.offers.notAvailable');
      const view = () => as(maker, (s) => getOfferById(s, offer));
      expect((await view()).acceptRefused).toMatchObject({ reason: 'seat_filled' });
      expect(
        await q(`select 1 from offer_events where offer_id = $1 and kind = 'accept_refused'`, [
          offer,
        ]),
      ).toHaveLength(1);
      expect(
        await q(
          `select 1 from audit_log where action = 'offers.offer.accept_refused' and entity_id = $1`,
          [offer],
        ),
      ).toHaveLength(1);
      await lastDay(addDays(JOIN, -1));
      await accept();
      expect((await view()).acceptRefused).toBeNull();
    });
  });
});
